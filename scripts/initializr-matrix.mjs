// The Initializr's test matrix, shared by scripts/test-initializr.mjs (which builds, tests and starts each combination)
// and scripts/check-freshness.mjs (which, on every build, generates each one and checks it against the SDK as the
// repository has it today: every SDK package it depends on exists, at the SDK's version, with extras that exist, on
// the platform versions the SDK's own build uses). The static half needs no network, database or token.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** run: 'full' = build, test, start and sign in; 'build' = build only (a broker it would need is not started here). */
export const COMBOS = [
  { lang: 'java', name: 'minimal', caps: '', run: 'full' },
  { lang: 'java', name: 'all', caps: 'email,events,log-shipping,tracing', fe: 'vite', run: 'full' },
  { lang: 'java', name: 'rabbitmq', caps: 'events:transport=rabbitmq', fe: 'next', run: 'build' },
  { lang: 'java', name: 'kafka', caps: 'events:transport=kafka,log-shipping', run: 'build' },
  { lang: 'java', name: 'platform', caps: 'files,redis,grpc,probes', run: 'full' },
  // Licensing and the assistant: with every other capability (each module's licence catalogue, the route check), and each alone.
  { lang: 'java', name: 'product', caps: 'licensing,assistant,email,events,tracing,files,redis,grpc,probes', fe: 'vite', run: 'full' },
  { lang: 'java', name: 'licensing', caps: 'licensing', fe: 'next', run: 'full' },
  { lang: 'java', name: 'assistant', caps: 'assistant', run: 'full' },
  { lang: 'node', name: 'minimal', caps: '', run: 'full' },
  { lang: 'node', name: 'all', caps: 'email,events,log-shipping,tracing', fe: 'next', run: 'full' },
  { lang: 'node', name: 'rabbitmq', caps: 'events:transport=rabbitmq', run: 'build' },
  { lang: 'node', name: 'kafka', caps: 'events:transport=kafka', fe: 'vite', run: 'build' },
  { lang: 'node', name: 'platform', caps: 'files,redis,grpc,probes', run: 'full' },
  { lang: 'node', name: 'product', caps: 'licensing,assistant,email,events,tracing,files,redis,grpc,probes', fe: 'next', run: 'full' },
  { lang: 'node', name: 'licensing', caps: 'licensing', fe: 'vite', run: 'full' },
  { lang: 'node', name: 'assistant', caps: 'assistant', run: 'full' },
  { lang: 'python', name: 'minimal', caps: '', run: 'full' },
  { lang: 'python', name: 'all', caps: 'email,events,log-shipping,tracing', fe: 'vite', run: 'full' },
  { lang: 'python', name: 'rabbitmq', caps: 'events:transport=rabbitmq', fe: 'next', run: 'build' },
  { lang: 'python', name: 'kafka', caps: 'events:transport=kafka', run: 'build' },
  { lang: 'python', name: 'platform', caps: 'files,redis,grpc,probes', run: 'full' },
  { lang: 'python', name: 'product', caps: 'licensing,assistant,email,events,tracing,files,redis,grpc,probes', fe: 'vite', run: 'full' },
  { lang: 'python', name: 'licensing', caps: 'licensing', fe: 'next', run: 'full' },
  { lang: 'python', name: 'assistant', caps: 'assistant', run: 'full' },
];

export function queryOf(combo) {
  const params = new URLSearchParams({ lang: combo.lang, group: 'com.acme', artifact: `mx-${combo.lang}-${combo.name}` });
  if (combo.caps) params.set('caps', combo.caps);
  if (combo.fe) params.set('fe', combo.fe);
  return params.toString();
}

/** The templates and the copy-in screens, as the /start page has them (initializr/load-templates.ts). */
export async function readTemplates() {
  const loader = await import(pathToFileURL(path.join(app, 'initializr', 'load-templates.ts')).href);
  return loader.readTemplates(app);
}

/** The manifest with the SDK's facts (initializr/sdk.json) merged in, as the /start page has it. */
export async function loadInitializr() {
  const core = await import(pathToFileURL(path.join(app, 'initializr', 'core', 'index.ts')).href);
  const manifest = core.withSdk(
    JSON.parse(readFileSync(path.join(app, 'initializr', 'manifest.json'), 'utf8')),
    JSON.parse(readFileSync(path.join(app, 'initializr', 'sdk.json'), 'utf8')),
  );
  return { ...core, manifest };
}

/**
 * Every problem with the projects the matrix generates, measured against the catalog (sources/sdk-catalog.json): an
 * SDK package that doesn't exist or isn't published, a version other than the SDK's, an extra the package lacks, a
 * platform version other than the SDK's own. Also checks every language once
 * with everything chosen. Returns plain sentences; empty means all is well.
 */
