# egradx-i18n contract

Translated text for the server (messages, emails, PDFs) and the web client (i18next with ICU), from one set of bundles with shared keys (ADR-021). Vectors: [test-vectors/i18n-messages.json](../test-vectors/i18n-messages.json), [test-vectors/i18n-locales.json](../test-vectors/i18n-locales.json). HTTP API: [openapi/i18n.yaml](../openapi/i18n.yaml). No database.

## 1. Bundles

- A bundle is a UTF-8 JSON file `i18n/<namespace>/<locale>.json` on the classpath (Java), in the package (Node) or package data (Python). A library ships its own namespace (`approvals`); an application ships its own (`omniserve`).
- A namespace is lower case letters, digits and hyphens (at most 64). The file name is the locale's BCP 47 tag as written by the platform (`fr.json`, `pt-BR.json`); another spelling (`pt_br.json`) is refused at start.
- The file is a JSON object; nested objects are flattened with dots, so `{"task": {"assigned": "…"}}` in `approvals` is the key `approvals.task.assigned`. A key part is never empty and has no dot; every value is a string or an object.
- Every value is an **ICU message** (plural, select, selectordinal, number, date; apostrophes as ICU's double-optional mode: `It's` is literal, `''` is one apostrophe, `'{'` quotes a brace). A message that does not parse is refused at start, naming the file and key.
- The same key with two different messages in two files is refused at start, naming both files.

## 2. A person's language

Settings: `locales` (the supported tags; default `en, hi, ar, fr, de, es`), `fallback` (one of them; default `en`), `resolution-order` (default `USER, ORGANIZATION, HEADER`).

- **Match** a wish against the supported tags: the same tag (case ignored); else the supported tag equal to the wish's language (`fr` for `fr-CA`); else the first supported tag of the same language (`pt-BR` for `pt` or `pt-PT`); else none.
- **Sources**, tried in `resolution-order`; the first that matches wins, else the fallback:
  - `USER`: the person's profile locale (egradx-auth's `locale`).
  - `ORGANIZATION`: the organisation's default, from the application (no default source in the SDK).
  - `HEADER`: `Accept-Language`, ranges by weight (highest first, ties in the order written), skipping `*` and weight 0, each matched in turn. A header that cannot be read counts as none.
- **Right to left:** by the language's likely script (ICU/CLDR): `ar`, `he`, `fa`, `ur` and others.

## 3. Looking a message up

The chain for a language is the language's tag, its base language, the fallback, the fallback's base language, without repeats (`fr-CA` gives `fr-CA, fr, en`). The first file of the chain that has the key gives the pattern, formatted with the arguments in the requested language. A key found nowhere is returned as the key itself (and logged once), so a missing translation never breaks a page.

Server-side the request's language is the resolved one (Java: `LocaleContextHolder`, set by `EgradxLocaleResolver`); outside a request (a job's email) code passes `forUser(userId, organizationId)`. Dates, numbers and currency are formatted by ICU/CLDR; their exact text follows the CLDR version and is not pinned across SDKs.

## 4. HTTP API

Under `/egradx/i18n`:

| Method and path | Sign-in | What |
|---|---|---|
| `GET /locales` | none | `fallback`, `current` (the caller's language by section 2), `locales` [`tag`, `name` (the language's own name), `rtl`], `namespaces` |
| `GET /bundles/{locale}/{namespace}` | none | flat keys (without the namespace) to patterns, merged along the chain (the language over its base over the fallback), sorted by key; `ETag`, `Cache-Control: max-age=<bundle-max-age>, public`, 304 on `If-None-Match`; 404 for a locale not supported or a namespace not present |
| `GET /report` | `egradx.i18n.read` (platform-only) | per supported language and namespace: `total`, `translated`, `missing` and `extra` keys compared with the fallback; for the fallback itself, `missing` lists keys some translation has and it lacks |

The client (i18next) loads `/egradx/i18n/bundles/{{lng}}/{{ns}}` with the ICU plugin and needs no fallback language of its own. For licensing, `GET /egradx/i18n/locales` and `GET /egradx/i18n/bundles/**` are essentials (the sign-in page needs them in every licence state); `/egradx/i18n/report` belongs to the feature `egradx.i18n`.
