import { jiraContentText, literalTextToAdf } from '../jira/content.js';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { STATUS_OPTIONS, TEMPLATE_KINDS, type TemplateKind } from '../../shared/schemas.js';
import { commercialSync, events, inboundLog, sendLog } from '../db/schema.js';
import { readActivityWithText } from '../jira/activity.js';
import { assertActivatable, isFirstContactCandidate, editableFields, FIRST_APPROVAL, snapshotRevision } from '../jira/lead-safety.js';
import { parseLead, setLeadStatus, syncLeads } from '../jira/leads.js';
import { updateSchedule } from '../scheduler/controls.js';
import { kindForStatus } from '../scheduler/queue.js';
import { withKeyedLock } from '../util/keyed-mutex.js';
import { HttpError, nowOf, type ApiDeps } from './deps.js';
import { parse, spaceKeyParams } from './errors.js';
import { previewLead, requireConfig } from './leads.js';

const pathSchema = z.object({ key: z.string(), issueKey: z.string().regex(/^[A-Z][A-Z0-9_]+-\d+$/) });
function leadPath(params: unknown) {
  const path = parse(pathSchema, params);
  parse(spaceKeyParams, path);
  if (!path.issueKey.startsWith(`${path.key}-`)) throw new HttpError(400, 'validation', 'Progetto del lead non valido');
  return path;
}
const editSchema = z.strictObject({
  revision: z.string().length(64),
  commercialStatusId: z.string().optional(),
  status: z.enum(STATUS_OPTIONS).optional(),
  emailSubject: z.string().max(300).refine((v) => !/[\r\n]/.test(v)).optional(),
  emailBody: z.string().max(30000).optional(),
  followup1Body: z.string().max(30000).optional(),
  followup2Body: z.string().max(30000).optional(),
  nextSendAt: z.iso.datetime().nullable().optional(),
});
const conflict = () => new HttpError(409, 'jira-conflict', 'Jira è stato modificato dopo l’apertura. Il testo inserito è conservato nella finestra: ricarica e confronta i dati prima di salvare.');

