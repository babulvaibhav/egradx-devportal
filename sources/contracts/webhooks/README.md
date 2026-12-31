# egradx-webhooks contract

Outbound webhooks for an application's organisations, and verification of inbound ones. Every SDK (Java, Node, Python) uses the same tables ([db/postgresql/webhooks/V1__webhooks.sql](../db/postgresql/webhooks/V1__webhooks.sql)), the same signature scheme, the same claim statements and the same admin API ([openapi/webhooks.yaml](../openapi/webhooks.yaml)), so replicas in different languages share one queue.

## 1. Subscriptions and event types

- The application **offers** event types (Java: an `EgradxWebhookEventType` bean per type). Each offered type is also an egradx-platform-events handler of that type, named `egradx-webhooks:<type>`.
- An organisation **subscribes** an endpoint URL to one or more offered types (at most 100). An event of an offered type that carries an organisation becomes one delivery for each **enabled** subscription of that organisation that chose the type, inserted in the handler's transaction. Events without an organisation are offered to no one.
- An event replayed by egradx-platform-events (`EgradxEventDispatcher.isReplay()`) whose delivery already exists is queued again as a redelivery (section 4).
- At most `max-subscriptions-per-org` (20) subscriptions per organisation: more is 409 `CONFLICT`.
- `egradx.webhook.test.v1` is the module's own test type: "send a test message" queues it to one subscription whatever types it chose. It is never an event.

## 2. Signatures: scheme `egradx-v1` (Standard Webhooks)

| | |
|---|---|
| Headers | `webhook-id`, `webhook-timestamp` (Unix seconds at the attempt), `webhook-signature`, `content-type: application/json`, `user-agent: egradx-webhooks/1.0` |
| `webhook-id` | the event's id (a UUID); the same on every attempt and every redelivery, so receivers drop duplicates by it |
| Signed content | `<webhook-id>.<webhook-timestamp>.<body>`, the body as the exact bytes sent (UTF-8) |
| Signature | `v1,` + base64(HMAC-SHA256(key, signed content)); one per signing secret, space-separated, newest secret first |
| Secret | `whsec_` + base64 of 32 random bytes; the key is the base64-decoded part |
| Body | compact JSON `{"type", "timestamp", "data"}` in that order; `timestamp` is the event's time in ISO-8601 UTC with `Z` and only the fraction digits needed (0, 3, 6 or 9); non-ASCII and `/` are not escaped |
| Receiver | accepts a timestamp within 300 seconds of its clock either side (exactly 300 passes), and any one `v1` signature matching any secret it holds; compares in constant time |

