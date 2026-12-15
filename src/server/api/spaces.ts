import { and, eq, sql } from 'drizzle-orm';
import { leadsCache } from '../db/schema.js';
import { parseLead, syncLeads } from '../jira/leads.js';
import { prepareJiraContent } from '../jira/content.js';
import { resolveSignature } from '../mail/signature.js';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { JiraError } from '../jira/client.js';
import { checkContactFilter } from '../jira/leads.js';
import { readSpaceConfig, writeSpaceConfig } from '../jira/space-config.js';
import { emailStyleSchema, fieldMapSchema, jiraContentSchema, spaceConfigSchema } from '../../shared/schemas.js';
import { HttpError, type ApiDeps } from './deps.js';
import { parse, spaceKeyParams } from './errors.js';
import { requireConfig } from './leads.js';
import { renderEmailHtml } from '../mail/compose.js';
import { sanitizeSignatureHtml, signatureToText } from '../mail/signature.js';
import { appendOptOut, BUILTIN_OPT_OUT } from '../templates/render.js';

const configPatch = z.strictObject({
  spaceKey: z.string().optional(),
  company: z.string().min(1).optional(),
  mailbox: z.email().optional(),
  defaultLanguage: z.string().regex(/^[a-z]{2}$/).optional(),
  autoMode: z.boolean().optional(),
  preparationMode: spaceConfigSchema.shape.preparationMode.optional(),
  jiraContent: jiraContentSchema.optional(),
  optOutFooter: spaceConfigSchema.shape.optOutFooter.nullable(),
  workflowTransitions: spaceConfigSchema.shape.workflowTransitions,
  commercialWorkflow: spaceConfigSchema.shape.commercialWorkflow,
  requireFirstApproval: spaceConfigSchema.shape.requireFirstApproval.optional(),
  allowExternalApproval: z.boolean().optional(),
  skipRoleAddresses: z.boolean().optional(),
  offer: z.string().optional(),
  contactJql: z.string().max(2000).optional(),
  signatureHtml: z.string().max(10000).optional(),
  emailStyle: emailStyleSchema.optional(),
  /** Values are checked by `spaceConfigSchema` after merging (hard cap at most 40, windows, ...). */
  limits: z
    .strictObject({
      dailyCap: z.unknown().optional(),
      hardCap: z.unknown().optional(),
      warmup: z.unknown().optional(),
      delaySec: z.unknown().optional(),
      windows: z.unknown().optional(),
      followUpDays: z.unknown().optional(),
    })
    .optional(),
  fieldMap: z.partialRecord(fieldMapSchema.keyof(), z.string().min(1).nullable()).optional(),
});

const signaturePreviewBody = z.strictObject({ html: z.string().max(10000) });
const emailPreviewBody = z.strictObject({ signatureHtml: z.string().max(10000), style: emailStyleSchema });

/** Optional target of the hand-over; without it the lease is simply released for any PC to take. */
const releaseBody = z.strictObject({ toMachineId: z.string().min(1).optional(), toMachineName: z.string().optional() });

const checkedConfig = spaceConfigSchema.refine((c) => c.limits.dailyCap <= c.limits.hardCap, {
  path: ['limits', 'dailyCap'],
  message: 'dailyCap must not exceed hardCap',
});

const defined = <T extends object>(o: T | undefined): Partial<T> =>
  Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as Partial<T>;

/** Every space of the Jira site, with its configuration summary and the state of this PC when it is configured. */
export async function listSpaces(deps: ApiDeps) {
  const client = deps.jira();
  const spaces = [];
  for (const space of await client.listSpaces()) {
    const entry: Record<string, unknown> = { key: space.key, name: space.name, configured: false };
    try {
      const cfg = await readSpaceConfig(client, space.key);
      if (cfg) {
        const state = await deps.runtime.state(space.key);
        Object.assign(entry, {
          configured: true,
          company: cfg.company,
          mailbox: cfg.mailbox,
          autoMode: cfg.autoMode,
          allowExternalApproval: cfg.allowExternalApproval,
          paused: state.paused,
          heldByThisPc: state.heldByThisPc,
          handedOver: state.handedOver ?? false,
          leaseHolder: state.lease ? { machineName: state.lease.machineName, expiresAt: state.lease.expiresAt } : null,
        });
      }
    } catch (err) {
      // One broken space must not hide the others.
      entry.error = err instanceof Error ? err.message : 'errore sconosciuto';
    }
    spaces.push(entry);
  }
  return { spaces };
}

