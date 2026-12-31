# Probe contract

The contract between a probe (`probes/egradx-probe-core` and the probes built on it, such as `probes/egradx-probe-client`) and `egradx-probe-service`
in each SDK. Plan: [docs/probe/plan.md](../../docs/probe/plan.md).

```
contracts/probe/
└── egradx/probe/v1/gateway.proto   the gRPC service and every message
contracts/test-vectors/probe-envelope.json   the standards' test values, envelopes every side must produce byte
                                             for byte and open, and altered ones it must refuse
contracts/probe/script-settings.schema.json  the <name>.json beside a script in an application's scripts folder
contracts/test-vectors/probe-script-files.json  scripts folders, what every SDK reads from them, and the source hashes
```

## Keys

Each side has two key pairs:

| Key | Algorithm | Used to |
|---|---|---|
| Agreement key | X25519 (RFC 7748) | let the sender derive a key only the receiver can derive too |
| Signing key | Ed25519 (RFC 8032) | sign everything the side sends |

- Public keys travel as their raw 32 bytes.
- A side's **fingerprint** is base64url, without padding, of SHA-256(agreement key || signing key). The hub's
  fingerprint is part of every enrolment token, so a probe can check the hub's keys before trusting them.
- The hub's keys are its own; they are not the keys that sign access tokens.

## The envelope

Every call except `GetHubKeys` carries an `Envelope` both ways. The message inside is a protobuf message from
`gateway.proto`, named by `kind`.

### Sealing (sender)

1. Make a one-time X25519 key pair `e`.
2. `shared = X25519(e.private, receiver.agreement_key)`. Refuse if it is all zeros.
3. `key = HKDF-SHA256(ikm = shared, salt = e.public || receiver.agreement_key, info = "egradx-probe/v1 aes-256-gcm",
   length = 32)` (RFC 5869).
4. `nonce` = 12 random bytes.
5. `header` = the ASCII bytes `egradx-probe/v1`, then, each as a 4-byte big-endian length followed by its bytes:
   `message_id`, `sender_id`, `receiver_id`, `kind` (UTF-8), `sent_at` (as its 8 bytes, big-endian, two's
   complement), `e.public`, `nonce`.
6. `ciphertext = AES-256-GCM(key, nonce, plaintext = the inner message's protobuf bytes, aad = header)`, with the
   16-byte tag at the end.
7. `signature = Ed25519.sign(sender.signing_key, header || 4-byte big-endian length of ciphertext || ciphertext)`.

### Opening (receiver)

1. Refuse a `version` other than 1.
2. Find the sender's signing key:
   - the probe's saved key, for a probe;
   - the hub's saved key, for the hub;
   - for `enrol_request` only, the key inside the request itself (checked after decrypting: it must be the key that
     signed).
3. Verify the signature over the same bytes. Refuse on failure, before decrypting anything.
4. Check `receiver_id` is itself.
5. Derive the key as above with its own agreement private key, and decrypt with the header as AAD.
6. Refuse a `message_id` it has already accepted from that sender.
7. For sign-in messages, also refuse a `sent_at` more than 5 minutes from its own clock. Other messages may be old: a
   probe's offline results arrive late by design.

Refusals do not say which check failed.

`contracts/test-vectors/probe-envelope.json` fixes every random value (the keys, the one-time key, the nonce), so
each SDK must produce the same envelope byte for byte, and must open it.

## Sign-in and the session

| Step | Message (kind) | Notes |
|---|---|---|
| Enrol, once | `enrol_request` -> `enrol_result` | The token is single use, or a cluster token within its count and expiry |
| Ask for a challenge | `sign_in_start` -> `sign_in_challenge` | 32 random bytes, single use, short expiry |
| Sign in | `sign_in_request` -> `sign_in_result` | With no session id: allowed only when the probe has no session. With the saved session id: resumes it and issues a new id. A device fingerprint other than the enrolled one needs an activation key, which replaces it and may also start a new session |
| Open the stream | `Connect` with `authorization: Bearer <access_token>`, first message `hello` | `hello.session_id` is the new id, which confirms it was saved and retires the old one |

A session ends after the cluster's offline window plus a margin without a connection, or when an administrator ends
it.

### Access tokens

`sign_in_result.access_token` is what the probe sends as `authorization: Bearer` on `Connect` and every later call,
until it signs in again. The probe treats it as opaque. The hub issues one of two kinds:

- **With egradx-auth in the process** (the usual case): an egradx-auth token for the probe, checked as any caller's.
- **Without egradx-auth** (a platform service running as its own process, `docs/probe/client-mode.md`; Java since
  2026-12-24, chosen by the classpath): a hub token `egpt.<payload>.<signature>`, both base64url without padding.
  The payload is the UTF-8 text `<probe id>.<organization id>.<session id>.<expiry, epoch seconds>`; the signature is
  the hub's Ed25519 key over `egradx-probe-token/1`, a newline, then the payload. It is good while the signature
  checks, it has not expired (`egradx.probe.tokens.access-token-lifetime`, 60 minutes) and its session is still the
  probe's live one, so ending the session or disabling the probe ends it at once. Anything else, on any gRPC call of
  the hub, is `UNAUTHENTICATED` with `SESSION_EXPIRED`.

## Stopping and enrolling again

docs/probe/stop-and-reenrol-design.md has the whole design; what every hub and probe must do:

- **An administrator ends the session:** the stream is closed with `PROBE_SESSION_ENDED`, and a sign-in that presents
  the id (current or previous) of a session ended for `ended by an administrator` is refused with
  `PROBE_SESSION_ENDED`. The probe stops and stays stopped; started again by a person, it signs in without a session
  id. Sessions ended otherwise (expired, swept, an activation key) answer `PROBE_SESSION_INVALID`, and the probe signs
  in again by itself.
- **The probe or its cluster is disabled:** the stream is closed with `PROBE_DISABLED`, sign-ins are refused with it;
  the probe stops. **Enabled again**, a probe that had enrolled becomes `pending` with `reenrolRequired` (a cluster:
  its `active` probes): its keys no longer sign in (`PROBE_DISABLED`), and it enrols again with a new enrolment token.
