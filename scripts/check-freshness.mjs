// The freshness check: `npm run build` fails here when the AI context pack or the Initializr has fallen behind the
// repository. What can be generated is generated (sources/sdk-catalog.json, initializr/sdk.json, the reference pages,
// the pack's packages section and contracts); this checks what is still written by hand against the same sources.
//
// It fails when:
//   - the pack (ai-pack/*.md) or an Initializr template names a package, module, Python extra, page, contract file,
//     error code, environment variable or configuration key that no longer exists;
//   - the pack states a count of things ("21 calls"), which goes stale silently; name the source instead;
//   - a package an application adds (or the probe side's modules) has no hand-written page that names it;
//   - a configuration prefix declared in the SDK has no keys in data/java-configuration.json, or a probe one no page;
//   - a Node or Python package has no API reference page;
//   - a project the Initializr generates names an SDK package, version, extra or platform version the repository
//     doesn't have (scripts/initializr-matrix.mjs), or the example applications differ from the templates;
//   - the SDK version differs between the repository, the Initializr's manifest and lib/shared.ts;
//   - the pack, a template, a hand-written page or (in the monorepo) a README, docs/ page or POM comment states a Spring
//     Boot version other than the SDK's, uses a Spring Boot 3 key or starter name, or shows Jackson 2 in Java code; or
//     an application*.yml or .properties (nested YAML keys included) sets a Spring Boot 3 key such as spring.grpc.server.host;
//   - a page (not What's new) or the pack says something data/publication.json lists as published "arrives with the
//     next republish" or is "not yet published", or says that of something only built in the repository.
//
// Fast (a second or two) and offline. Each failure says what to do.
//
//   node scripts/check-freshness.mjs
//   node scripts/check-freshness.mjs --also <file>   also check <file> as part of the pack
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handWrittenPages, mentionPattern } from './sdk-catalog.mjs';
import { staticProblems } from './initializr-matrix.mjs';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepo = path.resolve(app, '..', '..');
const read = (relative) => readFileSync(path.join(app, relative), 'utf8').replace(/\r\n/g, '\n');
const catalog = JSON.parse(read('sources/sdk-catalog.json'));
const problems = [];
const fail = (where, what, fix) => problems.push(`${where}: ${what}${fix ? `\n      → ${fix}` : ''}`);

/**
 * Names that start like a package but are not one, so the pack may use them. Keep the reason; a name missing here
 * fails the check, which is the point when it is a package that was renamed or removed.
 */
const NOT_PACKAGES = {
  'egradx-sdk-docs': 'the AI pack\'s own folder',
  'egradx-audit-chain': 'the audit chain check command of the Node and Python audit packages',
  'egradx-device': 'the remembered-device cookie',
  'egradx-discovery-assets': 'the schema id of the discovery pack\'s asset document (contracts/probe/discovery-assets.schema.json)',
  'egradx-ot-capture': 'the schema id of the OT capture pack\'s result document (contracts/probe/ot-capture.schema.json)',
  'egradx-error-code': 'a gRPC trailer',
  'egradx-error-bin': 'a gRPC trailer',
  'egradx-probe': 'the probe\'s command, Linux user and systemd unit',
  'egradx-probe-status': 'the status file\'s schema id',
  'egradx-pack': 'the capability pack command line, built by the module egradx-pack-tool',
  'egradx-sdk-github': 'the Maven server id for GitHub Packages',
  'egradx-sdk-root': 'the Java SDK\'s parent POM',
  'egradx-wheels': 'the folder the Python wheels go in',
  'egradx-itsm-ci': 'the ITSM pack\'s configuration item shape (contracts/probe/itsm-ci.schema.json)',
  'egradx-itsm-check': 'the ITSM pack\'s check result shape (contracts/probe/itsm-check.schema.json)',
  'egradx-control-command': 'the BACnet and Modbus packs\' guarded-write answer shape (contracts/probe/control-command.schema.json)',
  'egradx-licensing': 'the licensing library, planned for phase L1 (contracts/licensing; only its contract test exists, outside the reactor)',
};

// ---- What exists ---------------------------------------------------------------------------------------------------

