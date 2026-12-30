# egradx-mqtt contract

MQTT for applications (IO-DOC-008 P3: EMQX integration). EMQX 5.8+ is the broker; devices connect to it over TLS (8883) and EMQX asks the application, through two HTTP hooks, whether a device may sign in and whether it may publish or subscribe on a topic. The application's own client bridges device messages to Kafka (`telemetry.raw`, ADR-008) through shared subscriptions and sends commands that devices acknowledge. Java is the reference (`sdks/java/egradx-mqtt`); Node and Python follow this file and the vectors.

Tables: [db/postgresql/mqtt/V1__mqtt.sql](../db/postgresql/mqtt/V1__mqtt.sql). Vectors: [test-vectors/mqtt-topics.json](../test-vectors/mqtt-topics.json), [test-vectors/mqtt-hooks.json](../test-vectors/mqtt-hooks.json), [test-vectors/mqtt-bridge.json](../test-vectors/mqtt-bridge.json). API: [openapi/mqtt.yaml](../openapi/mqtt.yaml).

## 1. Protocol

MQTT 3.1.1 for the application's client (every broker and test broker speaks it; EMQX translates between 3.1.1 and 5 clients). Devices may use 3.1.1 or 5. QoS 1 for telemetry, commands and acknowledgements.

## 2. Topics

```
<prefix>/<orgId>/d/<deviceId>/telemetry[/<path>...]   device → cloud: readings
<prefix>/<orgId>/d/<deviceId>/state[/<path>...]       device → cloud: status
<prefix>/<orgId>/d/<deviceId>/event[/<path>...]       device → cloud: events, alarms
<prefix>/<orgId>/d/<deviceId>/cmd/<commandId>         cloud → device: a command
<prefix>/<orgId>/d/<deviceId>/ack/<commandId>         device → cloud: its acknowledgement
```

