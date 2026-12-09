// The Initializr's test matrix (plan §6.4): every combination below is generated with the same code the /start page
// runs, then built, tested against PostgreSQL, started with its own development configuration and signed in to. A
// template that stops compiling, a test that fails, or a project that does not start fails the run.
//
//   node scripts/test-initializr.mjs                 every combination
//   node scripts/test-initializr.mjs java node       only these languages
//   node scripts/test-initializr.mjs --list          what would run
//   node scripts/test-initializr.mjs --static        only generate every combination and check it against the SDK in
//                                                    the repository (packages, versions, extras, platform): no
//                                                    network, database or token; npm run build runs the same check
//   node scripts/test-initializr.mjs --local-sdk …   build against the SDK in this repository instead of the published
//                                                    packages, for a change not yet published: Node links every
//                                                    @babulvaibhav/* package to sdks/node/packages (built with
//                                                    `pnpm -r build`), Python builds the wheels from sdks/python/packages,
//                                                    Java uses what `mvn install` put in ~/.m2. No token is needed
//   node scripts/test-initializr.mjs --keep …        keep each generated project in .matrix/ (deleted after its check
//                                                    otherwise, as the projects are large)
//
// Every run starts with that static check, so a project naming a package or version the SDK no longer has fails
// before anything is built.
//
// Needs: Java 21 and Maven, Node 24, uv; PostgreSQL at PGHOST (localhost:5432, postgres/postgres), where it creates and
// drops one database pair per combination; GITHUB_TOKEN with read:packages (or a Maven server "egradx-sdk-github" in
// ~/.m2/settings.xml, whose token is then used); EGRADX_WHEELS_DIR, a folder holding the Python wheels (default:
// examples/python/backend/egradx-wheels). Projects are generated into .matrix/ (git-ignored), and deleted after each check
// unless --keep.
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { COMBOS, loadInitializr, queryOf, readTemplates, staticProblems } from './initializr-matrix.mjs';

const app = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { generate, fromQuery, manifest } = await loadInitializr();
const windows = process.platform === 'win32';
const localSdk = process.argv.includes('--local-sdk');
const keep = process.argv.includes('--keep');

/** uv: UV, else the monorepo's own copy (.tools/uv, with its cache in .cache/uv), else the one on the PATH. */
const monorepo = path.resolve(app, '..', '..');
const workspaceUv = path.join(monorepo, '.tools', 'uv', windows ? 'Scripts/uv.exe' : 'bin/uv');
const uv = process.env.UV ?? (existsSync(workspaceUv) ? workspaceUv : 'uv');
const uvEnv = existsSync(workspaceUv) && !process.env.UV_CACHE_DIR ? { UV_CACHE_DIR: path.join(monorepo, '.cache', 'uv') } : {};

/** GITHUB_TOKEN, or the token of Maven's egradx-sdk-github server. Never printed. */
function githubToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  const settings = path.join(homedir(), '.m2', 'settings.xml');
  if (!existsSync(settings)) return undefined;
  const server = /<server>\s*<id>egradx-sdk-github<\/id>[\s\S]*?<password>([^<]+)<\/password>/.exec(readFileSync(settings, 'utf8'));
  return server?.[1]?.startsWith('${') ? undefined : server?.[1];
}

function sh(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: { ...process.env, ...options.env }, shell: windows, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    child.on('error', (error) => reject(new Error(`${command} ${args.join(' ')} could not start in ${options.cwd}: ${error.message}`)));
    child.on('close', (code) =>
      code === 0 ? resolve(output) : reject(new Error(`${command} ${args.join(' ')} failed (${code}) in ${options.cwd}\n${output.slice(-6000)}`)),
    );
  });
}

