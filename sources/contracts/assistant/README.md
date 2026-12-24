# egradx-assistant: the contract (phase 0)

Status: **approved 2026-11-28; built in Java (phase 1, 2026-11-29), then Node and Python (phase 2, 2026-11-29).** `sdks/java/egradx-assistant` implements it and
checks every vector below with the library's own code (the chunker, gate and fusion stay reference code in its test
until phase 3a). Node and Python (phase 2) check every vector the same way with their own code. The design and its decisions are in
[docs/assistant/assistant-design-proposal.md](../../docs/assistant/assistant-design-proposal.md); this folder pins what
every language must do alike. Java builds it first (phase 1), then Node and Python (phase 2); each passes the vectors
below with its own code and never reads another SDK's files.

```
contracts/
├── assistant/
│   ├── README.md                       this file: the rules the vectors pin, the SPIs, the call marker
│   ├── audit-via.md                    the audit actor's via and viaRef (D5): the change and who must add what
│   ├── tool-manifest.schema.json       one tool, as the catalog holds it and GET /egradx/assistant/tools lists it
│   ├── openapi-extensions.schema.json  x-egradx-authorities, x-egradx-access, x-egradx-assistant
│   ├── suggested-models.json           guidance for the setup screens; never applied unless someone picks one
│   └── generate-vectors.py             writes test-vectors/assistant-*.json; Java checks every case (section 13)
├── openapi/assistant.yaml              the endpoints (hand-written; Java serves them and conformance checks against it)
├── schemas/assistant-events.json       the SSE events of a turn
├── schemas/error-codes.json            AssistantErrorCode
├── events/                             the knowledge events (asyncapi.yaml, schemas/egradx.*.v1.json)
├── db/postgresql/assistant/            V1 tables, V2 the chunk table, V3 the optional pgvector column
└── test-vectors/assistant-*.json       guards, tool schema, permission filter, confirmation, call marker,
                                        resolution, budgets, SSE framing, chunker, retrieval gate
```

## 1. Canonical JSON and hashes

Wherever this contract hashes or frames JSON, it uses **RFC 8785 (JCS)**: object keys sorted by UTF-16 code units, no
whitespace, strings with the minimal JSON escapes and raw UTF-8 otherwise. The contract's own values carry only
integers, strings, booleans, null, arrays and objects, so number formatting never matters. `sha256` below is lower-case
hex of SHA-256 over the UTF-8 bytes.

## 2. Readable guards and the OpenAPI extensions

Each server SDK reads the authority guard of every operation (design 4.2) and writes it into the application's OpenAPI
document as `x-egradx-authorities` and `x-egradx-access`. The shapes are in
[openapi-extensions.schema.json](openapi-extensions.schema.json); the Java reading is pinned by
`test-vectors/assistant-guards.json`.

**Java accepts exactly these `@PreAuthorize` forms**, alone or joined by `and` (or `&&`):

| Form | Gives |
|---|---|
| `isAuthenticated()` | signed in, no authority |
| `hasAuthority('x')` | `all: [x]` |
| `hasAnyAuthority('x', 'y')` | `any: [x, y]` (at most one such clause) |
| `@egradxAccess.can('type', #param, 'action')` | an access entry `{type, idParam, action, authority: "type.action"}` |

