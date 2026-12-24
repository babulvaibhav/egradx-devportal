# Redis: what the egradx-redis packages share

`egradx-redis` (Java), `@babulvaibhav/egradx-redis` (Node) and `egradx-redis` (Python) make several instances of an
application act as one, through Redis. They use the same keys, channels and messages, so instances in different
languages behind one Redis count, evict and push together. This file is that agreement; each SDK tests against
[`messages.json`](messages.json).

Every key and channel starts with a **prefix**, `egradx:` by default (`egradx.redis.key-prefix`, `keyPrefix`,
`key_prefix`). Instances that must act together use the same prefix; applications sharing one Redis use different ones.

## Sign-in attempt limits

The same sliding window as the in-memory limiter, counted in Redis:

| Key | Type | Holds |
|---|---|---|
| `<prefix>auth:attempts:key:<key>\|<address>` | sorted set | one member per failure of `<key>` (`login:<identifier>` or `password:<user id>`) from `<address>` (`-` when there is none) |
| `<prefix>auth:attempts:address:<address>` | sorted set | one member per failure from `<address>`, whatever the key |
| `<prefix>ratelimit:<rule>:<key>` | hash | egradx-ratelimit's bucket or window state for one rule and key, updated by one Lua script per request (contracts/ratelimit/README.md) |

- A member is `<epoch ms>-<random>`, its score the epoch milliseconds of the failure.
- **Before reading**, members older than the window are removed (`ZREMRANGEBYSCORE key -inf <now - window>`).
- **A failure** adds a member, keeps only the newest `limit` (`ZREMRANGEBYRANK key 0 -(limit + 1)`), and sets the
  key to expire after the window (`PEXPIRE`).
- **The wait**, once a set holds `limit` members: the oldest member's score plus the window, minus now. With both sets
  at their limit, the longer wait.
- **A success** deletes the first key; the address's count stays.

The limits and window are the auth settings (`egradx.auth.rate-limit.*`), the same on every instance.

## Channels

Published with `PUBLISH`, as UTF-8 JSON. Every instance subscribes, its own messages included: an instance pushes its own notifications to its streams when its subscription hands them back. Until its subscription is in place (starting up, or Redis down at start), it pushes its own notifications to its streams directly, and only once even if the publish then fails.