export const leadManagementRoutes = (deps: ApiDeps): FastifyPluginAsync => async (app) => {
  async function live(key: string, issueKey: string) {
    const client = deps.jira();
    const cfg = await requireConfig(client, key);
    const issue = await client.getIssue(issueKey, editableFields(cfg));
    const lead = parseLead(key, issueKey, issue.fields, cfg);
    if (!lead) throw new HttpError(409, 'invalid-lead', 'Lead non valido');
    return { client, cfg, issue, lead };
  }
  app.get('/spaces/:key/leads/:issueKey/edit', async (req) => {
    const { key, issueKey } = leadPath(req.params);
    const { cfg, issue, lead, client } = await live(key, issueKey);
    const transitions = await client.availableTransitions(issueKey);
    return { lead, revision: snapshotRevision(issue.fields, cfg), fieldMap: cfg.fieldMap, transitions };
  });
  app.put('/spaces/:key/leads/:issueKey/edit', async (req) => {
    const { key, issueKey } = leadPath(req.params);
    const change = parse(editSchema, req.body);
    return withKeyedLock(`lead:${issueKey}`, async () => {
      const { cfg, issue, lead, client } = await live(key, issueKey);
      if (snapshotRevision(issue.fields, cfg) !== change.revision) throw conflict();
      if (change.commercialStatusId !== undefined) {
        if (Object.keys(change).length !== 2) throw new HttpError(400, 'validation', 'Salvare lo stato commerciale separatamente dagli altri campi');
        const transition = (await client.availableTransitions(issueKey)).find((t) => t.to?.id === change.commercialStatusId);
        if (!transition) throw new HttpError(409, 'transition-unavailable', 'Transizione non disponibile in Jira');
        const fresh = await client.getIssue(issueKey, editableFields(cfg));
        if (snapshotRevision(fresh.fields, cfg) !== change.revision) throw conflict();
        await client.transitionIssue(issueKey, transition.id);
        const result = await client.getIssue(issueKey, ['status']);
        if ((result.fields.status as { id?: string } | undefined)?.id !== change.commercialStatusId) throw conflict();
        // A manual commercial change never approves, queues or sends mail.
      } else {
        if (change.status && change.status !== lead.status) {
          if (!['da contattare', 'richiede attenzione', 'conclusa'].includes(change.status) ||
              ['invio in corso', 'disiscritto', 'rimbalzato', 'in conversazione', 'da approvare'].includes(lead.status)) {
            throw new HttpError(409, 'protected-status', 'Questo cambio aggirerebbe lo storico o le protezioni. Usa la conversazione o la programmazione della prossima email.');
          }
          if (change.status === 'da contattare') await assertActivatable(client, cfg, { ...lead, status: 'da contattare' }, 'first');
        }
        const fields: Record<string, unknown> = {};
        const metadata = await client.listFields();
        for (const prop of ['emailSubject', 'emailBody', 'followup1Body', 'followup2Body', 'nextSendAt'] as const) {
          if (change[prop] === undefined) continue;
          const id = cfg.fieldMap[prop];
          if (!id) throw new HttpError(409, 'unmapped-field', `Campo Jira non configurato: ${prop}`);
          const field = metadata.find((f) => f.id === id);
          if (!field) throw new HttpError(409, 'field-unavailable', `Campo Jira non disponibile: ${id}`);
          fields[id] = field.schema?.custom?.endsWith(':textarea') && typeof change[prop] === 'string' ? literalTextToAdf(change[prop]) : change[prop];
        }
        if (change.status !== undefined) fields[cfg.fieldMap.outreachStatus] = { value: change.status };
        // Two reads detect edits made while metadata/history were loading. Never overwrite a stale snapshot.
        const fresh = await client.getIssue(issueKey, editableFields(cfg));
        if (snapshotRevision(fresh.fields, cfg) !== change.revision) throw conflict();
        if (Object.keys(fields).length) await client.updateFields(issueKey, fields);
        const written = await client.getIssue(issueKey, Object.keys(fields));
        if (Object.entries(fields).some(([id, value]) => {
          const actual = written.fields[id] ?? null;
          if (id === cfg.fieldMap.outreachStatus) return (actual as { value?: string } | null)?.value !== (value as { value: string }).value;
          if (value && typeof value === 'object' && 'type' in value && value.type === 'doc') return jiraContentText(actual) !== jiraContentText(value);
          return actual !== value;
        })) throw conflict();
      }
      if (change.nextSendAt !== undefined) {
        const kind = kindForStatus(lead.status);
        if (kind && kind !== 'close') await updateSchedule(client, key, (rows) => {
          const current = rows.get(issueKey) ?? { issueKey };
          const step = current.steps?.[kind];
          rows.set(issueKey, { ...current, steps: { ...current.steps, [kind]: { ...step, dueAt: change.nextSendAt ?? undefined, basisAt: change.nextSendAt } } });
          return rows;
        });
      }
      await syncLeads(client, cfg, deps.db);
      await deps.runtime.requeue(key);
      return { ok: true };
    });
  });
  app.get('/spaces/:key/leads/:issueKey/status-info', async (req) => {
    const { key, issueKey } = leadPath(req.params);
    const { lead, client } = await live(key, issueKey);
    const history = await readActivityWithText(client, issueKey);
    const last = history.at(-1);
    const inbound = deps.db.select().from(inboundLog).where(eq(inboundLog.issueKey, issueKey)).orderBy(desc(inboundLog.id)).get();
    const event = deps.db.select().from(events).where(eq(events.issueKey, issueKey)).orderBy(desc(events.id)).get();
    const sync = deps.db.select().from(commercialSync).where(and(eq(commercialSync.issueKey, issueKey), eq(commercialSync.state, 'pending'))).all();
    const actions: Record<string, string> = {
      rimbalzato: 'Verificare l’indirizzo e il rimbalzo nella casella. La riattivazione automatica è bloccata.',
      disiscritto: 'Rispettare la disiscrizione. Il lead resta escluso dagli invii.',
      'richiede attenzione': 'Controllare storico e cartella Inviati prima di intervenire; verificare testi, IMAP e salute della casella.',
      'da approvare': 'Aprire Conversazioni per rivedere e approvare la bozza di risposta IA.',
      'in conversazione': 'Aprire la risposta ricevuta. I follow-up commerciali restano bloccati.',
    };
    // Events and messages are evidence, not an inferred explanation of the current status.
    return { status: lead.status, reason: lead.status === 'richiede attenzione' && last?.note ? last.note : 'Motivo dello stato non disponibile nello storico.',
      at: lead.status === 'richiede attenzione' && last?.note ? last.at : null, lastOperation: last ?? null, event: event ? { type: event.type, at: event.at } : null,
      inbound: inbound ? { kind: inbound.kind, at: inbound.receivedAt } : null,
      reply: [...history].reverse().find((e) => e.direction === 'in') ?? null,
      error: last?.note && /SMTP|IMAP/i.test(last.note) ? last.note : null,
      syncErrors: sync.map((s) => s.error).filter(Boolean), actions: actions[lead.status] ?? 'Controllare anteprima, programmazione e storico del lead.' };
  });

  async function activate(key: string, issueKey: string, kind: TemplateKind, confirmation: string, dueAt: string | undefined, revision?: string) {
    return withKeyedLock(`lead:${issueKey}`, async () => {
      const { cfg, client, lead, issue } = await live(key, issueKey);
      const plannedAt = dueAt ?? lead.nextSendAt ?? nowOf(deps).toISOString();
      if (!Number.isFinite(Date.parse(plannedAt))) throw new HttpError(409, 'invalid-schedule', 'La data Jira non è valida: correggere la programmazione');
      if (revision && revision !== snapshotRevision(issue.fields, cfg)) throw conflict();
      const previous = deps.db.select().from(sendLog).where(eq(sendLog.issueKey, issueKey)).all();
      const inbound = deps.db.select().from(inboundLog).where(eq(inboundLog.issueKey, issueKey)).all();
      if (inbound.some((row) => ['reply', 'bounce', 'unsubscribe', 'failed'].includes(row.kind)) || previous.some((row) => row.kind !== 'test' && (row.result === 'claimed' || row.result === 'failed' || (row.kind === kind && (row.result === 'sent' || row.result === 'foreign'))))) {
        throw new HttpError(409, 'protected-history', 'Storico locale protetto: invio già eseguito, non confermato oppure risposta o esclusione ricevuta.');
      }
      await assertActivatable(client, cfg, lead, kind);
      const preview = await previewLead(deps, client, cfg, lead, kind);
      if (preview.confirmation !== confirmation) throw new HttpError(409, 'preview-changed', 'L’email è cambiata. Riaprire l’anteprima.');
      const firstContact = kind === 'first' && await isFirstContactCandidate(client, cfg, lead);
      if (kindForStatus(lead.status) !== kind && !firstContact) throw conflict();
      const fresh = await client.getIssue(issueKey, editableFields(cfg));
      if (snapshotRevision(fresh.fields, cfg) !== snapshotRevision(issue.fields, cfg)) throw conflict();
      // Paused until every Jira write has succeeded. A partial failure cannot start a send.
      await updateSchedule(client, key, (rows) => { rows.set(issueKey, { ...rows.get(issueKey), issueKey, suspended: true }); return rows; });
      if (kind === 'first') await client.setProperty(issueKey, FIRST_APPROVAL, { confirmation, at: nowOf(deps).toISOString() });
      await setLeadStatus(client, cfg, issueKey, firstContact ? 'da contattare' : lead.status, { nextSendAt: plannedAt }, deps.db);
      await updateSchedule(client, key, (rows) => {
        const current = rows.get(issueKey);
        rows.set(issueKey, { ...current, issueKey, suspended: false, steps: { ...current?.steps, [kind]: { paused: false, dueAt: plannedAt, basisAt: plannedAt } } });
        return rows;
      });
      await syncLeads(client, cfg, deps.db);
      await deps.runtime.requeue(key);
      return { ok: true };
    });
  }
  app.post('/spaces/:key/leads/:issueKey/activate', async (req) => {
    const { key, issueKey } = leadPath(req.params);
    const body = parse(z.object({ kind: z.enum(TEMPLATE_KINDS), confirmation: z.string().length(64), dueAt: z.iso.datetime() }), req.body);
    return activate(key, issueKey, body.kind, body.confirmation, body.dueAt);
  });
  app.post('/spaces/:key/leads/approve-first', async (req) => {
    const { key } = parse(spaceKeyParams, req.params);
    const { leads } = parse(z.object({ leads: z.array(z.object({ issueKey: pathSchema.shape.issueKey, confirmation: z.string().length(64), revision: z.string().length(64) })).min(1).max(100) }), req.body);
    const results = [];
    for (const item of leads) {
      try {
        if (!item.issueKey.startsWith(`${key}-`)) throw new Error('Progetto non valido');
        await activate(key, item.issueKey, 'first', item.confirmation, undefined, item.revision);
        results.push({ issueKey: item.issueKey, ok: true });
      } catch (error) { results.push({ issueKey: item.issueKey, ok: false, error: error instanceof Error ? error.message : 'Approvazione non riuscita' }); }
    }
    return { results };
  });
};
