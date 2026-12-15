import { editableFields, snapshotRevision } from '../jira/lead-safety.js';
import { eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import type { Db } from '../db/index.js';
import { leadsCache, uiSeen } from '../db/schema.js';
import { readActivityWithText } from '../jira/activity.js';
import { JiraError, type JiraClient } from '../jira/client.js';
import { parseLead, type Lead, type OutreachStatus } from '../jira/leads.js';
import { readSpaceConfig } from '../jira/space-config.js';
import { type SpaceConfig, type TemplateKind } from '../../shared/schemas.js';
import { HttpError, type ApiDeps } from './deps.js';
import { parse, spaceKeyParams, spaceOfIssue } from './errors.js';
import { z } from 'zod';
import { TEMPLATE_KINDS } from '../../shared/schemas.js';
import { JiraContentError, prepareJiraContent } from '../jira/content.js';
import { TemplateStore } from '../templates/store.js';
import { resolveLanguage } from '../templates/language.js';
import { outreachFooter, renderOutreachTemplate } from '../templates/outreach-content.js';
import { readOptOut } from '../conversations/keywords.js';
import { resolveSignature } from '../mail/signature.js';
import { renderPreview } from '../mail/preview.js';
import { updateSchedule } from '../scheduler/controls.js';
import { kindForStatus } from '../scheduler/queue.js';
import { readQueue } from './queue.js';

const leadParams = z.object({ key: z.string(), issueKey: z.string().regex(/^[A-Z][A-Z0-9_]+-\d+$/) });
function leadPath(params: unknown) {
  const values = parse(leadParams, params);
  parse(spaceKeyParams, values);
  if (spaceOfIssue(values.issueKey) !== values.key) throw new HttpError(400, 'validation', 'Il lead non appartiene al progetto');
  return values;
}

export type LeadRow = typeof leadsCache.$inferSelect;

export interface LeadSummary {
  commercialStatus?: { id: string; name: string } | null;
  issueKey: string;
  spaceKey: string;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  company: string | null;
  language: string | null;
  country: string | null;
  source: string | null;
  status: string;
  nextSendAt: string | null;
  /** True once the conversation was opened in the UI (ui_seen). */
  seen: boolean;
  /** Only for `da approvare`: the draft in Jira is already approved and waits for the queue. */
  draftApproved: boolean;
  /** Only for `da approvare`: the version of the stored draft, sent back with a bulk approval. */
  draftCreatedAt?: string;
}

export function seenKeys(db: Db, spaceKey: string): Set<string> {
  return new Set(db.select({ k: uiSeen.issueKey }).from(uiSeen).where(eq(uiSeen.spaceKey, spaceKey)).all().map((r) => r.k));
}

export function leadSummary(row: LeadRow, seen: Set<string>, draftApproved = false, draftCreatedAt?: string): LeadSummary {
  return {
    ...(draftCreatedAt !== undefined ? { draftCreatedAt } : {}),
    commercialStatus: row.commercialStatus,
    issueKey: row.issueKey,
    spaceKey: row.spaceKey,
    email: row.email,
    firstName: row.firstName,
    lastName: row.lastName,
    company: row.company,
    language: row.language,
    country: row.country,
    source: row.source,
    status: row.outreachStatus ?? 'da contattare',
    nextSendAt: row.nextSendAt,
    seen: seen.has(row.issueKey),
    draftApproved,
  };
}

/** The shared configuration of a space; 404 when the space was never prepared. */
export async function requireConfig(client: JiraClient, spaceKey: string): Promise<SpaceConfig> {
  const cfg = await readSpaceConfig(client, spaceKey);
  if (!cfg) throw new HttpError(404, 'space-not-configured', `Lo spazio ${spaceKey} non è ancora configurato`);
  return cfg;
}

/**
 * The status of a lead read from Jira right now (the local cache can be minutes old, and approvals must
 * look at the truth). The space is taken from the issue key.
 */
export async function liveStatus(
  deps: ApiDeps,
  issueKey: string,
): Promise<{ cfg: SpaceConfig; status: OutreachStatus; client: JiraClient; nextSendAt?: string }> {
  const client = deps.jira();
  const spaceKey = spaceOfIssue(issueKey);
  const cfg = await requireConfig(client, spaceKey);
  let issue;
  try {
    issue = await client.getIssue(issueKey, [...new Set(Object.values(cfg.fieldMap))]);
  } catch (err) {
    if (err instanceof JiraError && err.status === 404) throw new HttpError(404, 'lead-not-found', `Lead ${issueKey} non trovato`);
    throw err;
  }
  const lead = parseLead(spaceKey, issue.key, issue.fields, cfg);
  if (!lead) throw new HttpError(409, 'invalid-lead', `Il lead ${issueKey} non ha un indirizzo email valido`);
  return { cfg, status: lead.status, client, nextSendAt: lead.nextSendAt };
}

export interface ThreadMessage {
  /** `sent` and `received` are real emails; `note` is a Jira log entry that is not an email (e.g. a send that was not confirmed). */
  kind: 'sent' | 'received' | 'note';
  at: string;
  subject: string;
  text: string;
  messageId: string;
}

/** The email history of a lead from its Jira comments. Entries without a real Message-ID or with a note are never reported as sent. */
export async function readThread(client: JiraClient, issueKey: string): Promise<ThreadMessage[]> {
  const entries = await readActivityWithText(client, issueKey);
  return entries.map((e) => ({
    kind: e.direction === 'in' ? 'received' : e.messageId === 'n/a' || e.note !== undefined ? 'note' : 'sent',
    at: e.at,
    subject: e.subject,
    text: e.text,
    messageId: e.messageId,
  }));
}

export async function previewLead(deps: ApiDeps, client: JiraClient, cfg: SpaceConfig, lead: Lead, kind: TemplateKind) {
  const key = cfg.spaceKey;
  const sender = deps.settings.load().mailboxes.find((m) => m.address.toLowerCase() === cfg.mailbox.toLowerCase());
  try {
    const name = sender?.displayName ?? '';
    if (cfg.preparationMode !== 'jira') {
      const language = resolveLanguage(lead, cfg);
      const templates = await new TemplateStore(client).list(key, language, kind);
      const rendered = renderOutreachTemplate(deps.db, cfg, lead, language, templates, {
        name, company: cfg.company, signature: resolveSignature(cfg, name).text,
      });
      if ('error' in rendered) throw new HttpError(409, rendered.error, 'Nessun template utilizzabile per il lead');
      const text = await outreachFooter(cfg, language, rendered.text, () => readOptOut(client, key, language));
      if (!text) throw new HttpError(409, 'optout-missing', 'Testo di disiscrizione mancante');
      let subject = rendered.subject;
      if (kind !== 'first') {
        const original = (await readActivityWithText(client, lead.issueKey)).find((entry) => entry.messageId === lead.threadIds[0] && entry.direction === 'out' && entry.note === undefined && entry.messageId !== 'n/a');
        if (!original) throw new HttpError(409, 'thread-missing', 'Prima email originale mancante: follow-up bloccato');
        subject = original.subject;
      }
      return renderPreview(cfg, name, lead.email, subject, text);
    }
    const content = await prepareJiraContent(client, cfg, lead, kind, name);
    return renderPreview(cfg, sender?.displayName ?? '', lead.email, content.subject, content.text);
  } catch (err) {
    if (err instanceof JiraContentError) throw new HttpError(409, 'jira-content-missing', err.message);
    throw err;
  }
}

/** Every lead of a space with its status, including the ones never contacted (the "Lead" page). */
export const leadRoutes =
  (deps: ApiDeps): FastifyPluginAsync =>
  async (app) => {
    app.get('/spaces/:key/leads/:issueKey/preview', async (req) => {
      const { key, issueKey } = leadPath(req.params);
      const { kind } = parse(z.object({ kind: z.enum(TEMPLATE_KINDS).default('first') }), req.query);
      const client = deps.jira();
      const cfg = await requireConfig(client, key);
      const issue = await client.getIssue(issueKey, Object.values(cfg.fieldMap));
      const lead = parseLead(key, issueKey, issue.fields, cfg);
      if (!lead) throw new HttpError(409, 'invalid-lead', 'Email del lead non valida');
      return previewLead(deps, client, cfg, lead, kind);
    });
    app.put('/spaces/:key/leads/:issueKey/schedule', async (req) => {
      const { key, issueKey } = leadPath(req.params);
      const change = parse(z.discriminatedUnion('action', [
        z.object({ action: z.literal('suspend'), value: z.boolean() }),
        z.object({ action: z.literal('pause'), kind: z.enum(TEMPLATE_KINDS), value: z.boolean() }),
        z.object({ action: z.literal('reschedule'), kind: z.enum(TEMPLATE_KINDS), dueAt: z.iso.datetime(), revision: z.string().length(64).optional() }),
        z.object({ action: z.literal('move'), before: z.string().nullable(), after: z.boolean().optional() }),
      ]), req.body);
      const { status, client, cfg, nextSendAt } = await liveStatus(deps, issueKey);
      if ((change.action === 'suspend' && !change.value) || (change.action === 'pause' && !change.value)) {
        throw new HttpError(409, 'confirmation-required', 'Per riprendere apri l’anteprima e conferma quale email verrà inviata.');
      }
      const active = kindForStatus(status);
      if ('kind' in change && active !== change.kind) throw new HttpError(409, 'status-changed', 'Il prossimo invio è cambiato');
      if (change.action === 'reschedule') {
        const live = await client.getIssue(issueKey, editableFields(cfg));
        if (snapshotRevision(live.fields, cfg) !== change.revision) throw new HttpError(409, 'jira-conflict', 'Riaprire la programmazione: i dati Jira devono essere verificati.');
        await client.updateFields(issueKey, { [cfg.fieldMap.nextSendAt]: change.dueAt });
      }
      const queueView = change.action === 'move' ? await readQueue(deps, key) : null;
      await updateSchedule(client, key, (rows) => {
        const current = rows.get(issueKey) ?? { issueKey };
        if (change.action === 'suspend') {
          rows.set(issueKey, { ...current, suspended: change.value });
        } else if (change.action === 'move') {
          const queued = new Set(queueView!.items.filter((row) => row.state === 'pending' && row.kind !== 'reply' && row.kind !== 'close').map((row) => row.issueKey));
          const rankedKeys = [...rows.values()].filter((row) => row.ranked && queued.has(row.issueKey)).map((row) => row.issueKey);
          const order = [...new Set([...rankedKeys, ...queued])];
          if (!order.includes(issueKey)) throw new HttpError(409, 'not-queued', 'Invio non in coda');
          const rest = order.filter((k) => k !== issueKey);
          const index = change.before === null ? 0 : rest.indexOf(change.before);
          if (index < 0) throw new HttpError(409, 'not-queued', 'Posizione cambiata. Aggiorna la coda.');
          rest.splice(index + (change.before && change.after ? 1 : 0), 0, issueKey);
          const ranked = rest.map((key) => [key, { ...rows.get(key), issueKey: key, ranked: true }] as const);
          return new Map([...ranked, ...[...rows].filter(([key]) => !rest.includes(key))]);
        } else {
          const step = current.steps?.[change.kind];
          const update = change.action === 'pause' ? { paused: change.value } : { dueAt: new Date(change.dueAt).toISOString(), basisAt: change.action === 'reschedule' ? change.dueAt : nextSendAt ?? null };
          rows.set(issueKey, { ...current, steps: { ...current.steps, [change.kind]: { ...step, ...update } } });
        }
        return rows;
      });
      await deps.runtime.requeue(key);
      return { ok: true };
    });

    app.post('/spaces/:key/leads/:issueKey/send', async (req) => {
      const { key, issueKey } = leadPath(req.params);
      const body = parse(z.object({
        kind: z.enum(TEMPLATE_KINDS), confirmation: z.string().regex(/^[a-f0-9]{64}$/), test: z.boolean().default(false),
      }), req.body);
      if (!deps.runtime.sendNow) throw new HttpError(409, 'send-unavailable', 'Invio non disponibile');
      const result = await deps.runtime.sendNow(key, issueKey, body.kind, body.confirmation, body.test);
      if (!result.sent.length) {
        const reason = result.skipped[0]?.reason ?? 'busy';
        const friendly: Record<string, string> = {
          'send-paused': 'L’invio o il lead è in pausa',
          'preview-changed': 'L’email è cambiata. Riapri l’anteprima.',
          'imap-unavailable': 'Verifica IMAP non riuscita. Invio rinviato.',
          'mailbox-limit': 'Limite di invio o intervallo minimo raggiunto',
          'mailbox-blocked': 'La casella o il progetto è in pausa o bloccato',
          'retry-pending': 'L’invio è già stato rinviato. Riprova dopo l’orario indicato.',
        };
        throw new HttpError(409, reason.split(':')[0]!, friendly[reason] ?? `Invio non eseguito (${reason})`);
      }
      return { messageId: result.sent[0]!.messageId, warnings: result.warnings };
    });

    app.get('/spaces/:key/leads/scheduling', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      return readQueue(deps, key, true);
    });

    app.get('/spaces/:key/leads', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      const seen = seenKeys(deps.db, key);
      const rows = deps.db.select().from(leadsCache).where(eq(leadsCache.spaceKey, key)).orderBy(leadsCache.issueKey).all();
      return { leads: rows.map((r) => leadSummary(r, seen)) };
    });
  };