const packageNames = new Set(catalog.packages.flatMap((p) => [p.name, p.name.replace(/^@babulvaibhav\//, '')]));
const byLanguage = (language) => catalog.packages.filter((p) => p.language === language);
const pages = handWrittenPages();
const allPages = new Set();
{
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.mdx?$/.test(entry.name)) allPages.add(path.relative(path.join(app, 'content', 'docs'), full).split(path.sep).join('/').replace(/\.mdx?$/, '').replace(/(^|\/)index$/, ''));
    }
  };
  walk(path.join(app, 'content', 'docs'));
}
const contractsRoot = path.join(app, 'sources', 'contracts');
const contractText = [];
{
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else contractText.push(readFileSync(full, 'utf8'));
    }
  };
  walk(contractsRoot);
}
const contracts = contractText.join('\n');
const recorded = existsSync(path.join(app, 'content', 'results', 'catalog.json')) ? read('content/results/catalog.json') : '';
const configKeys = JSON.parse(read('data/java-configuration.json')).properties.map((p) => p.name);
const errorCodes = new Set(Object.values(JSON.parse(read('sources/contracts/schemas/error-codes.json')).$defs).flatMap((d) => d.enum ?? []));
const pythonModules = new Set(byLanguage('python').flatMap((p) => p.modules ?? []));

// ---- The pack and the templates name only what exists ----------------------------------------------------------

const packFiles = readdirSync(path.join(app, 'ai-pack')).filter((f) => f.endsWith('.md')).map((f) => `ai-pack/${f}`);
// --also <file>: check one more file as if it were in the pack (to try a rule out without touching ai-pack/).
const also = process.argv.indexOf('--also');
if (also > 0) packFiles.push(path.relative(app, path.resolve(process.argv[also + 1])).split(path.sep).join('/'));
const templateFiles = [];
{
  const walk = (dir) => {
    for (const entry of readdirSync(path.join(app, dir), { withFileTypes: true })) {
      const relative = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(relative);
      else templateFiles.push(relative);
    }
  };
  walk('initializr/templates');
}

