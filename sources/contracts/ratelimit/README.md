# Rate limits and quotas (egradx-ratelimit)

What every SDK's rate limiter does, so the same rule gives the same answer in Java, Node and Python, in one process or
shared through Redis. Java is the reference (`sdks/java/egradx-ratelimit`). Vectors:
[test-vectors/ratelimit-algorithms.json](../test-vectors/ratelimit-algorithms.json) and
[test-vectors/ratelimit-weighted.json](../test-vectors/ratelimit-weighted.json) (weighted draws and peeks). Quota table:
[db/postgresql/ratelimit](../db/postgresql/ratelimit).

## 1. Model

A **limit** is `(key, limit, period, algorithm)`. A request draws one unit from every limit it falls under,
**all-or-nothing**: when any limit is spent, none is charged. The answer is one **decision**
`(allowed, limit, remaining, reset, retryAfter)`: for a refusal the refusing limit's, else the tightest limit's
(fewest remaining, then the smallest limit). Times are the client's clock in epoch milliseconds (as egradx-auth's Redis
attempt limiter); header values are whole seconds rounded up, at least 1 when there is anything to wait.

## 2. Algorithms

| Wire name | Counts | Decision |
|---|---|---|
| `token_bucket` (default) | a bucket of `limit` tokens, refilled continuously at `limit / period`; starts full | allowed when at least one token is left; `remaining` = floor(tokens after); `reset` = time until full; `retryAfter` = time until one token |
| `fixed_window` | a count per window; windows are `period` long, aligned to the epoch | allowed when count + 1 ≤ limit; `reset` = end of the window; `retryAfter` = end of the window |
| `sliding_window` | as fixed, plus the previous window weighted by how much of it still overlaps: `previous × (period − elapsed) / period + count` | allowed when estimate + 1 ≤ limit; `remaining` = floor(limit − estimate after); `reset` = end of the window; `retryAfter` = when the weight has fallen enough for one more, or the end of the window when this window alone is full |

## 2a. Weighted draws and peeks

**A weighted draw** takes `cost` units (a whole number, at least 1; default 1) from every limit, all-or-nothing, in one
decision: Java `acquire(limits, cost)`, Node `acquire(limits, cost)`, Python `acquire(limits, cost)`. In the table
above, every "one" becomes `cost`: a token bucket allows when at least `cost` tokens are left and `retryAfter` is the
time until `cost` tokens; a window allows when count (or the estimate) + `cost` ≤ limit; a sliding window's
`retryAfter` is when the previous window's weight has fallen enough for `cost` more:
`period × (1 − (limit − cost − count) / previous) − elapsed`, or the end of the window when this window alone has no room.
**A cost over a limit** (its replica share with the local store) can never be allowed: it is refused with `retryAfter`
= that limit's period, so the caller splits the batch.

**A peek** (`peek(limits[, cost])`) answers what a draw of `cost` would, charging nothing and writing nothing:
`allowed` when every limit has `cost` units left; `remaining` = the units left now (also when refused, unlike a refused
draw, whose `remaining` is 0); `reset` as the limit stands; `retryAfter` as a refused draw's. When refused, the first
refusing limit (in the order given) answers, else the tightest. A peek of a limit never drawn from answers it full, and
the local store keeps no state for it. A peek takes no lock: a draw right after it may still be refused.

## 3. Stores

**Local** (default): state in the process (an LRU of `max-keys`, an entry dropped after two periods unused). With
`replicas = n` each process enforces `ceil(limit / n)`, so n replicas together stay near the limit with no shared state;
the decision's `limit` is then the share.

**Redis** (`store = redis`): one Lua script per request draws from every limit at once (atomic, all-or-nothing).

| Key | Type | Fields | Expires |
|---|---|---|---|
| `<prefix>ratelimit:<limit key>` (token bucket) | hash | `t` tokens, `u` last update (ms) | period + 1 s after the last use |
| `<prefix>ratelimit:<limit key>` (windows) | hash | `w` window start, `c` count, `p` previous window's count | 2 × period + 1 s |

`<prefix>` is `egradx.redis.key-prefix` (`egradx:`). Script arguments: `ARGV[1]` = now (ms), then per limit
`algorithm, limit, periodMs`, then optionally `cost` (default 1) and `1` for a peek (nothing written; sent only when
the cost is not 1 or for a peek, so a one-unit draw sends exactly what it always did); it answers `[refused index (1-based, 0 = allowed), then per limit: tokens, 0, 0 | window
start, count, previous]`, the values after the decision (as found, for a peek). Redis counts the full limit (no replica share).

**Redis is never required.** When a call fails, the request is decided by the local store (with the replica share)
and the failure is counted (`egradx.redis.failures`, `operation=ratelimit`) and logged at most once a minute. While
Redis is down each replica counts on its own, so a client spread over n replicas gets about the limit in total (with
`replicas = n`) or up to n × the limit (with `replicas = 1`). Nothing is copied back when Redis returns.

## 4. Keys for HTTP requests

A rule names who is counted; several kinds join with `+` (`org+ip`). The limit key is
`<rule name>|<kind>:<value>[+<kind>:<value>]`.

