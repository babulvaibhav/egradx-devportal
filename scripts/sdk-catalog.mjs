// The SDK catalog: every package and module the monorepo ships, read from the repository itself (Maven POMs,
// package.json, pyproject.toml), with what each one is for, what it depends on, the platform versions and the
// configuration prefixes and environment variables the code declares. Nothing here is typed by hand, so a package
// added, renamed or removed shows up in the portal, the AI context pack and the Initializr on the next build.
//
// Writes, in the monorepo (scripts/sync-sources.mjs runs it after copying sources/):
//   sources/sdk-catalog.json   the catalog (read by build-reference.mjs, check-freshness.mjs and the AI pack's route)
//   initializr/sdk.json        what the Initializr's templates need of it: the platform versions and the add-on packages
// Both are committed, so a build outside the monorepo uses them as they are.
//
//   node scripts/sdk-catalog.mjs           write both (monorepo only)
//   node scripts/sdk-catalog.mjs --print   print the catalog instead
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const monorepo = path.resolve(app, '..', '..');
export const CATALOG_FILE = path.join(app, 'sources', 'sdk-catalog.json');
export const INITIALIZR_SDK_FILE = path.join(app, 'initializr', 'sdk.json');

const read = (file) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const oneLine = (text) => (text ?? '').replace(/\s+/g, ' ').trim();

// ---- Maven -------------------------------------------------------------------------------------------------------

function pomOf(file) {
  const xml = read(file).replace(/<!--[\s\S]*?-->/g, '');
  const own = xml
    .replace(/<parent>[\s\S]*?<\/parent>/, '')
    .replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, '')
    .replace(/<build>[\s\S]*?<\/build>/g, '')
    .replace(/<profiles>[\s\S]*?<\/profiles>/g, '');
  const tag = (name, text = own) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim();
  const dependencies = [...own.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)]
    .map(([, body]) => ({ group: tag('groupId', body), artifact: tag('artifactId', body), scope: tag('scope', body) ?? 'compile', optional: tag('optional', body) === 'true' }))
    .filter((d) => d.group === 'com.egradx' && d.scope !== 'test');
  return {
    artifact: tag('artifactId'),
    packaging: tag('packaging') ?? 'jar',
    description: oneLine(tag('description')),
    modules: [...xml.matchAll(/<module>([^<]+)<\/module>/g)].map((m) => m[1].trim()),
    dependencies,
    xml,
  };
}

function mavenPackages(root, language) {
  const reactor = pomOf(path.join(root, 'pom.xml'));
  // An aggregator's own modules count too (probes/packs holds one module per capability pack).
  return reactor.modules.flatMap((module) => {
    const pom = pomOf(path.join(root, module, 'pom.xml'));
    const nested = pom.packaging === 'pom' && pom.modules.length ? mavenPackages(path.join(root, module), language) : [];
    return [{
      language,
      name: pom.artifact,
      dir: path.relative(monorepo, path.join(root, module)).split(path.sep).join('/'),
      coordinate: `com.egradx:${pom.artifact}`,
      packaging: pom.packaging,
      description: pom.description || readmeLine(path.join(root, module)),
      dependsOn: pom.dependencies.filter((d) => !d.optional).map((d) => d.artifact),
      optionalDependsOn: pom.dependencies.filter((d) => d.optional).map((d) => d.artifact),
    }, ...nested];
  });
}

/** A module without a <description>: the first paragraph of its README, if it has one. */
function readmeLine(dir) {
  const file = path.join(dir, 'README.md');
  if (!existsSync(file)) return '';
  const paragraph = read(file).split(/\n\s*\n/).map((p) => p.trim()).find((p) => p && !p.startsWith('#') && !p.startsWith('|') && !p.startsWith('```') && !p.startsWith('>'));
  return oneLine((paragraph ?? '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')).slice(0, 400);
}

// ---- npm and Python ----------------------------------------------------------------------------------------------

