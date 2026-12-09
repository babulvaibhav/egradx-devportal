// The Initializr's templates, read from disk: what app/initializr/templates.json serves to the /start page, and what
// scripts/test-initializr.mjs and scripts/generate-examples.mjs generate with. Node only (it reads files).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/**
 * Where the copy-in screens come from: the web SDK's shadcn registry as built (sdks/web/packages/ui/public/r), copied
 * into sources/ by scripts/sync-sources.mjs, the same files the portal serves at /r/<item>.json.
 */
export const COPY_IN_REGISTRY = path.join('sources', 'sdks', 'web', 'packages', 'ui', 'public', 'r');

/**
 * Every template, as { "java/pom.xml.hbs": "…" }: the files under initializr/templates, and every file of the copy-in
 * screens as "copy-in/<its path in the registry>" ("copy-in/registry/egradx/license/license-page.tsx"), so a project
 * gets exactly what `npx shadcn add <portal>/r/<item>.json` would copy, and always the latest.
 */
export function readTemplates(app: string): Record<string, string> {
  const root = path.join(app, 'initializr', 'templates');
  const templates: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else templates[path.relative(root, full).split(path.sep).join('/')] = readFileSync(full, 'utf8').replace(/\r\n/g, '\n');
    }
  };
  walk(root);
  const registry = path.join(app, COPY_IN_REGISTRY);
  if (existsSync(registry)) {
    for (const name of readdirSync(registry).filter((n) => n.endsWith('.json') && n !== 'registry.json').sort()) {
      const item = JSON.parse(readFileSync(path.join(registry, name), 'utf8')) as { files?: { path: string; content?: string }[] };
      for (const file of item.files ?? []) {
        if (typeof file.content === 'string') templates[`copy-in/${file.path}`] = file.content.replace(/\r\n/g, '\n');
      }
    }
  }
  return templates;
}
