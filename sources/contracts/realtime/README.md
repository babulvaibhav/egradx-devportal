# egradx-realtime contract

Live events to browsers over server-sent events (ADR-011: SSE everywhere, WebSocket only for terminals and WebRTC signalling). Services publish small JSON events to topics; a browser tab holds one stream naming the topics it wants; every instance of the service can serve every stream because events fan out to all of them. Java is the reference (`sdks/java/egradx-realtime`); Node and Python follow this file and the vectors.

Vectors: [test-vectors/realtime-topics.json](../test-vectors/realtime-topics.json) (grammar, patterns, authorisation), [test-vectors/realtime-frames.json](../test-vectors/realtime-frames.json) (frames byte for byte), [test-vectors/realtime-resume.json](../test-vectors/realtime-resume.json) (Last-Event-ID). API: [openapi/realtime.yaml](../openapi/realtime.yaml). Table: [db/postgresql/realtime/V1__realtime.sql](../db/postgresql/realtime/V1__realtime.sql).

## 1. Topics

A topic is 1 to 12 segments joined by `/`, at most 255 characters. A segment is 1 to 64 of `A-Z a-z 0-9 . _ ~ -` (URL-safe, so a topic goes in a query string unescaped). Topics are compared exactly; write UUIDs in lower case. Conventions: `org/<orgId>/<what>` for an organisation's events, `org/<orgId>/<kind>/<id>` for one record's, `user/<userId>/<what>` for one person's.

There are no wildcards in subscriptions: a stream names exact topics.

## 2. Who may subscribe

An application declares patterns. A pattern is a topic whose segments may be `{name}` (`[a-z][A-Za-z0-9]{0,31}`, each name once), matching any one segment. Each pattern carries an optional authority and an optional check of the application's own.

For a caller (user id, organisation id or none, authorities) and a topic:

1. Find the patterns that match. None: **refused** (nothing is open by default). Several: the one with the most literal segments decides. Two patterns that could match one topic with the same number of literal segments are a start-up error.
2. The pattern's authority, when set, must be among the caller's authorities.
3. `{org}`, when present, must equal the caller's organisation id; a caller without one is refused.
4. `{user}`, when present, must equal the caller's user id.
5. The application's check, when set, must allow it. A check that fails (throws) refuses.

The decision is made for every topic when the stream opens; one refusal refuses the stream. It is made again for a topic when an event on it is about to be written and `recheck-every` (1 minute) has passed since the last decision; a refusal then sends `revoked` for that topic and nothing more from it, and a stream left with no topics ends. A stream lives at most `stream-timeout` (5 minutes): the reconnect authenticates afresh, so an ended session or a removed role stops the stream within that time.

## 3. The stream

`GET /egradx/realtime/stream?topic=<t1>&topic=<t2>[&lastEventId=<id>]`, authenticated as any other call (session cookie or bearer header; never a token in the URL). At most `max-topics-per-connection` (32) topics. Answers `200 text/event-stream` with `Cache-Control: no-cache, no-transform` and `X-Accel-Buffering: no`.

Refusals, before the stream starts, as JSON in the error envelope even though the client accepts `text/event-stream`:

| Status | Code | When |
|---|---|---|
| 400 | `INVALID_REQUEST` (`details.parameter`: `topic` or `lastEventId`) | no topic, a malformed topic, too many, or an id over 128 characters |
| 401 | `NOT_AUTHENTICATED` | not signed in |
| 403 | `REALTIME_TOPIC_DENIED` (`details.topic`) | a topic the caller may not receive, or that no pattern declares |
| 503 | `REALTIME_TOO_MANY_CONNECTIONS` | the instance holds `max-connections` (10,000) streams |

Frames, UTF-8 with `\n` line ends (vectors pin each byte):

