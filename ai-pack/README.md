# EGRADX AI context pack

Markdown for AI coding assistants (Claude Code, Copilot, Cursor, and others), so they build on the EGRADX SDK instead of re-implementing what it already does.

## Put it in your project

1. Unzip this folder into the root of your application, as `egradx-sdk-docs/`.
2. Point your assistant at it. Add one line to the file your assistant reads (create it if there is none):
   - Claude Code: `CLAUDE.md`
   - Codex and others: `AGENTS.md`
   - Cursor: `.cursor/rules/egradx.md` (or `.cursorrules`)
   - GitHub Copilot: `.github/copilot-instructions.md`

   ```
   This application is built on the EGRADX SDK. Before writing code, read egradx-sdk-docs/AGENTS.md and follow it.
   Use egradx-sdk-docs/docs/ for how to use the SDK, and egradx-sdk-docs/contracts/ for its API, errors and events.
   ```

3. Commit the folder, so everyone's assistant follows the same rules. Download a new pack when the portal changes; the date and commit it was built from are below.

## What is inside

| Path | What it is |
|---|---|
| `AGENTS.md` | The rules: what the SDK does, what the application must never write, how each language does each task; it ends with the packages to depend on in each language, written from the SDK's build files when the pack was built |
| `packages.json` | Every package and module of the SDK and the probes, with its coordinate, role, description and guide (the same data as `docs/reference/packages.md`) |
| `docs/` | Every page of the developer portal, as Markdown, including the probe program a probe runs (`docs/guides/probe-program.md`) and its command line (`docs/guides/probe-command-line.md`), sending work to probes (`docs/guides/probe-work.md`), handling their results, files and run logs (`docs/guides/probe-results.md`), admin screens and live status (`docs/guides/probe-admin-screens.md`), writing the scripts they run (`docs/guides/probe-scripts.md`; shipping them as files with the app, `docs/recipes/ship-probe-scripts-with-your-app.md`), the capability packs that give probes everything beyond JavaScript, ping and TCP checks (`docs/guides/capability-packs.md`; Python is one, `docs/recipes/add-python-scripting-to-a-probe.md`; signing your own, `docs/recipes/sign-a-pack-with-your-apps-key.md`) the helper classes those packs give scripts (`docs/guides/probe-helpers.md`), and the packs for network discovery, syslog and NetFlow, firewall rules, BACnet, Modbus, LoRaWAN, video at the edge, video detection and fallback alerting (`docs/guides/network-discovery.md`, `syslog-and-netflow.md`, `firewall-rules.md`, `bacnet.md`, `modbus.md`, `lorawan.md`, `video-edge.md`, `video-detect.md`, `fallback-alerting.md`; their result schemas are in `contracts/probe/`), the probe's listener ports and relay mode (`docs/guides/listener-ports-and-relay.md`), the assistant's knowledge and MCP server (`docs/guides/assistant-knowledge.md`, `docs/guides/assistant-mcp.md`). Licensing (`docs/guides/licensing.md`) is built in Java, Node and Python following in phase L2; the in-app assistant (`docs/guides/assistant.md`) is built in Java, Node and Python |
| `contracts/` | The SDK's language-neutral contracts, all of them but the test vectors, migrations and message templates: the HTTP APIs (`openapi/*.yaml`: sign-in, audit, notifications, files, probes, and the planned assistant and licence portal), the error envelope and codes, token claims, headers, enums, events (AsyncAPI, with each event's schema), how gRPC is served (`grpc/README.md`), what instances say to each other through Redis (`redis/`), and the probe service (`probe/README.md`, `probe/egradx/probe/v1/gateway.proto`, `probe/script-settings.schema.json`) |