export const spaceRoutes =
  (deps: ApiDeps): FastifyPluginAsync =>
  async (app) => {
    const syncing = new Set<string>();
    const synced = new Map<string, string>();
    app.get('/spaces/:key/sync', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      return { busy: syncing.has(key), lastSuccessAt: synced.get(key) ?? null };
    });
    app.post('/spaces/:key/sync', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      if (syncing.has(key)) throw new HttpError(409, 'sync-busy', 'Sincronizzazione già in corso');
      syncing.add(key);
      try {
        if (deps.runtime.synchronize) await deps.runtime.synchronize(key);
        else {
          const client = deps.jira();
          await syncLeads(client, await requireConfig(client, key), deps.db);
          await deps.runtime.requeue(key);
        }
        const at = new Date().toISOString();
        synced.set(key, at);
        return { lastSuccessAt: at };
      } finally { syncing.delete(key); }
    });
    app.get('/spaces/:key/commercial-statuses', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      return { statuses: await deps.jira().projectStatuses(key) };
    });

    app.get('/spaces', async () => listSpaces(deps));

    app.get('/spaces/:key/config-template', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      const cfg = await requireConfig(deps.jira(), key);
      return { template: {
        company: cfg.company, defaultLanguage: cfg.defaultLanguage, preparationMode: cfg.preparationMode,
        jiraContent: cfg.jiraContent, requireFirstApproval: cfg.requireFirstApproval,
        signatureHtml: cfg.signatureHtml, emailStyle: cfg.emailStyle, offer: cfg.offer,
        skipRoleAddresses: cfg.skipRoleAddresses, limits: cfg.limits,
      } };
    });

    app.get('/spaces/:key/config', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      return { config: await requireConfig(deps.jira(), key) };
    });

    app.put('/spaces/:key/config', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      const patch = parse(configPatch, req.body);
      if (patch.spaceKey !== undefined && patch.spaceKey !== key) {
        throw new HttpError(400, 'validation', 'spaceKey does not match the URL');
      }
      const client = deps.jira();
      const current = await requireConfig(client, key);
      const { limits, fieldMap, ...top } = patch;
      const next = checkedConfig.parse({
        ...current,
        ...defined(top),
        ...(top.optOutFooter === null ? { optOutFooter: undefined } : {}),
        // Stored sanitized: whatever the client sends, the Jira property only ever holds the allowlisted markup.
        ...(top.signatureHtml !== undefined ? { signatureHtml: sanitizeSignatureHtml(top.signatureHtml) } : {}),
        spaceKey: key,
        limits: { ...current.limits, ...defined(limits) },
        fieldMap: Object.fromEntries(Object.entries({ ...current.fieldMap, ...defined(fieldMap) }).filter(([, value]) => value !== null)),
      });
      if (next.contactJql !== current.contactJql) {
        try {
          await checkContactFilter(client, next);
        } catch (err) {
          if (err instanceof JiraError && err.status === 400) {
            throw new HttpError(400, 'invalid-jql', 'Jira non accetta il filtro JQL dei lead da contattare: controlla la sintassi');
          }
          throw err;
        }
      }
      if (patch.commercialWorkflow) {
        const statuses = await client.projectStatuses(key);
        const ids = new Set(statuses.map((status) => status.id));
        const workflow = patch.commercialWorkflow;
        if ([...Object.values(workflow.targets), ...workflow.automaticFromStatusIds, ...workflow.protectedStatusIds].some((id) => !ids.has(id))) {
          throw new HttpError(400, 'invalid-status-id', 'Usare gli stati restituiti da Jira per questo progetto');
        }
        const advanced = new Set(['caliente', 'en negociacion', 'ganado', 'perdido']);
        if (new Set(Object.values(workflow.targets)).size !== Object.values(workflow.targets).length) throw new HttpError(400, 'duplicate-target', 'Scegli stati distinti per i tre passaggi');
        if (Object.values(workflow.targets).some((id) => workflow.protectedStatusIds.includes(id) || statuses.some((status) => status.id === id && advanced.has(status.name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase())))) {
          throw new HttpError(400, 'protected-target', 'Uno stato protetto non può essere destinazione automatica');
        }
      }
      await writeSpaceConfig(client, key, next);
      await deps.runtime.refreshSpace(key);
      return { config: next };
    });

    // Preview of a signature as it will be sent; nothing is written.
    app.post('/spaces/:key/signature/preview', async (req) => {
      parse(spaceKeyParams, req.params);
      const { html } = parse(signaturePreviewBody, req.body);
      const clean = sanitizeSignatureHtml(html);
      return { html: clean, text: signatureToText(clean) };
    });

    // Preview of the whole email (sample body, signature, opt-out line) as it will be sent; nothing is written.
    app.post('/spaces/:key/email/preview', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      const { signatureHtml, style } = parse(emailPreviewBody, req.body);
      const client = deps.jira();
      const cfg = await requireConfig(client, key);
      const sender = deps.settings.load().mailboxes.find((entry) => entry.address.toLowerCase() === cfg.mailbox.toLowerCase());
      const edited = { ...cfg, signatureHtml: sanitizeSignatureHtml(signatureHtml), emailStyle: style };
      const signature = resolveSignature(edited, sender?.displayName ?? '');
      let text = appendOptOut(`Buongiorno,\n\n${signature.text}`, cfg.optOutFooter ?? BUILTIN_OPT_OUT.it!);
      let subject: string | undefined;
      if (cfg.preparationMode === 'jira') {
        const sample = deps.db.select().from(leadsCache).where(and(eq(leadsCache.spaceKey, key), eq(leadsCache.outreachStatus, 'da contattare'), sql`json_extract(${leadsCache.jiraExcerpt}, '$.first') IS NOT NULL`)).get();
        if (!sample) throw new HttpError(409, 'jira-preview-unavailable', 'Nessun primo contatto con testo Jira disponibile per l’anteprima');
        const issue = await client.getIssue(sample.issueKey, Object.values(cfg.fieldMap));
        const lead = parseLead(key, issue.key, issue.fields, cfg);
        if (!lead) throw new HttpError(409, 'jira-preview-unavailable', 'Lead Jira non disponibile');
        try {
          ({ text, subject } = await prepareJiraContent(client, edited, lead, 'first', sender?.displayName ?? ''));
        } catch (error) {
          throw new HttpError(409, 'jira-preview-unavailable', error instanceof Error ? error.message : 'Anteprima non disponibile');
        }
      }
      return { html: renderEmailHtml(text, { ...(signature.html ? { signature: { text: signature.text, html: signature.html } } : {}), style }), text, subject };
    });

    app.post('/spaces/:key/lease/take', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      const { ok, state } = await deps.runtime.takeLease(key);
      if (!ok) {
        const holder = state.lease;
        throw new HttpError(
          409,
          'lease-not-takeable',
          holder
            ? `L'incarico è del PC ${holder.machineName} fino a ${holder.expiresAt}: si può prendere 15 minuti dopo la scadenza, oppure quel PC deve passarlo.`
            : 'Impossibile prendere l’incarico: lo spazio non è configurato.',
        );
      }
      return { ok: true, state };
    });

    app.post('/spaces/:key/lease/release', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      const target = parse(releaseBody, req.body ?? {});
      const { ok, state } = await deps.runtime.releaseLease(key, target.toMachineId ? { machineId: target.toMachineId, machineName: target.toMachineName } : undefined);
      if (!ok) throw new HttpError(409, 'not-lease-holder', 'Questo PC non ha l’incarico di questo spazio');
      return { ok: true, state };
    });

    app.post('/spaces/:key/pause', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      await deps.runtime.pause(key);
      return { paused: true };
    });

    app.post('/spaces/:key/resume', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      await deps.runtime.resume(key);
      return { paused: false };
    });
  };
