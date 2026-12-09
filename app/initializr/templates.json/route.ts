import { readTemplates } from '@/initializr/load-templates';

export const revalidate = false;

/**
 * Every Initializr template, as { "java/pom.xml.hbs": "…" }, built into one static file, with the copy-in screens the
 * licensing and assistant capabilities add (initializr/load-templates.ts). The /start page fetches it when a developer
 * first generates or explores a project.
 */
export function GET() {
  return Response.json(readTemplates(process.cwd()));
}
