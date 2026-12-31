# egradx-secrets contract

Per-organisation envelope encryption and a sealed credential store. Each organisation has its own AES-256 data keys; a **key provider** wraps them under a master key that is never stored beside the data. Values are sealed into self-describing text tokens, so any SDK (Java, Node, Python) that shares the tables and the key provider opens what another sealed.

- Tables: [db/postgresql/secrets/V1__secrets.sql](../db/postgresql/secrets/V1__secrets.sql), applied with their own Flyway history table `egradx_secrets_schema_history`.
- Vectors: [test-vectors/secrets.json](../test-vectors/secrets.json).
- Off unless `egradx.secrets.enabled=true`. No REST API: applications build their own screens on the library API.

## 1. Terms

| Term | Meaning |
|---|---|
| Organisation id | A UUID, written in lower case with hyphens (`UUID.toString()` in Java). `00000000-0000-0000-0000-000000000000` (Java `EgradxSecrets.PLATFORM`) holds the deployment's own secrets. |
| Data key | 32 random bytes, an AES-256 key, one per organisation and version. Never stored or logged unwrapped. |
| Key version | 1, 2, 3, ... per organisation. The highest is current; older ones stay to open older tokens. |
| Master key | The provider's key that wraps data keys (a local file, or a Vault Transit key). |
| Base64 | Standard alphabet with `=` padding (RFC 4648 section 4), never URL-safe. |

## 2. Token format

```
egxs1:<organization id>:<key version>:<nonce>:<ciphertext>
```