| Channel | When | Every instance then |
|---|---|---|
| `<prefix>auth:role-authorities-changed` | a change to a role's authorities has committed | evicts that role from its role-authorities cache |
| `<prefix>auth:caller-changed` | egradx-auth changed what a person may do (organization role or app role, membership removed, account deactivated or reactivated, password set by an administrator or the person, every session cut off), or one session ended (signed out, ended from the person's sessions, left by an organization switch, refresh token reused), and the change has committed | a service in client mode evicts what it keeps about that person (`userId`) or that session (`sessionId`); every instance hears its own messages too, which is harmless |
| `<prefix>notification:published` | an in-app notification has been stored and its transaction committed | pushes it to the live streams open on that instance that should see it |
| `<prefix>probe:nudge` | probe work or a cancel was put in a probe's outbox and committed (docs/probe/phase-4-design.md) | the instance named by `instanceId` sends that probe what its outbox holds; the others ignore it |
| `<prefix>probe:live` | a live event about a probe held by this instance: heartbeat, connect, run, work, log line (docs/probe/phase-6-design.md) | every other instance pushes it to its own matching live streams (`GET /egradx/probe/live`); the publisher skips its own message by `instanceId` |
| `<prefix>cache:evict` | the application evicted an entry of one of its named caches, or cleared it, and the change behind it has committed (outside a transaction: at once) | every other instance evicts the same entry (or clears the cache) from its own cache of that name, if it has one; the publisher, which evicted its own at once, skips its message by `instanceId` |
| `<prefix>license:changed` | a licence was installed, a portal command applied, or the deployment reset, and the change has committed (contracts/licensing/README.md) | every other instance re-reads the licensing tables and re-verifies what it reads at once, instead of at its next 60 s re-read; the publisher skips its message by `instanceId` |
| `<prefix>realtime:events` | an egradx-realtime event was published with `fanout=redis` (after commit inside a transaction); message in contracts/realtime/README.md, section 5 | every other instance pushes it to its own matching streams; the publisher skips its message by `instanceId` |

The messages are in [`messages.json`](messages.json):

- **`role-authorities-changed`**: `{"roleId": "<uuid>"}`.
- **`caller-changed`**: `{"userId"?: "<uuid>", "sessionId"?: "<uuid>", "organizationId"?: "<uuid>"}`. At least one of
  `userId` and `sessionId`; a field that does not apply is left out. `userId`: something about the person changed;
  `sessionId`: that session ended; `organizationId`: the organization concerned, when there is one (for information:
  receivers evict by `userId` and `sessionId` only). A service in client mode also evicts on `role-authorities-changed`:
  every answer that came from that role. To hear either, the service uses the identity service's Redis and prefix.
- **`notification-published`**: `{"item": <inbox item>, "recipientUserId": "<uuid>" | null}`. The item is the
  inbox item exactly as the notification API returns it (`contracts/openapi/notification.yaml`, `EgradxInboxItem`).
  `recipientUserId` is set for a notification to one user only.
- **`probe-nudge`**: `{"instanceId": "<id>", "probeId": "<uuid>"}`. `instanceId` is the instance holding the probe's
  stream, as written in `egradx_probe_connection`.
- **`cache-evict`**: `{"instanceId": "<id>", "cache": "<name>", "key": "<key>" | null}`. `cache` is the cache's name, the
  same on every instance (`dashboard`); `key` the entry's key as text, or null to clear the whole cache. `instanceId`
  identifies the publishing process (a random id per instance); a receiver that has no cache of that name ignores the
  message.
- **`license-changed`**: `{"instanceId": "<id>", "deploymentId": "<dep_...>", "reason": "license_installed" | "command_applied" | "deployment_reset"}`. Only a nudge: it carries no licence, state or command, and a receiver never trusts it for one; it re-reads `egradx_license*` and verifies every signature itself.
- **`probe-live`**: `{"instanceId", "organizationId", "clusterId", "probeId", "event", "data"}`. `event` is the SSE event name (`probe`, `run`, `work`, `log`, `log-dropped`) and `data` its JSON, exactly as the live stream sends it.

A receiver ignores a field it does not know, and drops a message it cannot read, logging it.

## When Redis is unavailable

Nothing fails because Redis does. Each SDK logs the failure (at most once a minute per operation) and counts it
(`egradx.redis.failures`, tagged `operation`), and:

| | carries on as |
|---|---|
| attempt limits | not counted: sign-in is allowed, and failures are not recorded |
| rate limits | enforced in process per replica (each replica allows its share of the limit); failures counted on `egradx.redis.failures{operation=ratelimit}` |
| role-authorities changes | each other instance's cache expires the entry within its TTL (60 s by default) |
| in-app notifications | pushed to this instance's live streams only; the others see them on their next load |
| probe nudges | the instance holding the probe's stream finds the work at its next poll (every 5 s by default) |
| probe live events | pushed to this instance's live streams only; a screen on another instance sees the change on its next load or reconnect |
| cache evictions | evicted on this instance only (the caller is never failed); each other instance's entry expires within its cache's TTL |
| licence changes | applied on this instance at once; each other instance sees them at its next re-read of the licensing tables (every 60 s) |
| realtime events | pushed to this instance's streams only (the publisher is never failed); use `fanout=database` where every replica must see every event |

Subscriptions reconnect on their own, and messages published while an instance was not subscribed are not replayed
to it: its caches catch up by their TTL.

Every SDK gives up on a Redis command after **2 seconds** and on a connection after **5 seconds**, and, while it has no
connection, fails a command at once rather than queueing it, so a request never waits on Redis for longer than that.