| Kind | Value | When there is none |
|---|---|---|
| `ip` | the client address (below) | — |
| `user` | the signed-in user or service account id | the client address (`ip:`) |
| `org` | the organisation the request acts in | the rule does not apply |
| `api-key` | the service account using an API key | the rule does not apply |
| `global` | `global` (everyone shares one limit) | — |

**Client address:** the connection's address. Only when that address is a **trusted proxy** (`trusted-proxies`,
addresses or CIDR ranges) is `X-Forwarded-For` read, from the right, skipping trusted proxies; the first other address
is the client. A hop that is not an IP literal stops the walk and the connection's address is used. With no trusted
proxies the header is never read.

**Plan tiers:** a rule naming a licence limit (`license-limit`) takes its limit from the organisation's licence
(the deployment's when the request has no organisation): a positive value replaces the rule's limit, unlimited skips
the rule, 0 or not listed keeps the rule's limit.

## 4a. Service-key limits

An egradx-auth service key may carry a request limit, `perMinute` (1 to 100000, or none). egradx-auth stores it and
puts it on the authenticated caller with the key id (an API key, or the key a client-credentials token was issued
from). egradx-ratelimit counts it:

- **Limit:** a token bucket of `perMinute` a minute, key `service-key|key:<keyId>`. Each key counts on its own, also
  two keys of one account.
- **When:** in the path-rule filter or middleware, once per request, in the same all-or-nothing draw as the path rules
  the request matches. A spent key charges those rules nothing. Route rules (annotations) draw separately, as before.
- **Answer:** the headers and 429 `RATE_LIMITED` of section 5. The metric tag is `rule=service-key`.
- **No limit:** a person, an anonymous caller, a key without `perMinute`, or `service-keys` off.
- **With a gateway:** the ione gateway counts the same limit at the edge. Leave `service-keys` on behind it: the two
  agree, and the application stays protected when it is reached without the gateway. Use `store = redis` (or the
  replica share) so replicas count one limit.

Test vectors: [`test-vectors/ratelimit-service-keys.json`](../test-vectors/ratelimit-service-keys.json).

## 5. HTTP answer

Every response a rule applied to carries, for the tightest decision on the request:

```
RateLimit-Limit: 600
RateLimit-Remaining: 599
RateLimit-Reset: 1
```

A refusal is 429 in the standard envelope with `Retry-After` (seconds):

```json
{"error": {"code": "RATE_LIMITED", "message": "Too many requests; try again in 20 seconds", "details": {"limit": 3, "retryAfter": 20}}}
```

A spent quota is 429 `QUOTA_EXCEEDED` with `details.period`, `limit`, `used`, `resetsAt` and `Retry-After` up to the
next period (schemas/error-codes.json, `RateLimitErrorCode`).

## 6. Quotas

A quota is `(key, period, limit)`: units per calendar period (`hour`, `day`, `week` from Monday, `month`, `year`) in a
time zone (UTC by default). Consuming `amount` succeeds only if `used + amount ≤ limit`; a refused consumption changes
nothing. Counters live in `egradx_ratelimit_quota (quota_key, period_start, used, updated_at)`, `quota_key` =
`<period>:<key>`, one atomic `INSERT … ON CONFLICT DO UPDATE … WHERE used + amount ≤ limit`; or in memory. Old periods
are deleted only when the application calls `purge(before)`.

## 7. Metrics

| Meter | Tags |
|---|---|
| `egradx.ratelimit.decisions` | `rule`, `outcome` = `allowed` \| `limited` |
| `egradx.ratelimit.quota.decisions` | `quota` = the period, `outcome` |
| `egradx.redis.failures` | `operation` = `ratelimit` |

## 8. Configuration (`egradx.ratelimit.*`)

| Key | Default | Meaning |
|---|---|---|
| `enabled` | `false` | turns the module on |
| `store` | `local` | `local` or `redis` |
| `replicas` | `1` | replicas sharing a limit with the local store |
| `max-keys` | `100000` | keys the local store remembers |
| `trusted-proxies` | empty | proxies whose `X-Forwarded-For` is believed |
| `filter-order` | `-90` | servlet filter order (after Spring Security) |
| `service-keys` | `true` | count each service key's own `perMinute` (section 4a) |
| `rules.<name>.paths` | empty | path patterns; without paths the rule overrides the annotation of that name |
| `rules.<name>.methods` | all | HTTP methods |
| `rules.<name>.key` | `user` | key kinds, `+`-joined |
| `rules.<name>.limit` | — | units per period |
| `rules.<name>.period` | `PT1M` | period |
| `rules.<name>.algorithm` | `token-bucket` | `token-bucket`, `fixed-window`, `sliding-window` |
| `rules.<name>.license-limit` | none | licence limit giving the plan tier |
| `rules.<name>.enabled` | `true` | |
| `quota.store` | `auto` | `auto` (jdbc with a DataSource), `jdbc`, `memory` |
| `quota.zone` | `UTC` | time zone periods start in |
| `schema.migrate` | `true` | apply the quota table (history `egradx_ratelimit_schema_history`) |