`all` and `any` are sorted and without duplicates; access entries keep their written order. Anything else (`or`, `!`,
`not`, parentheses, `hasRole`, `permitAll`, `denyAll`, a non-literal argument, another bean, two `hasAnyAuthority`
clauses) is **refused**: the operation cannot become a tool, and startup says which operation and why. An operation with
no guard at all is refused too (`NO_GUARD`): add `@PreAuthorize("isAuthenticated()")` to opt it in deliberately. A
method's guard replaces its class's (Spring Security's own rule); with only a class guard, the class's applies.

Node (`requireAuthority`, `requireAccess`, `requireSignedIn` carrying `fn.egradx`) and Python (`require_authority`,
`requires_access` carrying the same metadata) must produce the same extension values for the same guards. Their
vectors are the `extensions` of each case.

**`x-egradx-assistant`** marks an operation as a tool: `mode` (`read`, `confirm`, `never`), optional `name`,
`summary`, `destructive`, `safe`, `freeText`. `read` is valid only on GET, or on an operation also marked `safe: true`.
`freeText` names the result fields that hold text people typed (at any depth): a proposal after reading one carries the
card's taint flag; without it each SDK's heuristic decides (fields named notes, description, comment, body, message and
the like, or a string of 60 characters or more with a space). The manifest carries `freeText` only when declared.

## 3. The tool catalog

A tool is built from one operation (or one business tool in code) into the shape of
[tool-manifest.schema.json](tool-manifest.schema.json). `test-vectors/assistant-tool-schema.json` pins it:

- **Name:** `x-egradx-assistant.name`, else the `operationId` in snake_case (an underscore before an upper-case letter
  that follows a lower-case letter or digit, and before the last upper-case letter of a run followed by a lower-case
  one; then lower case). Every character outside `[a-zA-Z0-9_-]` becomes `_`, runs of `_` become one, leading and
  trailing `_` go. A name over 64 characters becomes its first 55 characters, `_`, and the first 8 hex digits of
  `sha256(the untruncated name)`. Two operations with the same final name: both are refused (`NAME_TAKEN`), at startup.
- **Description:** the `summary` from `x-egradx-assistant`, else the operation's `summary`; then, when the operation has
  a `description` that differs, a blank line and that description. No summary at all: refused (`NO_SUMMARY`).
- **Mode:** as marked; unmarked GET operations exposed by "all reads" are `read`. Default for a marked non-GET is
  `confirm`. `destructive` is true when marked, or when the method is DELETE.
- **Input schema** (one strict object): the path parameters, then the query parameters, as top-level properties under
  their own names; the request body, when there is one, as the property `body`. `required` lists the required
  parameters in that order, and `body` when the body is required. Every object gets `additionalProperties: false`.
  `$ref`s are inlined; a recursive schema is refused (`RECURSIVE_SCHEMA`). The model-facing schema keeps only `type`,
  `properties`, `required`, `items`, `enum`, `const`, `description`, `format`, `additionalProperties`; `anyOf` with
  `{"type": "null"}` becomes a type array; any other `anyOf`, `oneOf` or `allOf` is refused (`UNSUPPORTED_SCHEMA`).
  Length, range and pattern constraints are dropped from what the model sees and **still checked** by the server
  against the full OpenAPI schema before a call runs (the API checks them again). A path and a query parameter with
  the same name, or a parameter named `body` beside a request body, is refused (`NAME_CLASH`). Header and cookie
  parameters are never part of a tool: such an operation is refused if one is required (`HEADER_PARAMETER`).
- **Never exposed:** anything under `/egradx/**` (unless an SDK ships it as a curated tool; marked, it is refused as
  `SDK_PATH`, unmarked it is simply never a candidate), and `mode: never`.

## 4. Which tools a caller sees

Pinned by `test-vectors/assistant-permission-filter.json`. On every turn:

1. **Candidates:** operations marked with `x-egradx-assistant` and a mode other than `never`; with
   `egradx.assistant.tools.expose=all-reads`, also every other GET operation with a readable guard, outside
   `/egradx/**`.
2. **Nothing at all** when the assistant is off for the app or the organization, or the caller lacks
   `egradx.assistant.use`.
3. **The caller holds the tool:** every authority in `all`, at least one in `any` when it is not empty, and the
   `authority` of every access entry (the record rule's default permission, `type.action`). The record rule itself is
   checked by the API on the call (design 4.4).
4. **Lists:** an organization allow-list, when set, keeps only tools it names (by name, or `tag:<tag>` for an
   OpenAPI tag); the organization's and the app's deny-lists then remove what they name the same way.
5. **Writes allowed off** for the organization removes every `confirm` tool.

The visible tools are sorted by name (byte order), which also keeps the model's cached prefix stable.

## 5. Confirmation

Pinned by `test-vectors/assistant-confirmation.json`.

- A `confirm` call is resolved to the exact request and stored as an action: `{method, path, query, body}` where
  `query` is an object of name to list of values. Its `requestHash` is `sha256(JCS(request))`: what the audit trail
  carries. An SDK may keep the stored copy under a keyed hash of the same JCS text (Java: HMAC-SHA256 under the call
  marker's key), so a change by someone with database access shows as well as drift; the checks below are the same.
- It is bound to the user, organization and session that proposed it, expires **600 seconds** after it was proposed
  (valid while `now < expiresAt`) and is used once.
- Confirm and reject check, in this order: the action exists for this user, organization and session, else
  `NOT_FOUND` (404; a wrong user, organization or session learns nothing); it is still pending, else
  `ASSISTANT_ACTION_USED` (409); it has not expired, else `ASSISTANT_ACTION_EXPIRED` (410, and the action becomes
  `expired`); the stored request still hashes to `requestHash`, else `ASSISTANT_ACTION_CHANGED` (409, and the action
  becomes `failed`). Then confirm runs exactly the stored request (outcome `confirmed`, or `failed` with the API's error
  code); reject records `rejected`.
- A model can never confirm: only `POST /egradx/assistant/actions/{id}/confirm` from the owning session does.

## 6. The assistant call marker

A loopback call is the user's own request, so the API audits it as the user. To show "via assistant", the assistant
adds three headers, and the server honours them **only** when the marker verifies:

| Header | Value |
|---|---|
| `X-Egradx-Via` | `assistant` |
| `X-Egradx-Via-Ref` | the conversation id |
| `X-Egradx-Via-Marker` | `v1.<callId>.<issuedAt>.<signature>` |

`signature` is base64url without padding of HMAC-SHA256 over the UTF-8 of these lines joined by LF:
`egradx-assistant-call/1`, user id, organization id, conversation id, call id, the method in upper case, the request
target (path and query exactly as sent), `issuedAt` (Unix seconds). The key is `egradx.assistant.call-marker.secret`
when set, else HMAC-SHA256 with the UTF-8 of `egradx.security.crypto.passphrase` as key over
`egradx-assistant-call-marker/1`, so every instance of an application derives the same key (a loopback call may land on
another instance).

The server checks the signature, that user and organization are the signed-in caller's, that method and target are this
request's, and that `issuedAt` is no more than 120 seconds old and no more than 30 seconds ahead. When any check fails,
the three headers are **ignored** (the request stays the user's own, recorded without `via`) and a warning is logged;
the request is not refused. Without the assistant module, the headers are always ignored. Pinned by
`test-vectors/assistant-call-marker.json`; the audit side is in [audit-via.md](audit-via.md).

**Via mcp** (2026-12-23, Java). A call made for an outside agent through the assistant's MCP server (section 14) carries
`X-Egradx-Via: mcp` and a ref `mcp:<id>`, signed the same way, and is recorded with `via` `mcp`. Because the ref is
signed and the label follows it, `mcp` is honoured only with an `mcp:` ref and `assistant` never with one, so neither
can be relabelled as the other. Pinned by the vectors' `mcpCases`, kept apart from `cases` so an SDK that serves no MCP
is not held to them.

## 7. Provider, model and key resolution

Pinned by `test-vectors/assistant-resolution.json` (design 7.5). On every turn:

1. **Provider and model** as a pair: the organization's (provider and chat model, set together), else the app's
   (`model.provider`, `model.chat`). The light model falls back to the chat model. Neither: `not_configured`
   (`no-model`). A provider not in `providers.enabled`: `not_configured` (`provider-not-enabled`).
2. **Key:** the organization's own key for that provider, else the app's (`providers.<p>.api-key`). Ollama needs no
   key but needs its app-level endpoint (`no-endpoint`); `azure-openai` and `ione-ai-gateway` need an endpoint too and
   answer `no-endpoint` without one (P3). Neither key: `not_configured` (`no-key`). On the app's key,
   a model outside `app-key.models` (when that list is set): `not_configured` (`model-not-allowed-on-app-key`).
3. **No fallback:** an organization key whose status is `refused` fails the turn with `ASSISTANT_KEY_REFUSED`, even
   when an app key exists.
4. The messages are exact, so every language shows the same words; holders of `egradx.assistant.manage` or
   `egradx.assistant.keys.manage` get the administrator's message.

### Providers

Which `EgradxModelProvider` answers for a provider id (owner decision 2026-12-09). The application's own providers
(Java: its `EgradxModelProvider` beans, in the context's order; Node: `modelProviders`; Python: `providers=`) and the
built-in Anthropic provider (only when the official SDK is installed) are keyed by id:

- An application's provider **wins** over the built-in one with the same id, whichever comes first. A Java bean named
  `egradxAnthropicModelProvider`, or declared as the built-in's own class, also makes the built-in one back off.
- Between two of the application's own, the later one takes the id (the id keeps its first position).
- The scripted test provider (`testing.scripted`) comes last and takes the ids it lists.
- `providers.enabled` listing an id with no provider after this warns once at start ("no adapter"); an application's
  provider for `anthropic` counts, with or without the SDK.
- **P3 (2026-12-23), Java:** besides Anthropic (official SDK), built-in providers for `openai`, `azure-openai`, `ollama`
  (any local OpenAI-compatible server) and `ione-ai-gateway` run through Spring AI's OpenAI module when it is on the
  classpath. `ione-ai-gateway` speaks the OpenAI API (`providers.ione-ai-gateway.api-style=openai`, the default) or the
  Anthropic API (`anthropic`, through the Anthropic SDK). An endpoint is operator configuration only:
  `providers.<p>.endpoint`, overridden for one organization by `providers.<p>.organizations.<orgId>.endpoint`; an
  organization never sets an address. Azure OpenAI takes `providers.azure-openai.api-version`; its model is the
  deployment name. There is still no default model.
- **ione follow-ups (2026-12-24), Java:** `{orgId}` in any endpoint is replaced by the calling organization's id, so one
  entry (`<core>/internal/v1/ai/orgs/{orgId}/apps/<app>`) serves every organization with a platform key; without an
  organization it stays as written and the call fails at the gateway. `providers.ione-ai-gateway.api-style=route`
  sends each call in the style of the organization's route: the assistant asks `GET <endpoint>/route?model=<model>`
  with the call's own key (`Authorization: Bearer`), the gateway answers `{"apiStyle":"openai"}` or
  `{"apiStyle":"anthropic"}`, kept `providers.ione-ai-gateway.route-cache` (5 minutes) per key, endpoint and model;
  401/403 there is a refused key. With `route` the endpoint is the Anthropic-style base and OpenAI-style calls add
  `/v1`. Needs both client libraries.

Pinned by each SDK's own tests (Java `EgradxAssistantProvidersTest`, Node `anthropicAvailability.test.ts`, Python
`test_anthropic_availability.py`).

## 8. Budgets

Pinned by `test-vectors/assistant-budgets.json`. Monthly, by UTC calendar month, in integer cost units.

- A turn's cost is `ceil((inputTokens × inputPrice + outputTokens × outputPrice) / 1,000,000)` with the model's prices
  in cost units per million tokens from configuration.
- Before a turn, on the **app's key**: the app key's spend (all organizations) must be below `app-key.monthly-budget`,
  and the organization's spend on the app key below its limit: the per-organization override, else
  `app-key.organization-budget`, lowered (never raised) by the organization's own cap. On the **organization's key**:
  that key's spend must be below its budget. A budget that is not set does not limit. The first one reached stops the
  turn with `ASSISTANT_BUDGET_REACHED`, naming which budget. A turn already started may end above a budget.
- After a turn, a budget whose spend went from below 80% of its limit to at or above it sends one notice
  (`budget.warning`), and one reaching 100% sends `budget.reached`.
- **What a cost unit is worth** is display only: `egradx.assistant.cost-unit.currency` (ISO 4217, optional) and
  `.per-currency-unit` (cost units in one unit of that currency, default 1). `GET .../settings` and `GET /models` carry
  it as `costUnit: {currency, perCurrencyUnit}`, or `null` without a currency. Screens show amounts as money in that
  currency (`Intl.NumberFormat`: "$0.37 of $50.00" for 37 of 5000 at 100 a dollar), or as "37 units" when it is null, and
  convert money typed into a budget or cap back to whole cost units (rounded). Every request, response, stored value
  and message stays in whole cost units.

## 9. SSE framing

Pinned by `test-vectors/assistant-sse.json`; event shapes in [../schemas/assistant-events.json](../schemas/assistant-events.json).
Each event is `event: <name>` LF `data: <JCS of data>` LF LF, UTF-8, `Content-Type: text/event-stream`. No `id:` or
`retry:` lines (a turn is a POST and is not resumed). A comment line `: keep-alive` LF LF is sent after 15 seconds
without an event. A turn starts with `turn.started` and ends with `turn.finished`, or with `error` when it fails;
`action.proposed` ends the turn's model loop (`stopReason: "action_proposed"`). Clients ignore events they don't know.

## 10. Knowledge: chunker and retrieval gate

**Chunker** (`egradx-chunker/1`, pinned by `test-vectors/assistant-chunker.json`), on Markdown or plain text:

1. CR LF and CR become LF; a leading BOM goes. A front matter block (`---` on the first line up to the next `---` line)
   is removed; its `title:` and `authority:` (comma-separated) lines are read.
2. ATX headings (`#` to `######` and a space) outside fenced code blocks (lines starting with ```` ``` ```` or `~~~`)
   open sections. A section's heading path is the texts of the open headings above and including its own.
3. A section's body is its lines after the heading, trimmed of blank lines at both ends. An empty body gives no chunk.
4. A body of at most `maxChars` code points (default 1200) is one chunk. A longer one is split into blocks at blank
   lines (a fenced code block is one block) and blocks are packed in order, joined by a blank line, while the chunk
   stays within `maxChars`. A block longer than `maxChars` is cut at the last space or LF at or before `maxChars` code
   points (at exactly `maxChars` if there is none), the cut whitespace dropped.
5. Each chunk's `ordinal` counts from 0 in the source. `id` is `sha256` of `egradx-chunk/1`, organization id (empty when
   none), source kind, source type, source id and ordinal joined by LF; `contentHash` is `sha256(text)`. The source's
   own hash, `sha256` of the normalized text of step 1 before front matter is removed, decides whether to re-index.

**Retrieval gate** (pinned by `test-vectors/assistant-retrieval-gate.json`): after any framework search, every candidate
chunk is checked in EGRADX code, in candidate order, and kept only when the organization uses retrieval and that source
kind, the chunk's organization is null or the caller's current organization, the caller holds every
`requiredAuthorities`, and live access passes: `help` and `devportal` need `egradx.assistant.use`; `file` needs the file
access policy to allow the caller to read that file; `record` needs `can(type, id, 'read')`. Then the first `limit`
are returned. The vector's candidates include chunks a broken pre-filter would let through. **Fusion:** full-text and
vector rankings merge by reciprocal rank fusion, score `Σ 1/(60 + rank)` (ranks from 1), ties by chunk id.

**Per-organization indexes and isolation (P3, V5).** One vector column serves every organization; its HNSW index
(V3) is shared. When an organization holds `knowledge.vector.organization-index-at` (5000) embedded chunks, the
knowledge module calls `egradx_assistant_organization_index(org)` (`created`, `exists`, `unavailable`, `too-wide`),
which adds a partial HNSW index on that organization's rows. A vector search asks the organization's rows and the
app-wide rows (`organization_id IS NULL`) as two queries, each ordered by cosine distance, merged by distance: the
organization as a literal so the planner can use its partial index (with pgvector 0.8+, iterative scans are on).
Isolation is the bound organization on every statement; `egradx_assistant_chunk_row_security(on, setting)` adds an
optional PostgreSQL policy (organization null or equal to `current_setting(setting)`, egradx-tenancy's `app.org_id`),
off by default, and the module sets that setting in every transaction it runs. Full text queries are the question's
words only (letters and digits), OR-ed, `simple` configuration, ranked by `ts_rank_cd`.

**Embeddings (P3).** The operator chooses one embedding provider, model and dimensions for the application
(`knowledge.embedding.*`; no default: without them retrieval is full text only). Each organization's text and questions
are embedded with that organization's own active key for the provider, else the application's. A chunk keeps its
vector while its `content_hash` and `embedding_model` are unchanged; an unchanged source (same source hash, title,
authorities and chunk ids) is skipped. Embedding failures leave chunks found by full text until the next re-index.

**Re-indexing.** `reindex.v1` with an organization covers its files and records (`all` is both); without one, the
help and portal pages and every organization that uses retrieval. `record.changed.v1` re-loads the record through the
application's knowledge source (gone, or a type not opted in: its chunks are removed); `file.stored.v1` re-indexes a
file whose purpose a file source answers for.

## 11. The SPIs (shapes, to be built in phase 1 and 3)

Same names in every language; Java shown. Whatever an adapter returns passes the EGRADX checks above before use.

```java
/** A chat model. The EGRADX loop calls it; no framework runs the loop. */
public interface EgradxModelProvider {
    String id();                                              // "anthropic", "openai", "azure-openai", "ollama"
    /** Streams one model step: text deltas, tool calls, usage, stop reason. Never retries on another key. */
    Flow.Publisher<EgradxModelEvent> stream(EgradxModelRequest request, EgradxProviderCredentials credentials);
    /** A minimal call, used when a key is saved and by "Test": ok, or refused with the provider's code (scrubbed). */
    EgradxKeyCheck check(EgradxProviderCredentials credentials, String model);
}
// EgradxModelRequest: system blocks (stable first), messages (content blocks), tools (strict schemas, sorted by name),
//   model, effort, maxOutputTokens, metadata. EgradxModelEvent: TextDelta, ToolCall{callId, name, input},
//   Usage{inputTokens, outputTokens, cacheReadTokens}, Stop{reason: end_turn|tool_use|max_tokens|refusal}.

/** File bytes to text with headings and pages, in the ingestion worker, with size, page and time limits. */
public interface EgradxTextExtractor {
    boolean supports(String contentType);
    EgradxExtractedText extract(InputStream bytes, String contentType, EgradxExtractionLimits limits);
}
// EgradxExtractedText: title, pages[{number, text}] (Markdown where the format has headings).

/** Text to vectors. No default: chosen when knowledge is switched on, keys resolved as for chat. */
public interface EgradxEmbeddingProvider {
    String model();
    int dimensions();
    List<float[]> embed(List<String> texts, EgradxProviderCredentials credentials);
}

/** Candidate search, query rewriting, re-ranking. Its pre-filter narrows; the EGRADX gate decides. */
public interface EgradxRetrievalPipeline {
    List<EgradxChunkCandidate> search(EgradxRetrievalQuery query, EgradxRetrievalPrefilter prefilter, int limit);
}
// EgradxRetrievalPrefilter: organizationId (or null), authorities, source kinds. EgradxChunkCandidate: chunkId, score.

/** Phase 4: the wire protocol for outside agents over the same catalog and filter. */
public interface EgradxMcpTransport {
    void serve(EgradxToolCatalog catalog, EgradxMcpAuthenticator authenticator);
}

/** Per-organization limits; defaults to configuration, a product may plug licensing in. */
public interface EgradxAssistantEntitlements { EgradxAssistantLimits limitsFor(UUID organizationId); }

/** Masks configured fields before data reaches the model (phase 3b). */
public interface EgradxAssistantRedactor { JsonNode redact(String tool, JsonNode result); }
```

## 12. Authorities and knowledge events

Contributed through `EgradxAuthorityContributor`: `egradx.assistant.use`, `egradx.assistant.manage`,
`egradx.assistant.keys.manage`, `egradx.assistant.usage.read`, `egradx.assistant.conversation.read-all` (off by
default; granted to no role).

Knowledge events, published through `egradx-platform-events` ([../events/asyncapi.yaml](../events/asyncapi.yaml)):
`egradx.files.file.stored.v1` and `egradx.files.file.deleted.v1` (published by Java egradx-file-storage since
2026-12-23 when egradx-platform-events is present; a file source must still answer for the purpose), `egradx.assistant.knowledge.record.changed.v1` and `egradx.assistant.knowledge.record.deleted.v1` (an
application's opted-in record types), `egradx.assistant.knowledge.reindex.v1` (help and portal pages at startup or
deploy, or an administrator's request).

Assistant audit actions (category `assistant`): `assistant.tool.invoked`, `assistant.action.proposed`,
`assistant.action.confirmed`, `assistant.action.rejected`, `assistant.action.expired`, `assistant.key.set`,
`assistant.key.removed`, `assistant.key.tested`, `assistant.key.refused`, `assistant.key.platform` (a platform session
set, tested or removed another organization's key, beside the ordinary record), `assistant.budget.changed`,
`assistant.settings.changed`. They carry tool names, ids and request hashes, never prompt text or key material.

## 13. The vectors, and who checks them

`generate-vectors.py` holds every case's inputs and computes the expected values from this README. **Java is the
reference:** `sdks/java/egradx-assistant` checks every case of every file with its own code, deterministically (no
network, keys or database), and when it disagrees with the script, Java decides and the script is fixed. Run the script,
then `mvn -f sdks/java/egradx-assistant/pom.xml clean test`.

| File | Java (phase 0) | Node and Python |
|---|---|---|
| `assistant-guards.json` | `EgradxGuardContractTest`, with the library's own `EgradxGuardExpressions` and `EgradxGuardReader` | phase 2 (done): `@babulvaibhav/egradx-assistant` and `egradx-assistant`, from their own guard metadata (the extension values) |
| `assistant-request-order.json` (the endpoints bind a request's path, query and body before the guard: a malformed value is 400 whoever asks, a body not sent as JSON 415, then 403; UUIDs as `uuid-parse.json`) | `EgradxAssistantRequestOrderContractTest`, against the real controller, method security and exception handler | `test/requestOrder.test.ts` and `tests/test_request_order.py`, against each library's own routes |
| `assistant-chunker.json`, `assistant-retrieval-gate.json` (gate and fusion), from P3 | also `EgradxKnowledgeContractTest` in `sdks/java/egradx-assistant-knowledge`, with the library's own `EgradxChunker`, `EgradxRetrievalGate` and `EgradxRankFusion` | as below |
| every other `assistant-*.json` | `EgradxAssistantContractTest`, with reference code in the test that phase 1 (catalog, filter, confirmation, marker, resolution, budgets, SSE) and phase 3a (chunker, gate, fusion) move into the libraries | phase 2 (done), each with its own code; the chunker, gate and fusion as reference code in the tests until phase 3a |

## 14. MCP: the assistant's tools for outside agents (P3)

`egradx-assistant-mcp` (Java) serves the Model Context Protocol, streamable HTTP, stateless, at
`POST /egradx/assistant/mcp` (`egradx.assistant.mcp.path`), on the official MCP Java SDK.

- **Off twice by default:** `egradx.assistant.mcp.enabled=false` for the application, and the organization's
  `mcpEnabled` setting (`false`; `PUT .../settings`, V4 column `mcp_enabled`).
- **Who:** the request's own egradx credentials (`Authorization: Bearer` access token, or a service account's
  `egx_` key or client-credentials token), resolved by egradx-auth's filters. Admission, before any MCP message:
  signed in (else 401 with `WWW-Authenticate: Bearer`), an organization, `egradx.assistant.use`, the assistant on for
  the application and organization, and `mcpEnabled` (else 403 `ASSISTANT_DISABLED` / `ACCESS_DENIED`, the error
  envelope).
- **Methods:** `initialize`, `ping`, `tools/list`, `tools/call`; others `-32601`.
- **Which tools:** the ones the caller sees in the panel (section 4: manifest, the organization's lists, live
  authorities) **without confirm tools**: an outside agent can't show the server-built confirmation card, so every MCP
  tool reads (`annotations.readOnlyHint: true`). An unknown, confirm or hidden tool is `-32602`, the same answer.
- **A call** runs as for the panel: input checked against the full schema, loopback as the caller with their own
  credentials (so the API's guards, record rules and audit apply), the result trimmed and wrapped as data, returned as
  one text content (`isError` when the API refused). `assistant.tool.invoked` is recorded with `channel: "mcp"`. A
  person's call carries the signed call marker (`via=mcp`, ref `mcp:<uuid>`; section 6, "Via mcp"), so the audit trail
  tells it apart from the in-app assistant; a service account's carries none.
- **Limit:** `egradx.assistant.mcp.calls-per-minute` (60) tool calls per caller per minute in each process, then
  `-32029`.
