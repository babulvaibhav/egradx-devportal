# SCIM 2.0 provisioning (egradx-scim)

An organisation's identity provider (Entra ID, Okta, Google, any RFC 7643/7644 client) creates, changes and
deprovisions the organisation's users and groups in egradx-auth. Every SDK that ports egradx-scim keeps this
behaviour; [`../test-vectors/scim-filter.json`](../test-vectors/scim-filter.json) pins the filter and PATCH-path grammar.
Tables: [`../db/postgresql/scim`](../db/postgresql/scim).

## 1. Turning it on and connecting a provider

- `egradx.scim.enabled=true` in an application that runs egradx-auth (the identity service).
- An organisation administrator creates a service account (egradx-auth, `/egradx/auth/my/service-accounts`) whose role
  holds `egradx.scim.provision` (every organisation's Admin role has it), makes a key, and gives the provider:
  - **Tenant / base URL:** `https://<host>/egradx/scim/v2`
  - **Secret token:** the key (`egx_...`). A client-credentials access token of the same account also works.
- The provider's service account can give only roles whose permissions it holds (egradx-auth's grant rule). Giving it
  the Admin role lets groups give any organisation role.
- Licence feature `egradx.scim` covers `/egradx/scim/**`.

## 2. Endpoints (`/egradx/scim/v2`, `application/scim+json`)

| | |
|---|---|
| `GET /ServiceProviderConfig`, `/ResourceTypes[/{name}]`, `/Schemas[/{id}]` | discovery; no key needed |
| `GET /Users?filter=&startIndex=&count=&attributes=&excludedAttributes=` | list (1-based `startIndex`; `count` default 100, at most 200) |
| `POST /Users` | 201 with `Location` and `ETag` |
| `GET`, `PUT`, `PATCH`, `DELETE /Users/{id}` | `If-Match` honoured on PUT, PATCH, DELETE (412 on a stale version) |
| `GET /Groups...`, `POST /Groups`, `GET`, `PUT`, `PATCH`, `DELETE /Groups/{id}` | as for users; PATCH answers without `members` unless `attributes=members` |

Not supported (declared in ServiceProviderConfig): bulk, sort, change password, `/Me`, `POST /.search`.

`../openapi/scim.yaml` lists these endpoints and the group-mapping API (`/egradx/scim/admin/groups`) as the library
serves them: paths, parameters, headers, statuses and the mapping API's shapes. The SCIM bodies themselves are RFC
7643/7644's (User, Group, PatchOp, ListResponse, Error) and are not redrawn there; the RFCs stay their contract. Java's
`EgradxScimOpenApiContractTest` keeps the file equal to what it serves.

Errors use the SCIM error schema: `{"schemas":["urn:ietf:params:scim:api:messages:2.0:Error"],"status":"409","scimType":"uniqueness","detail":"..."}`;
401 adds `WWW-Authenticate: Bearer`. `scimType` values: `invalidFilter`, `invalidPath`, `invalidSyntax`, `invalidValue`,
`mutability`, `noTarget`, `uniqueness`. egradx-auth's refusals map to 403 (grant rule), 409 `uniqueness`, 404, 400.

## 3. Users

| SCIM | egradx-auth |
|---|---|
| `id` | the account id |
| `userName` (unique per organisation, ignoring case) | the account's username when a new account is made |
| `emails` (primary, else first `work`, else first) | the account's email; when absent, `userName` if it is an email address; a user with neither is refused |
| `displayName`, else `name.formatted`, else `givenName familyName`, else `userName` | the account's display name |
| `active` | see deprovisioning |
| `externalId`, `name.*` | kept by egradx-scim only |
| `groups` | read-only, from the groups' members |

Other attributes (title, phone numbers, addresses, the enterprise extension) are accepted and ignored, not returned.

