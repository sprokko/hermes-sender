import { createHash } from 'node:crypto';
import type { SpaceConfig, TemplateKind } from '../../shared/schemas.js';
import { HttpError } from '../api/deps.js';
import { renderPreview } from '../mail/preview.js';
import { isSentEmail, readActivity } from './activity.js';
import type { JiraClient } from './client.js';
import { prepareJiraContent } from './content.js';
import type { Lead } from './leads.js';
import { readExclusions } from './space-config.js';

export const FIRST_APPROVAL = 'lead-outreach.first-approval';
export const revisionOf = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const editableFields = (cfg: SpaceConfig) => [...new Set([...Object.values(cfg.fieldMap), 'status', 'updated'])].sort();
export const snapshotRevision = (fields: Record<string, unknown>, cfg: SpaceConfig) => revisionOf([cfg, editableFields(cfg).map((id) => [id, fields[id] ?? null])]);

/** A waiting first contact has no reply draft or prior thread; it never shares approval with an AI answer. */
export async function isFirstContactCandidate(client: JiraClient, cfg: SpaceConfig, lead: Pick<Lead, 'issueKey' | 'status' | 'threadIds'>): Promise<boolean> {
  if (lead.status === 'da contattare') return true;
  return cfg.preparationMode === 'jira' && lead.status === 'da approvare' && lead.threadIds.length === 0 &&
    (await client.getProperty(lead.issueKey, 'lead-outreach.draft')) === null;
}

/** Used by explicit reactivation and by Outreach edits. Never removes an exclusion. */
export async function assertActivatable(client: JiraClient, cfg: SpaceConfig, lead: Lead, kind: TemplateKind): Promise<void> {
  const expected = { first: 'da contattare', followup1: 'primo contatto inviato', followup2: 'follow-up 1' };
  if (lead.status !== expected[kind] && !(kind === 'first' && await isFirstContactCandidate(client, cfg, lead))) throw new HttpError(409, 'protected-lead', 'Stato Outreach protetto o sequenza cambiata. Le risposte IA si approvano da Conversazioni.');
  const excluded = await readExclusions(client, cfg.spaceKey);
  if (excluded.some((e) => e.address.trim().toLowerCase() === lead.email.trim().toLowerCase())) throw new HttpError(409, 'excluded', 'Il destinatario è nella lista di esclusione');
  const history = await readActivity(client, lead.issueKey);
  if (history.some((e) => e.direction === 'in')) throw new HttpError(409, 'reply-received', 'Sono presenti messaggi ricevuti: controllare la conversazione');
  const sent = history.filter(isSentEmail);
  if (kind === 'first' && (sent.length || lead.threadIds.length)) throw new HttpError(409, 'already-contacted', 'Storico o Message-ID già presenti: la prima email non può essere ripetuta');
  if (kind !== 'first') {
    const root = lead.threadIds[0];
    if (!root || !sent.some((e) => e.messageId === root)) throw new HttpError(409, 'thread-missing', 'Prima email originale e Message-ID non disponibili: follow-up bloccato');
  }
}

export async function firstApprovalValid(client: JiraClient, cfg: SpaceConfig, lead: Lead, senderName: string): Promise<boolean> {
  if (cfg.preparationMode !== 'jira' || !cfg.requireFirstApproval) return true;
  const approval = await client.getProperty<{ confirmation: string }>(lead.issueKey, FIRST_APPROVAL);
  if (!approval) return false;
  try {
    const content = await prepareJiraContent(client, cfg, lead, 'first', senderName);
    return approval.confirmation === renderPreview(cfg, senderName, lead.email, content.subject, content.text).confirmation;
  } catch { return false; }
}
