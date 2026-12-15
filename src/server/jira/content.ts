import type { SpaceConfig, TemplateKind } from '../../shared/schemas.js';
import type { Lead } from './leads.js';
import type { JiraClient } from './client.js';
import { isSentEmail, readActivity } from './activity.js';
import { appendOptOut } from '../templates/render.js';
import { resolveSignature } from '../mail/signature.js';

/** Fail closed: unsupported rich content must be corrected in Jira, never silently dropped. */
export function jiraContentText(raw: unknown): string | undefined {
  if (typeof raw === 'string') return raw.trim() ? raw : undefined;
  if (!raw || typeof raw !== 'object' || !('type' in raw) || raw.type !== 'doc') return undefined;
  function node(value: unknown): string {
    if (!value || typeof value !== 'object' || !('type' in value)) throw new Error('ADF non valido');
    const n = value as { type: string; text?: string; content?: unknown[]; marks?: { type: string; attrs?: { href?: string } }[]; attrs?: { text?: string; url?: string; shortName?: string; order?: number } };
    if (n.type === 'text' && typeof n.text === 'string') {
      const href = n.marks?.find((mark) => mark.type === 'link')?.attrs?.href;
      return href && href !== n.text ? `${n.text} (${href})` : n.text;
    }
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'inlineCard' && n.attrs?.url) return n.attrs.url;
    if (n.type === 'mention' && n.attrs?.text) return n.attrs.text;
    if (n.type === 'emoji' && n.attrs?.shortName) return n.attrs.shortName;
    const children = n.content ?? [];
    if (!Array.isArray(children)) throw new Error('ADF non valido');
    if (['doc', 'blockquote', 'panel', 'listItem'].includes(n.type)) return children.map(node).join('\n\n');
    if (['paragraph', 'heading', 'codeBlock'].includes(n.type)) return children.map(node).join('');
    if (n.type === 'bulletList' || n.type === 'orderedList') {
      return children.map((c, i) => `${n.type === 'bulletList' ? '-' : `${(n.attrs?.order ?? 1) + i}.`} ${node(c)}`).join('\n');
    }
    if (n.type === 'rule') return '---';
    throw new Error(`Formato ADF non supportato: ${n.type}`);
  }
  const text = node(raw);
  return text.trim() ? text : undefined;
}

/** Literal editor input uses hard breaks so a read/write round-trip preserves every newline. */
export function literalTextToAdf(text: string) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return { type: 'doc', version: 1, content: [{ type: 'paragraph', content: lines.flatMap((line, index) => [
    ...(index ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line }] : []),
  ]) }] };
}

export class JiraContentError extends Error {}

const BODY_FIELD = { first: 'emailBody', followup1: 'followup1Body', followup2: 'followup2Body' } as const;

/** Reads literal content only. Signature/footer are appended once, without interpreting placeholders. */
export async function prepareJiraContent(client: JiraClient, cfg: SpaceConfig, lead: Lead, kind: TemplateKind, senderName: string) {
  const field = BODY_FIELD[kind];
  const body = lead[field];
  if (!body?.trim()) throw new JiraContentError(`Testo Jira mancante o non supportato: ${field} (${cfg.fieldMap[field] ?? 'campo non mappato'})`);
  let subject = cfg.jiraContent.subjectMode === 'fixed' ? cfg.jiraContent.fixedSubject : lead.emailSubject;
  let inReplyTo: string | undefined;
  if (kind !== 'first') {
    const root = lead.threadIds[0];
    if (!root || lead.threadIds.some((id) => !/^<[^<>\s]+>$/.test(id))) throw new JiraContentError('Thread della prima email mancante: follow-up bloccato');
    const original = (await readActivity(client, lead.issueKey)).find((e) => e.messageId === root && isSentEmail(e));
    if (!original) throw new JiraContentError('Oggetto della prima email non disponibile nello storico Jira');
    subject = original.subject;
    inReplyTo = lead.threadIds.at(-1);
  }
  if (!subject?.trim() || subject.length > 300 || /[\r\n]/.test(subject)) throw new JiraContentError('Oggetto email mancante o non valido: controllare la modalità oggetto e il campo Jira');
  const signature = resolveSignature(cfg, senderName);
  const containsBlock = (text: string, block: string) => {
    const normalized = text.replace(/\r\n?/g, '\n');
    const needle = block.replace(/\r\n?/g, '\n').trim();
    return needle !== '' && (`\n${normalized.trim()}\n`).includes(`\n${needle}\n`);
  };
  let text = body;
  if (signature.text.trim() && !containsBlock(text, signature.text)) text += `\n\n${signature.text}`;
  text = appendOptOut(text, cfg.jiraContent.optOutLine);
  return { subject, text, ...(inReplyTo ? { inReplyTo, references: lead.threadIds } : {}) };
}