const pgConfig = { host: process.env.PGHOST ?? 'localhost', port: Number(process.env.PGPORT ?? 5432), user: process.env.PGUSER ?? 'postgres', password: process.env.PGPASSWORD ?? 'postgres' };
async function databases(names, action) {
  const client = new pg.Client({ ...pgConfig, database: 'postgres' });
  await client.connect();
  try {
    for (const name of names) {
      await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      if (action === 'create') await client.query(`CREATE DATABASE "${name}"`);
    }
  } finally {
    await client.end();
  }
}

async function freePort() {
  const net = await import('node:net');
  return new Promise((resolve) => {
    const server = net.createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** Starts the generated application with its own configuration, waits for it, signs in and creates a note. */
async function startAndSignIn(dir, combo, database) {
  const port = await freePort();
  const jdbc = `jdbc:postgresql://${pgConfig.host}:${pgConfig.port}/${database}`;
  const url = `postgresql://${pgConfig.user}:${pgConfig.password}@${pgConfig.host}:${pgConfig.port}/${database}`;
  // A free gRPC port too, so a project serving gRPC doesn't clash with anything already on 9090.
  const env = { PORT: String(port), DB_URL: jdbc, DATABASE_URL: url, EGRADX_KEY_PASSPHRASE: 'matrix-passphrase', SMTP_PORT: '1', EGRADX_GRPC_PORT: String(await freePort()) };
  const [command, args] =
    combo.lang === 'java'
      ? ['java', ['-jar', path.join('target', readdirSync(path.join(dir, 'target')).find((n) => n.endsWith('.jar') && !n.endsWith('-plain.jar')))]]
      : combo.lang === 'node'
        ? ['npm', ['start']]
        : [uv, ['run', 'python', '-m', database]];
  const child = spawn(command, args, { cwd: dir, env: { ...process.env, ...env, ...uvEnv }, shell: windows, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  const base = `http://localhost:${port}`;
  try {
    const deadline = Date.now() + 120_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`It stopped (exit ${child.exitCode})`);
      try {
        if ((await fetch(`${base}/egradx/auth/me`)).status < 500) break;
      } catch {
        /* not listening yet */
      }
      if (Date.now() > deadline) throw new Error('It did not start within 2 minutes');
      await new Promise((r) => setTimeout(r, 1000));
    }
    // The server listens before its start-up seeding (the demo organization) has run: try again for a while.
    let login;
    for (let attempt = 0; attempt < 30; attempt++) {
      login = await fetch(`${base}/egradx/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'ada@example.com', password: 'demo-password' }),
      });
      if (login.status !== 401) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (login.status !== 200) throw new Error(`Signing in answered ${login.status}: ${await login.text()}`);
    const { accessToken } = await login.json();
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${accessToken}` };
    const created = await fetch(`${base}/api/notes`, { method: 'POST', headers, body: JSON.stringify({ title: 'Matrix note' }) });
    if (created.status !== 201) throw new Error(`Creating a note answered ${created.status}: ${await created.text()}`);
    const list = await (await fetch(`${base}/api/notes`, { headers })).json();
    if (!list.some((n) => n.title === 'Matrix note')) throw new Error(`The note is not listed: ${JSON.stringify(list)}`);
    const caps = combo.caps.split(',').map((c) => c.split(':')[0]);
    if (caps.includes('licensing')) {
      // It started on its development licence (the note above needed it), and says so.
      const license = await (await fetch(`${base}/egradx/license`, { headers })).json();
      if (!license.active || !license.development) throw new Error(`The licence is not an active development licence: ${JSON.stringify(license)}`);
    }
    if (caps.includes('assistant')) {
      // No default model: the assistant answers, isn't set up, and offers the marked endpoint as a tool.
      const profile = await (await fetch(`${base}/egradx/assistant/profile`, { headers })).json();
      if (profile.setup?.state === 'ready') throw new Error(`The assistant is set up without being given a model: ${JSON.stringify(profile)}`);
      const tools = await (await fetch(`${base}/egradx/assistant/tools`, { headers })).json();
      if (!Array.isArray(tools) || !tools.some((t) => t.name === 'list_notes')) throw new Error(`list_notes is not a tool: ${JSON.stringify(tools)}`);
    }
  } catch (error) {
    throw new Error(`${error.message}\n--- application log ---\n${log.slice(-6000)}`);
  } finally {
    if (windows) await sh('taskkill', ['/pid', String(child.pid), '/T', '/F']).catch(() => {});
    else child.kill();
  }
}

/** --local-sdk, Node: every @babulvaibhav/* package the project names, or one of them needs, from sdks/node and sdks/web. */
function linkLocalNodePackages(projectDir) {
  const file = path.join(projectDir, 'package.json');
  const json = JSON.parse(readFileSync(file, 'utf8'));
  const local = {};
  for (const root of ['sdks/node/packages', 'sdks/web/packages']) {
    const dir = path.join(monorepo, root);
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const pkg = path.join(dir, entry.name, 'package.json');
      if (entry.isDirectory() && existsSync(pkg)) local[JSON.parse(readFileSync(pkg, 'utf8')).name] = `file:${path.join(dir, entry.name).split(path.sep).join('/')}`;
    }
  }
  const direct = new Set();
  for (const section of ['dependencies', 'devDependencies']) {
    for (const name of Object.keys(json[section] ?? {})) {
      if (local[name]) {
        json[section][name] = local[name];
        direct.add(name);
      }
    }
  }
  json.overrides = Object.fromEntries(Object.entries(local).filter(([name]) => !direct.has(name)));
  writeFileSync(file, `${JSON.stringify(json, null, 2)}
`);
}

/**
 * --local-sdk, Next.js: the linked packages live in sdks/web, outside the root Turbopack infers (the portal's own
 * repository), so it can't resolve them. Widen its root to the monorepo; a generated project never needs this.
 */
function turbopackRootAtMonorepo(projectDir) {
  const file = path.join(projectDir, 'next.config.ts');
  const config = readFileSync(file, 'utf8');
  const root = JSON.stringify(monorepo.split(path.sep).join('/'));
  writeFileSync(file, config.replace('const config: NextConfig = {', `const config: NextConfig = {
  turbopack: { root: ${root} },`));
}

/** --local-sdk, Python: the wheels of sdks/python/packages, built once per run into .matrix/local-wheels. */
let localWheels;
async function localPythonWheels() {
  if (localWheels) return localWheels;
  const out = path.join(app, '.matrix', 'local-wheels');
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const packages = path.join(monorepo, 'sdks', 'python', 'packages');
  for (const entry of readdirSync(packages, { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(path.join(packages, entry.name, 'pyproject.toml'))) {
      await sh(uv, ['build', '--wheel', '--quiet', '--out-dir', out, path.join(packages, entry.name)], { cwd: monorepo, env: uvEnv });
    }
  }
  return (localWheels = out);
}

async function runCombo(combo, templates, token) {
  const artifact = `mx-${combo.lang}-${combo.name}`;
  const moduleName = artifact.replace(/-/g, '_');
  const dir = path.join(app, '.matrix', artifact);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  for (const file of generate(manifest, fromQuery(manifest, queryOf(combo)), templates)) {
    mkdirSync(path.dirname(path.join(dir, file.path)), { recursive: true });
    writeFileSync(path.join(dir, file.path), file.content);
  }
  const full = combo.run === 'full';
  if (full) await databases([moduleName, `${moduleName}_test`], 'create');
  const env = { GITHUB_TOKEN: token, TEST_DB_URL: `jdbc:postgresql://${pgConfig.host}:${pgConfig.port}/${moduleName}_test`, TEST_DATABASE_URL: `postgresql://${pgConfig.user}:${pgConfig.password}@${pgConfig.host}:${pgConfig.port}/${moduleName}_test` };
  // The generated project: its API in backend/, a frontend (when chosen) in frontend/.
  const backend = path.join(dir, 'backend');
  try {
    if (combo.lang === 'java') {
      await sh('mvn', ['-B', '-q', full ? 'verify' : 'package', ...(full ? [] : ['-DskipTests'])], { cwd: backend, env });
    } else if (combo.lang === 'node') {
      if (localSdk) linkLocalNodePackages(backend);
      await sh('npm', ['install', '--no-audit', '--no-fund'], { cwd: backend, env });
      await sh('npx', ['prisma', 'generate'], { cwd: backend, env });
      await sh('npm', ['run', 'typecheck'], { cwd: backend, env });
      if (full) await sh('npm', ['test'], { cwd: backend, env });
    } else {
      const wheels = localSdk ? await localPythonWheels() : process.env.EGRADX_WHEELS_DIR ?? path.join(app, 'examples', 'python', 'backend', 'egradx-wheels');
      cpSync(wheels, path.join(backend, 'egradx-wheels'), { recursive: true });
      await sh(uv, ['sync', '--quiet'], { cwd: backend, env: { ...env, ...uvEnv } });
      if (full) await sh(uv, ['run', 'pytest', '-q'], { cwd: backend, env: { ...env, ...uvEnv } });
    }
    if (full) await startAndSignIn(backend, combo, moduleName);
    if (combo.fe) {
      if (localSdk) linkLocalNodePackages(path.join(dir, 'frontend'));
      if (localSdk && combo.fe === 'next') turbopackRootAtMonorepo(path.join(dir, 'frontend'));
      await sh('npm', ['install', '--no-audit', '--no-fund'], { cwd: path.join(dir, 'frontend'), env });
      await sh('npm', ['run', 'build'], { cwd: path.join(dir, 'frontend'), env });
    }
  } finally {
    if (full) await databases([moduleName, `${moduleName}_test`], 'drop').catch(() => {});
    if (!keep) rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  }
}

const wanted = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const combos = COMBOS.filter((c) => wanted.length === 0 || wanted.includes(c.lang) || wanted.includes(`${c.lang}:${c.name}`));
if (process.argv.includes('--list')) {
  for (const combo of combos) console.log(`${combo.lang}:${combo.name}  ${combo.run}  ?${queryOf(combo)}`);
  process.exit(0);
}
const catalog = JSON.parse(readFileSync(path.join(app, 'sources', 'sdk-catalog.json'), 'utf8'));
const staticFound = await staticProblems(catalog);
if (staticFound.length) {
  console.log(`FAIL  the generated projects don't match the SDK in the repository:\n  ${staticFound.join('\n  ')}`);
  process.exit(1);
}
console.log(`ok    static: every combination names SDK ${catalog.sdkVersion} packages that exist, on Java ${catalog.platform.java} / Spring Boot ${catalog.platform.springBoot}, Node ${catalog.platform.node}, Python ${catalog.platform.python}`);
if (process.argv.includes('--static')) process.exit(0);
const templates = await readTemplates();
// With --local-sdk nothing comes from GitHub Packages; the projects' .npmrc still names the variable, so it gets a stand-in.
const token = localSdk ? 'not-used-with-local-sdk' : githubToken();
if (!token) {
  console.error('Set GITHUB_TOKEN (read:packages): the generated projects install the SDK from GitHub Packages');
  process.exit(1);
}
const failures = [];
for (const combo of combos) {
  const started = Date.now();
  try {
    await runCombo(combo, templates, token);
    console.log(`ok    ${combo.lang}:${combo.name} (${combo.run}${combo.fe ? ` + ${combo.fe}` : ''}) ${((Date.now() - started) / 1000).toFixed(0)}s`);
  } catch (error) {
    failures.push(`${combo.lang}:${combo.name}`);
    console.log(`FAIL  ${combo.lang}:${combo.name}\n${error.message}\n`);
  }
}
console.log(failures.length === 0 ? `All ${combos.length} combinations pass` : `${failures.length} of ${combos.length} failed: ${failures.join(', ')}`);
process.exit(failures.length === 0 ? 0 : 1);