- **Create.** A new account is made without a password, holding the default role (`egradx.scim.default-role`,
  `Member`, made without permissions if the organisation lacks it). If an account with the email exists: when it is a
  member of the organisation it is linked (`adopted`); when it is not, the request is refused with 409 `uniqueness`
  unless `egradx.scim.adopt-other-accounts=true` and the email's domain is one of the organisation's verified SSO
  domains (egradx-auth's `egradx_sso_domain`, `verified_at` set; since 2026-12-31), which adds it to the organisation.
  Outside those domains the request is refused with 409 `uniqueness` even with the setting on, so one tenant's provider
  cannot take over another tenant's user.
- **Profile changes** (user name, email, display name) reach the account only while the organisation is the account's
  only one, so one provider never renames a person other organisations also see. The SCIM view keeps the provider's
  values either way.
- **Deprovisioning deactivates; nothing is erased.** `active=false`, or `DELETE`: when the organisation is the
  account's only one, the account is deactivated (every session ends on its next request); otherwise only its
  membership here is removed. `active=true` undoes it (membership back with the default role, account active). After
  `DELETE` the user is gone from SCIM (404) and a later `POST` with the same email links the account again.

## 4. Filters and PATCH

Filters: `eq ne co sw ew gt ge lt le pr`, `and`, `or`, `not ( )`, parentheses, value paths
(`emails[type eq "work"]`, `members[value eq "<id>"]`). Attribute names and keywords ignore case; values ignore case
except `id`, `externalId`, `members.value`, `meta.version`. An attribute the resource lacks is absent (no error).
Date strings compare as instants with `gt ge lt le`. Longest filter: 2048 characters.

PATCH: `add`, `remove`, `replace` in any case (`Replace` from Entra ID), with a path (`active`, `name.givenName`,
`emails[type eq "work"].value`, `members[value eq "<id>"]`) or without one (the value is an object of attributes, as
Okta sends). `active` accepts `true`/`false` and the strings `"True"`/`"False"`. Groups: `add` members, `remove`
members by filter, by a `value` list (Entra ID) or all, `replace` members as a whole. At most 1000 operations.

## 5. Groups give roles

A group may be mapped to one egradx-auth role, an organisation role or an app role, with a `priority` (default 100,
lower wins). A new group named like an organisation role (ignoring case) is mapped to it at once
(`egradx.scim.map-groups-by-name`, default true). Organisation administrators change mappings:

| | |
|---|---|
| `GET /egradx/scim/admin/groups` | every SCIM group: `groupId, displayName, roleId, roleName, app, priority, members` |
| `PUT /egradx/scim/admin/groups/{groupId}` `{"roleId": "<uuid>" \| null, "priority": 10}` | map, change priority, or unmap |

Both need `egradx.scim.manage` (Admin role) and answer in the egradx envelope; the administrator must be within the
role (grant rule, 403 `PERMISSION_NOT_HELD`).

How roles are worked out, for each SCIM user that is active and a member:

- **Organisation role**: once any group of the organisation is mapped to an organisation role, the user's role is that
  of their mapped group with the lowest priority (then name), or the default role when they are in none. With no such
  mapping, organisation roles are left to the administrators.
- **App roles**: for each app some group gives a role of, the same rule; a user in no such group loses their own role
  in that app. Apps no group gives a role of are left alone. Because a service account cannot hold app permissions,
  app roles are given as the system caller `scim` with exactly the permissions involved; the administrator's mapping
  (checked against them) is the authority.
- Worked out again when the user is created or reactivated, when a mapped group's members change or it is deleted,
  and for every SCIM user when a mapping changes.

## 6. ETags

`meta.version` and the `ETag` header are `W/"<n>"`; `n` starts at 1 and grows with every change of the resource
(a group's also when a member leaves by deletion). `If-Match` accepts the weak or strong form or `*`.

## 7. Audit

Besides egradx-auth's own records of every account, membership and role change: `scim.user.provisioned`
(`adopted`, `active`), `scim.user.deprovisioned`, `scim.user.reactivated`, `scim.user.deleted`, `scim.group.created`,
`scim.group.members_changed` (`added`, `removed`), `scim.group.deleted`, `scim.group.mapped` (`roleId`, `priority`).
