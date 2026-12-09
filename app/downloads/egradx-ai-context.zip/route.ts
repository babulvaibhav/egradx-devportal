import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { source } from '@/lib/source';
import { edition } from '@/lib/shared';
import { repoFile } from '@/lib/snippets';
import { plainMarkdown } from '@/lib/markdown';

export const revalidate = false;

/**
 * The contracts an assistant needs to call the SDK's API and read its errors and events: every file of contracts/ but
 * these folders, so a contract added there (a new API, event schema or .proto) is in the next pack without an edit.
 * Left out: the conformance test vectors and the SDK's own migrations and message templates, which the generated
 * reference pages (docs/reference/database.md, notification-types.md) already describe.
 */
const CONTRACTS_LEFT_OUT = ['test-vectors/', 'db/', 'notification-templates/'];

function contractFiles(): string[] {
  const root = repoFile('contracts');
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : [path.relative(root, full).split(path.sep).join('/')];
    });
  return walk(root)
    .filter((file) => !CONTRACTS_LEFT_OUT.some((folder) => file.startsWith(folder)))
    .sort();
}

interface CatalogPackage {
  language: 'java' | 'node' | 'python' | 'web' | 'probe';
  name: string;
  coordinate: string;
  role: string;
  description: string;
  docs?: string;
  extras?: string[];
}

/**
 * The packages section of AGENTS.md, written from sources/sdk-catalog.json (the SDK's own build files) on every build:
 * which package to depend on in each language and which to add beside it, so the rules never name a package that is
 * gone or miss one that is new.
 */
function packagesSection(): string {
  const catalog = JSON.parse(readFileSync(repoFile('sdk-catalog.json'), 'utf8')) as { sdkVersion: string; packages: CatalogPackage[] };
  const page = (docs?: string) => (docs ? ` (\`docs/${docs.replace(/^\/docs\//, '')}.md\`)` : '');
  const sentence = (text: string) => {
    const rest = text.replace(/^EGRADX server SDK for [A-Za-z]+:\s*/, '').replace(/\s*\((?:see )?(?:docs|contracts)\/[^)]*\)/g, '');
    const first = (/^(.+?[.;:])(\s|$)/.exec(rest)?.[1] ?? rest).replace(/[;:]$/, '.');
    return first.charAt(0).toUpperCase() + first.slice(1);
  };
  const lines = [
    '## The packages (generated)',
    '',
    `Written from the SDK's own build files when this pack was built. Every package is version ${catalog.sdkVersion}. Depend on the one dependency, add an add-on only for its capability, and never add the others by hand: they come with these. The full table is \`docs/reference/packages.md\`.`,
    '',
  ];
  const names = { java: 'Java', node: 'Node', python: 'Python', web: 'Browser', probe: 'Probe side (never a dependency of the application)' } as const;
  for (const language of ['java', 'node', 'python', 'web', 'probe'] as const) {
    const own = catalog.packages.filter((p) => p.language === language);
    const pick = (role: string) => own.filter((p) => p.role === role).sort((a, b) => a.name.localeCompare(b.name));
    const items = [
      ...pick('sdk').map((p) => `the one dependency \`${p.coordinate}\`${page(p.docs)}`),
      ...pick('bom').map((p) => `versions from \`${p.coordinate}\``),
      ...[...pick('add-on'), ...pick('browser'), ...pick('probe')].map(
        (p) => `\`${p.coordinate}\`${p.extras?.length ? ` (extras ${p.extras.map((e) => `\`[${e}]\``).join(', ')})` : ''}: ${sentence(p.description) || '—'}${page(p.docs)}`,
      ),
      ...pick('copy-in').map((p) => `copy-in screens, not installed (\`${p.name}\`)`),
    ];
    if (items.length === 0) continue;
    lines.push(`**${names[language]}:**`, ...items.map((item) => `- ${item}`), '');
  }
  return lines.join('\n');
}

/**
 * The AI context pack: the rules (ai-pack/AGENTS.md, with its packages section generated), every page of the portal as
 * Markdown, and the contracts, in one folder a developer unzips into their project. Built with the site, so it always
 * matches it; scripts/check-freshness.mjs fails the build when the hand-written rules name something that is gone.
 */
export async function GET() {
  const zip = new JSZip();
  const folder = zip.folder('egradx-sdk-docs')!;
  const stamp = `SDK ${edition.sdkVersion} · built ${edition.builtAt} from ${edition.commit}`;
  const pack = path.join(process.cwd(), 'ai-pack');
  folder.file('README.md', `${readFileSync(path.join(pack, 'README.md'), 'utf8')}\n---\n${stamp}\n`);
  folder.file('AGENTS.md', `${readFileSync(path.join(pack, 'AGENTS.md'), 'utf8').trimEnd()}\n\n${packagesSection()}\n---\n${stamp}\n`);
  folder.file('packages.json', readFileSync(repoFile('sdk-catalog.json'), 'utf8'));
  for (const page of source.getPages()) {
    const name = page.slugs.length === 0 ? 'index' : page.slugs.join('/');
    const description = page.data.description ? `\n${page.data.description}\n` : '';
    folder.file(`docs/${name}.md`, `# ${page.data.title}\n${description}\n${plainMarkdown(await page.data.getText('processed'))}`);
  }
  for (const contract of contractFiles()) {
    folder.file(`contracts/${contract}`, readFileSync(repoFile(`contracts/${contract}`), 'utf8'));
  }
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
  return new Response(bytes, {
    headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="egradx-ai-context.zip"' },
  });
}
