# Licensing contract

What every `egradx-licensing` (Java, Node, Python) and the licensing portal (`apps/egradx-license-portal`, Java only)
agree on. The design and the owner's decisions O-1 to O-9 are in
[docs/licensing/licensing-design-proposal.md](../../docs/licensing/licensing-design-proposal.md); this folder turns them
into exact rules. Phase L0 wrote it; **phase L1** built the Java library (`sdks/java/egradx-licensing`, whose own rules,
`com.egradx.licensing.rules`, the vectors check) and the portal (`apps/egradx-license-portal`); **phase L2** built Node
(`sdks/node/packages/licensing`) and Python (`sdks/python/packages/egradx-licensing`), each against the vectors on its own.

```
contracts/licensing/
├── README.md               this file
├── license.schema.json     a licence's payload
├── command.schema.json     a portal command's payload, and each command type's body
├── checkin.schema.json     a check-in's (and usage report's) payload; activate, wait, rekey, the offline files, the portal's answers
├── stats.schema.json       what a deployment reports about itself, and nothing more
└── keys.json               the licence and command keys every SDK builds in (TEST KEYS only, until L1)
contracts/openapi/license-portal.yaml          the portal's deployment API, /portal/v1/**
contracts/openapi/license.yaml                 the Licence page's API every app serves, /egradx/license/** (generated from Java's controller)
contracts/test-vectors/licensing.json          every rule below as cases with the exact outcome
contracts/db/postgresql/licensing/V1__licensing.sql   the app's tables
contracts/redis/messages.json, "license-changed"      the relay nudge (contracts/redis/README.md)
contracts/schemas/error-codes.json, LicensingErrorCode
```

**The vectors decide.** `contracts/test-vectors/licensing.json` was written by the Java test
`sdks/java/egradx-licensing/src/test/java/com/egradx/licensing/contract/EgradxLicensingContractTest.java`, which also
checks every case with the library's rules (`com.egradx.licensing.rules`, which follow this README step by step) and
every payload against the schemas. Each SDK tests
its own code against the same file and reads no other SDK's files. To change a rule: change this README, the expected
outcome in `LicensingVectors.java`, and run

```
mvn -f sdks/java/pom.xml -pl egradx-licensing -am clean test "-Dtest=EgradxLicensingContractTest" "-Dsurefire.failIfNoSpecifiedTests=false" "-Degradx.contracts.write=true"
```

Without the flag the test checks that both generated files are exactly what it makes (fixed keys, fixed times; Ed25519
is deterministic). Every case is checked with the library's own code.

**Spelling:** code, fields and paths say `license`; words people read say *licence*.

## Signed files