| Part | Rule |
|---|---|
| `egxs1` | The format. A later format gets another prefix. |
| organization id | Lower-case UUID, exactly as `toString()` writes it. Upper case is refused. |
| key version | Decimal, no sign, no leading zero, 1 to 10 digits (`[1-9][0-9]{0,9}`). |
| nonce | Base64 of 12 random bytes, fresh for every seal. |
| ciphertext | Base64 of the AES-256-GCM ciphertext with its 16-byte tag appended (what Java's `Cipher.doFinal`, Node's `update`+`final`+`getAuthTag`, Python's `AESGCM.encrypt` give). |

- **Cipher:** AES-256-GCM, 96-bit nonce, 128-bit tag.
- **Associated data:** the UTF-8 bytes of the header `egxs1:<organization id>:<key version>`. A token relabelled with another organisation or version fails the tag check.
- **Plaintext:** any bytes; text is UTF-8.
- Base64 never contains `:`, so a token splits on `:` into exactly five parts.

### Opening a token for organisation `O`

Checks run in this order; the first that fails decides the error (section 6):

1. Five parts, prefix `egxs1`, organisation id in canonical lower case, version as above, nonce 12 bytes, ciphertext at least 16 bytes. Else `SECRET_TOKEN_INVALID`.
2. The token's organisation equals `O`. Else `SECRET_WRONG_ORGANIZATION`.
3. A row `(O, version)` exists in `egradx_secret_data_key`. Else `SECRET_KEY_VERSION_UNKNOWN`.
4. Unwrap that row's data key (section 3) and open with GCM. A tag failure is `SECRET_TOKEN_INVALID`.

## 3. Key providers

A key provider wraps and unwraps a data key. The row stores `wrapped_key` (text), `key_provider` (the provider's name) and `key_ref` (which master key). To unwrap, an SDK uses the row's `key_ref`, not its current settings. A row whose `key_provider` differs from the configured provider is `SECRET_PROVIDER_MISMATCH`.

| `egradx.secrets.provider` | Status |
|---|---|
| `local` (default) | Built: section 3.1. For Compact and single-server installs. |
| `vault` | Built: section 3.2. |
| `aws-kms`, `azure-kv`, `gcp-kms` | Names and settings reserved; not built. Start-up fails with "the `<name>` key provider is not built yet". An application may supply its own provider (Java: an `EgradxKeyProvider` bean) with its own name. |

### 3.1 local

A 256-bit master key in a JSON file, sealed with `egradx.security.crypto.passphrase` by the SDK's existing passphrase envelope (`sealText`, [test-vectors/secret-envelope.json](../test-vectors/secret-envelope.json)).

File (`egradx.secrets.local.key-file`, else `<egradx.secrets.local.directory>/master-key.json`, directory default `egradx-secrets` in the working folder):

```json
{
  "format": "egradx-secrets-master-key",
  "version": 1,
  "id": "<16 lower-case hex characters, random>",
  "createdAt": "<ISO-8601 instant>",
  "sealed": "v1:<kekSalt>:<encryptedDek>:<ciphertext>"
}
```

- `sealed` opens (with the passphrase) to the Base64 text of the 32-byte master key.
- `key_ref` is `local:<id>`; `key_provider` is `local`.
- **Wrap:** `wrapped_key` = Base64 of `nonce(12) || AES-256-GCM(master key, data key) || tag(16)`, no associated data (`EncryptionUtil.encrypt`).
- **Unwrap:** refuse when the row's `key_ref` is not this file's (`SECRET_PROVIDER_MISMATCH`), else the reverse.
- **First start:** when the file is missing and no row has `key_provider = 'local'`, make one: write `<file>.partial`, then rename it to the file without replacing (if another process made it first, use theirs). Owner read/write only where the system supports it. Log where it is and that it must be backed up together with the passphrase.
- **Missing file with local rows present:** refuse to start ("the master key file ... is missing ... Restore the file from your backup"), never make a new one.
- **Wrong passphrase:** refuse to start with a plain message.

### 3.2 vault

HashiCorp Vault's Transit engine. Settings: `uri`, `token`, `namespace` (optional), `mount` (default `transit`), `key-name` (default `egradx`), `timeout` (default 10 s, connect and read).

| Step | Request | Answer used |
|---|---|---|
| Wrap | `POST <uri>/v1/<mount>/encrypt/<key-name>` body `{"plaintext": "<Base64 data key>"}` | `data.ciphertext` (e.g. `vault:v1:...`) is `wrapped_key` |
| Unwrap | `POST <uri>/v1/<mount>/decrypt/<key>` body `{"ciphertext": "<wrapped_key>"}`, `<key>` taken from `key_ref` | `data.plaintext`, Base64 of the data key |

- Headers: `X-Vault-Token: <token>`, `X-Vault-Namespace: <namespace>` when set, `Content-Type: application/json`.
- `key_ref` is `vault:<mount>/<key-name>`; `key_provider` is `vault`. A `key_ref` under another mount is `SECRET_PROVIDER_MISMATCH`.
- A 400 to decrypt is `SECRET_PROVIDER_MISMATCH` (altered, or another key). Any other non-2xx, a timeout or no connection is `SECRET_PROVIDER_UNAVAILABLE`. Messages name the status, never the token.
- Vault's own key rotation is Vault's business: its ciphertexts carry their version.

### 3.2.1 Signing in to Vault

`egradx.secrets.vault.auth.method` picks where the `X-Vault-Token` comes from. Production should use `approle` or
`kubernetes`, so no long-lived token sits in the settings (HashiCorp production hardening).

| Method | Sign-in request | Settings |
|---|---|---|
| `token` (default) | none: `egradx.secrets.vault.token` is sent as is, never renewed | `token` |
| `approle` | `POST <uri>/v1/auth/<mount>/login` body `{"role_id": "...", "secret_id": "..."}` | `auth.mount` (default `approle`), `auth.role-id`, `auth.secret-id` or `auth.secret-id-file` |
| `kubernetes` | `POST <uri>/v1/auth/<mount>/login` body `{"role": "...", "jwt": "<service-account token>"}` | `auth.mount` (default `kubernetes`), `auth.role`, `auth.jwt-file` (default `/var/run/secrets/kubernetes.io/serviceaccount/token`) |

- The sign-in sends `X-Vault-Namespace` when set, and no token. A leading `auth/` or slashes in `auth.mount` are dropped.
- The answer's `auth.client_token` is the token; `auth.lease_duration` (seconds) and `auth.renewable` drive renewal.
  A lease of 0 never expires.
- The first sign-in happens at the first Transit call, not at start-up (the static token is not checked at start either).
- Files (`auth.secret-id-file`, `auth.jwt-file`) are read again at each sign-in, so a rotated file is picked up.
  Secrets are never logged and never appear in a message.
- **Renewal:** before a Transit call, once two thirds of the lease have passed, a renewable token is renewed with
  `POST <uri>/v1/auth/token/renew-self` (body `{}`, the token in `X-Vault-Token`); the answer's `auth.lease_duration`
  starts a new lease. The SDK signs in again instead when the token is not renewable, when Vault refuses the renewal
  (any 4xx), or when the renewed lease is a third of the sign-in lease or less (the token is near its max TTL). If Vault
  cannot be reached for a renewal, the current token is used while its lease lasts.
- **Expiry:** at or after the end of the lease, the SDK signs in again.
- **403 to a Transit call** with a signed-in token: sign in again once and repeat the call; a second refusal is
  `SECRET_PROVIDER_UNAVAILABLE`.
- A refused sign-in (any non-2xx) or no connection is `SECRET_PROVIDER_UNAVAILABLE` (503); the message names the method,
  the path and the status, e.g. `Vault at <uri> refused the approle sign-in at auth/approle/login (400). Check
  egradx.secrets.vault.auth.role-id and the secret id.`
- Missing settings fail at start-up: `egradx-secrets: the vault key provider needs egradx.secrets.vault.auth.role-id.`
  (`auth.role` for kubernetes); an approle without a secret id or file; an unknown method
  (`... Use token, approle or kubernetes.`). An unreadable or empty file fails at sign-in with a plain message naming
  the setting.

## 4. Data keys

`egradx_secret_data_key (organization_id, version, wrapped_key, key_provider, key_ref, created_at)`, primary key `(organization_id, version)`.

| Step | Statement |
|---|---|
| Current | `SELECT ..., (:days > 0 AND created_at < now() - make_interval(days => :days)) AS stale FROM egradx_secret_data_key WHERE organization_id = :org ORDER BY version DESC LIMIT 1` |
| One version | `SELECT ... WHERE organization_id = :org AND version = :version` |
| New version | `INSERT INTO egradx_secret_data_key (organization_id, version, wrapped_key, key_provider, key_ref, created_at) VALUES (:org, :version, :wrapped, :provider, :ref, now()) ON CONFLICT (organization_id, version) DO NOTHING` |

- **Encrypt:** read the current row with `:days = egradx.secrets.rotation.data-key-days` (default 90). None: make version 1. Stale: make version `current + 1`. Then read the current row again and seal with it: when two replicas race, one insert wins and both use the winner's key. Ages use the database's clock.
- **Rotation is lazy:** only an encrypt makes a new version. `0` never rotates. Older versions are never deleted by the library.
- **Rotate now** (Java `rotate(org)`): make `current + 1` whatever its age.
- **Rewrap:** open a token, and seal its plaintext with the current key (rotating first when due); a token already on the current version is returned unchanged.
- **Cache:** an SDK may keep unwrapped data keys in memory for `egradx.secrets.cache.ttl` (default 10 minutes; 0 keeps none). Never log or persist them.

## 5. Credential store

`egradx_secret_credential (id, organization_id, name, kind, sealed_value, metadata, created_at, updated_at)`, unique `(organization_id, name)`.

- `name`: 1 to 200 characters, unique within the organisation (paths such as `switch-01/snmp` or `erp/sap` are fine). `kind`: 1 to 100 characters, the application's own word (`snmp-v3`, `oauth-client`, ...).
- **Secret:** a map of text to text, serialised as a compact JSON object (UTF-8, keys sorted, no spaces: `{"password":"s3cr3t","username":"admin"}`), then sealed as one token (section 2) with the organisation's data key. Null keys or values are refused. Readers must accept any key order and any valid JSON escaping.
- **Metadata:** a map of text to text stored in clear as JSONB. It must hold nothing secret.
- **Put** (add or replace): `INSERT ... ON CONFLICT (organization_id, name) DO UPDATE SET kind, sealed_value, metadata, updated_at = now()`; `created_at` stays.
- **Get:** opens `sealed_value` for the organisation asked; none: empty / not found.
- **List** (all, or one kind): name, kind, metadata and times, ordered by name; never values.
- **Delete:** by organisation and name.
- **Rewrap all** (Java `EgradxCredentials.rewrap(org)`): rewrap each `sealed_value`; update only rows whose value did not change meanwhile (`WHERE id = :id AND sealed_value = :before`).

## 6. Errors

The error envelope ([schemas/error.json](../schemas/error.json)). Messages never contain a key, token or secret.

| Code | Status | When |
|---|---|---|
| `SECRET_TOKEN_INVALID` | 400 | Not a token, or altered, or relabelled (tag check fails) |
| `SECRET_WRONG_ORGANIZATION` | 403 | The token belongs to another organisation |
| `SECRET_KEY_VERSION_UNKNOWN` | 400 | The organisation has no such data key version |
| `SECRET_PROVIDER_UNAVAILABLE` | 503 | The key provider could not be reached or refused |
| `SECRET_PROVIDER_MISMATCH` | 500 | The data key was wrapped by another provider or master key |
| `INVALID_REQUEST` | 400 | A bad argument (blank name, missing organisation, ...) |

## 7. Configuration

| Property | Default | Meaning |
|---|---|---|
| `egradx.secrets.enabled` | `false` | Turns the library on |
| `egradx.secrets.provider` | `local` | `local`, `vault`; `aws-kms`, `azure-kv`, `gcp-kms` reserved |
| `egradx.secrets.rotation.data-key-days` | `90` | Age at which the next encrypt makes a new version; `0` never |
| `egradx.secrets.cache.ttl` | `10m` | How long unwrapped data keys stay in memory |
| `egradx.secrets.local.directory` | `egradx-secrets` | Folder for `master-key.json` |
| `egradx.secrets.local.key-file` | | An explicit master-key file |
| `egradx.security.crypto.passphrase` | | Seals the local master key (shared with the rest of the SDK) |
| `egradx.secrets.vault.uri`, `.token`, `.namespace`, `.mount`, `.key-name`, `.timeout` | `transit`, `egradx`, `10s` | Vault Transit |
| `egradx.secrets.vault.auth.method` | `token` | `token`, `approle` or `kubernetes` (section 3.2.1) |
| `egradx.secrets.vault.auth.mount` | the method's name | The auth method's path in Vault |
| `egradx.secrets.vault.auth.role-id`, `.secret-id`, `.secret-id-file` | | AppRole sign-in |
| `egradx.secrets.vault.auth.role`, `.jwt-file` | `/var/run/secrets/kubernetes.io/serviceaccount/token` | Kubernetes sign-in |
| `egradx.secrets.aws-kms.key-id`, `.region` | | Reserved |
| `egradx.secrets.azure-kv.vault-url`, `.key-name` | | Reserved |
| `egradx.secrets.gcp-kms.key-name` | | Reserved |
| `egradx.secrets.schema.migrate` | `true` | Apply the tables at start-up |

## 8. Vectors

[test-vectors/secrets.json](../test-vectors/secrets.json):

- `keys`: the data-key table after unwrapping. Load it as rows with any provider and open tokens against it.
- `seal`: sealing `plaintext` with that key and the given `nonce` must give `token` exactly; opening `token` must give `plaintext`. `aad` is the associated data.
- `refuse`: opening `token` for `organizationId` must fail with `error`, following the order of section 2.
- `credential`: a secret map and the exact JSON it is sealed as.
- `localProvider`: a master-key file; with `passphrase` it opens to `masterKey`, and `wrappedKey` unwraps with it to `dataKey`.