for (const file of [...packFiles, ...templateFiles, 'initializr/manifest.json']) {
  const text = read(file);
  const isPack = packFiles.includes(file);

  // Packages by coordinate.
  for (const [, name] of text.matchAll(/@babulvaibhav\/(egradx-[a-z0-9-]+)/g)) {
    if (!catalog.packages.some((p) => (p.language === 'node' || p.language === 'web') && p.name === `@babulvaibhav/${name}`)) {
      fail(file, `@babulvaibhav/${name} is not a package of sdks/node or sdks/web`, 'rename or remove it (sources/sdk-catalog.json lists what exists)');
    }
  }
  for (const [, name] of text.matchAll(/com\.egradx:(egradx-[a-z0-9-]+)/g)) {
    if (!catalog.packages.some((p) => (p.language === 'java' || p.language === 'probe') && p.name === name)) {
      fail(file, `com.egradx:${name} is not a module of sdks/java or probes`, 'rename or remove it');
    }
  }
  // Python extras: egradx-sdk[files].
  for (const [, name, extras] of text.matchAll(/(?<![A-Za-z0-9/@_-])(egradx-[a-z0-9-]+)\[([a-z0-9,_ -]+)\]/g)) {
    const pkg = catalog.packages.find((p) => p.language === 'python' && p.name === name);
    if (!pkg) continue; // a Java or Node name followed by [ is not an extra
    for (const extra of extras.split(',').map((e) => e.trim())) {
      if (!pkg.extras?.includes(extra)) fail(file, `${name}[${extra}]: ${name} has no extra "${extra}" (it has ${pkg.extras?.join(', ') || 'none'})`);
    }
  }
  if (!isPack) continue;

  // Bare names in the pack: a package of some language, or a name listed in NOT_PACKAGES. A file name with a version
  // (egradx-probe-1.0.0-windows-x64.msi) is checked by the name before the version.
  for (const [name] of text.matchAll(/(?<![A-Za-z0-9/@._-])egradx-[a-z][a-z0-9]*(?:-[a-z][a-z0-9]*)*(?![A-Za-z0-9_]|-[a-z])/g)) {
    if (!packageNames.has(name) && !NOT_PACKAGES[name]) {
      fail(file, `"${name}" is not a package or module in the repository`, `rename or remove it; if it is not a package, add it to NOT_PACKAGES in scripts/check-freshness.mjs with what it is`);
    }
  }
  // Pages.
  for (const [, page] of text.matchAll(/\bdocs\/([a-z0-9/-]+)\.md\b/g)) {
    if (!allPages.has(page)) fail(file, `docs/${page}.md is not a page of the portal`, 'point at the page that replaced it');
  }
  // Contract files.
  for (const [, contract] of text.matchAll(/\bcontracts\/([A-Za-z0-9/._-]+)/g)) {
    const clean = contract.replace(/[.,;:)]+$/, '');
    if (!existsSync(path.join(contractsRoot, clean))) fail(file, `contracts/${clean} does not exist`, 'point at the contract that replaced it');
  }
  // Error codes and other constants: each must be in the contracts.
  for (const [, code] of text.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)) {
    if (code.startsWith('EGRADX_')) continue;
    if (!errorCodes.has(code) && !new RegExp(`\\b${code}\\b`).test(contracts)) fail(file, `${code} is not an error code or value in contracts/`, 'use the code contracts/schemas/error-codes.json has now');
  }
  // Environment variables: declared somewhere in the SDK, the probes or OIM. EGRADX_PROBE_CLIENT_* is a prefix.
  for (const [name] of text.matchAll(/\bEGRADX_[A-Z0-9]+(?:_[A-Z0-9]+)*_?\*?/g)) {
    const bare = name.replace(/\*$/, '');
    const known = bare.endsWith('_') ? catalog.envNames.some((n) => n.startsWith(bare)) : catalog.envNames.includes(bare);
    if (!known) fail(file, `${bare} is not an environment variable the SDK or the probes read`, 'use the name the code reads now');
  }
  // Configuration keys and other egradx.* names: a key (or a prefix of keys) the Java SDK has, a probe-side key, a
  // Python module, or a name in the contracts or the recorded catalog (permissions, actions, event types).
  for (const [, raw] of text.matchAll(/`(egradx\.[A-Za-z0-9.<>*_-]+)`/g)) {
    const key = raw.replace(/[.*]+$/, '');
    const known =
      configKeys.some((k) => k === key || k.startsWith(`${key}.`) || key.startsWith(`${k}.`)) ||
      catalog.configPrefixes.probe.some((p) => key === p || key.startsWith(`${p}.`)) ||
      [...pythonModules].some((m) => key === m || key.startsWith(`${m}.`)) ||
      contracts.includes(key) ||
      recorded.includes(key);
    if (!known) fail(file, `${key} is not a configuration key, module, permission or contract name`, 'use the name the SDK has now (docs/reference/configuration.md)');
  }
  // Counts go stale without anyone noticing: name the source instead.
  for (const [count] of text.matchAll(/\b(?:\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty)\s+(?:`[^`]+`\s+)?(?:calls|codes|error codes|endpoints|packages|modules|keys)\b/gi)) {
    fail(file, `"${count}" states a count, which goes stale silently`, 'name where the list is (a contract, a reference page) instead');
  }
}

// ---- Everything that exists is covered -----------------------------------------------------------------------------

const packText = packFiles.map(read).join('\n');
for (const pkg of catalog.packages.filter((p) => ['sdk', 'add-on', 'browser', 'copy-in', 'probe'].includes(p.role))) {
  const named = pages.some(([, text]) => mentionPattern(pkg.name).test(text)) || mentionPattern(pkg.name).test(packText);
  if (!named) {
    fail(pkg.dir, `${pkg.name} (${pkg.language}, ${pkg.role}) is named on no hand-written page and not in the AI pack`, 'write its guide or recipe, add it to the What\'s new page, and add its rules to ai-pack/AGENTS.md');
  }
}
for (const prefix of catalog.configPrefixes.sdk) {
  if (!configKeys.some((k) => k.startsWith(`${prefix}.`))) {
    fail('data/java-configuration.json', `no keys under ${prefix}, which the Java SDK declares`, 'run `node scripts/build-api-reference.mjs java-config` (after building the module), or `java` to build first');
  }
}
for (const prefix of catalog.configPrefixes.probe) {
  const env = prefix.replace(/-/g, '').replace(/\./g, '_').toUpperCase();
  if (!pages.some(([, text]) => text.includes(prefix) || text.includes(env))) {
    fail('content/docs', `no page names the probe's settings under ${prefix} (${env}_*)`, 'document them in the probe program guide');
  }
}
for (const [language, folder, page] of [['node', 'node', (p) => p.name.replace('@babulvaibhav/', '')], ['python', 'python', (p) => p.name], ['web', 'web', (p) => p.name.replace('@babulvaibhav/', '')]]) {
  for (const pkg of byLanguage(language).filter((p) => !p.private)) {
    if (!existsSync(path.join(app, 'content', 'docs', 'reference', folder, `${page(pkg)}.md`))) {
      fail(`content/docs/reference/${folder}`, `${pkg.name} has no API reference page`, `run \`node scripts/build-api-reference.mjs ${folder}\``);
    }
  }
}