`prefix` is `topic-prefix` (default `t`, the specs' grammar `t/{org}/d/{device}/…`). The organisation id is a UUID in lower case. The device id and every other segment are 1 to 64 of `A-Z a-z 0-9 . _ ~ -`; at most 8 segments after the channel. A topic of any other shape is not a device topic.

## 3. Device credentials

A device of an organisation signs in with username `<orgId>:<deviceId>` and a secret as password; its client id is the username, or the username followed by `-` and at least one more character (so a gateway can hold several sessions and no device can take over another's session). A secret is 32 random bytes in base64url without padding, shown once; `egradx_mqtt_device` keeps the SHA-256 (lower-case hex) of its UTF-8. Issuing again rotates it: the previous secret keeps working for `credentials.rotation-grace` (24 hours) unless the grace is ended. Revoking deletes the row; the device is refused at its next sign-in (a connected device stays connected until it reconnects; EMQX's API can kick it).

## 4. EMQX hooks

`POST <auth-hook-path>/auth` and `POST <auth-hook-path>/acl` (default path `/egradx/mqtt/hooks`), JSON, served only when `hook-token` is set. Each call carries `X-Egradx-Hook-Token: <hook-token>`; without it, or wrong, the answer is 401 `MQTT_HOOK_UNAUTHORIZED` (EMQX treats a non-200 as `ignore`, which with no other authenticator is a refusal). Otherwise 200 with EMQX's body.

**Authentication** body `{"clientid", "username", "password"}` → `{"result": "allow" | "deny" | "ignore", "is_superuser": bool}`:

1. The application's own `username` with its `password`: allow, superuser. The same username with another password: deny.
2. A username that is not `<orgId>:<deviceId>`: `ignore` (another EMQX authenticator may know it).
3. A client id that is not the username or `<username>-<more>` (at most 128 characters): deny.
4. The device's current secret, or its previous one within the grace: allow. Otherwise (no device, wrong secret): deny.

**Authorisation** body `{"username", "action", "topic"}` → `{"result": "allow" | "deny"}`: the application's own username is allowed everything; a device may **publish** on its own `telemetry`, `state`, `event` topics (any valid path) and on `ack/<commandId>`, and may **subscribe** to its own `cmd/#`, `cmd/+` or `cmd/<commandId>` (with mapped command topics, section 7a: publish on its answer topic, subscribe to its command topic with the id a segment, `+`, or `#` when the id is last); everything else, including wildcards in a publish, shared subscriptions and other usernames, is denied.

EMQX configuration (authentication `http`, authorization `http`, both `POST` with header `X-Egradx-Hook-Token`):

```hocon
authentication = [{ mechanism = password_based, backend = http, method = post,
  url = "http://facilitq-api:8080/egradx/mqtt/hooks/auth",
  headers { "content-type" = "application/json", "X-Egradx-Hook-Token" = "${EGRADX_MQTT_HOOK_TOKEN}" },
  body { clientid = "${clientid}", username = "${username}", password = "${password}" } }]
authorization { no_match = deny, sources = [{ type = http, method = post,
  url = "http://facilitq-api:8080/egradx/mqtt/hooks/acl",
  headers { "content-type" = "application/json", "X-Egradx-Hook-Token" = "${EGRADX_MQTT_HOOK_TOKEN}" },
  body { username = "${username}", action = "${action}", topic = "${topic}" } }] }
```

The hooks are machine routes: an application in egradx-web-security client mode lists `<auth-hook-path>/**` in its public paths (egradx-auth's default chain already lets method security decide). They belong to the licence feature `egradx.mqtt`.

## 5. The client

One connection per replica: `broker-url` (`ssl://host:8883` or `tcp://host:1883`), client id `<spring.application.name>-<8 random hex>` unless set, `username`/`password`, clean session, keep-alive 30 s. TLS trusts `tls.trust-store` (or the JVM's CAs) and presents `tls.key-store` for mutual TLS; host names are checked. It connects in the background at start and after any loss, waiting `reconnect.initial-delay` (1 s) doubling to `reconnect.max-delay` (60 s) with up to 20 % jitter; every subscription is made again on each connection, and a connection whose subscriptions fail is dropped and tried again. Publishing while disconnected fails at once with 503 `MQTT_NOT_CONNECTED`. A received QoS 1/2 message is acknowledged to the broker after its handlers finish (manual acknowledgement), so a crash before then makes the broker send it again. Health: `mqtt` is UP while connected or when no broker is configured, DOWN while reconnecting (with the last error).

## 6. The bridge

With `bridge.enabled`, each replica subscribes with QoS `bridge.qos` (1) to `$share/<bridge.shared-group>/<prefix>/+/d/+/<channel>/#` for each of `bridge.channels` (telemetry, state, event); an empty group makes plain subscriptions. A message on a valid device topic of those channels is forwarded; anything else is dropped. With `bridge.kafka-topic` (default `telemetry.raw`) it becomes a Kafka record (connection: `egradx.events.kafka.*`; idempotent producer, `acks=all`) with header `content-type: application/json`, key `<orgId>:<deviceId>` (one device's messages in order on one partition), and value, written field by field:

```
{"orgId":"<uuid>","deviceId":"<id>","channel":"<channel>","path":"<path or empty>","topic":"<topic>","qos":<n>,"receivedAt":"<yyyy-MM-ddTHH:mm:ss.SSSZ>","payload":<the payload>}
```

`payload` is the payload's text with JSON white space trimmed at both ends when it is exactly one JSON value (RFC 8259) in valid UTF-8; otherwise the field is `"payloadBase64":"<standard base64>"`. No other escaping is needed because every field is from the safe alphabet. The message is acknowledged to the broker once Kafka has it; a failed send is tried again for ever, the wait doubling from 1 to 30 seconds. With an empty `bridge.kafka-topic`, `EgradxDeviceMessageHandler` beans receive the messages instead; a handler that throws is tried five times, then the message is dropped with an error logged.

## 7. Commands

`send(org, device, name, args, timeout)`: the device must have credentials (else 404 `MQTT_DEVICE_UNKNOWN`); `name` is 1 to 64 of `A-Z a-z 0-9 . _ -`; `args` a JSON object. The command is stored `PENDING` in `egradx_mqtt_command`, published QoS 1 on `.../cmd/<id>` with payload

```
{"id":"<uuid>","name":"<name>","expiresAt":"<yyyy-MM-ddTHH:mm:ss.SSSZ>","args":<args JSON>}
```

and becomes `SENT` when the broker has it (`UNDELIVERED` when it cannot be published). The device answers on `.../ack/<id>` with `{"status": "done" | "failed" | "rejected", "result": <any JSON>, "message": "<text>"}`; whichever replica receives it (shared subscription `$share/<commands.shared-group>/<prefix>/+/d/+/ack/#`) sets `DONE`, `FAILED` or `REJECTED` when the command is that device's, still open and not expired; other acknowledgements are ignored. Open commands past `expiresAt` become `EXPIRED`. The sender's future completes from the table within a second. Settled commands older than `commands.history` (30 days) are deleted.

### 7a. Mapped command topics and fields

For devices already in the field (added 2026-12-30; vectors in `contracts/test-vectors/mqtt-command-format.json`), the topics and fields above are defaults that settings replace:

- `commands.topic` (`cmd/{id}`) and `commands.ack-topic` (`ack/{id}`): templates for the part after `<prefix>/<orgId>/d/<deviceId>/`, 1 to 9 segments, each a topic segment or `{id}` (the command id, lower-case UUID) at most once and never first; the first segment is not `telemetry`, `state` or `event`, and the two templates cannot match the same topic (same length, each segment equal or one of them `{id}`). The answers' subscription is the answer template with `{id}` as `#` when last, else `+`.
- The payload is written field by field: each `commands.payload.constants.<field>` in order (its value as given, trimmed, when it reads as one JSON value, else a JSON string with `"` and `\` escaped and control characters as `\u00xx`), then `"<id-field>":"<uuid>"`, `"<name-field>":"<name>"`, `"<expires-at-field>":"<time>"`, `"<args-field>":<args>`. Field names are 1 to 64 of `A-Z a-z 0-9 _ . -`, all different.
- An answer is a JSON object on a topic matching the answer template. Its command id is the `{id}` segment, else the string in `commands.ack.id-field` (required when the template has no `{id}`), a UUID in any case; its status the string in `commands.ack.status-field` (`status`) looked up exactly in `done`→`DONE`, `failed`→`FAILED`, `rejected`→`REJECTED` plus `commands.ack.statuses.<value>` (`DONE`, `FAILED` or `REJECTED`); `result` is the JSON in `commands.ack.result-field` (`result`; null when absent or null), `message` the string in `commands.ack.message-field` (`message`; at most 500 characters). Anything else is ignored.
- Settings that break these rules are refused with 400 `INVALID_REQUEST`, `details.parameter` naming the setting (`commands.topic`, `commands.ack-topic`, `commands.payload`, `commands.payload.<x>-field`, `commands.payload.constants`, `commands.ack.<x>-field`, `commands.ack.statuses`).

## 8. Settings

`egradx.mqtt.`: `enabled` (false), `broker-url`, `client-id`, `username`, `password`, `topic-prefix` (t), `auth-hook-path` (/egradx/mqtt/hooks), `hook-token`, `clean-session` (true), `keep-alive` (30s), `connect-timeout` (10s), `max-inflight` (100), `reconnect.initial-delay` (1s), `reconnect.max-delay` (60s), `tls.trust-store`, `tls.trust-store-password`, `tls.trust-store-type` (PKCS12), `tls.key-store`, `tls.key-store-password`, `tls.key-store-type`, `tls.verify-hostname` (true), `credentials.rotation-grace` (24h), `bridge.enabled` (false), `bridge.kafka-topic` (telemetry.raw), `bridge.shared-group` (egradx-bridge), `bridge.channels` (telemetry, state, event), `bridge.qos` (1), `commands.enabled` (true), `commands.default-timeout` (30s), `commands.shared-group` (egradx-commands), `commands.history` (30d), `commands.topic` (cmd/{id}), `commands.ack-topic` (ack/{id}), `commands.payload.id-field` (id), `commands.payload.name-field` (name), `commands.payload.expires-at-field` (expiresAt), `commands.payload.args-field` (args), `commands.payload.constants.*` (none), `commands.ack.id-field` (none), `commands.ack.status-field` (status), `commands.ack.result-field` (result), `commands.ack.message-field` (message), `commands.ack.statuses.*` (none).

## 9. Errors

`MQTT_HOOK_UNAUTHORIZED` (401, hooks), `MQTT_NOT_CONNECTED` (503, to calling code), `MQTT_DEVICE_UNKNOWN` (404, `details.deviceId`, to calling code). Malformed input (topic, QoS, command name, arguments) is the generic 400 `INVALID_REQUEST` (`details.parameter`).
