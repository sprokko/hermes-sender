import type { SpaceConfig, Template } from '../../shared/schemas.js';
import type { Db } from '../db/index.js';
import type { Lead } from '../jira/leads.js';
import { appendOptOut, BUILTIN_OPT_OUT, renderTemplate, type Sender } from './render.js';
import { pickTemplate, templateUsage } from './rotation.js';

export function renderOutreachTemplate(db: Db, cfg: SpaceConfig, lead: Lead, language: string, templates: Template[], sender: Sender): { error: string } | { text: string; subject: string; templateId: string } {
  const domain = lead.email.trim().toLowerCase().split('@').at(-1)!;
  const template = pickTemplate(templates, templateUsage(db, cfg.spaceKey, language), domain);
  if (!template) return { error: 'no-template' } as const;
  const rendered = renderTemplate(template, lead, sender);
  if ('error' in rendered) return { error: `render-failed: ${rendered.error}` } as const;
  return { ...rendered, templateId: template.id };
}

export async function outreachFooter(
  cfg: SpaceConfig, language: string, text: string, fallback?: () => Promise<string | null>,
) {
  const line = cfg.optOutFooter ?? BUILTIN_OPT_OUT[language] ?? await fallback?.();
  return line ? appendOptOut(text, line) : null;
}