| Frame | Text |
|---|---|
| ready (first) | `event: ready` `data: {"connectionId":"<uuid>","topics":["<t1>",...]}` |
| an event | `id: <id>` `data: {"topic":"<topic>","type":"<type>","data":<json>}`; `"type"` left out when the event has none; no `event:` line, so `EventSource.onmessage` receives every topic |
| reset | `event: reset` `data: {"lastEventId":"<id>"}` |
| revoked | `event: revoked` `data: {"topic":"<topic>"}` |
| heartbeat | `: ping` (a comment) every `heartbeat` (25 s) |

Each frame ends with an empty line. JSON strings are written with standard escaping, and the keys in the order shown.

A person may hold `max-connections-per-user` (10) streams on one instance; opening another closes the oldest. A stream more than `queue-per-connection` (1,000) frames behind is closed; the browser reconnects and resumes.

**Changing topics:** open a new stream with the new list and `lastEventId` set to the last id received, then close the old one. Nothing is missed and the server keeps no subscription state.

## 4. Resuming

Each instance keeps the events it has seen, at most `replay.max-events` (10,000) and none older than `replay.max-age` (5 minutes). A request with `Last-Event-ID` (the header a browser sends when it reconnects by itself) or `lastEventId` (for a new `EventSource`, which cannot set headers; the header wins) gets, after `ready`:

- the held events after that id, in the order the instance saw them, on the stream's topics only, then live events; or
- with `fanout=database`, when the instance does not hold the id, the table's events after it (section 5); or
- otherwise `reset`: the client reloads what it shows, then carries on with live events.

An event is never written twice to one stream.

## 5. Fan-out

| `fanout` | How | Ids | When Redis is down |
|---|---|---|---|
| `local` | in process | random UUID | — |
| `redis` | publish on `<prefix>realtime:events` | random UUID, made by the publisher | events reach the publishing instance's streams only; failures are logged once a minute (egradx-redis) |
| `database` | a row in `egradx_realtime_event`, read by every instance | the row's id, as decimal text | not used |
| `auto` (default) | `redis` when egradx-redis has a connection, else `local` | | |

**Redis message**, JSON: `{"instanceId","id","topic","type","data","at"}`; `data` is the event's JSON **as a string**, so every instance writes it byte for byte; `type` may be null; `at` is ISO-8601 UTC. The publisher hands the event to its own streams at once and ignores its own message.

**Database:** publishing inserts `(topic, type, data, created_at)` on a connection of its own, committed at once. Each instance remembers the last id it handed over (at start: the table's highest), and every `database.poll-interval` (250 ms) reads `WHERE id > :last ORDER BY id LIMIT 1000`. Ids are taken at insert but rows commit in any order, so when the next row's id is not `last + 1` the instance stops there and tries again, until the gap is `database.gap-wait` (2 s) old; then it passes over it. Once a minute any instance deletes rows older than `replay.max-age`. Resuming from the table: when the id is lower than the oldest row less one, events were deleted: `reset`.

**Transactions:** an event published inside a transaction goes out after it commits, and not at all if it rolls back.

## 6. Publishing

`publish(topic, type, data)`: `type` is optional, 1 to 128 of `A-Z a-z 0-9 . _ : -`; `data` is written by the application's JSON mapper on one line. Its JSON may be at most `max-event-size` (32 KB) in UTF-8; larger is refused to the publisher with `REALTIME_EVENT_TOO_LARGE` (413). Send an id and let the client fetch the rest. Events are best effort: kept only for the replay window, never sent again.

## 7. Licensing

`/egradx/realtime/**` belongs to the licence feature `egradx.realtime` ("Live updates"), declared by the module, so egradx-licensing gates it as a feature route rather than refusing it as unmapped.

## 8. Behind nginx

```nginx
location /egradx/realtime/ {
    proxy_pass http://app;
    proxy_http_version 1.1;
    proxy_set_header Connection "";
    proxy_buffering off;          # the app also sends X-Accel-Buffering: no
    proxy_read_timeout 1h;        # longer than stream-timeout; heartbeats keep it busy anyway
}
```