// ---- The Java platform as the SDK's build has it ---------------------------------------------------------------------
// Text that states an older Spring Boot, shows Jackson 2 in Java code, or uses a Spring Boot 3 key goes stale silently
// when the platform moves. Checked in the pack, the templates, the hand-written pages and, in the monorepo, the
// workspace's READMEs, docs/ and the comments of its POMs. What's new and the upgrading page tell the history, so they
// may name the old; so may a line that names the new key beside the old one (it explains the rename), and the design
// records listed in HISTORY.

const bootMinor = catalog.platform.springBoot.split('.').slice(0, 2).join('.');
const bootMajor = bootMinor.split('.')[0];
/** Spring Boot 3 names and their Spring Boot 4 replacements (operate/upgrading.mdx, "Renamed keys"). */
const OLD_KEYS = [
  [/\bspring\.grpc\.server\.host\b/, 'spring.grpc.server.address'],
  [/\bspring\.grpc\.server\.keep-alive\b/, 'spring.grpc.server.keepalive'],
  [/\bspring\.grpc\.server\.max-inbound-message-size\b/, 'spring.grpc.server.inbound.message.max-size'],
  [/\bspring\.http\.client\.(?!s)/, 'spring.http.clients.'],
  [/\bmanagement\.otlp\.tracing\b/, 'management.opentelemetry.tracing.export.otlp'],
  [/\bserver\.forward-headers-strategy\b/, 'server.request.header.forwarded.strategy'],
  [/(?<![\w-])spring-boot-starter-web(?![\w-])/, 'spring-boot-starter-webmvc'],
  [/(?<!security-)spring-boot-starter-oauth2-resource-server\b/, 'spring-boot-starter-security-oauth2-resource-server'],
];
/** Pages and documents that record the move itself, or decisions taken before it. */
const HISTORY = [/^content\/docs\/whats-new\.mdx$/, /^content\/docs\/operate\/upgrading\.mdx$/, /^docs\/assistant\//, /\/results\//, /^docs\/architecture\/restructure-log\.md$/, /^docs\/known-issues\.md$/];
/**
 * A YAML file with each line given its full key ("spring.grpc.server.host: …" for a "host:" under "server:" under
 * "grpc:" under "spring:"), line for line, so the key checks below see nested Spring settings too.
 */
function flattenYaml(text) {
  const stack = [];
  return text.split('\n').map((line) => {
    const m = /^(\s*)([A-Za-z0-9_.-]+):(.*)$/.exec(line);
    if (!m) return line;
    const indent = m[1].length;
    while (stack.length && stack.at(-1).indent >= indent) stack.pop();
    stack.push({ indent, key: m[2] });
    return `${stack.map((s) => s.key).join('.')}:${m[3]}`;
  });
}
/** Spring settings: application*.yml, application*.properties, and the Initializr's application.yml.hbs. */
const isConfig = (name) => /^application.*\.(ya?ml|properties)(\.hbs)?$/.test(name);
const platformTexts = [
  ...packFiles.map((file) => [file, read(file)]),
  ...templateFiles.filter((file) => /\.(hbs|md|java|ts|tsx|py|ya?ml|json)$/.test(file))
    .map((file) => [file, /\.ya?ml\.hbs$/.test(file) && isConfig(path.posix.basename(file)) ? flattenYaml(read(file)).join('\n') : read(file)]),
  ...pages.map(([slug, text]) => [`content/docs/${slug || 'index'}.mdx`, text]),
];
if (existsSync(path.join(monorepo, 'sdks'))) {
  const SKIP_DIRS = new Set(['node_modules', 'target', 'dist', '.venv', 'build', '.next', 'out', '__pycache__', '.matrix', '.run', '.cache', '.tools', 'sources', 'public', 'egradx-wheels', 'generated', 'results']);
  const walk = function* (dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) yield* walk(full);
      else if (/^(README|KNOWN_LIMITATIONS)\.md$|^pom\.xml$/.test(entry.name) || isConfig(entry.name) || (/\.md$/.test(entry.name) && /[\\/](docs)[\\/]/.test(full))) yield full;
    }
  };
  for (const root of ['README.md', 'docs', 'apps', 'probes', 'sdks', 'conformance', 'contracts']) {
    const full = path.join(monorepo, root);
    if (!existsSync(full)) continue;
    const files = root.endsWith('.md') ? [full] : [...walk(full)];
    for (const file of files) {
      const relative = path.relative(monorepo, file).split(path.sep).join('/');
      if (relative.startsWith('apps/egradx-devportal/')) continue; // checked above, as the portal's own files
      let text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
      // A POM's comments only: its versions are the build's own business.
      if (file.endsWith('pom.xml')) text = [...text.matchAll(/<!--[\s\S]*?-->/g)].map((m) => m[0]).join('\n');
      // Spring settings: each line under its full key, so a nested spring.grpc.server.host is found too.
      else if (/\.ya?ml$/.test(file)) text = flattenYaml(text).join('\n');
      platformTexts.push([relative, text]);
    }
  }
}
for (const [file, text] of platformTexts) {
  if (HISTORY.some((pattern) => pattern.test(file))) continue;
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    const where = `${file}:${index + 1}`;
    for (const [, version] of line.matchAll(/Spring Boot (\d+\.\d+)(?:\.\d+)?/g)) {
      if (version !== bootMinor && version.split('.')[0] !== bootMajor) {
        fail(where, `says Spring Boot ${version}, but the SDK is built on ${catalog.platform.springBoot}`, 'say the current version, or word it as history ("was", "before")');
      }
    }
    for (const [pattern, replacement] of OLD_KEYS) {
      if (pattern.test(line) && !line.includes(replacement)) {
        fail(where, `uses the Spring Boot 3 name ${pattern.exec(line)[0]}`, `use ${replacement} (operate/upgrading.mdx, "Renamed keys")`);
      }
    }
  });
  // Jackson 2 in Java code: a ```java block (or a Java template) importing com.fasterxml.jackson.databind/.core.
  const javaCode = /\.java(\.hbs)?$/.test(file) ? [text] : [...text.matchAll(/```java[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]);
  for (const code of javaCode) {
    for (const [found] of code.matchAll(/com\.fasterxml\.jackson\.(?:databind|core)\.[A-Za-z.]+/g)) {
      fail(file, `Java code uses Jackson 2 (${found})`, 'use Jackson 3: tools.jackson.databind / tools.jackson.core (the annotations stay com.fasterxml.jackson.annotation)');
    }
  }
}

// ---- Publication wording ---------------------------------------------------------------------------------------------
// data/publication.json lists what is in a package registry and what is only built in the repository. A line that
// says "arrives with the next republish" (or "not yet published") about something published is stale; about something
// built only, it promises a republish that never carries it. What's new is history and isn't read. A line that names
// a date after the entry's is a newer change, which may rightly wait for the next republish.

{
  const publication = JSON.parse(read('data/publication.json'));
  const STALE = /next republish|arrives with the next|not yet in the published packages|until 1\.0\.0 is republished|not yet published|not published yet/i;
  const docsRoot = path.join(app, 'content', 'docs');
  const files = [...packFiles];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.mdx?$/.test(entry.name)) files.push(path.relative(app, full).split(path.sep).join('/'));
    }
  };
  walk(docsRoot);
  const names = (entry, line) => entry.names.filter((n) => line.toLowerCase().includes(n.toLowerCase()));
  for (const file of files.filter((f) => f !== 'content/docs/whats-new.mdx')) {
    read(file).split('\n').forEach((line, i) => {
      const phrase = STALE.exec(line)?.[0];
      if (!phrase) return;
      const where = `${file}:${i + 1}`;
      const dates = [...line.matchAll(/\b(20\d\d-\d\d-\d\d)\b/g)].map((m) => m[1]);
      for (const entry of publication.published) {
        const hit = names(entry, line);
        if (hit.length && !dates.some((d) => d > entry.date)) {
          fail(where, `says "${phrase}" next to ${hit[0]}, but ${entry.what} was published on ${entry.date} (data/publication.json)`, 'drop the note, or say it is in 1.0.0 since that date; for a newer change not yet republished, name its date on the line');
          return;
        }
      }
      for (const entry of publication.builtOnly) {
        const hit = names(entry, line);
        if (hit.length && /next republish|arrives with the next|until 1\.0\.0 is republished/i.test(line)) {
          fail(where, `says "${phrase}" next to ${hit[0]}, but ${entry.what} is built only, never in a republish (data/publication.json)`, `say it is ${entry.say}`);
        }
      }
    });
  }
}

// ---- The Initializr --------------------------------------------------------------------------------------------------

const manifest = JSON.parse(read('initializr/manifest.json'));
const sdk = JSON.parse(read('initializr/sdk.json'));
const shared = /sdkVersion:\s*'([^']+)'/.exec(read('lib/shared.ts'))?.[1];
for (const [where, version] of [['initializr/manifest.json', manifest.sdkVersion], ['initializr/sdk.json', sdk.sdkVersion], ['lib/shared.ts', shared]]) {
  if (version !== catalog.sdkVersion) fail(where, `SDK version ${version}, but the repository builds ${catalog.sdkVersion}`, 'set it to the repository\'s version');
}
for (const pkg of catalog.packages.filter((p) => p.version && p.version !== catalog.sdkVersion && !p.private)) {
  fail(pkg.dir, `${pkg.name} is version ${pkg.version}, the rest ${catalog.sdkVersion}`);
}
if (JSON.stringify(sdk.platform) !== JSON.stringify(catalog.platform)) {
  fail('initializr/sdk.json', 'its platform versions differ from sources/sdk-catalog.json', 'run `node scripts/sync-sources.mjs` in the monorepo');
}
const detail = Object.fromEntries(manifest.languages.map((l) => [l.id, l.detail]));
const { java, springBoot, node, python } = catalog.platform;
const expect = [
  ['java', `Java ${java}`],
  ['java', `Spring Boot ${springBoot.split('.').slice(0, 2).join('.')}`],
  ['node', `Node ${node.split('.')[0]}`],
];
for (const [language, words] of expect) {
  if (!detail[language]?.includes(words)) fail('initializr/manifest.json', `the ${language} language says "${detail[language]}", which lacks "${words}" (the SDK's own build)`, 'update its detail');
}
const pythonShown = /Python (\d+\.\d+)/.exec(detail.python ?? '')?.[1];
if (!pythonShown || pythonShown.split('.').map(Number).reduce((a, v) => a * 100 + v) < python.split('.').map(Number).reduce((a, v) => a * 100 + v)) {
  fail('initializr/manifest.json', `the python language says "${detail.python}", older than the SDK's floor ${python}`, 'update its detail');
}
for (const problem of await staticProblems(catalog)) fail('initializr', problem, 'fix the template, or run `node scripts/sync-sources.mjs` if the SDK changed');

const examples = spawnSync(process.execPath, ['--no-warnings', path.join(app, 'scripts', 'generate-examples.mjs'), '--check'], { cwd: app, encoding: 'utf8' });
if (examples.status !== 0) {
  fail('examples/', `the example applications differ from what the templates make:\n${(examples.stdout + examples.stderr).trim().split('\n').slice(-8).join('\n')}`, 'run `node scripts/generate-examples.mjs` and review the change');
}

if (problems.length) {
  console.error(`Freshness check: ${problems.length} problem(s). The portal, the AI pack or the Initializr no longer matches the repository.\n\n  ${problems.join('\n  ')}\n\nREADME.md, "Keeping the portal current", says what is generated and what to update by hand.`);
  process.exit(1);
}
console.log(`Freshness: the AI pack, the Initializr and the references match the repository (${catalog.packages.length} packages and modules, SDK ${catalog.sdkVersion})`);
