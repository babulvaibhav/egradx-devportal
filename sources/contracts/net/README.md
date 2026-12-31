# Outbound network guard (SSRF)

One rule set for every outbound call to a target that an organisation chose: webhook endpoints, connector base
URLs, and an organisation's OpenID Connect issuer with its discovery document, JWKS and token endpoint. It follows
the OWASP SSRF Prevention Cheat Sheet. Java: `egradx-net` (`com.egradx.net.EgradxSsrfGuard`, `EgradxGuardedHttp`).
Node: `@babulvaibhav/egradx-core/net`. Python: `egradx.core.net` (the pinned client needs the `net` extra,
`egradx-core[net]`). Vectors: [test-vectors/net-ssrf.json](../test-vectors/net-ssrf.json).

Author: Vaibhav Kr.

## 1. The URL's form

A target URL must be `https` (`http` only when the caller allows it), have a host, no user info, and at most 2,000
characters. A cloud metadata host name is refused here, before any lookup (reason `METADATA`). Reason words: `FORM`,
`SCHEME`, `HOST`, `USER_INFO`, `METADATA`.

## 2. Addresses

The host is resolved and **every** address must be allowed; one refused address refuses the host (a round-robin
answer cannot slip a private address in). An address's class, when it is not public unicast:

| Class | Ranges |
|---|---|
| `LOOPBACK` | 127/8, ::1 |
| `PRIVATE` | 10/8, 172.16/12, 192.168/16, fc00::/7 (unique local), fec0::/10 |
| `LINK_LOCAL` | 169.254/16, fe80::/10 |
| `UNSPECIFIED` | 0.0.0.0, :: |
| `CARRIER_NAT` | 100.64/10 |
| `MULTICAST` | 224/4, ff00::/8 |
| `RESERVED` | 0/8, 192.0.0/24, 192.0.2/24, 192.88.99/24, 198.18/15, 198.51.100/24, 203.0.113/24, 240/4, 255.255.255.255, 2001:db8::/32, 100::/64, anything outside 2000::/3 |

An IPv4 address inside an IPv4-mapped, IPv4-compatible, NAT64 (64:ff9b::/96) or 6to4 (2002::/16) IPv6 address is
judged as that IPv4 address.

**Cloud metadata** is refused always, with reason `METADATA`, even when private targets, a listed network or a
listed host would allow it: the addresses 169.254.169.254, 169.254.170.2, 169.254.170.23, 100.100.100.200,
fd00:ec2::254 and fd00:ec2::23 (also inside the IPv6 forms above), and the host names `metadata.google.internal`,
`metadata.goog`, `metadata`, `instance-data`, `instance-data.ec2.internal` and `metadata.tencentyun.com` (case and a
trailing dot ignored). These endpoints hand out the machine's cloud credentials.

## 3. Allow-lists (per deployment, never per organisation)

- `allow-private-targets` (false): every address is allowed except cloud metadata (development).
- `allowed-networks`: CIDRs allowed although not public, e.g. a Compact install's LAN `10.20.0.0/16`. Literals only;
  a name is a configuration error.
- `allowed-hosts`: host names whose addresses are allowed whatever they are (cloud metadata excepted), e.g. an
  on-premises identity provider. An entry is an exact name (`idp.corp.example`) or `*.corp.example`, which matches
  every name under `corp.example` but not `corp.example` itself. Matching ignores case and a trailing dot.

Only the operator sets these. An organisation's own list would let a tenant reach the operator's network.

## 4. Pinning and redirects

The check runs **at every connection**: the HTTP client's resolver checks the addresses and connects only to those
(DNS pinning), so a name that later resolves to a private address (DNS rebinding) is refused. No proxy is used and no
cookies are kept.

Redirects are not followed by default; the 3xx answer is returned. A caller that follows them (`maxRedirects` 1 to
20) checks every hop's URL by sections 1 to 3, and its addresses when the connection opens; one hop past the limit is
refused with `REDIRECTS`. 301, 302 and 303 turn any method but GET and HEAD into a GET without a body; 307 and 308
keep the method and body. `Authorization`, `Cookie` and `Proxy-Authorization` are dropped once a hop leaves the first
origin (scheme, host, port).

Webhooks and connectors do not follow redirects. SSO discovery, JWKS and token calls follow none either: OpenID
Connect endpoints are absolute URLs from the discovery document, each checked.
