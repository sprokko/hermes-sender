import { firstApprovalValid, isFirstContactCandidate } from '../jira/lead-safety.js';
import { DateTime } from 'luxon';
import { readSchedule } from '../scheduler/controls.js';
import { buildQueueRows, effectiveDue, kindForStatus, leadsFromCache, orderItems, stepControl, type QueueRow } from '../scheduler/queue.js';
import { forecast } from '../scheduler/forecast.js';
import { and, eq, inArray } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { parseLead, type OutreachStatus } from '../jira/leads.js';
import { leadsCache, queue } from '../db/schema.js';
import { readSpaceConfig } from '../jira/space-config.js';
import { nowOf, type ApiDeps } from './deps.js';
import { parse, spaceKeyParams } from './errors.js';

/** The sends that wait (pending or being sent) for a space, soonest first. */
export async function readQueue(deps: ApiDeps, spaceKey: string, includeLeadStates = false) {
  const client = deps.jira();
  const [state, cfg, controls] = await Promise.all([
    deps.runtime.state(spaceKey), readSpaceConfig(client, spaceKey).catch(() => null), readSchedule(client, spaceKey),
  ]);
  const now = DateTime.fromJSDate(nowOf(deps));
  let nextPlanningId = -1;
  function rowsOf(key: string, here: boolean): QueueRow[] {
    const local = deps.db.select().from(queue)
      .where(and(eq(queue.spaceKey, key), inArray(queue.state, ['pending', 'claimed']))).all();
    // A non-holder can plan, even when it has never built the sending queue locally.
    return here ? local : [
      ...local.filter((row) => row.kind === 'reply'),
      ...buildQueueRows(leadsFromCache(deps.db, key), now).map((row) => ({
        ...row, id: nextPlanningId--, payload: row.payload ?? null, retryAt: null, state: 'pending' as const,
      })),
    ];
  }
  let rows = rowsOf(spaceKey, state.heldByThisPc || !cfg);
  const leads = new Map(
    deps.db.select().from(leadsCache).where(eq(leadsCache.spaceKey, spaceKey)).all().map((row) => [row.issueKey, row]),
  );
  const firstApprovals = new Map<string, boolean>();
  const firstCandidates = new Set<string>();
  if (cfg?.preparationMode === 'jira') {
    for (const row of leads.values()) {
      if (await isFirstContactCandidate(client, cfg, { issueKey: row.issueKey, status: row.outreachStatus as OutreachStatus, threadIds: row.threadMessageIds ?? [] })) firstCandidates.add(row.issueKey);
    }
  }
  if (cfg?.preparationMode === 'jira' && cfg.requireFirstApproval) {
    for (const row of leads.values()) {
      if (!firstCandidates.has(row.issueKey)) continue;
      const issue = await client.getIssue(row.issueKey, Object.values(cfg.fieldMap));
      const lead = parseLead(spaceKey, row.issueKey, issue.fields, cfg);
      const sender = deps.settings.load().mailboxes.find((m) => m.address.toLowerCase() === cfg.mailbox.toLowerCase());
      firstApprovals.set(row.issueKey, lead !== null && await firstApprovalValid(client, cfg, lead, sender?.displayName ?? ''));
    }
    rows = rows.filter((row) => row.kind !== 'first' || firstApprovals.get(row.issueKey) === true);
  }
  const otherConfigs = cfg ? (deps.runtime.forecastConfigs?.(cfg.mailbox) ?? []).filter((entry) => entry.spaceKey !== spaceKey) : [];
  const relatedResults = await Promise.allSettled(otherConfigs.map(async (other) => {
    const [otherState, schedule] = await Promise.all([deps.runtime.state(other.spaceKey), readSchedule(client, other.spaceKey)]);
    return { cfg: { ...other, paused: otherState.paused }, controls: schedule, rows: rowsOf(other.spaceKey, otherState.heldByThisPc) };
  }));
  const related = relatedResults.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const addresses = new Map([...leads.values()].map((row) => [row.issueKey, row.email]));
  for (const other of related) {
    for (const lead of leadsFromCache(deps.db, other.cfg.spaceKey)) addresses.set(lead.issueKey, lead.email);
  }
  const globallyPaused = cfg?.mailboxPaused || related.some((other) => other.cfg.mailboxPaused);
  const plan = cfg ? forecast(deps.db, { ...cfg, paused: state.paused, mailboxPaused: globallyPaused }, now,
    [...rows, ...related.flatMap((other) => other.rows)], controls, deps.settings.load().mailboxes,
    (row) => addresses.get(row.issueKey) ?? null, (address) => deps.health.status(address).blocked, related) : null;
  return {
    ...(includeLeadStates ? { leads: [...leads.values()].map((row) => {
      const kind = kindForStatus((row.outreachStatus ?? 'da contattare') as OutreachStatus);
      return {
        issueKey: row.issueKey,
        nextKind: firstCandidates.has(row.issueKey) ? 'first' : kind && kind !== 'close' ? kind : null,
        firstApproved: firstApprovals.get(row.issueKey) ?? true,
        jiraUrl: client.issueUrl(row.issueKey),
        excerpt: cfg?.preparationMode === 'jira' && kind && kind !== 'close' ? row.jiraExcerpt?.[kind] ?? null : null,
        suspended: controls.get(row.issueKey)?.suspended === true,
      };
    }) } : {}),
    days: [...(plan?.days ?? [])].map(([date, count]) => ({ date, count })),
    mailbox: cfg?.mailbox ?? null,
    jiraMode: cfg?.preparationMode === 'jira',
    paused: state.paused,
    heldByThisPc: state.heldByThisPc,
    handedOver: state.handedOver ?? false,
    items: orderItems(rows, controls).map((r) => {
      const lead = leads.get(r.issueKey);
      const mailbox = (r.payload as { mailbox?: string } | null)?.mailbox ?? cfg?.mailbox ?? null;
      return {
        id: r.id,
        issueKey: r.issueKey,
        kind: r.kind,
        dueAt: effectiveDue(r, controls.get(r.issueKey)),
        position: plan?.planned.get(r.id)?.position ?? null,
        scheduledAt: plan?.planned.get(r.id)?.scheduledAt ?? null,
        sendPaused: stepControl(r.kind, controls.get(r.issueKey))?.paused === true,
        suspended: controls.get(r.issueKey)?.suspended === true,
        ordered: controls.get(r.issueKey)?.ranked === true,
        state: r.state,
        mailbox,
        email: lead?.email ?? null,
        name: [lead?.firstName, lead?.lastName].filter(Boolean).join(' ') || null,
        company: lead?.company ?? null,
      };
    }),
  };
}

export const queueRoutes =
  (deps: ApiDeps): FastifyPluginAsync =>
  async (app) => {
    app.get('/spaces/:key/queue', async (req) => {
      const { key } = parse(spaceKeyParams, req.params);
      return readQueue(deps, key);
    });
  };