- **Enrolling again (re-attach):** `EnrolRequest.previous` carries the old probe id and an Ed25519 signature by the
  old signing key over the UTF-8 bytes of `"egradx-probe-reattach/1"` LF probe id LF the new keys' fingerprint
  (contracts/test-vectors/probe-reattach.json). A token made for a probe always enrols that probe (re-attaching it
  when it had enrolled). A cluster token with `previous`: a malformed id or a bad signature is
  `PROBE_MESSAGE_REFUSED`; a probe not in the token's organization, or never enrolled, is ignored (a new probe); a
  disabled probe, or an active one in a disabled cluster, is `PROBE_DISABLED`; otherwise the same probe gets the new
  keys (and the token's cluster), and any live session ends.
- **The probe view** has `stoppedReason` (`SESSION_ENDED`, `DISABLED`, null) and `reenrolRequired`.

## Work

Phase 4 ([docs/probe/phase-4-design.md](../../docs/probe/phase-4-design.md)). Work travels on the same stream, inside
the same envelope.

| Direction | Message (kind) | Notes |
|---|---|---|
| Hub to probe | `work` | Work to keep and run on its schedule: the script's name and version, parameters, secrets, run timeout, the sender's correlation |
| Hub to probe | `cancel_work` | No more runs; a running one is stopped, after its stop script if it has one |
| Probe to hub | `work_accepted` | The work is on the probe's disk |
| Probe to hub | `run_started`, `run_partial`, `run_finished` | One run: its id (made by the probe), the parts of its result sent before it ends, and how it ended (`succeeded`, `failed`, `cancelled`, `timed_out`) |
| Probe to hub | `work_cancelled`, `work_finished` | The work is stopped, or its schedule has no runs left |
| Probe to hub | `runs_missed` | Phase 5: a stretch of runs that fell due and did not run (`offline`, `offline_window`, `outbox_full`), once per stretch |

- **Acknowledgement:** each side answers each of these with `ack` once it has saved the message.
- **Resending:** after a reconnect, each side sends again whatever was not acknowledged, and ignores a message id it has already handled. Delivery is at least once.
- **Scripts:** the probe fetches a version it does not have with `FetchScript`, using its access token. The first chunk is `ScriptInfo`, listing the files (content, stop script, resources, libraries) with their SHA-256. Then come the files' pieces, in that order, at most 1 MiB each. The probe checks each file's SHA-256 before it uses the file. Before each run of work, a connected probe asks for version 0, the current one. It stops the call after `ScriptInfo` when it already has that version, so a script changed after the work was sent is picked up. Offline, it runs the version it has.

## Results, files and logs

Phase 5 ([docs/probe/phase-5-design.md](../../docs/probe/phase-5-design.md)).

- **Removing duplicates:** the hub records each `run_partial`, `run_finished` and `runs_missed` under a unique key (run, kind, sequence) before it acknowledges it. A report sent twice is recorded once.
- **Offline:** work with `run_offline` keeps running while the probe is offline, within `ProbeSettings.offline_window_ms`. Other work, and all work past the window, counts its due runs as missed.
- **Logs:** `run_finished` carries the run's lines at INFO and above (`log`), at most 1,000 lines or 1 MiB, each at most 8 KiB, and `log_dropped`.
- **Files:**
  - A script's file is a `RunFile` in the `run_partial` or `run_finished` that sent it.
  - The probe sends that message only once each of its files is stored on the hub, or refused (`RunFile.error`). Messages after it wait in order.
  - Uploading takes three calls, each with the access token:
    1. `StartFile` (`file_start` in, `file_state` out). It names the parts the hub already has, so a cut upload resumes.
    2. `UploadPart`, once per missing part. It streams `file_part_header`, then `file_part` pieces of at most 1 MiB that add up to the part, and returns `file_part_stored`.
    3. `CompleteFile` (`file_ref` in, `file_state` with `stored_file_id` out).
  - The hub refuses a file over `ProbeSettings.max_file_size`, or one its storage refuses, with `PROBE_FILE_REFUSED`.

## Live log lines

Phase 6 ([docs/probe/phase-6-design.md](../../docs/probe/phase-6-design.md)).

- **Message:** `live_log` (`ProbeMessage` field 11) carries `LiveLogLine`s and a `dropped` count.
- **What goes in it:**
  - the lines of running scripts at INFO and above (`source` `script`, with `work_id` and `run_id`);
  - the probe's own WARN and ERROR lines (`source` `probe`).
- **Best effort:**
  - it is sent only while the stream is open;
  - it is never acknowledged, never kept in the outbox, and never sent again;
  - the hub stores none of it.
  - The run's stored log (`RunFinished.log`) stays the record.
- **The hub's checks:**
  - it drops lines with another level or source;
  - it cuts `message` at 8,192 characters and `logger` at 255;
  - it takes at most 1,000 lines per message;
  - it passes the lines to live viewers (`GET /egradx/probe/live?probeId=...&logs=true`).
- **Who connects:** screens never reach a probe. They read the hub's live stream, and the probe only talks outbound to the hub.

## Script languages

- **Message:** `hello.script_languages` (`Hello` field 3, added later: additive, never renumbered) lists the script
  languages the probe can run, by the names scripts use (`JavaScript`, `Python`), in the probe's order.
  - New probes always send `JavaScript`; `Python` only with the Python scripts pack (`egradx.python`), or the old add-on.
  - Older probes send none, which the hub shows as unknown.
- **The hub's checks**, on every hello:
  - it trims each name and drops empty ones and ones with a comma or a control character;
  - it cuts each to 64 characters and drops repeats, keeping the first, in the probe's order;
  - it keeps at most 16.
- **Stored:** `egradx_probe.script_languages` (`contracts/db/postgresql/probe/V5__probe_script_languages.sql`), the
  names joined by commas (`JavaScript,Python`); NULL when none are left (unknown). Each hello replaces it.
- **Shown:** the probe view's `scriptLanguages` (contracts/openapi/probe.yaml), right after `probeKind`: the names, or
  null when unknown.
- The hub does not refuse work by language yet.

## Scripts from the application's files

An application may ship its scripts as files in a folder ([docs/probe/scripts-from-files-design.md](../../docs/probe/scripts-from-files-design.md)). Every SDK reads the folder the same way, checked by
`contracts/test-vectors/probe-script-files.json`.

| Setting | Java | Node | Python | Environment |
|---|---|---|---|---|
| The folder | `egradx.probe.scripts.location` (`classpath:probe-scripts/`, `file:/srv/scripts/` or a plain path) | `createProbeService({ scripts: { location } })` (a path or `file:` URL) | `ProbeOptions(scripts_location=...)` (a path or `file:` URL) | `EGRADX_PROBE_SCRIPTS_LOCATION` (read by the Java and Python SDKs; in Node, by the application, as OIM's `config.ts` does) |

Unset, there is no folder and nothing is synced. Node and Python refuse a `classpath:` location.

**The folder:**
- A script is a file at the top of the folder named `<name>.js` (JavaScript) or `<name>.py` (Python). `<name>` is
  1 to 128 letters, digits, dots, dashes or underscores, as for any script.
- `<name>.json` beside it holds its settings, all optional:
  [script-settings.schema.json](script-settings.schema.json). An unknown key is refused.
  - `language` overrides the extension's.
  - `description` is shown in the screens.
  - `stopScript`, `resources` and `libraries` are paths to files in a **subfolder** (`stop/ping.py`,
    `data/hosts.txt`, `lib/util.jar`): relative, with `/`, never the folder itself, never `..`. So no attachment is
    ever taken for a script. Resources and libraries are attached under their file names, in the order given.
  - `retainClassloader` is as for any version.
  - `work` holds the default work options (below).
- Files starting with `.`, other files at the top (such as a README) and subfolders' own files are not scripts.
- The folder is refused as a whole, with one message naming the file, when any of it is wrong: two scripts with one
  name, a `.json` without a script, an empty script, settings that are not a JSON object or break the schema, an
  attachment path outside a subfolder or missing. The vectors pin the messages, word for word.

**The source hash** decides whether a sync adds a version. It is the SHA-256, in hex, of this UTF-8 text, one line
per item, each ending with `\n`:

```
egradx-probe-script-files/v1
script <sha256 of the script file's bytes>
settings <sha256 of the .json file's bytes, or - when there is none>
<kind> <path as written in the settings> <sha256 of its bytes>      once per attachment
```

`<kind>` is `stop_script`, `resource` or `library`, in that order: the stop script, then the resources and the libraries
as the settings list them. Any byte that changes in any of these files changes the hash.

**Syncing:**
- **Which organizations:** every organization that has a probe cluster, at startup and when a sync is asked for. A new
  cluster syncs its organization at once, so an organization's first cluster brings the scripts. The app's scripts are the same for every
  tenant.
- **Once per change:** each script is synced in one transaction. It takes the script's row lock, or creates the row,
  which the unique name index allows only once. Then it compares the source hash with
  `egradx_probe_script.files_sha256` (V6). It adds a version only when they differ, and then stores the new hash. The
  current version may be one a person registered since: the file version wins again only when the file changes.
- **A version from the files** has `from_files` set, its `description` and its `work_defaults`. It is audited as
  `probe.script.registered` with `source: files`, by the system actor `application`, or by the person who asked for
  the sync.
- **On demand:** `POST /egradx/probe/scripts/sync-files` (`egradx.probe.script.manage`) syncs the caller's organization.
  It answers each script's name, version and `registered` or `unchanged`. Each SDK also has a method for all
  organizations, or for one.

**Default work options** (`work` in the settings; also on any version registered by code): `kind`,
`runTimeoutSeconds`, `deliverWithinSeconds`, `runOffline` and `parameters`. When work names the script, by REST or from
code, the current version's defaults fill what the work leaves out. `parameters` are merged under the work's own: a
key the work gives wins.

## Work sent by the application

The application sends work and registers scripts from its own code, with no person signed in:

| | Java | Node | Python |
|---|---|---|---|
| Send | `EgradxProbeWork.send(organizationId, WorkRequest)` | `service.work.send(organizationId, request)` | `await service.work.send(organization_id, request)` |
| Register | `EgradxProbeScripts.register(organizationId, ScriptRequest)` | `service.scripts.register(organizationId, request)` | `await service.scripts.register(organization_id, request)` |
| Sync the folder | `EgradxProbeScripts.syncFiles()` / `syncFiles(organizationId)` | `service.scripts.syncFiles(organizationId?)` | `await service.scripts.sync_files(organization_id=None)` |

The first argument is an organization's id (a `UUID` in Java and Python, a string in Node) in place of the signed-in
caller.

- **No permission check.** The code is the application's own, so the trust is already there.
- **The same ownership checks as REST:** the cluster must be the organization's, and the probe must be in that
  cluster; otherwise the answer is "not found". With no cluster given, the probe's own cluster is used.
- **Audited** as `probe.work.sent` or `probe.script.registered` by the system actor `application`. That is the
  `SYSTEM` actor of egradx-core, as egradx-auth's `runAs` system callers are recorded. `created_by` is null.

## Secrets kept sealed until the work is sent

An application that accepts a request now and sends its work later (a playbook whose later steps log in, for example)
keeps the work's secrets sealed with egradx-secrets meanwhile, and names the credential instead of carrying the values:

| | Java | Node | Python |
|---|---|---|---|
| Name it | `WorkRequest.withSecretsRef(name)` (or the `SecretsRef` component) | `secretsRef: { name }` | `secrets_ref=SecretsRef(name=...)` |
| Store it | `EgradxCredentials.put(org, name, kind, secret, metadata)` | `credentials.put(...)` | `await credentials.put(...)` |

- **Opened at send.** `send` opens the credential of that name in the work's organization, uses its values as the
  work's `secrets` (sealed again for the probe, as any work's), and **deletes the credential whether the send worked
  or not**. The application never holds the values between accepting the request and sending the work.
- **A credential that is gone** refuses the send ("Not sent: the sealed secrets ... are no longer there",
  `INVALID_REQUEST`): nothing is sent without its secrets.
- **Not with `secrets`:** a work carries one or the other (`INVALID_REQUEST`). The credential is deleted all the same.
- **The application's API only.** REST takes no `secretsRef`: a caller of the REST path could otherwise have any
  credential of the organization opened and sent to a script of its choosing.
- **egradx-secrets must be running** (Java `egradx.secrets.enabled=true`; Node and Python: the service is given a
  credential store). Otherwise a work naming one is refused, saying so.
- **Not the probe's `$secretRef`** (see "Secret references"): that one is resolved on the probe from a vault as each
  run starts; `secretsRef` is opened by the service, once, from the application's own sealed credentials.

## Token lifetimes

- **The range:** an enrolment token's, cluster token's or activation key's lifetime is at least 5 minutes, and at most
  the hub's maximum.
- **The maximum:** 90 days by default. The application may raise it to at most 365 days, in whole days. Java:
  `egradx.probe.tokens.max-lifetime`; Node: `createProbeService({ tokens: { maxLifetimeDays } })`; Python:
  `ProbeOptions(tokens=ProbeTokenSettings(max_lifetime_days=...))`;
  environment, in every SDK: `EGRADX_PROBE_TOKENS_MAX_LIFETIME=180d` (Node and Python also take a bare `180`).
- **Refused at startup:** a larger or partial-day maximum, or a default enrolment or activation lifetime longer than the
  maximum.
- **The message**, word for word in every SDK: `The token's lifetime must be between 5 minutes and 90 days.` The
  number is the maximum in days, and `1 day` when it is one.
- **`GET /egradx/probe/limits`** (`egradx.probe.view`) gives the screens the numbers in seconds:
  `minTokenLifetimeSeconds`, `maxTokenLifetimeSeconds`, `defaultTokenLifetimeSeconds` and
  `activationKeyLifetimeSeconds`.
- **What a lifetime is:** the deadline to use the token. A probe that has enrolled stays enrolled; its keys don't
  expire.

## Errors

A refused call ends as every EGRADX gRPC error does ([../grpc/README.md](../grpc/README.md)): the status below, the
code in the `egradx-error-code` trailer, the error envelope in `egradx-error-bin`. The codes are `ProbeErrorCode` in
`contracts/schemas/error-codes.json`. `Close.code` uses the same codes on an open stream.

| Code | gRPC status |
|---|---|
| `PROBE_MESSAGE_REFUSED` | `UNAUTHENTICATED` |
| `PROBE_ENROLMENT_TOKEN_INVALID` | `UNAUTHENTICATED` |
| `PROBE_CHALLENGE_INVALID` | `UNAUTHENTICATED` |
| `PROBE_SESSION_INVALID` | `UNAUTHENTICATED` |
| `PROBE_SESSION_ENDED` | `PERMISSION_DENIED`: the probe stops (see "Stopping and enrolling again") |
| `PROBE_SESSION_ACTIVE` | `FAILED_PRECONDITION` |
| `PROBE_DISABLED` | `PERMISSION_DENIED`: the probe stops |
| `PROBE_DEVICE_CHANGED` | `PERMISSION_DENIED` |
| `PROBE_ACTIVATION_KEY_INVALID` | `UNAUTHENTICATED` |
| `PROBE_NOT_ONLINE` | Not sent to probes: HTTP 409 to whoever sends lightweight work when no suitable probe is connected |
| `PROBE_FILE_REFUSED` | `FAILED_PRECONDITION`: the probe records the refusal in `RunFile.error` and does not send the file again |
| `PROBE_CAPABILITY_MISSING` | Not sent to probes: HTTP 409 to whoever sends work whose script declares needs no probe of the cluster has or is assigned (from step 7c) |
| `PROBE_PACK_INVALID` | HTTP 422 for an upload (from 7c); on a probe, the pack's install state names the reason ("Packs") |
| `PROBE_PACK_UNTRUSTED` | HTTP 422 for an upload (from 7c); likewise |
| `PROBE_PACK_NOT_ALLOWED` | HTTP 403 (from 7c); `PackRequestAnswer.code` for a probe window's request |
| `PROBE_RELAY_REFUSED` | `PERMISSION_DENIED`: the hub refused a call carried by a relay probe (relay mode off, the relay not connected or disabled, or the caller in another organisation); also `Close.code` on a relayed stream cut when relay mode goes off. The probe waits for a person ("Listener ports and relay mode") |
| `PROBE_RELAY_SOURCE_REFUSED` | `PERMISSION_DENIED`, from the relay probe itself: the caller's address is not in the relay's allowed sources, or the call came through another relay already |
| `PROBE_RELAY_FULL` | `RESOURCE_EXHAUSTED`, from the relay probe: it carries as many streams as its limit allows; the probe tries again with backoff |
| `PROBE_RELAY_OFFLINE` | `UNAVAILABLE`, from the relay probe: it is not connected to the hub just now; the probe tries again with backoff |
| anything unexpected | `INTERNAL`, with `INTERNAL_ERROR` |

## Packs

Capability packs (docs/probe/capability-packs-design.md): signed files that add capabilities (SSH, SNMP, Python, an
application's own) to a probe, which always gets them from its hub. Step 7a fixed the contract and the checking
library, step 7b the probe loader (probes/egradx-probe-core), and step 7c the Java hub (sdks/java/egradx-probe-service;
Node and Python follow, matching docs/probe/7c-hub-notes.md); the screens (7d) follow. The vectors,
`contracts/test-vectors/probe-pack-signing.json`, pin every rule below, with the exact words of each refusal, and every
SDK passes them (Java `com.egradx.probe.protocol.pack`, Node `@babulvaibhav/egradx-probe-service` `EgradxProbePacks`,
Python `egradx.probe_service.packs`). `egradx-pack` (probes/egradx-pack-tool) makes keys and builds, signs and verifies
packs with the Java library.

**The file**, `<id>-<version>.egpack`, is a zip: `pack.json` (the manifest, `pack-manifest.schema.json`), `pack.sig`,
and every other file listed in the manifest's `files` with its SHA-256 and size. It is read by its central directory,
the same way in every SDK:

- **The zip:** the end record must end the file; its central directory must sit right before it; no zip64 (sizes and
  offsets of `0xFFFF…`), no encryption (flag bits 0 and 6), methods stored (0) or deflated (8) only; a stored entry's
  two sizes equal. Each entry's local header must name the same method and name as the directory; its data must lie
  before the directory, inflate to exactly the listed size and have the listed CRC-32. Else `not_a_pack`.
- **The limits,** from the directory, before anything is inflated: at most 4,096 entries; at most 2,000 files
  (entries other than `pack.json`, `pack.sig` and folders); 512 MiB unpacked in all; `pack.json` at most 64 KiB,
  `pack.sig` at most 4 KiB. Else `too_large`.
- **The names,** read byte for byte as ISO-8859-1: each a path of parts made of ASCII letters, digits and `_ + @ = ~ -`,
  with dots only inside a part (so no `.`, `..`, hidden or trailing-dot names, no drive letter, colon, backslash,
  space, empty part or leading `/`), at most 240 characters; a folder entry (ending `/`) holds nothing; an entry made on
  Unix is a plain file or folder, never a link. Else `bad_path`. Then no two names equal ignoring ASCII case
  (`case_clash`, naming the later one), and no file where another entry needs a folder (`bad_path`).
- **Then, in order:** `pack.json` there (`no_manifest`); `pack.sig` there (`not_signed`); `pack.sig` readable
  (`bad_signature`); its key trusted ("Pack signing and trust"); the signature valid (`bad_signature`); the manifest
  valid (`bad_manifest`, its detail the JSON pointer of the fault); the manifest's `publisher.keyId` the signer's
  (`key_mismatch`); an `egradx.*` id only with an EGRADX key (`reserved_id`); every file entry listed (`unlisted_file`);
  every listed file there (`missing_file`) with its size and SHA-256 (`changed_file`).

**JSON** (`pack.json`, `pack.sig`, the public key file) is read strictly: UTF-8 without a byte order mark, RFC 8259
only (no NaN or Infinity, nothing after the value), no key twice in an object, an object at the top. Lengths count
Unicode code points. A whole number is a number whose IEEE double value is whole (`1024.0` is 1024).

**The manifest** is checked field by field in one order, so every SDK names the same first fault: in each object an
unknown key (in the file's order), then a missing required key, then each key's value in the schema's order; the
checks across fields last (the icon and each sample's files listed, the icon at most 64 KiB, `load: restart` when a
file is under `native/` or `scriptLanguages` isn't empty).

**Versions** are `MAJOR.MINOR.PATCH` with an optional `-prerelease`, no build metadata, ordered as Semantic Versioning
2.0 orders them, numbers of any length. A range (`requiresCore`, `requires[].version`) is comparisons (`>=`, `>`,
`<=`, `<`, `=`) joined by single spaces, all of which must hold, compared plainly: `>=1.0.0 <2.0.0` holds for
`2.0.0-rc.1`. A probe refuses a version lower than the highest it ever activated unless the plan pins it
(`older_version`, `PROBE_PACK_NOT_ALLOWED`).

**Refusals** carry a reason, an error code (`PROBE_PACK_INVALID` for the file, `PROBE_PACK_UNTRUSTED` for
`unknown_key`, `retired_key`, `blocked_key` and `reserved_id`, `PROBE_PACK_NOT_ALLOWED` for the probe's and cluster's
rules), a detail (the file, key id, pack id or JSON pointer) and the words people see, the same in the hub's API, the
screens, the probe window, `doctor` and the run log.

**On the stream** (gateway.proto): `Hello.packs`, `capabilities`, `packs_supported`, `migrated_from`; `PackPlan`
(acknowledged) after `Welcome` and on every change; `PacksReport` (acknowledged, sent again after a reconnect),
`PackProgress` (best effort), `PackRequest` and `PackRequestAnswer`, `CatalogueRequest` and `PackCatalogue`,
`RestartRequest`; `FetchPack` downloads a planned pack in `FilePart` pieces from an offset; `FileStart.purpose` `"pack"`
uploads a pack installed from a file. The REST API is in `contracts/openapi/probe.yaml` (tag "Probe packs"); the
tables are `contracts/db/postgresql/probe/V8__probe_packs.sql`, `V9__probe_pack_hub.sql` and `V10__probe_migrated_from.sql`.

**A probe upgraded to the light probe** (step 7e) says in every hello what it had built in before (`Hello.migrated_from`:
`ssh`, `snmp`, ...). The first time a hub sees a capability there it keeps it (`egradx_probe.migrated_from`, the probe
view's `migratedFrom`) and assigns the probe the EGRADX pack `capabilities.json` names for it, with origin `migration`,
when the organization's catalogue has one and neither the probe nor its cluster has it assigned already.

**The hub's side** (docs/probe/7c-hub-notes.md has every rule and word): a plan's `revision` goes up exactly when what it
names changes (its SHA-256, serialised with revision 0, differs from the last one's), and once more for an
administrator's **Retry**, since a probe tries a version that failed again only on a higher revision. The plan is sent
after `Welcome` (only to a probe whose hello said `packs_supported`) and whenever it changes; `script_packages` holds
`capabilities.json`'s EGRADX packs and every catalogue pack's `scriptPackages`. `CatalogueRequest` is always answered,
with no packs while the cluster's "Local staff may add packs from the catalogue" is off. A `PackRequest` is
acknowledged, then answered, then the plan follows. `FileStart.purpose` `"pack"` uploads in parts of 4 MiB; the
`stored_file_id` is the file id, which `PackRequest.file_id` names. `Work.needs` carries the script's declared needs;
a run whose needs aren't active fails at once with `RunFinished.error_code` `capability_missing` (`error_detail`: the
missing ones, comma-joined), and a run that reached for a class of a missing pack with `pack_missing` (`error_detail`:
the pack id).

**A probe that didn't come back after restarting.** To install a restart pack, or after Restart now, the probe reports
`PacksReport.draining` true, finishes its running work, then exits with code 12 and relies on what runs it (the Windows
service, systemd's `RestartForceExitStatus=12`, the tray, a container's restart policy) to start it again; its next
hello sets `draining` back to false. The probe view (REST and the live `probe` event) carries `restartOverdue`: true
when the probe is `active`, not stopped (`stoppedReason` null), `draining`, not `connected`, and was last seen at least
the grace period ago (`lastSeenAt + grace <= now`). The grace period is the hub's `egradx.probe.packs.restart-grace`
(`EGRADX_PROBE_PACKS_RESTARTGRACE`), 3 minutes by default: a restart normally takes under a minute, and 3 minutes
covers a slow start plus the probe's longest wait between reconnect attempts (1 minute). The hub that held the probe's
stream sends a `probe` event again just after the grace period, so a screen left open shows the warning; the probe's
reconnect clears it. `contracts/test-vectors/probe-restart-overdue.json` pins the rule. The screens say "<probe> didn't
come back after restarting. Check the service on that machine (EgradxProbe on Windows, egradx-probe on Linux), or start
it from its tray."

**Changing some of a pack's settings.** `EgradxProbePacks.updateSettings(caller, target, packId, changes, remove)`
(Node `updateSettings`, Python `update_settings`) merges `changes` into the target's own assignment: a null value
removes a setting, as naming it in `remove` does; the version, the pin and every setting not named stay as stored, and
the sealed secret settings are opened (and sealed again) only when a secret one is named and changes. A probe without
its own assignment gets one made from its cluster's (version, pin and settings, the sealed secrets carried over byte for
byte), origin `admin`. Each name must be a setting of the manifest's form (of the assigned version, else the latest)
and each value of its type (`integer` a whole number, a boolean never a number), within its `enum`, `minimum`,
`maximum` and `pattern`; nothing to change, an unknown name, a wrong value or an excluded pack is a validation error
(400). It is audited as `probe.pack.settings_changed` with the setting names only (`details.settings`, sorted, and
`createdForProbe`), never values, and the probes' plans are refreshed. `assign` (a whole assignment) is unchanged.
`contracts/test-vectors/probe-pack-settings.json` ("merge") pins the merge.

**Pack settings in effect.** For each pack it has loaded, a probe reports `InstalledPack.settings` with
`settings_reported` true: one `PackSetting` per setting the manifest declares, in its order, with the value as the pack
reads it (the manifest's default, the app's settings and secrets, then the probe owner's `<packId>.<name>` on top),
`source` `default`, `app` or `owner` (the owner set it on the probe, overriding the app's) and `set`; a secret setting's
value is never sent, only `set`. Settings the manifest doesn't declare are not reported. The hub keeps the last report
per pack (`egradx_probe_pack_install.effective_settings`, `V12__probe_pack_settings.sql`), dropping any secret value,
and shows it as the install view's `effectiveSettings` (REST `PackInstall.effectiveSettings`); null when the probe
doesn't report settings (it predates them, or hasn't loaded the pack). Vectors: "effective" (the probe) and "hubView"
(the hub).

**Pack assignment events.** Every change to an assignment (assigned or replaced, settings changed, removed, including a
probe window's add and remove) is published as `egradx.probe.pack.assignment.changed.v1`
(`contracts/events/schemas/`) through egradx-platform-events, in the transaction that saves the change, so it is sent
only once committed; subject and ordering key `<clusterId or probeId>/<packId>`. The data is the assignment as it is now
(its settings that are not secret, the names of the secret ones it holds, the names a settings change named, who and
when); never a secret value. On by default (`egradx.probe.packs.events`; Node and Python `packs.events`); nothing is
published when the application has no event publisher.

## Pack signing and trust

- **Keys** are Ed25519, kept as their raw 32 bytes. A **key id** is base64url (no padding) of SHA-256 of the public key.
- **What is signed** is the UTF-8 text `egradx-pack/1` LF key id LF the hex SHA-256 of `pack.json`'s exact bytes (no
  final LF). The manifest's `files` covers everything else.
- **`pack.sig`** is `{"schema":"egradx-pack-signature/1","keyId":"…","signature":"…"}` and LF, the signature base64url
  (86 characters). Read, it must have exactly those three keys.
- **The public key file** (`egradx-pack keygen`'s `.public.json`, and what the app's settings list) has exactly
  `schema` (`egradx-pack-publisher/1`), `keyId`, `name` (1 to 100 characters) and `publicKey` (base64url); the key id
  must be the key's. The private key is PKCS #8 PEM, encrypted with PBES2 (PBKDF2-HMAC-SHA256, AES-256-CBC) unless made
  with `--no-passphrase`; it never goes to a hub or a probe.
- **The EGRADX keys** are set in one place, `egradx-publishers.json` here: `keys` (each a public key file as below), which
  every probe and hub SDK builds in as origin `egradx`, and `blocked`, EGRADX keys every probe and hub refuses (a retired
  key, such as the development key in a release). This workspace's key is the EGRADX development key
  (docs/probe/release-key.md).
- **Trust:** each trusted key has an origin (`egradx`, `app`, `owner`) and a status (`active`, `retired`, `blocked`),
  and key ids may be blocked without the key. A blocked key is refused everywhere (`blocked_key`); an unknown key is
  refused (`unknown_key`); a retired key's packs stay valid on probes but are refused at import (`retired_key`); only an
  `egradx` key may sign an `egradx.*` pack (`reserved_id`).
- **Key statements** (`PackPlan.key_statements`): the text, LF, then the base64url signature. A rotation,
  `egradx-pack-key-rotation/1` LF old key id LF new key id LF new public key (base64url), is signed by the old key; a
  revocation, `egradx-pack-key-revocation/1` LF key id, by the key it revokes. The new key id must be the new key's
  and differ from the old.

## Capabilities

`capabilities.json` lists the capability names EGRADX knows, with the words the screens use, what every probe has
(`base`: `javascript`, `ping`), what a probe older than packs is treated as having (`generalProbe`, plus `python` when
its script languages list Python), and the access ids a manifest's `access` entries may use. A script declares what it
needs; nothing is guessed from its content. The hub sends work to the online probes that aren't draining and have
every declared need (for standard work, a need of a pack assigned and not active yet counts, and the work waits),
fewest runs first, then least heap, then lowest id; a script with no needs may go to any probe. Needs no probe of the
cluster has or is assigned refuse the work with `PROBE_CAPABILITY_MISSING`.

## ITSM results

The ITSM example pack (`oim.itsm`, probes/packs/egradx-pack-itsm) gives scripts `itsm`; what its calls return is pinned
here, so an app reads it the same whatever backend it runs on:

- **`itsm-ci.schema.json`**, `egradx-itsm-ci/1`: `itsm.inventory()` and `itsm.discover()`. One document: `collectedAt`,
  `collector` (`pack`, `version`, `method` `inventory` or `discovery`, `host`), `scope` (`this-machine`,
  `remote:<host>`, `range:<range>`), `records` (each `id`, `type` `computer`/`software`/`service`/`network-device`,
  `name`, `attributes`, and `relations` `installed-on`/`runs-on` to another record's `id`), `notes` (plain words about
  what couldn't be read) and, for discovery, `stats`. Ids are stable across runs.
- **`itsm-check.schema.json`**, `egradx-itsm-check/1`: `itsm.check()`. `status` `ok`, `warning` or `failed`, a
  `summary`, what was `measured`, and a suggested `ticket` (`summary`, `priority` `critical`/`high`/`medium`/`low`,
  `description`), null when ok. The probe never talks to an ITSM tool.

The pack is signed with an app's publisher key (OIM's), not an EGRADX key, so its id is not `egradx.*`. The names
`capabilities.json` gives the `itsm.*` capabilities stay; a hub names the pack that provides them from its catalogue.

## Discovery, NetFlow and syslog, firewall results

The P2 packs (probes/packs; decisions in docs/probe/packs-p2-decisions.md) give scripts bound objects whose results are
pinned here:

- **`discovery-assets.schema.json`**, `egradx-discovery-assets/1`: the discovery pack's (`egradx.discovery`)
  `discovery.sweep()`, `discovery.fingerprint()`, `discovery.host()` and `discovery.route()`. Assets with stable ids (`ip:<address>`),
  what each was found by (`icmp`, `tcp`, `dns`, `snmp`, `ssh`, `fingerprint`), open TCP services, SNMP system details,
  and from a host inventory its operating system, addresses, listening ports and established connections. Secrets
  masked on the probe. Since 2026-12-29 (a compatible extension: `collector.method` `fingerprint`, source
  `fingerprint`, optional service fields), a fingerprint sweep's services also carry what each open port said about
  itself before any sign-in: `banner`, `product`, `version`, and `ssh`, `tls` (certificate subject, issuer, validity,
  names, SHA-256, TLS 1.3/1.2), `http` (status, Server, X-Powered-By, title), `smb` (dialect, signing, Windows version
  and names from the NTLM challenge; no sign-in is attempted), `rdp` (selected security, NLA) and `mssql` (version,
  encryption); an asset's `os` comes from SMB when it gave one. Since 2026-12-30 (compatible: `collector.method`
  `route`, an optional `path`, and `tls.starttls`), a route trace's document has no assets and a `path` (state,
  reached, the probe's source address and interface, hops with address, round-trip time and reached), and a TLS
  certificate read after STARTTLS on a mail port says which protocol.
- **`netflow-syslog.schema.json`**, `egradx-netflow-syslog/1`: the NetFlow and syslog pack's
  (`egradx.netflow-syslog`) `netflowSyslog.drain()`. Parsed syslog messages, flow summaries per minute, counters for
  everything received and dropped, and each listener's state (`setBy`: `app` once the probe holds the app's plan of
  listening ports, whose names are `syslog-udp`, `syslog-tcp`, `syslog-tls`, `netflow` and `ipfix`; `pack-settings`
  with a hub that sends no plan).
- **`firewall-rules.schema.json`**, `egradx-firewall-rules/1`: the firewall pack's (`egradx.firewall`)
  `firewall.read()`. One device's rules in the normalised model (objects expanded), a SHA-256 of them, the device's
  change log, and the changes since the previous read. The same document for every vendor the pack reads (FortiGate,
  and since 2026-12-30 PAN-OS, Cisco FMC, Check Point, Sophos and SonicWall; `device.vendor` says which); rules gained
  two optional fields then, `section` and `applications`, so older documents stay valid.

Their capabilities, `discovery`, `netflow`, `syslog` and `firewall`, are not yet in `capabilities.json` (names outside
it are allowed); adding them, with the packs' entries, is an owner decision (docs/probe/packs-p2-decisions.md).

The HTTPS API pack (`egradx.http-api`, 2026-12-29) gives scripts `httpApi`, a read-only HTTPS client for management
APIs; its answers are the APIs' own documents, so no schema pins them. Its capability, `http-api`, is not yet in
`capabilities.json` (names outside it are allowed); adding it with the hub copies is an owner decision
(docs/probe/packs-p2-decisions.md, "2026-12-29").

The database pack (`egradx.jdbc`, 2026-12-30) gives scripts `jdbc`, read-only queries against PostgreSQL, MySQL,
MariaDB and SQL Server: the pack's own catalogue of metadata queries by name, and SELECT or WITH queries of a script's
own when an administrator allows them. **`jdbc-result.schema.json`**, `egradx-jdbc-result/1`, pins its answers: the
target without credentials, the server's product and version, the query's name or text, columns, rows (whole numbers
as numbers, decimals as exact text, dates as ISO 8601, bytes as `base64:`), `rowCount`, `truncated` and `truncatedBy`
(`rows` or `bytes`), `elapsedMs` and `notes`. Its capability, `jdbc`, is not yet in `capabilities.json`, and its
manifest declares the existing access id `network.scan`, as there is no database access id yet; both are owner
decisions (docs/probe/packs-p2-decisions.md, "2026-12-30").

## BACnet, Modbus, LoRaWAN, video edge and fallback alerting results

The P3 packs (probes/packs; decisions in docs/probe/packs-p3-decisions.md) give scripts bound objects whose results are
pinned here:

- **`bacnet.schema.json`**, `egradx-bacnet/1`: the BACnet pack's (`egradx.bacnet`) `bacnet` calls. Devices found by
  Who-Is (and how many answered from outside Allowed networks), a device's objects, readings per point in the order
  asked (value, status flags, quality good or bad with the error), change-of-value subscriptions and the changes they
  brought, counters for everything dropped, the shared UDP socket's state, the points held and the watchdog's failover
  events, each sent once. Its `bacnet.command()` answers `egradx-control-command/1`.
- **`control-command.schema.json`**, `egradx-control-command/1`: the answer to a guarded write or relinquish sent
  through the command path (FacilitQ's `{point, value, priority, envelope, hold, originalValue}`), shared by the BACnet
  and Modbus packs (`protocol`). `state` done, refused or failed with a `code` (writes off, not allowed, outside the
  envelope, priority not allowed, link down or unwatched, too many holds, device error, read-back mismatch), the value
  read before and after, and whether the point is held. `$defs/edgeEvent` is the `failover` event the edge watchdog
  queues when it releases the holds after losing the app, raised as a major alarm once the probe is back.
- **`modbus-points.schema.json`**, `egradx-modbus/1`: the Modbus pack's (`egradx.modbus`) `modbus.poll()` and
  `modbus.read()`. One device, one reading per point in the order asked (value scaled, raw, quality good or bad with
  the error), and the watchdog's failover events, each sent once. Its `modbus.command()` answers
  `egradx-control-command/1` (protocol `modbus`).
- **`lorawan-uplinks.schema.json`**, `egradx-lorawan/1`: the LoRaWAN pack's (`egradx.lorawan`) `lorawan.drain()` and
  `status()`. Uplinks from the network server (ChirpStack v4 MQTT or HTTP integration) with their payload, radio
  details and `decoded` data (the probe's codec, or the network server's), downlink acks, counters for everything
  received and dropped, and the connection's state; `$defs/downlink` is `lorawan.downlink()`'s answer.
- **`video-edge.schema.json`**, `egradx-video-edge/1`: the video edge pack's (`egradx.video-edge`) `videoEdge` calls.
  Discovered ONVIF cameras, a camera's details and profiles, a stream's health, evidence (snapshots and snapshot-burst
  clips with SHA-256, uploaded as run files), camera events (motion, analytics, tamper, io) with their subscriptions,
  the push port, and counters for everything dropped. No credentials appear.
- **`video-detect.schema.json`**, `egradx-video-detect/1` (2026-12-31): the video detection pack's
  (`egradx.video-detect`) `videoDetect.detect()` and `status()`. The things found in one picture (COCO label, kind,
  score, box in fractions of the picture, the zones each is in), the model with its SHA-256, the picture's size, the
  times taken, the evidence picture on request; status adds the detector's state and counters for pictures refused
  (queue full), given up (waited too long) and failed. Its capability `video-detect` and the pack are in
  `capabilities.json`.
- **`fallback-alerting.schema.json`**, `egradx-fallback-alerting/1`: the fallback alerting pack's
  (`egradx.fallback-alerting`) `fallbackAlerting.drain()` and `status()`. The alerts the probe sent on its own through
  its local channels (email, SMS, a siren), each with kind (`raised`, `repeat`, `cleared`, `test`),
  `sentWhileOffline`, `linkDownSince` and one outcome per channel, handed over once. Also the rules firing, the link,
  and counters for everything dropped or suppressed.

Their capabilities, `bacnet`, `modbus`, `lorawan`, `video-edge` and `fallback-alerting`, and the five packs are in
`capabilities.json` (2026-12-23; docs/probe/packs-p3-decisions.md, item 9).

Writing is a capability of its own (2026-12-24): `bacnet.write` and `modbus.write` ("write to ..."), provided by the
same packs, are what their `write-command` scripts need, beside `bacnet` and `modbus`, which now mean reading. A
script or an app that declares only `bacnet` or `modbus` is not taken to need, or be allowed, writes. The P2 packs'
capabilities, `discovery` (`egradx.discovery`), `netflow` and `syslog` (`egradx.netflow-syslog`) and `firewall`
(`egradx.firewall`), and the three packs are in `capabilities.json` too (docs/sdk-build/decisions-egradx-probe-service.md,
"ione follow-ups (2026-12-24)").

## Listener ports and relay mode

Some probes take traffic in: syslog and NetFlow sent to them, a camera's push events, a building controller's
notifications, and, in a DMZ, the calls of other probes that can't reach the hub themselves. The administrator sets
every such port in the app, per probe (`PUT /egradx/probe/probes/{probeId}/listeners/{name}` and
`PUT /egradx/probe/probes/{probeId}/relay`); a probe opens no port the app didn't set. Decisions and reasons:
[docs/probe/relay-listeners-decisions.md](../../docs/probe/relay-listeners-decisions.md).

- **The plan.** A probe whose `Hello.network_supported` is true gets a `NetworkPlan` (kind `network_plan`,
  acknowledged) after each `Welcome` and whenever the ports change: every enabled port, with a revision that only goes
  up. The probe keeps it in its data directory (`network-plan.pb`), so its ports open again at start while the hub is
  away. A plan with a lower revision than the one kept is acknowledged and ignored. A hub never sends a plan to a probe
  without `network_supported`; the app says the probe needs updating.
- **Ports.** `ListenerPort.owner` is a pack id or `relay`. A pack's port opens only once that pack claims it by name
  (`com.egradx.probe.packs.EgradxProbeListeners`, from `PackContext.listeners()`); a claim by another pack, or for the
  other protocol, is refused. Traffic from an address outside `allowed_sources` is dropped (TCP: the connection is
  closed at once), as are TCP connections past `max_connections` and UDP packets past `max_packets_per_second`; each
  is counted as refused. The shared checks (names, owners, ports, bind addresses, CIDR blocks, clashes) are
  `EgradxProbeListenerRules`, pinned by [test-vectors/probe-listeners.json](../test-vectors/probe-listeners.json).
- **The report.** The probe sends a `ListenersReport` (kind `listeners_report`, acknowledged) after each `Welcome` and
  whenever a port's state changes, with new counts at most once a minute, and writes the same to
  `status/listeners.json` beside `status.json` (schema `egradx-probe-listeners/1`). `listeners_allowed` and
  `relay_allowed` false mean the machine's owner turned them off (`egradx.probe.client.network.listeners` and
  `.relay`); the app shows such ports as `off_here`.
- **Relay mode.** The relay port (owner `relay`, TCP) carries every `egradx.probe.v1.ProbeGateway` call as it is,
  bytes in and bytes out, over the relay probe's own outbound connection, adding two metadata entries:
  `egradx-relay-authorization` (`Bearer` and the relay probe's own access token) and `egradx-relay-peer` (the address
  the call came from). A probe behind the relay needs nothing new: its hub address is the relay's
  (`http://relay-host:port`, or `https://` when the relay has a TLS key store). The hub checks the relay on every call:
  a valid access token of a probe with a live session, relay mode on for it, the probe and its cluster active, and the
  calling probe in the same organisation; otherwise `PROBE_RELAY_REFUSED`. Turning relay mode off closes the streams
  that came through it with `Close.code` `PROBE_RELAY_REFUSED`. A relay refuses a call that already carries the relay
  metadata, so relays don't chain.
- **What a relay can see.** Nothing inside the messages: every envelope is sealed to the hub or to the probe and
  signed by its sender, and the probe checks the hub's keys against the fingerprint in its enrolment token, so a relay
  can't pose as the hub. It sees envelope metadata (ids, kinds, sizes, timing), the probes' addresses, and the access
  tokens of the probes it carries (useless without the probe's keys, which sign every message). It can drop or delay
  traffic; the probes then reconnect as for any network fault.

## Secret references (2026-12-30)

A work can name a secret instead of carrying it: anywhere in `Work.parameters_json` or `Work.secrets_json`, at any
depth, an object with the one key `$secretRef` ([secret-ref.schema.json](secret-ref.schema.json)):
`{"$secretRef": {"source": "vault", "path": "omnitrace/db", "field": "password"}}`. Nothing in the protocol changes:
the hub stores and sends it as any parameter, and holds no secret.

- **The probe** resolves every reference as each run starts, through a pack that serves the source (the secret
  sources pack, `egradx.secret-sources`, serves `cyberark`, `vault` and `laps`; capability `secret-sources`), and the
  script sees the value in `serviceParameters`. Scripts also get `secrets` in every run: `secrets.get(ref)` (the object
  or the text `source:path#field`), `secrets.sources()`.
- **Values never leave the probe.** Every value resolved in a run (4 characters or more, as given and as it reads inside
  a JSON string) is replaced by `******` in the run's `result_json`, each `RunPartial.data_json`, `RunFinished.error`
  and its log lines (kept, live and in the probe's own log). Values a source marks as not secret (a LAPS account or
  expiry, a CyberArk user name or address) are left as they are.
- **A reference that can't be resolved** fails the run before the script starts: `RunFinished.status` `failed`,
  `error_code` `secret_unavailable`, `error_detail` `<source>:<reason>` with the reason one of `not_configured`,
  `not_allowed`, `not_found`, `unavailable`, `unsupported`, `no_source` (no pack here serves it), or `invalid` alone
  (a malformed reference). `error` names the reference and what to do, never a value.
- **The sources are the probe owner's**: addresses, credentials and an allow-list per source are set in the probe's
  settings, never by the app (docs/probe/packs-p2-decisions.md, "2026-12-30").
- [test-vectors/probe-secret-refs.json](../test-vectors/probe-secret-refs.json) pins parsing, what counts as a
  reference, and masking.

## OT capture results (2026-12-30)

The OT capture pack (`egradx.ot-capture`, capability `ot-capture`) reads capture files of a SPAN or mirror port and
returns `egradx-ot-capture/1` ([ot-capture.schema.json](ot-capture.schema.json)): the files read, the OT assets
(addresses, MACs, VLANs, roles, identity) and flows (functions, `writes`) seen for Modbus/TCP, S7comm and S7comm-plus,
EtherNet/IP, BACnet/IP and DNP3. It is a run result like any other; the protocol doesn't change.