Vectors: [test-vectors/webhooks-signature.json](../test-vectors/webhooks-signature.json) (the first is Standard Webhooks' own example).

Refusals of an inbound message are 401 `WEBHOOK_SIGNATURE_INVALID` with `details.reason`: `HEADERS_MISSING`, `TIMESTAMP_INVALID`, `TIMESTAMP_OUT_OF_TOLERANCE`, `SIGNATURE_MISMATCH`, or `SECRET_UNKNOWN` (no secret configured for it).

**Secrets at rest**: each secret is sealed with egradx-secrets (the organisation's data key) in `egradx_webhook_secret.sealed_secret`. **Rotation** gives every current secret `expires_at = now() + grace` (default 24 hours, 0 to 7 days) and adds a new current one; until then messages carry a signature for each, so a receiver can switch without a gap. Secrets past `expires_at` are deleted.

## 3. Delivery

**Claim** (each replica, every `poll-interval` when idle, up to its free workers; `:lease` = 2 × timeout + 30 s):

```sql
UPDATE egradx_webhook_delivery d SET locked_by = :owner, locked_until = now() + :lease
 WHERE d.id IN (SELECT q.id FROM egradx_webhook_delivery q JOIN egradx_webhook_subscription s ON s.id = q.subscription_id
                 WHERE q.status = 'PENDING' AND q.next_attempt_at <= now()
                   AND (q.locked_until IS NULL OR q.locked_until < now()) AND s.enabled
                 ORDER BY q.next_attempt_at LIMIT :n FOR UPDATE OF q SKIP LOCKED)
RETURNING d.id, d.organization_id, d.subscription_id, d.message_id, d.event_type, d.body, d.attempts
```

`:owner` is `<host>:<pid>:<random>`. Every recording statement ends `WHERE id = :id AND locked_by = :owner` and clears the lock; a claim lost to lease expiry records nothing.

**An attempt** is a `POST` of the stored body through the SSRF guard (section 5), redirects not followed. Success is a 2xx. Anything else (another status, a timeout, a refused or failed connection, a refused address) is a failure. Each attempt is appended to `attempt_log` as `{"at", "status", "error", "ms", "response"}` (`response`: the first 500 characters of the body; errors cut to 2,000).

**Retries**: after failed attempt *n* the next is `retry-delays[n-1]` later (past the list's end, its last), until `max-attempts` (8); then the delivery is `FAILED`. Defaults: 5 s, 5 min, 30 min, 2 h, 5 h, 10 h, 10 h, about 28 hours in all. Vectors: [test-vectors/webhooks-backoff.json](../test-vectors/webhooks-backoff.json). There is no jitter, so every SDK schedules alike.

**Auto-disable**: a delivery that ends `FAILED` adds one to the subscription's `consecutive_failures`; a `SUCCEEDED` one sets it to 0. At `disable-after` (15) the subscription is disabled with `disabled_reason = 'FAILING'`. Deliveries of a disabled subscription stay `PENDING` and are not claimed; new events are not queued for it. Enabling clears the count and resumes them.

**Retention**: finished deliveries older than `delivery-retention` (30 days) are deleted, hourly, 5,000 at a time.

## 4. Redelivery

- **One delivery**: a new row with the same `message_id`, `event_type` and `body`, `replay_of` = the first delivery, due now.
- **Failed since a time**: every `FAILED` first delivery of the subscription created since then (at most 1,000, oldest first) that has no pending redelivery.
- Both need the subscription enabled (else 409 `WEBHOOK_SUBSCRIPTION_DISABLED`).

## 5. SSRF guard

A target URL must be `https` (`http` only with `allow-http`), have a host, no user info, and at most 2,000 characters. Every address the host resolves to must be public; one refused address refuses the host. Refused classes: `LOOPBACK` (127/8, ::1), `PRIVATE` (10/8, 172.16/12, 192.168/16, fc00::/7, fec0::/10), `LINK_LOCAL` (169.254/16, fe80::/10), `UNSPECIFIED` (0.0.0.0, ::), `CARRIER_NAT` (100.64/10), `MULTICAST`, `RESERVED` (0/8, 192.0.0/24, 192.0.2/24, 192.88.99/24, 198.18/15, 198.51.100/24, 203.0.113/24, 240/4, 255.255.255.255, 2001:db8::/32, 100::/64, anything outside 2000::/3). An IPv4 address inside an IPv4-mapped, IPv4-compatible, NAT64 (64:ff9b::/96) or 6to4 (2002::/16) IPv6 address is judged as that IPv4 address.

The check runs when a subscription is saved and again **at every connection**: the HTTP client's resolver checks the addresses and connects only to those (DNS pinning), so a name that later resolves to a private address is refused. Redirects are not followed; no proxy is used.

`allow-private-targets` (false) turns the address check off, except for cloud metadata; `allowed-networks` lists CIDRs allowed although not public (a Compact install's LAN); `allowed-hosts` lists host names allowed whatever their addresses. The rules are the shared outbound guard of [net/README.md](../net/README.md), which also refuses cloud metadata addresses and names (`METADATA`) in every case. Vectors: [test-vectors/webhooks-ssrf.json](../test-vectors/webhooks-ssrf.json) and [test-vectors/net-ssrf.json](../test-vectors/net-ssrf.json).

## 6. Inbound webhooks

A route marked to verify (Java: `@EgradxSignedWebhook(secretRef = "erp/sap")` on a method taking `@RequestBody`) has its body verified by section 2's rules before the handler runs; a refusal is 401 `WEBHOOK_SIGNATURE_INVALID`. The default secrets are the egradx-secrets credential named `secretRef` (values `secret` and, while the sender rotates, `previousSecret`), in the deployment's own organisation (`00000000-0000-0000-0000-000000000000`) or the organisation in the path variable the route names. Bodies over 5 MB are refused. A marked route without a body parameter, an unknown scheme or no secret source fails start-up.

## 7. The admin API

`/egradx/webhooks/**` ([openapi/webhooks.yaml](../openapi/webhooks.yaml)), always for the signed-in caller's organisation; another organisation's ids answer 404. Reading needs `egradx.webhooks.read` (or manage); everything else needs `egradx.webhooks.manage`. Both are organisation permissions that every organisation's Admin role holds. Under egradx-licensing the routes belong to feature `egradx.webhooks`.

## 8. Configuration

`egradx.webhooks.*`: `enabled` (false), `max-attempts` (8), `disable-after` (15), `timeout` (PT15S), `allow-private-targets` (false), `allow-http` (false), `allowed-networks` ([]), `retry-delays` (PT5S, PT5M, PT30M, PT2H, PT5H, PT10H, PT10H), `concurrency` (8), `poll-interval` (PT2S), `delivery-retention` (P30D), `max-subscriptions-per-org` (20), `max-response-bytes` (65536), `instance-name`, `schema.migrate` (true). Outbound webhooks need egradx-secrets on (`egradx.secrets.enabled=true`).