Licences, commands, check-ins, usage reports, activation requests, waits, rekeys and the portal's answers are all
**compact JWS** ([RFC 7515](https://www.rfc-editor.org/rfc/rfc7515)): `base64url(header).base64url(payload).base64url(signature)`,
base64url without padding, the signature Ed25519 ([RFC 8032](https://www.rfc-editor.org/rfc/rfc8032)) over the ASCII of
`header.payload`. The payload is UTF-8 JSON; the signature covers its exact bytes, so there is no canonical form and a
receiver never re-serialises before checking. Nothing is encrypted; TLS (ended at nginx) protects the channel.

Every receiver checks, in this order, and refuses with the first reason that applies:

| Step | Check | Reason |
|---|---|---|
| 1 | trim surrounding white space; three parts; each strict base64url (no `=`, no `+` or `/`); header and payload not empty; the header a JSON object | `malformed` |
| 2 | `alg` is exactly `EdDSA` (`none`, `HS256`, `eddsa`, missing: all refused) | `alg` |
| 3 | `typ` is exactly the one this place expects (table below) | `typ` |
| 4 | the header has exactly `alg`, `typ` and `kid`, and `kid` is a string (no `jwk`, `jku`, `x5u`, `crit`, …) | `header` |
| 5 | `kid` names a key the receiver trusts for this purpose (licence and command files), or the expected identity (deployment files) | `unknown_key`, `wrong_purpose`, `unknown_deployment`, `kid` |
| 6 | the signature verifies with that key | `signature` |
| 7 | the payload is a JSON object | `malformed` |
| 8 | the payload matches its schema (unknown fields are refused everywhere) | `schema` |

| typ | What | Signed by | kid |
|---|---|---|---|
| `egradx-license+jws` | a licence | a `license` key | the key's kid |
| `egradx-command+jws` | a portal command | a `command` key; `keys.add` a `license` key | the key's kid |
| `egradx-portal+jws` | every successful portal answer | a `command` key | the key's kid |
| `egradx-checkin+jws` | a check-in | the deployment key | `deploymentId` |
| `egradx-usage+jws` | an offline usage report (same payload as a check-in) | the deployment key | `deploymentId` |
| `egradx-wait+jws` | a long-poll | the deployment key | `deploymentId` |
| `egradx-rekey+jws` | a new deployment key | the old deployment key | `deploymentId` |
| `egradx-activate+jws` | an activation with a code | the new deployment key | its fingerprint |
| `egradx-activation-request+jws` | the offline activation request file | the new deployment key | its fingerprint |

A key's **fingerprint** is base64url of SHA-256 of the raw 32-byte public key (43 characters).

## Keys

`keys.json` is the map every SDK builds in: `kid` → purpose (`license` or `command`) and raw public key. `keys` are
trusted always and are empty until L1, when the portal makes the first real keys (their private halves never leave the
portal; L3 moves signing to a KMS or HSM). `developmentKeys` are **test keys** whose private halves are in the vectors:
an app trusts them only with `egradx.license.development=true`, and then shows everyone *"Development licence: not for
real use."* and logs it at every start. A licence signed with a test key in a production app is refused `unknown_key`.

- The two purposes never stand in for each other: a licence signed with a command key is `wrong_purpose`, and so is a
  command (other than `keys.add`) or an answer signed with a licence key. Both are separate from the probe pack publisher key.
- A new `license` key reaches deployments only in an SDK release (added before the portal uses it). A new `command` key
  can also arrive by `keys.add`, signed by a `license` key; the deployment stores it (`egradx_license_trusted_key`).

## The licence

`license.schema.json`; the file is named `egradx.license` by convention and is one line. Beyond the schema:
`expiresAt`, when set, is after `notBefore` (`schema`). `notBefore` may be before `issuedAt`: a renewal issued mid-term
keeps the first `notBefore`.

Installing a licence (upload, `egradx.license.file`, `EGRADX_LICENSE`, activation, `license.install`) runs the steps of
*Signed files*, then:

| Step | Check | Reason |
|---|---|---|
| 9 | the schema's cross-field rule above | `schema` |
| 10 | `product` is this app's | `product` |
| 11 | `deployment.id` is this deployment's | `deployment` |
| 12 | its `id` was not revoked | `revoked` |
| 13 | for an `id` already installed, `seq` is higher than every `seq` of that `id`; for a new `id`, `issuedAt` is later than that of every licence installed before | `seq` |

A refused install answers 400 `LICENSE_INVALID` with `details.reason`. Loading the installed licence again (at start,
every 60 s) stops after step 11; if it no longer verifies (its `kid` was dropped in an SDK release) the state is
`MISSING` and the Licence page says why.

A feature not listed is off; a limit not listed is 0; `-1` is unlimited and is written explicitly. A name in a licence
that nothing declared is ignored with one warning; a name code asks about that nothing declared fails start-up.

**Limits as listed.** `limit(name)` and `requireWithin` keep reading a limit that is not listed as 0, for deployment
licences and organisation grants alike. An application that wants "not listed" to mean "not metered" (a plan that
meters one resource of several) asks `limitValue(name)` (Python `limit_value`) on the licence or on the organisation's
licence: `listed`, `unlimited` (listed as `-1`) and `max` (the listed finite limit; none when not listed or unlimited),
then calls `requireWithin` only when the limit is listed. Vectors: [licensing-limit-values.json](../test-vectors/licensing-limit-values.json).

## States

**The clock.** `now` is the later of the system clock and the **high-water mark**: the latest of every licence's
`issuedAt`, every applied command's `issuedAt`, the portal's time at every check-in, and the clock itself (stored
hourly in `egradx_license_deployment.clock_high_water`). When the clock reads more than 24 hours earlier than that mark
(or than the installed licence's `issuedAt`), the warning `clock_rollback` is raised (audited once as
`license.clock_rollback`). A clock ahead of time just ages the licence sooner.

**The state** is the first row that applies, top to bottom:

| State | When | Works | Refused with |
|---|---|---|---|
| `MISSING` | nothing installed, or the installed licence no longer verifies | essentials only | `LICENSE_NOT_FOUND` |
| `REVOKED` | its `id` was revoked | essentials only, until a licence with a new `id` | `LICENSE_REVOKED` |
| `SUSPENDED` | a `license.suspend` not followed by `license.resume` | essentials only | `LICENSE_SUSPENDED` |
| `NOT_YET_VALID` | `now` < `notBefore` | essentials only | `LICENSE_NOT_YET_VALID` |
| `EXPIRED` | `expiresAt` + `graceDays` ≤ `now` | essentials only | `LICENSE_EXPIRED` |
| `CHECK_IN_OVERDUE` | `checkIn.mode` connected and `now` − *since* ≥ `blockAfterDays` | essentials only | `LICENSE_CHECK_IN_OVERDUE` |
| `GRACE` | `expiresAt` ≤ `now` < `expiresAt` + `graceDays` | what the licence grants | (as `VALID`) |
| `EXPIRING` | `expiresAt` − 30 days ≤ `now` < `expiresAt` | what the licence grants | (as `VALID`) |
| `VALID` | otherwise | what the licence grants | `LICENSE_FEATURE_NOT_INCLUDED`, `LICENSE_LIMIT_REACHED` |

- *since* is the later of the last successful check-in and when the current licence was installed. When `now` − *since*
  ≥ `warnAfterHours` (and the state is not yet `CHECK_IN_OVERDUE`) the warning `check_in_late` is raised for
  administrators. Offline licences never block or warn on check-ins.
- `expiresAt: null` never expires. All boundaries are as written: `notBefore` itself is valid, `expiresAt` itself is
  past it.
- **Active** means `VALID`, `EXPIRING` or `GRACE`. `has(feature)` is true only when active and listed; `require`
  refuses with the state's code when not active, else `LICENSE_FEATURE_NOT_INCLUDED` (`details.feature`).
  `requireWithin(limit, n)` refuses when not active, else when `used + n` > the limit (unless −1) with
  `LICENSE_LIMIT_REACHED` (`details.limit`, `used`, `max`). Counts come from the app's own queries at that moment.
- Probes outside an active state, or without `egradx.probe`, get no new work; results of running work are still taken
  and probes stay enrolled.

## Route gating

Every route the backend serves is gated (O-9, fail closed):

1. The path is taken without its query. A path that is not in normal form (a `.` or `..` segment, `//`, `;`, `\`, or an
   encoded `/`, `.` or `\`) never matches anything. A trailing `/` is dropped (except for `/`). Paths are case-sensitive.
2. A route matching an **essential** is allowed in every state (the endpoint still checks its own permissions).
3. Otherwise, when the state is not active, it is refused with the state's code (403).
4. Otherwise the route's feature is the declared pattern that matches with the **most literal segments**, then the most
   segments, then the first declared. No match: `LICENSE_FEATURE_NOT_INCLUDED` with `details.feature` null (and the
   route is listed at start-up in production, fails start-up in development). A feature not in the licence:
   `LICENSE_FEATURE_NOT_INCLUDED` with its name. Else allowed.

Patterns: segments separated by `/`; `*` or `{name}` matches one segment; `**`, only last, matches zero or more
segments (so `/api/inventory/**` matches `/api/inventory` too, not `/api/inventoryx`). An essential has a method (`*`
for any); a feature mapping covers every method.

**The essentials** (the vectors' `routes.essentials`, the same in every SDK): `OPTIONS /**` (CORS preflight);
`/.well-known/**`; signing in and out, refresh, `oauth/token`, sign-in and account options, emailed codes, two-factor at
sign-in and setting one's own two-factor up, forgotten and reset passwords, changing one's own password, invitations
and accepting them, OpenID Connect start, callback and exchange; `GET /egradx/auth/me`, one's own profile with its
contacts and preferences (`/egradx/auth/my/profile/**`, every method), `GET /egradx/auth/my/organizations` and
switching organization; `/egradx/license/**`; `GET /actuator/health/**`, `/actuator/info`, `/actuator/prometheus`,
`/healthz`, `/readyz`, `/metrics`. Sign-up, another member's profile and every administration route are not essentials;
every other actuator endpoint belongs to the platform feature `egradx.actuator` (declared by the licensing library).
egradx-auth adds the single sign-on routes as extra essentials (2026-12-31): `POST /egradx/auth/sso/discover`, `GET
/egradx/auth/sso/{connectionId}/start`, `GET /egradx/auth/sso/{connectionId}/oidc/callback`, `POST
/egradx/auth/sso/{connectionId}/saml/acs` and `GET /egradx/auth/sso/{connectionId}/saml/metadata`, so an organization
that enforces SSO can still sign in in every licence state; administering SSO needs `egradx.auth.sso`.
Static files the backend serves, and an app's own health or landing routes, are added by the app as extra essentials
(method and pattern), declared in its catalogue and shown in the portal's product view. The app's own calls to the
portal are outbound and not gated.

### Features and limits the SDK modules declare

What each EGRADX module declares in its catalogue (Java `EgradxLicenseCatalog`; the portal imports an app's catalogue
from `egradx-license catalog`, so these are the names an edition or plan can tick). A module declares only while it is
on (e.g. `egradx.scim.enabled`); an application adds its own features. Node and Python declare the same names for the
modules they have. Kept in step with the code by hand (2026-12-23).

| Module | Feature | Label | Routes |
|---|---|---|---|
| egradx-auth | `egradx.auth.admin` | Users, roles and organizations | `/egradx/auth/**` (beyond the essentials) |
| egradx-auth | `egradx.auth.oidc` | Sign-in with Google, Zoho and other OpenID Connect providers | none (checked in code) |
| egradx-auth (P3) | `egradx.auth.sso` | Single sign-on with each organization's own identity provider | `/egradx/auth/my/sso/**`, `/egradx/auth/organizations/{organizationId}/sso/**` (the sign-in routes under `/egradx/auth/sso/` are essentials, below) |
| egradx-audit | `egradx.audit` | Audit trail | `/egradx/audit/**` |
| egradx-audit | `egradx.audit.export` | Audit export | `/egradx/audit/events/export`, `/egradx/audit/platform/events/export` |
| egradx-file-storage | `egradx.files` | File storage | `/egradx/files/**` |
| egradx-notification | `egradx.notification` | Notifications | `/egradx/notifications/**` |
| egradx-probe-service | `egradx.probe` | Probes | `/egradx/probe/**` |
| egradx-licensing | `egradx.actuator` | Actuator endpoints beyond health, info and prometheus | `<actuator base>/**` |
| egradx-assistant (P1, P3) | `egradx.assistant` | In-app assistant | `/egradx/assistant/**` (also knowledge and MCP) |
| egradx-approvals (P2) | `egradx.approvals` | Approvals | `/egradx/approvals/**` |
| egradx-connectors (P2) | `egradx.connectors` | Connectors | `/egradx/connectors/**` |
| egradx-i18n (P2) | `egradx.i18n` | Translation status | `/egradx/i18n/report` (locales and bundles are essentials) |
| egradx-import (P2) | `egradx.import` | Imports | `/egradx/import/**` |
| egradx-mqtt (P2) | `egradx.mqtt` | MQTT devices | `/egradx/mqtt/hooks/**` (`egradx.mqtt.auth-hook-path`) |
| egradx-realtime (P2) | `egradx.realtime` | Live updates | `/egradx/realtime/**` |
| egradx-retention (P3) | `egradx.retention` | Data retention | `/egradx/retention/**` |
| egradx-scim (P3) | `egradx.scim` | SCIM provisioning | `/egradx/scim/**` |
| egradx-search (P2) | `egradx.search` | Search | `/egradx/search/**` |
| egradx-webhooks (P2) | `egradx.webhooks` | Webhooks | `/egradx/webhooks/**` |
| egradx-scheduler (2026-12-24) | `egradx.scheduler` | Scheduled jobs | `/egradx/scheduler/**` |
| egradx-platform-events (2026-12-24) | `egradx.events.replay` | Event replay | `/egradx/events/replay/**` |

| Module | Limit | Counts |
|---|---|---|
| egradx-auth | `egradx.users` | active users outside the platform organization |
| egradx-auth | `egradx.organizations` | organizations other than the platform one |
| egradx-file-storage | `egradx.files.gb` | GB of files stored, rounded up |
| egradx-probe-service | `egradx.probes` | probes |
| egradx-audit | `egradx.audit.days` | days of audit history (no counter) |

Routes no module declares are refused as unmapped (rule 4). Since 2026-12-24 every SDK admin route has a feature:
`egradx-scheduler` and `egradx-platform-events` (replay) declared theirs, so a licence that should allow them must list
`egradx.scheduler` and `egradx.events.replay` (Java first; Node and Python follow).

## Commands

`command.schema.json`. A deployment keeps `lastCommandSeq` (0 at first). For each command received (check-in answer,
long-poll, command file), in order:

| Step | Check | Outcome |
|---|---|---|
| 1–6 | *Signed files* with typ `egradx-command+jws`; the kid among the built-in keys and those added by `keys.add` | `refused` (`malformed`, `alg`, `typ`, `header`, `unknown_key`, `signature`) |
| 7–8 | payload; the envelope against the schema (`body` only as an object) | `refused` (`malformed`, `schema`) |
| 9 | the key's purpose: `license` for `keys.add`, `command` otherwise | `refused` (`wrong_purpose`) |
| 10 | `deploymentId` is this deployment's | `refused` (`deployment`) |
| 11 | `commandSeq` ≤ `lastCommandSeq` (a replay, or already handled) | `ignored` (`stale_seq`) |
| 12 | `commandSeq` > `lastCommandSeq` + 1 | `held` until the gap is filled (the portal resends what is missing) |
| 13 | otherwise it is handled: `lastCommandSeq` becomes its `commandSeq`, then held ones follow in order | |
| 13a | `now` ≥ `expiresAt` | `failed` (`expired`) |
| 13b | a type this SDK doesn't know | `failed` (`unknown_type`) |
| 13c | the body against its type's definition | `failed` (`body`) |
| 13d | the type's own checks: `keys.add` of a kid already trusted; `license.install` of a licence refused at *The licence* step 1–13 | `failed` (`kid_in_use`, `license_invalid:<reason>`) |
| 13e | the effect | `applied` |

`refused` commands are not genuine and are dropped (logged, not acknowledged); `failed` ones are genuine and move the
queue on, so a newer portal can't stall an older app. Each `applied` or `failed` command is acknowledged in the next
check-in's `acks`, and audited as `license.command_applied`.

| Type | Effect |
|---|---|
| `license.install` | installs the licence in the body |
| `license.suspend` / `license.resume` | `SUSPENDED` until a resume; a suspension belongs to the deployment and outlasts a new licence; resume never lifts a revocation |
| `license.revoke` | its `licenseId` is revoked for ever (`egradx_license_revoked`) |
| `stats.refresh` | a check-in now |
| `banner.set` / `banner.clear` | a banner by id (replaces one with the same id), for administrators or everyone, until `until` |
| `deployment.rekey` | a new deployment key, sent with `POST /portal/v1/keys` |
| `keys.add` | trusts one more `command` key (never a `license` key) |
| `settings.update` | check-in minutes (5–1440) and the long-poll on or off |

**Every instance verifies.** The instance holding the lease stores each command's JWS in `egradx_license_command`;
every instance re-verifies rows when it re-reads the tables (every 60 s, sooner on `license:changed`) before acting.

## The link to the portal

`contracts/openapi/license-portal.yaml`, payloads in `checkin.schema.json`. Deployments only call out, over HTTPS (a
proxy from `egradx.license.portal.proxy` or `HTTPS_PROXY`). One instance at a time talks to the portal: it holds a lease
on the `egradx_license_deployment` row (`UPDATE … WHERE lease_until < now() OR lease_owner = me`, renewed every minute,
taken over within two minutes).

- **Activation code** `egla_<secret>.<fingerprint>`: a 43-character base64url secret and the fingerprint of the command
  key that will sign the answer. Pasted text is trimmed; anything else is `code_malformed`. The portal stores only
  the lower-case hex SHA-256 of the UTF-8 secret, uses it once, and lets it expire after 7 days.
- **Activate:** the app makes its key, sends `egradx-activate+jws` signed by it (kid = its fingerprint, which the portal
  checks: `kid`; then the signature: proof of possession), and accepts the answer only from the command key the code
  names (`wrong_portal`). Re-activating an existing deployment with a new code is only allowed when the portal was told
  to ("Re-activate"); the old key is then retired.
- **Check-in** every 15 minutes (or `settings.update`): `checkInSeq` is one more than the last one made (stored before
  sending; gaps are fine). The portal refuses a `checkInSeq` ≤ the last it accepted (`stale_seq`), and marks the
  deployment **possible copy** without blocking it; a `sentAt` more than 10 minutes from its time is `clock`. It
  verifies with any enrolled key that is `active`, so during a rekey either key works.
- **Wait** (long-poll, `egradx.license.portal.wait`, default on): answered as soon as a command is queued, or after 55 s
  with none. The nonce is remembered 15 minutes (`nonce`). Retried with backoff; never the only path.
- **Rekey:** signed by the old key, with the new key's signature of `egradx-rekey/1` LF `deploymentId` LF
  `newPublicKey` (UTF-8) inside (`new_key_signature`). The old key is retired after the first check-in signed by the new.
- **Answers** are `egradx-portal+jws`, signed by a command key, with `kind`, `deploymentId`, `portalTime` and
  `request`: base64url SHA-256 of the exact request JWS text. A deployment refuses an answer of another kind (`kind`),
  for another request (`request`, so an old answer can't be replayed) or another deployment (`deployment`).
- **Refusals** are the plain error envelope (generic code, `details.reason`), never signed; a deployment only records
  "this call failed" (reason code only) and never changes state because of one.
- **Without check-ins** (connected licences): the portal marks the deployment *late* after 1 hour, administrators see
  `check_in_late` after `warnAfterHours` (72 by default), and the state becomes `CHECK_IN_OVERDUE` after
  `blockAfterDays` (30) until one check-in succeeds.

## Offline files

- **Activation request** `<name>.activation-request`: `egradx-activation-request+jws`, signed by the app's new key; the
  app makes its own `deploymentId` (`dep_` and 16 lower-case hex digits from a secure random source). The portal issues an
  `offline` licence for it.
- **Licence file**: as any licence. Renewal is a new file.
- **Usage report** `<name>.usage-report`: `egradx-usage+jws`, the check-in payload covering `period`; checked like a
  check-in but without the 10-minute clock rule. The administrator can read it before sending.
- **Command file** `<name>.commands`: plain JSON (`$defs/commandFile`) holding command JWSs, each checked as any command.
- Offline licences never block on missing reports; the portal shows *report overdue* after 90 days. Revoking one takes
  effect when a command file is imported or the term ends.

## Stats, and what is never sent

`stats.schema.json`, in every check-in and usage report: versions (app, SDK, language, runtime), instances (random id,
version, started, last seen; how many live), health of each dependency (`up`, `down`, `not_configured`) and readiness,
the count of each declared limit now, guarded calls per declared feature, refusals per `LICENSE_*` code, 5xx answers and
the ten most frequent EGRADX error codes, the licence state with the clock high-water mark and local time, and the last
successful check-in with failures since.

**Never sent:** names, e-mail addresses, user or organization ids, user IP addresses, record contents, file names, error
messages or stack traces. The schema enforces it: `additionalProperties: false` everywhere, every string held to a
pattern (codes, versions, ids), so the portal refuses a check-in carrying anything else (`schema`; see the vectors'
`checkIns`). The Licence page shows the last check-in exactly as sent (*What we send to EGRADX*). A connected licence
can't turn stats off; an offline licence sends the same fields by hand.

## Messages

Every refusal and notice has fixed English words, for everyone and (when it differs) for administrators, in the
vectors' `messages.templates`, with `invalidReasons` and `activationReasons` for `{reasonText}`. Dates are the UTC date
as `1 December 2027`. They follow design section 6.2; a translation layer, if one comes, keys on the code. A key with a
suffix is a variant of the code's words for one situation: `LICENSE_FEATURE_NOT_INCLUDED:unmapped` (a route that maps
to no feature), `LICENSE_CHECK_IN_OVERDUE:never` and `warning:check_in_late:never` (a server that has never reached the
portal, where `{lastCheckInOn}` is the day its licence was installed).

## Tables

`contracts/db/postgresql/licensing/V1__licensing.sql`, history table `egradx_license_schema_history`:
`egradx_license` (every licence version installed), `egradx_license_deployment` (one row: identity, keys, sequences,
suspension, clock, lease, last check-in), `egradx_license_command`, `egradx_license_revoked`,
`egradx_license_trusted_key`, `egradx_license_banner`, `egradx_license_usage` (hourly counts, 35 days),
`egradx_license_instance`; `V2__licensing_organisations.sql` adds `egradx_license_org` ("Organisation licences"). No Redis: `license:changed` on the relay only shortens the 60 s re-read
(`contracts/redis/README.md`). A file or variable newer than the database copy is installed at start-up, still for this
deployment only. A copied database clears its identity and licence as "Resetting a copied database" says.

## Resetting a copied database

A database copied from another deployment (production to staging, say) carries that deployment's identity and licence.
The setting `egradx.license.reset-deployment` (variable `EGRADX_LICENSE_RESET_DEPLOYMENT` in every SDK) makes it forget
them, once, at start-up, before licensing reads the tables:

1. Its value must be the deployment id the copy has now (`dep_...`, shown on its Licence page and in the start-up line
   `Licence state at start: ... (deployment dep_...)`). Spaces around it are ignored; the id is compared exactly.
2. When it names this deployment, the same rows as `egradx-license reset-deployment` go, in one transaction: every row of
   `egradx_license_banner`, `egradx_license_trusted_key`, `egradx_license_revoked`, `egradx_license_command`,
   `egradx_license`, `egradx_license_usage`, `egradx_license_instance` and `egradx_license_deployment`. The deployment row
   is deleted first and only where its id is the one named, so of instances starting at once only one resets. Licensing
   then starts with a new identity at "Licence not found", to be activated with the copy's own code.
3. That is the guard: after the reset the database is another deployment, which the setting doesn't name, so leaving the
   setting in place never resets again (not even after the copy is activated). `true` is refused: it names nothing.
4. One WARN line says what happened and the next step. The words are pinned by the vectors' `resetAtStart` cases
   (`off`: nothing logged; `reset`: logged once the reset is done; `skip`: nothing was reset, and why).

`egradx-license reset-deployment` (Java's command line) does the same against a database named on its command line.

## Organisation licences

A deployment licence says the installation may run. With `egradx.license.organisations.enabled=true` (default off;
off, nothing in this contract changes) each **organisation** inside the deployment also has a licence saying what it
has bought: apps, features, limits and validity. A call is allowed only when **the deployment licence AND the
organisation's grant** allow it. Vectors: `contracts/test-vectors/licensing-organisations.json`.

**The licence.** A compact JWS, header exactly `{"alg":"EdDSA","typ":"egradx-org-license+jws","kid":...}`, payload
`organisation-license.schema.json`: `v` 1, `kind` `organisation`, `orgId` (lower-case UUID), `seq`, `issuedAt`,
`validUntil` (after `issuedAt`), `graceHours` (default 72), `readOnlyHours` (default 168), `apps`, `features`, `limits`,
optional `connections` and `notes`. Not bound to a deployment: every service of a platform checks the same licence. It
is signed by the subscription service (ione-commerce) with its own key, trusted for the purpose `organisation` from the
deployment's settings (`egradx.license.organisations.keys`: kid and raw Ed25519 public key; in Java also an
`EgradxLicenseExtraKeys` key of that purpose). Deployment licence keys never sign organisation licences and the other way
round.

**A rotated issuer key** (added 2026-12-31): a service may trust a further `organisation` key while it runs (Java
`EgradxOrgLicenses.trustKey(key)`, Node `organisations.trustKey(key)`, Python `organisations.trust_key(key)`), for an
issuer that rotated its key and serves the new one beside the old. A key of another purpose, or a kid already trusted,
changes nothing (answer false); a new key is added to the trusted set (answer true) and the stored licences are checked
again at once, so one refused for `unknown_key` is taken without a restart. Keys are only ever added this way: removing
one is a settings change and a restart, so a compromised fetch cannot take trust away.

**Checking one** (vectors `checks`): steps 1 to 4 of "Signed files" with `typ` above (`malformed`, `alg`, `typ`,
`header`); the kid trusted (`unknown_key`) for `organisation` (`wrong_purpose`); the signature (`signature`); the schema
and `validUntil` after `issuedAt` (`schema`); the organisation expected, when one is (`organisation`); a `seq` above the
one held for that organisation (`seq`).

**States** (vectors `states`), from the effective now (the later of the clock and the high-water mark):

| From | Until | State | What works |
|---|---|---|---|
| | `validUntil` | `VALID` | everything the grant lists |
| `validUntil` | + `graceHours` | `GRACE` | the same: the last app states (active, trial, read_only) are kept; hold and suspended stay enforced |
| grace end | + `readOnlyHours` | `READ_ONLY` | reads only; a write is refused `LICENSE_ORG_READ_ONLY` |
| block time | | `BLOCKED` | nothing: `LICENSE_ORG_BLOCKED` |

A read is an HTTP `GET`, `HEAD`, `OPTIONS` or `TRACE`; every other method, a limit check, and a check outside an HTTP
request are writes (Java's `requireRead` asks for a read explicitly). `staleSeconds` is how long past `validUntil` a
licence is; the metric `egradx_license_org_stale_seconds` is the largest over the licences held.

**Which grant decides** (vectors `grants`), for the caller's organisation:

1. Its own organisation licence, when one is held: source `organisation`, its state.
2. Else the deployment licence's optional `organisations` entry for it, else its `*` entry (self-hosted installs: the
   customer installs one file): source `deployment`; state `GRACE` while the deployment licence is in GRACE, `VALID` while
   it is otherwise active.
3. Else, in development (`egradx.license.development=true`), everything: source `development`, `VALID`.
4. Else none: source `none`, `BLOCKED`, and checks refuse **503** `LICENSE_ORG_UNAVAILABLE`.

**The rule** (vectors `features` and `limits`). First the deployment licence exactly as "States" and "Route gating" say
(its refusal wins). Then, only when organisation licences are on, the name's app (its first part: `omniserve` of
`omniserve.iot`) is one of this service's apps (`egradx.license.organisations.apps`, default the product), and the caller
has an organisation:

1. No grant: 503 `LICENSE_ORG_UNAVAILABLE`. Development: allowed.
2. `BLOCKED`: `LICENSE_ORG_BLOCKED`. `READ_ONLY` and a write: `LICENSE_ORG_READ_ONLY`.
3. When the grant has `apps`: the app not listed (`not_included`), `hold`, `suspended`, or `trial` at or after
   `trialEndsAt` (`trial_ended`) refuse `LICENSE_ORG_APP_UNAVAILABLE` with `details.reason`. A **read-only app**
   allows reads and refuses a write with `LICENSE_ORG_APP_UNAVAILABLE`, `details.reason` `read_only`: state `read_only`
   (until the issuer signs another state), or a `trial` with `readOnlyUntil` between `trialEndsAt` and `readOnlyUntil`
   (read-only days after a trial; from `readOnlyUntil` it is `trial_ended` for reads too). A limit check is a write.
4. A feature the grant doesn't list: `LICENSE_FEATURE_NOT_INCLUDED`; a limit where `used + add` is above the grant's
   (not listed 0, -1 unlimited): `LICENSE_LIMIT_REACHED`. The limit is counted by the counter declared with it, on the
   caller's thread (with egradx-tenancy, row-level security makes that the organisation's count).

Names of other apps (such as `egradx.*`) and callers without an organisation are decided by the deployment licence alone.
An organisation refusal carries `details.scope` `organisation`, `organizationId`, `state`, `source`, and `app` and
`reason` where they apply. Its words are `organisation-messages.json` (keys with a suffix as in "Messages":
`LICENSE_ORG_APP_UNAVAILABLE:hold`, `:suspended`, `:read_only`, `:trial_ended`, `LICENSE_FEATURE_NOT_INCLUDED:organisation`,
`LICENSE_LIMIT_REACHED:organisation`).

**The caller's organisation** comes from the request: the access token's `organizationId` claim, the SDK's own sign-in
context (Java: egradx-auth's tenant context), or a lookup the application adds (Java: an `EgradxLicenseOrgResolver`
bean); the first answer wins.

**Delivery and storage.** Licences are held in memory and in `egradx_license_org`
(`contracts/db/postgresql/licensing/V2__licensing_organisations.sql`): one row per organisation, the newest JWS as
received, replaced only by a higher `seq`. Every instance re-reads rows whose `seq` changed at each refresh and verifies
them itself; an install sends `license:changed` (reason `license_installed`) so others re-read at once. They arrive:

- pushed by the event `commerce.entitlement.changed.v1` (data `{orgId, seq, licence}`): the SDK's hook installs the
  licence; one refused or not newer is logged and dropped (never retried), a database failure is retried;
- pulled from `egradx.license.organisations.pull-url` (with `{orgId}`, such as
  `https://commerce/internal/v1/licences/{orgId}`), answering JSON `{orgId, seq, licence}` or the JWS as text: at start
  for every stale licence, in the background when one held is within `refresh-ahead` (1 h) of `validUntil`, and when a
  call finds none held (that call waits at most `pull-timeout`, 3 s); at most once per `pull-interval` (60 s) per
  organisation;
- installed from code.

## App endpoints (built in L1)

`GET /egradx/license` (every signed-in user), `GET /egradx/license/details` (`egradx.license.read`), `PUT
/egradx/license` with `?dryRun=true`, `POST /egradx/license/activate`, `POST /egradx/license/check-in`,
`GET /egradx/license/activation-request`, `GET /egradx/license/usage-report`, `POST /egradx/license/commands`,
`GET /egradx/license/catalog` (`egradx.license.manage`). Their OpenAPI file is generated from the L1 controllers, as the
other modules' are. The catalogue (schema `egradx-license-catalog/1`) is what the licensing portal's Products → Import
catalogue takes, as served; the Licence page's Download catalogue saves it as `<product>.catalog.json`.

## Error codes

`LicensingErrorCode` in `contracts/schemas/error-codes.json`: 403 `LICENSE_NOT_FOUND`, `LICENSE_EXPIRED`,
`LICENSE_SUSPENDED`, `LICENSE_REVOKED`, `LICENSE_NOT_YET_VALID`, `LICENSE_CHECK_IN_OVERDUE`,
`LICENSE_FEATURE_NOT_INCLUDED` (`details.feature`), `LICENSE_LIMIT_REACHED` (`details.limit`, `used`, `max`); 400
`LICENSE_INVALID` (`details.reason`), `LICENSE_ACTIVATION_FAILED` (`details.reason`).

Organisation licences add (to be listed in `LicensingErrorCode`): 503 `LICENSE_ORG_UNAVAILABLE`; 403
`LICENSE_ORG_READ_ONLY`, `LICENSE_ORG_BLOCKED`, `LICENSE_ORG_APP_UNAVAILABLE` (`details.app`, `reason`). An organisation's
`LICENSE_FEATURE_NOT_INCLUDED` and `LICENSE_LIMIT_REACHED` carry `details.scope` `organisation`.
