# EGRADX Developer Portal

The one place to learn and use the EGRADX SDK: guides in Java, Node and Python, code cut from OIM, and the AI context pack. The plan, with what comes next, is [docs/devportal/plan.md](../../docs/devportal/plan.md).

A **static site**: Next.js 16 with `output: 'export'` and [Fumadocs](https://fumadocs.dev) (MDX, search, `llms.txt`), styled with Tailwind 4. No server and no functions; it deploys to Netlify from GitHub (`netlify.toml`, in this folder). It builds from this folder alone, so it can live in a repository of its own: what it needs from the rest of the monorepo is copied into `sources/` (see `sources/README.md`).

## Run it

```sh
cd apps/egradx-devportal
npm install
npm run dev        # http://localhost:3000, rebuilds as you edit
npm run build      # the site, in out/
npm start          # serve out/ locally
```

`npm run build` first runs `scripts/sync-sources.mjs`. In the monorepo it refreshes `sources/` from OIM's code, `contracts/` and the SDKs, and you commit the result; in the portal's own repository it only checks that `sources/` has everything.

## Where things are

| Path | What |
|---|---|
| `content/docs/` | The pages, as MDX. `meta.json` files order the sidebar |
| `components/languages.tsx` | `<Languages>` / `<Tab value="Java">`: tabs per language, switched together and remembered |
| `components/repo-snippet.tsx`, `lib/snippets.ts` | `<RepoSnippet file=… region=…/>`: code cut from a file in the repository at build time |
| `ai-pack/` | The rules and README of the AI context pack |
| `app/downloads/egradx-ai-context.zip/route.ts` | Builds the pack: the rules, every page as Markdown, and the contracts |
| `app/llms.txt`, `app/llms-full.txt`, `app/llms.mdx` | The site as Markdown for AI tools |
| `app/(home)/start/`, `components/initializr/`, `initializr/` | The Initializr at `/start`: `manifest.json` (the choices and which files each needs), `templates/**` (Handlebars), `core/` (pure TypeScript, also used by the scripts) |
| `examples/` | The Initializr's output with everything chosen, plus `recipes/` files: what the pages cut code from ([examples/README.md](examples/README.md)) |
| `content/results/` | What the examples answered, recorded by `scripts/capture.mjs`; shown by `<RecordedRun>` |
| `data/` | Parity marks, error-code meanings, search synonyms, and the Java configuration keys (generated) |
| `tools/reference/` | TypeDoc (it needs TypeScript 6, the site builds with 7) and the Python API writer |
| `public/reference/java/` | The Java javadoc (generated) |

## Showing code from the repository

Mark the region in the source file with comments, then name it on a page:

```java
// docs:region create-product-endpoint
@PostMapping
…
// docs:end
```

```mdx
<RepoSnippet file="apps/egradx-oim/backend/src/main/java/com/egradx/oim/product/api/ProductController.java" region="create-product-endpoint" />
```

A missing or empty region fails the build, so renaming or deleting the code cannot silently break a page.

## Scripts

| Script | Does | Run |
|---|---|---|
| `scripts/refresh.mjs` | everything below that is generated, in order, then the build | after an SDK or template change |
| `scripts/generate-examples.mjs` | regenerates `examples/*` from the templates (`--check` compares) | after a template change |
| `scripts/test-initializr.mjs` | generates, builds, tests and starts every Initializr combination (`--static`: only checks each against the SDK, offline; `--local-sdk`: builds against the SDK in the repository, for what isn't published yet; `--keep`: keeps the projects in `.matrix/`, deleted after each check otherwise) | after a template change |
| `scripts/capture.mjs` | runs the examples and records what they answer | after an example or SDK change |
| `scripts/build-api-reference.mjs` | the Node, web, Python and Java API references, and the Java configuration keys | after an SDK change |
| `scripts/build-reference.mjs` | the contract references (HTTP, errors, events, database, configuration…) | every build |
| `scripts/sync-sources.mjs` | copies what the pages need from the monorepo into `sources/`, then runs `sdk-catalog.mjs` | every build |
| `scripts/sdk-catalog.mjs` | reads every SDK package and probe module from their POMs, `package.json` and `pyproject.toml` into `sources/sdk-catalog.json` and `initializr/sdk.json` | every build (through sync) |
| `scripts/check-freshness.mjs` | fails when the AI pack or the Initializr no longer matches the repository (below) | every build |
| `scripts/check-links.mjs` | checks every internal link and anchor of the built site | every build |
| `scripts/import-screens.mjs` | copies OIM's browser-test screenshots into `public/screens/` | after the browser tests |

The scripts that need the SDK's packages read the token from `GITHUB_TOKEN`, or from the `egradx-sdk-github` server in `~/.m2/settings.xml`, and never print it.

## Keeping the portal current

**The rule:** a feature added or changed in the SDK, the probes or the contracts ships with its portal update, and the AI context pack and the Initializr never give out stale facts. As much as possible is generated, so it can't go stale; the rest is checked on every build.

**Generated on every build** (never edit by hand):
- `sources/sdk-catalog.json`: every package and module, its coordinate, role (the one dependency, add-on, included…), description and guide, the platform versions, and the configuration prefixes and environment variables the code declares.
- `initializr/sdk.json`: the Spring Boot, Java, Node and Python versions the templates use (`{{sdk.platform.…}}`), and the add-ons a generated project's README lists.
- The reference pages, `packages` among them; the AI pack's packages section at the end of `AGENTS.md`, its `packages.json`, and its `contracts/` (every contract file but the test vectors, migrations and templates).
- After an SDK change, also run `node scripts/build-api-reference.mjs` (or `java-config`, `node`, `python`) for the API references and configuration keys, and `node scripts/generate-examples.mjs` after a template change; the check below says when.

**Checked on every build** (`scripts/check-freshness.mjs`, `npm run check:freshness`): the pack and the templates name only packages, Python extras, pages, contract files, error codes, environment variables and configuration keys that exist; the pack states no counts ("21 calls"); every package an application adds and every probe module is named on a hand-written page; every configuration prefix has its keys in the reference; every Node and Python package has its API page; every project the Initializr generates depends on SDK packages that exist, at the SDK's version, on the SDK's platform versions (also `node scripts/test-initializr.mjs --static`); the examples match the templates; the version agrees everywhere; and no hand-written text (the pack, templates, pages, and in the monorepo the READMEs, `docs/` and POM comments) states an older Spring Boot, a Spring Boot 3 key or starter name, or Jackson 2 in Java code (What's new, the upgrading page and the design records keep their history). Each failure says what to do. The full Initializr matrix (build, test, start) is `npm run test:initializr`; it needs PostgreSQL and a package token, or `-- --local-sdk` to build against the SDK in the repository.

**By hand, when a feature ships:**
1. Its **guide** (`content/docs/guides/`) and a **recipe** for each task it enables (`content/docs/recipes/`), with code cut from the source by `<RepoSnippet>`.
2. An entry in **What's new** (`content/docs/whats-new.mdx`).
3. Its rules in the **AI pack** (`ai-pack/AGENTS.md`): what the application must never write now that the SDK does it, and the call to use in each language. Name the source of a list (a contract, a reference page) rather than counting it.
4. If projects should start with it: a capability in `initializr/manifest.json` with its templates, then `node scripts/generate-examples.mjs` and `npm run test:initializr`.
5. When a republish ships it: an entry in `data/publication.json` with the date. The freshness check then fails on every page still saying it "arrives with the next republish" ([the portal](content/docs/contribute/the-portal.mdx), "Publication wording").
6. `npm run build`.