function npmPackages(root, language) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(root, e.name, 'package.json')))
    .map((e) => {
      const json = JSON.parse(read(path.join(root, e.name, 'package.json')));
      const deps = Object.keys({ ...json.dependencies, ...json.peerDependencies }).filter((d) => d.startsWith('@babulvaibhav/'));
      return {
        language,
        name: json.name,
        dir: path.relative(monorepo, path.join(root, e.name)).split(path.sep).join('/'),
        coordinate: json.name,
        version: json.version,
        private: json.private === true,
        description: oneLine(json.description) || readmeLine(path.join(root, e.name)),
        nodeEngine: json.engines?.node,
        dependsOn: deps,
        optionalDependsOn: Object.keys(json.optionalDependencies ?? {}).filter((d) => d.startsWith('@babulvaibhav/'))
          .concat(Object.entries(json.peerDependenciesMeta ?? {}).filter(([, m]) => m.optional).map(([d]) => d)),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The [project] table of a pyproject.toml, read with the few TOML forms the SDK's files use. */
function pyprojectOf(file) {
  const toml = read(file);
  const section = (name) => new RegExp(`^\\[${name.replace(/[.[\]]/g, '\\$&')}\\]\\n([\\s\\S]*?)(?=^\\[|$(?![\\s\\S]))`, 'm').exec(toml)?.[1] ?? '';
  const project = section('project');
  const value = (key) => new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm').exec(project)?.[1];
  const list = (text) => [...text.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  // A list ends at a ] that closes a line, not at the ] of an extra ("egradx-auth[fastapi]").
  const dependencies = list(/^dependencies\s*=\s*\[([\s\S]*?)\]\s*$/m.exec(project)?.[1] ?? '');
  const extras = {};
  for (const [, key, body] of section('project.optional-dependencies').matchAll(/^([A-Za-z0-9_-]+)\s*=\s*\[([\s\S]*?)\]\s*$/gm)) extras[key] = list(body);
  return { name: value('name'), version: value('version'), description: oneLine(value('description')), requiresPython: value('requires-python'), dependencies, extras };
}

const pyName = (requirement) => /^([A-Za-z0-9_.-]+)/.exec(requirement)?.[1];

function pythonPackages(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && existsSync(path.join(root, e.name, 'pyproject.toml')))
    .map((e) => {
      const py = pyprojectOf(path.join(root, e.name, 'pyproject.toml'));
      const sdkNames = (requirements) => requirements.map(pyName).filter((n) => n?.startsWith('egradx-'));
      return {
        language: 'python',
        name: py.name,
        dir: path.relative(monorepo, path.join(root, e.name)).split(path.sep).join('/'),
        coordinate: py.name,
        version: py.version,
        description: py.description || readmeLine(path.join(root, e.name)),
        requiresPython: py.requiresPython,
        extras: Object.keys(py.extras).sort(),
        // What it is imported as: egradx-file-storage is egradx.files.
        modules: existsSync(path.join(root, e.name, 'src', 'egradx'))
          ? readdirSync(path.join(root, e.name, 'src', 'egradx'), { withFileTypes: true }).filter((m) => m.isDirectory() && !m.name.startsWith('_')).map((m) => `egradx.${m.name}`).sort()
          : [],
        dependsOn: sdkNames(py.dependencies),
        optionalDependsOn: [...new Set(Object.values(py.extras).flatMap(sdkNames))],
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ---- Roles -------------------------------------------------------------------------------------------------------

/**
 * What a package is to an application, from the dependency graph alone:
 *   sdk        the one dependency (egradx-sdk)
 *   bom        the version list (Java)
 *   included   egradx-sdk brings it: never added by hand
 *   add-on     added beside egradx-sdk for a capability of its own (nothing else in the SDK requires it)
 *   supporting brought by an add-on, not added by hand
 *   browser    a web package; copy-in: the screens registry, not installed
 *   probe      a module of the probe side (probes/)
 */
/**
 * The only roles the graph can't tell: a package an application adds itself that another add-on also requires. Keep
 * this short; a new package gets its role from the graph and needs no entry.
 */
const ROLE_OVERRIDES = {
  // Added to serve gRPC; egradx-probe-service also requires them.
  'java:egradx-grpc-service': 'add-on',
  'python:egradx-grpc': 'add-on',
  // Added for row-level security; its test kit, egradx-tenancy-test, also requires it.
  'java:egradx-tenancy': 'add-on',
  // Each added for its own capability; the P2 libraries require them too (egradx-webhooks and egradx-connectors need
  // egradx-platform-events and egradx-secrets, egradx-connectors egradx-scheduler and egradx-webhooks, egradx-search
  // egradx-api), which does not make them parts nobody adds by hand.
  'java:egradx-platform-events': 'add-on',
  'java:egradx-scheduler': 'add-on',
  'java:egradx-api': 'add-on',
  'java:egradx-secrets': 'add-on',
  'java:egradx-webhooks': 'add-on',
};

function assignRoles(packages) {
  for (const language of ['java', 'node', 'python']) {
    const own = packages.filter((p) => p.language === language);
    const byName = new Map(own.map((p) => [p.name, p]));
    const umbrella = own.find((p) => /(^|\/)egradx-sdk$/.test(p.name));
    const included = new Set();
    const walk = (name) => {
      for (const dep of byName.get(name)?.dependsOn ?? []) {
        if (included.has(dep)) continue;
        included.add(dep);
        walk(dep);
      }
    };
    if (umbrella) walk(umbrella.name);
    // Required (not optionally) by another module of either side: brought by that one, never added by hand.
    const requiredBy = (name) => packages.filter((p) => (p.language === language || p.language === 'probe') && p.dependsOn.includes(name));
    for (const p of own) {
      if (p === umbrella) p.role = 'sdk';
      else if (p.packaging === 'pom') p.role = 'bom';
      else if (included.has(p.name)) p.role = 'included';
      else p.role = ROLE_OVERRIDES[`${language}:${p.name}`] ?? (requiredBy(p.name).length === 0 ? 'add-on' : 'supporting');
    }
    // An add-on egradx-sdk can bring as an optional part (Python's egradx-sdk[files]) stays an add-on.
    for (const name of umbrella?.optionalDependsOn ?? []) if (byName.get(name)) byName.get(name).role = 'add-on';
  }
  for (const p of packages.filter((p) => p.language === 'web')) p.role = p.private ? 'copy-in' : 'browser';
  for (const p of packages.filter((p) => p.language === 'probe')) p.role = 'probe';
}

// ---- Declared names ----------------------------------------------------------------------------------------------

const SOURCE = /\.(java|kt|ts|tsx|mts|py|md|json|ya?ml|properties|ps1|sh|wxs|service|toml|env|cmd|bat)$/;
const SKIP = new Set(['node_modules', 'target', 'dist', '.venv', 'build', '.next', 'out', '__pycache__', 'egradx-wheels', 'generated', '.matrix']);

function* sourceFiles(dir) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') && entry.name !== '.env.example') continue;
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* sourceFiles(full);
    else if (SOURCE.test(entry.name)) yield full;
  }
}

/** Every @ConfigurationProperties prefix under egradx.*, and every EGRADX_* name, the SDK and the probes declare. */
function declaredNames() {
  const prefixes = { sdk: new Set(), probe: new Set() };
  const env = new Set();
  for (const [kind, roots] of [['sdk', ['sdks']], ['probe', ['probes']], ['other', ['contracts', 'apps/egradx-oim']]]) {
    for (const root of roots) {
      for (const file of sourceFiles(path.join(monorepo, root))) {
        const text = readFileSync(file, 'utf8');
        if (kind !== 'other' && file.endsWith('.java')) {
          for (const m of text.matchAll(/@ConfigurationProperties\(\s*(?:(?:prefix|value)\s*=\s*)?"(egradx\.[^"]+)"/g)) prefixes[kind].add(m[1]);
        }
        for (const m of text.matchAll(/\bEGRADX_[A-Z0-9]+(?:_[A-Z0-9]+)*/g)) env.add(m[0]);
      }
    }
  }
  return { configPrefixes: { sdk: [...prefixes.sdk].sort(), probe: [...prefixes.probe].sort() }, envNames: [...env].sort() };
}

// ---- Where each package is documented -----------------------------------------------------------------------------

/** Pages written by hand (not generated), as [slug, text]. */
export function handWrittenPages() {
  const root = path.join(app, 'content', 'docs');
  const pages = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.mdx?$/.test(entry.name)) {
        const text = read(full);
        if (/Generated by scripts\//.test(text.slice(0, 600))) continue;
        const slug = path.relative(root, full).split(path.sep).join('/').replace(/\.mdx?$/, '').replace(/\/?index$/, '');
        pages.push([slug, text]);
      }
    }
  };
  walk(root);
  return pages.sort(([a], [b]) => a.localeCompare(b));
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The name as a word of its own: egradx-probe is not found inside egradx-probe-core. */
export const mentionPattern = (name) => new RegExp(`(?<![A-Za-z0-9/@_-])${escape(name)}(?![A-Za-z0-9_-])`, 'g');

/** The guide (else recipe, else any page) that names the package most, for "see …" links. */
function docsFor(pkg, pages) {
  const names = [pkg.name];
  if (pkg.language === 'node' || pkg.language === 'web') names.push(pkg.name.replace(/^@babulvaibhav\//, ''));
  // A page named after the package's topic first (egradx-file-storage: guides/files), then guides and operate before
  // recipes before the rest, then the page that names it most densely. Deterministic: the link moves only when pages do.
  const stems = pkg.name.replace(/^@babulvaibhav\//, '').replace(/^egradx-/, '').split('-').filter((w) => !['service', 'storage', 'platform', 'sdk', 'context', 'manager'].includes(w));
  let best;
  for (const [slug, text] of pages) {
    const count = (text.match(mentionPattern(pkg.name)) ?? []).length;
    if (count === 0 || slug === 'whats-new') continue;
    const words = slug.split('/').pop().split('-');
    const topic = stems.length > 0 && stems.every((w) => words.some((part) => part.startsWith(w) || w.startsWith(part))) ? 1 : 0;
    const area = slug.startsWith('guides/') || slug.startsWith('operate/') ? 3 : slug.startsWith('recipes/') ? 2 : slug.startsWith('get-started/') ? 1 : 0;
    const score = [topic, area, (count * 1000) / text.length];
    const better = !best || (() => {
      const i = score.findIndex((v, j) => v !== best.score[j]);
      return i >= 0 && score[i] > best.score[i];
    })();
    if (better) best = { slug, score };
  }
  return best ? `/docs/${best.slug}` : undefined;
}

// ---- The catalog -------------------------------------------------------------------------------------------------

export function buildCatalog() {
  const javaRoot = path.join(monorepo, 'sdks', 'java');
  const rootPom = read(path.join(javaRoot, 'pom.xml'));
  const parent = /<parent>[\s\S]*?<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([^<]+)<\/version>/.exec(rootPom)?.[1];
  const javaVersion = /<java\.version>([^<]+)<\/java\.version>/.exec(rootPom)?.[1];
  const sdkVersion = /<artifactId>egradx-sdk-root<\/artifactId>\s*(?:<[^>]+>[^<]*<\/[^>]+>\s*)*?<version>([^<]+)<\/version>/.exec(rootPom)?.[1]
    ?? /<egradx\.sdk\.version>([^<]+)</.exec(rootPom)?.[1];

  const packages = [
    ...mavenPackages(javaRoot, 'java'),
    ...npmPackages(path.join(monorepo, 'sdks', 'node', 'packages'), 'node'),
    ...pythonPackages(path.join(monorepo, 'sdks', 'python', 'packages')),
    ...npmPackages(path.join(monorepo, 'sdks', 'web', 'packages'), 'web'),
    ...mavenPackages(path.join(monorepo, 'probes'), 'probe'),
  ];
  for (const p of packages) if (p.language === 'java' || p.language === 'probe') p.version = sdkVersion;
  assignRoles(packages);

  const pages = handWrittenPages();
  const slugs = new Set(pages.map(([slug]) => slug));
  for (const p of packages) {
    // The one dependency and the BOM: the language's quickstart.
    const quickstart = `get-started/quickstart-${p.language}`;
    const docs = (p.role === 'sdk' || p.role === 'bom') && slugs.has(quickstart) ? `/docs/${quickstart}` : docsFor(p, pages);
    if (docs) p.docs = docs;
  }

  // The newest Node and the oldest Python the application's packages need.
  const floors = (values) => values.filter(Boolean).map((v) => /([\d.]+)/.exec(v)?.[1]).filter(Boolean);
  const compare = (a, b) => {
    const [x, y] = [a.split('.').map(Number), b.split('.').map(Number)];
    for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
    return 0;
  };
  const nodeFloor = floors(packages.filter((p) => p.language === 'node').map((p) => p.nodeEngine)).sort(compare).at(-1);
  const pythonFloor = floors(packages.filter((p) => p.language === 'python').map((p) => p.requiresPython)).sort(compare).at(-1);

  return {
    note: 'Generated by scripts/sdk-catalog.mjs from the monorepo (POMs, package.json, pyproject.toml, sources): do not edit.',
    sdkVersion,
    platform: { java: javaVersion, springBoot: parent, node: nodeFloor, python: pythonFloor },
    packages,
    ...declaredNames(),
  };
}

/**
 * What the Initializr's templates read: the platform, and per language the add-ons a project can take later (the
 * README lists those its choices did not already add). `capability` names the Initializr choice that adds one, found
 * by reading the language's dependency template, so a capability that starts adding a package needs no edit here.
 */
export function initializrFacts(catalog) {
  const templates = { java: 'java/pom.xml.hbs', node: 'node/package.json.hbs', python: 'python/pyproject.toml.hbs' };
  const addOns = {};
  for (const [language, template] of Object.entries(templates)) {
    const text = read(path.join(app, 'initializr', 'templates', template));
    addOns[language] = catalog.packages
      .filter((p) => p.language === language && p.role === 'add-on')
      .map((p) => {
        const capability = capabilityAround(text, language === 'java' ? `<artifactId>${p.name}</artifactId>` : `"${p.name}`);
        return { name: p.name, coordinate: p.coordinate, description: firstSentence(p.description), ...(p.docs ? { docs: p.docs } : {}), ...(capability ? { capability } : {}) };
      });
  }
  return {
    note: 'Generated by scripts/sdk-catalog.mjs from the monorepo: do not edit. The templates read it as {{sdk.…}}.',
    sdkVersion: catalog.sdkVersion,
    platform: catalog.platform,
    addOns,
  };
}

/** The capability whose {{#if cap.<id>}} block holds the first occurrence of `needle`, if any. */
function capabilityAround(template, needle) {
  const at = template.indexOf(needle);
  if (at < 0) return undefined;
  const stack = [];
  for (const m of template.slice(0, at).matchAll(/\{\{(#if|#unless|\/if|\/unless)\s*([^}]*)\}\}/g)) {
    if (m[1].startsWith('#')) stack.push(m[2].trim());
    else stack.pop();
  }
  for (const condition of stack.reverse()) {
    const cap = /^cap\.([a-z0-9-]+)$/.exec(condition);
    if (cap) return cap[1];
  }
  return 'always';
}

/** A package's description, cut to its first sentence for a list: no "EGRADX server SDK for Node:" lead, no notes. */
export function firstSentence(text) {
  let rest = (text ?? '')
    .replace(/^EGRADX server SDK for [A-Za-z]+:\s*/, '')
    .replace(/\s*\((?:see )?(?:docs|contracts)\/[^)]*\)/g, '');
  rest = rest.charAt(0).toUpperCase() + rest.slice(1);
  const sentence = /^(.+?[.;:])(\s|$)/.exec(rest)?.[1] ?? rest;
  return sentence.replace(/;$/, '.').replace(/:$/, '.');
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

export function writeCatalog() {
  const catalog = buildCatalog();
  writeFileSync(CATALOG_FILE, json(catalog));
  writeFileSync(INITIALIZR_SDK_FILE, json(initializrFacts(catalog)));
  return catalog;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!existsSync(path.join(monorepo, 'sdks'))) {
    console.error('Run this in the monorepo (egradx-v1-workspace): it reads sdks/ and probes/.');
    process.exit(1);
  }
  if (process.argv.includes('--print')) console.log(json(buildCatalog()));
  else {
    const catalog = writeCatalog();
    console.log(`sdk-catalog: ${catalog.packages.length} packages and modules, ${catalog.configPrefixes.sdk.length + catalog.configPrefixes.probe.length} configuration prefixes, ${catalog.envNames.length} environment variables`);
  }
}
