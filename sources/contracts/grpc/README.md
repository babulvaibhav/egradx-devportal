# gRPC conventions

How every EGRADX SDK serves gRPC, so a client sees the same behaviour from a Java, Node or Python server. The REST
equivalents are in [../schemas/headers.md](../schemas/headers.md) and [../schemas/error.json](../schemas/error.json).
The probe's own contract is in [../probe/README.md](../probe/README.md).

## The server

- gRPC runs on its own port beside the REST server, default **9090**, on all addresses unless an address (host) is set.

  | Setting | Java (Spring) | Node and Python (environment) |
  |---|---|---|
  | Port | `spring.grpc.server.port` | `EGRADX_GRPC_PORT` |
  | Address | `spring.grpc.server.address` | `EGRADX_GRPC_HOST` |
  | TLS | `spring.grpc.server.ssl.bundle` (a Spring SSL bundle) | `EGRADX_GRPC_TLS_CERTIFICATE` and `EGRADX_GRPC_TLS_PRIVATEKEY` (PEM files) |

- **TLS ends at the proxy in front** (nginx, a load balancer), as for REST, so the server normally speaks plain
  HTTP/2 behind it. TLS at the application is optional, used when a certificate and key are configured. The server
  logs once at start where it listens and whether it speaks TLS.
- **Reflection** (listing the services) is off unless turned on.
- **Messages** up to 4 MiB in; larger ones are refused with `RESOURCE_EXHAUSTED`. (Java: `spring.grpc.server.inbound.message.max-size`.)
- **Keep-alive:**
  - the server pings an idle connection every 2 minutes and drops it after 20 seconds without an answer;
  - clients may ping every 20 seconds or more, also with no call open, so long-lived streams survive proxies.
  - Java: `spring.grpc.server.keepalive.time`, `.keepalive.timeout`, `.keepalive.permit.time` and
    `.keepalive.permit.without-calls` (Spring Boot 4's names).
- **Deadlines** are the client's: EGRADX's own clients (the probe) set one on every one-off call; streams have none
  and live as long as the client keeps them. A call whose deadline passes ends with `DEADLINE_EXCEEDED`.

## Metadata in

| Key | Meaning |
|---|---|
| `authorization: Bearer <token>` | The caller, exactly as on REST: a person's access token, a service account's token or an API key (`egx_…`). A call without it is anonymous; the service decides whether that is allowed. |
| `x-request-id` | The caller's id for this call, used when it is 1–64 letters, digits, dots, dashes or underscores; generated otherwise. `x-trace-id` is read when it is absent. |
| `traceparent`, `tracestate` | W3C trace context. |
| `accept-language` | The caller's locale. |
| `user-agent` | Recorded with audit events. |

A token that is sent but refused (bad, expired, or its session ended) fails the call at once with `UNAUTHENTICATED`
and `SESSION_EXPIRED`, as REST answers 401 for it.

### Without egradx-auth

A platform service that runs as its own process may serve gRPC without egradx-auth in the process (Java since
2026-12-24): egradx-grpc-service then installs no caller check of its own, and the service decides who calls. The
probe hub does so with its own probe tokens (contracts/probe/README.md, "Access tokens"), refused as above. Person
and service-account tokens are checked over REST through egradx-web-security's client mode, not over gRPC.

## Metadata out

| Key | Where | Meaning |
|---|---|---|
| `x-request-id` | headers | The call's id: the same as on every log line of the call and in `egradx-error-bin` |
| `egradx-error-code` | trailers, on failure | The error code (`contracts/schemas/error-codes.json`) |
| `egradx-error-bin` | trailers, on failure | The REST error envelope (`error.json`) as UTF-8 JSON, details included |

The status description is the error's human message.

## Status codes

An error is answered with the status matching the HTTP status the same failure gets on REST:

| HTTP | gRPC | Generic code |
|---|---|---|
| 400 | `INVALID_ARGUMENT` | `INVALID_REQUEST` |
| 401 | `UNAUTHENTICATED` | `NOT_AUTHENTICATED` |
| 403 | `PERMISSION_DENIED` | `ACCESS_DENIED` |
| 404 | `NOT_FOUND` | `NOT_FOUND` |
| 409 | `ALREADY_EXISTS` | `CONFLICT` |
| 412 | `FAILED_PRECONDITION` | — |
| 413 | `RESOURCE_EXHAUSTED` | — |
| 429 | `RESOURCE_EXHAUSTED` | — |
| 501 | `UNIMPLEMENTED` | — |
| 503 | `UNAVAILABLE` | — |
| 504 | `DEADLINE_EXCEEDED` | — |
| other 4xx | `FAILED_PRECONDITION` | — |
| 500 and anything unexpected | `INTERNAL` | `INTERNAL_ERROR`, message "Something went wrong" |

A module may send its own code with these statuses, as on REST (for example `UNAUTHENTICATED` with
`SESSION_EXPIRED`). An unexpected failure is logged with its cause, which the caller never sees.

## Behind nginx

The usual deployment: nginx takes TLS from the outside and passes gRPC on in plain text.

```nginx
server {
    listen 443 ssl;
    http2 on;
    # ssl_certificate ... ; ssl_certificate_key ... ;

    location /egradx.probe.v1.ProbeGateway/ {   # or / for every service
        grpc_pass grpc://app-host:9090;
        grpc_read_timeout 1h;                  # nginx's default (60 s) would end a quiet probe stream
        grpc_send_timeout 1h;
        grpc_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        grpc_set_header X-Request-ID $request_id;
        client_max_body_size 4m;               # as the server's own message limit
    }
}
```

- **Long-lived streams.** nginx answers HTTP/2 pings itself; they do not reach the application or count as traffic
  on the stream. What keeps a probe's stream open is the probe's heartbeat and the hub's acknowledgement of it, which
  travel well inside `grpc_read_timeout` and `grpc_send_timeout`.
- **The caller's address** reaches the application as `x-forwarded-for`.
- **What nginx sees.** nginx reads everything it passes on. Probe messages stay private all the same: each is
  encrypted for its receiver and signed by its sender ([../probe/README.md](../probe/README.md)).