export async function staticProblems(catalog) {
  const { generate, fromQuery, manifest } = await loadInitializr();
  const templates = await readTemplates();
  const { sdkVersion, platform } = catalog;
  const byName = new Map(catalog.packages.map((p) => [`${p.language}:${p.name}`, p]));
  const javaModules = new Set(catalog.packages.filter((p) => p.language === 'java').map((p) => p.name));
  const bom = catalog.packages.find((p) => p.language === 'java' && p.role === 'bom');
  const problems = [];
  const everything = ['java', 'node', 'python'].flatMap((lang) =>
    ['none', 'vite', 'next'].map((fe) => ({ lang, name: `everything-${fe}`, caps: manifest.capabilities.filter((c) => !c.always).map((c) => c.id).join(','), fe: fe === 'none' ? undefined : fe, extras: manifest.extras.map((e) => e.id).join(',') })),
  );
  for (const combo of [...COMBOS, ...everything]) {
    const label = `${combo.lang}:${combo.name}`;
    const query = queryOf(combo) + (combo.extras ? `&extras=${combo.extras}` : '');
    let files;
    try {
      files = generate(manifest, fromQuery(manifest, query), templates);
    } catch (error) {
      problems.push(`${label}: the Initializr could not generate it: ${error.message}`);
      continue;
    }
    for (const file of files) {
      // (A value the templates miss renders as empty, so the version checks below catch it.)
      const name = path.posix.basename(file.path);
      if (name === 'pom.xml') {
        const xml = file.content.replace(/<!--[\s\S]*?-->/g, '');
        const parent = /<parent>[\s\S]*?<artifactId>spring-boot-starter-parent<\/artifactId>\s*<version>([^<]+)</.exec(xml)?.[1];
        if (parent !== platform.springBoot) problems.push(`${label} pom.xml: Spring Boot ${parent}, but the SDK is built on ${platform.springBoot}`);
        const java = /<java\.version>([^<]+)</.exec(xml)?.[1];
        if (java !== platform.java) problems.push(`${label} pom.xml: Java ${java}, but the SDK is built for ${platform.java}`);
        for (const [, body] of xml.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
          if (!/<groupId>com\.egradx<\/groupId>/.test(body)) continue;
          const artifact = /<artifactId>([^<]+)</.exec(body)?.[1];
          const version = /<version>([^<]+)</.exec(body)?.[1];
          if (!javaModules.has(artifact)) problems.push(`${label} pom.xml: com.egradx:${artifact} is not a module of sdks/java`);
          else if (artifact === 'egradx-bom' ? version !== sdkVersion : version !== undefined) {
            problems.push(`${label} pom.xml: com.egradx:${artifact} at ${version ?? 'no version'}; ${artifact === 'egradx-bom' ? `the BOM must be ${sdkVersion}` : 'the BOM sets the version'}`);
          }
        }
        if (!bom) problems.push(`${label} pom.xml: sdks/java has no egradx-bom`);
      }
      if (name === 'package.json') {
        const json = JSON.parse(file.content);
        for (const [dep, version] of Object.entries({ ...json.dependencies, ...json.devDependencies })) {
          if (!dep.startsWith('@babulvaibhav/')) continue;
          const pkg = byName.get(`node:${dep}`) ?? byName.get(`web:${dep}`);
          if (!pkg) problems.push(`${label} ${file.path}: ${dep} is not a package of sdks/node or sdks/web`);
          else if (pkg.private) problems.push(`${label} ${file.path}: ${dep} is not published (private)`);
          else if (version !== sdkVersion) problems.push(`${label} ${file.path}: ${dep}@${version}, but the SDK is ${sdkVersion}`);
        }
        if (file.path.startsWith('backend/') && json.engines?.node !== `>=${platform.node}`) {
          problems.push(`${label} ${file.path}: engines.node is ${json.engines?.node}, but the SDK's packages need >=${platform.node}`);
        }
      }
      if (name === 'pyproject.toml') {
        const list = /^dependencies\s*=\s*\[([\s\S]*?)\]\s*$/m.exec(file.content)?.[1] ?? '';
        for (const [, requirement] of list.matchAll(/"([^"]+)"/g)) {
          const m = /^(egradx-[a-z0-9-]+)(?:\[([^\]]+)\])?\s*(?:==\s*([^\s,;]+))?/.exec(requirement);
          if (!m) continue;
          const [, dist, extras, version] = m;
          const pkg = byName.get(`python:${dist}`);
          if (!pkg) problems.push(`${label} pyproject.toml: ${dist} is not a package of sdks/python`);
          else {
            for (const extra of (extras ?? '').split(',').map((e) => e.trim()).filter(Boolean)) {
              if (!pkg.extras?.includes(extra)) problems.push(`${label} pyproject.toml: ${dist} has no extra [${extra}] (it has ${pkg.extras?.join(', ') || 'none'})`);
            }
            if (version !== sdkVersion) problems.push(`${label} pyproject.toml: ${dist}==${version ?? '(unpinned)'}, but the SDK is ${sdkVersion}`);
          }
        }
        const python = /^requires-python\s*=\s*">=([^"]+)"/m.exec(file.content)?.[1];
        if (python !== platform.python) problems.push(`${label} pyproject.toml: requires-python >=${python}, but the SDK's packages need >=${platform.python}`);
      }
    }
  }
  return [...new Set(problems)];
}
