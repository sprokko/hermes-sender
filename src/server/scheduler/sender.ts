import { firstApprovalValid } from '../jira/lead-safety.js';
import { isSentEmail } from '../jira/activity.js';
import { syncCommercial } from '../jira/commercial.js';
import { and, eq, gte, ne, sql } from 'drizzle-orm';
import { DateTime } from 'luxon';
import type { MailboxLocal } from '../config/local-settings.js';
import type { Db } from '../db/index.js';
import { commercialSync, deferStreaks, inboundLog, leadsCache, queue, sendLog } from '../db/schema.js';
import type { DnsResolver } from '../health/dns-checks.js';
import { checkRecipient } from '../health/recipient.js';
import type { HealthService } from '../health/service.js';
import { logActivity, readActivity } from '../jira/activity.js';
import type { JiraClient } from '../jira/client.js';
import { matchesContactFilter, parseLead, readThreadIds, setLeadStatus, type Lead, type OutreachStatus } from '../jira/leads.js';
import { readExclusions as readExclusionsDefault, type Exclusion } from '../jira/space-config.js';
import { emitLeadTransition, type EventSink } from '../events/bus.js';
import { type SpaceConfig } from '../../shared/schemas.js';
import { renderPreview } from '../mail/preview.js';
import { readSchedule, type ScheduleControls } from './controls.js';
import { composeEmail } from '../mail/compose.js';
import { JiraContentError, prepareJiraContent } from '../jira/content.js';
import { resolveSignature } from '../mail/signature.js';
import type { ImapMailbox } from '../mail/imap.js';
import type { SmtpSender } from '../mail/smtp.js';
import { resolveLanguage } from '../templates/language.js';
import type { Template, TemplateKind } from '../../shared/schemas.js';
import { type Sender } from '../templates/render.js';
import { outreachFooter, renderOutreachTemplate } from '../templates/outreach-content.js';
import type { TemplateStore } from '../templates/store.js';
import { isInWindow, nextWindowStart, SCHEDULE_ZONE } from './calendar.js';
import { planClose, planFollowUp } from './followups.js';
import type { LeaseManager } from './lease.js';
import { canSendNow, dailyAllowance, ionosHourlyCap, randomGapSec } from './limits.js';
import {
  EXPECTED_STATUS,
  effectiveDue,
  stepControl,
  dueItems,
  leadsFromCache,
  noDrafts,
  rebuildQueue,
  postponeItem,
  setItemState,
  type ApprovedDraft,
  type DraftSource,
  type StoredDraft,
  type QueueKind,
  type QueueRow,
} from './queue.js';

export const UNSUBSCRIBE_SUBJECT = 'Disiscrizione';
const NOT_CONFIRMED_NOTE = 'invio non confermato: controllare Inviati';
const SMTP_ERROR_MAX = 200;

/** A short, single-line SMTP error text with the password (plain or base64) and any AUTH token removed. */
function smtpErrorText(err: unknown, password: string): string {
  let text = message(err).replace(/\s+/g, ' ').trim();
  text = text.replace(/(AUTH\s+(?:PLAIN|LOGIN|XOAUTH2)\s+)\S+/gi, '$1***');
  for (const secret of [password, Buffer.from(password).toString('base64')]) {
    if (secret) text = text.split(secret).join('***');
  }
  return text.length > SMTP_ERROR_MAX ? `${text.slice(0, SMTP_ERROR_MAX - 1)}…` : text;
}
const CLAIM_RETRY_MIN = 15;
const UNVERIFIED_RETRY_MIN = 60;
/** Candidates examined per mailbox per tick; each one costs Jira reads. */
const MAX_CANDIDATES_PER_MAILBOX = 10;

export interface SpaceRuntime {
  cfg: SpaceConfig;
  /** "Incarico valido" = this PC holds an unexpired lease for the space. */
  lease: Pick<LeaseManager, 'holder'>;
}

export interface MailboxRuntime {
  settings: MailboxLocal;
  /** Read lazily so the secret is fetched only when a send is about to happen. */
  getPassword(): Promise<string>;
  imap: Pick<ImapMailbox, 'appendToSent'>;
}

export interface SendLoopDeps {
  db: Db;
  client: JiraClient;
  /** Identifier of this PC, compared with the lease holder. */
  machineId: string;
  spaces: SpaceRuntime[];
  mailbox(address: string): MailboxRuntime | undefined;
  smtp: Pick<SmtpSender, 'send'>;
  health: Pick<HealthService, 'mailboxBlocked'>;
  resolver: DnsResolver;
  templates: Pick<TemplateStore, 'list'>;
  readExclusions?: (client: JiraClient, spaceKey: string) => Promise<Exclusion[]>;
  drafts?: DraftSource;
  /** False while the templates / safety words of a language are still being prepared. */
  languageReady?: (spaceKey: string, language: string) => boolean | Promise<boolean>;
  /** Visible opt-out line for languages without a built-in one (stored per space). */
  optOutLine?: (spaceKey: string, language: string) => Promise<string | null>;
  rng?: () => number;
  /** Current time, read again right before SMTP for the last lease check. Defaults to the tick time. */
  clock?: () => DateTime;
  sender?: (cfg: SpaceConfig, mailbox: MailboxLocal) => Sender;
  /** Receives `conversation.needs_attention` when a lead is flagged; absent = nobody listens. */
  events?: EventSink;
  /**
   * Serialises the send decision of every send loop of the runtime: from the gate check (window, caps, gap) and the
   * same-recipient check to the insert of the claim in send_log. Without it two loops sharing a mailbox or a recipient
   * could both pass the checks before either claimed. Absent = this loop only (tests of a single loop).
   */
  sendLock?: <T>(fn: () => Promise<T>) => Promise<T>;
  /** True when the mailbox is paused in the shared configuration of any space that uses it. */
  /** Checks the inbox and processes new responses before every follow-up. */
  checkInbox?: (mailbox: string) => Promise<boolean>;
  /** Persisted together with the local SMTP acceptance. */
  emailSent?: (row: typeof sendLog.$inferSelect) => void;
  mailboxPaused?: (address: string) => boolean;
}

/** Everything needed to finish a send whose claim row is already in send_log. */
interface Claimed {
  item: QueueRow;
  cfg: SpaceConfig;
  mb: MailboxRuntime;
  lead: Lead;
  kind: SendKind;
  raw: Buffer;
  messageId: string;
  password: string;
  subject: string;
  text: string;
  logRowId: number;
}

export interface TickResult {
  sent: { spaceKey: string; issueKey: string; mailbox: string; kind: QueueKind; messageId: string }[];
  /** Sequences ended by the schedule (`nessuna risposta`). */
  closed: string[];
  /** Items not sent this tick, with the reason (status changed, postponed, blocked, ...). */
  skipped: { spaceKey: string; issueKey: string; reason: string }[];
  /** Problems that happened after the email left (copy to Sent, Jira writes): the email is NOT retried. */
  warnings: string[];
  /** Leads whose post-send finalization (status + next schedule) was completed this tick. */
  finalized: string[];
  /** True when another tick or rebuild was already running: nothing was done. */
  busy?: true;
}

type Outcome = 'sent' | 'failed' | 'skipped';

const iso = (d: DateTime): string => d.toUTC().toISO()!;
const kindToTemplateKind: Partial<Record<QueueKind, TemplateKind>> = {
  first: 'first',
  followup1: 'followup1',
  followup2: 'followup2',
};
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const defaultSender = (cfg: SpaceConfig, mailbox: MailboxLocal): Sender => ({
  name: mailbox.displayName,
  company: cfg.company,
  signature: resolveSignature(cfg, mailbox.displayName).text,
});

/** Start of the next business-day window after today (used to postpone to "tomorrow"). */
/** Days in a row a lead's email may fail to be built before the lead goes to a person. */
const CONTENT_DEFER_DAYS = 5;

function tomorrowWindowStart(now: DateTime, windows: SpaceConfig['limits']['windows']): DateTime {
  return nextWindowStart(now.setZone(SCHEDULE_ZONE).plus({ days: 1 }).startOf('day'), windows);
}

type SendKind = Exclude<QueueKind, 'close'>;

function nextState(kind: SendKind, at: DateTime, cfg: SpaceConfig): { status: OutreachStatus; nextSendAt?: string } {
  const { followUpDays, windows } = cfg.limits;
  switch (kind) {
    case 'first':
      return { status: 'primo contatto inviato', nextSendAt: iso(planFollowUp(at, 1, followUpDays, windows)) };
    case 'followup1':
      return { status: 'follow-up 1', nextSendAt: iso(planFollowUp(at, 2, followUpDays, windows)) };
    case 'followup2':
      return { status: 'follow-up 2', nextSendAt: iso(planClose(at)) };
    case 'reply':
      return { status: 'in conversazione' };
  }
}

/** Idempotent step 8: next status and next schedule, computed from the time of the send. */
async function applyNextState(client: JiraClient, db: Db, cfg: SpaceConfig, issueKey: string, kind: SendKind, sentAt: DateTime): Promise<void> {
  const next = nextState(kind, sentAt, cfg);
  await setLeadStatus(client, cfg, issueKey, next.status, next.nextSendAt ? { nextSendAt: next.nextSendAt } : {}, db);
}

/**
 * Completes a send whose confirmation never reached Jira: logs the activity (unless the comment already
 * exists) and writes the next status and schedule. Does nothing but resync the cache when the lead is
 * no longer `invio in corso` in Jira (somebody else moved it). Throws on Jira errors: callers retry.
 */
export async function finalizeSent(
  client: JiraClient,
  db: Db,
  cfg: SpaceConfig,
  row: typeof sendLog.$inferSelect,
  pending?: { subject: string; text: string },
): Promise<void> {
  const issue = await client.getIssue(row.issueKey, [cfg.fieldMap.outreachStatus]);
  const raw = issue.fields[cfg.fieldMap.outreachStatus];
  const status = typeof raw === 'object' && raw !== null && 'value' in raw ? raw.value : raw;
  const logged = (await readActivity(client, row.issueKey)).some((e) => e.messageId === row.messageId);
  if (!logged) {
    await logActivity(client, row.issueKey, {
      direction: 'out',
      at: row.sentAt,
      subject: pending?.subject ?? row.subject ?? '(oggetto non disponibile)',
      body: pending?.text ?? row.body ?? '(testo non disponibile: registrazione ritardata)',
      messageId: row.messageId,
    });
  }
  if (status !== 'invio in corso') {
    if (typeof status === 'string') {
      db.update(leadsCache).set({ outreachStatus: status }).where(eq(leadsCache.issueKey, row.issueKey)).run();
    }
    return;
  }
  await applyNextState(client, db, cfg, row.issueKey, row.kind as SendKind, DateTime.fromISO(row.sentAt));
}

/**
 * The at-most-once send loop. One `tick` sends at most one email per mailbox, preferring approved
 * replies, then follow-ups, then first contacts. Every external dependency is injected.
 */
export class SendLoop {
  private readonly rng: () => number;
  private running = false;
  /** Rebuilds asked for while a tick (or rebuild) was running: they run right after it, still exclusive. */
  private pendingRebuild: { now: DateTime; waiters: ((n: number) => void)[] } | undefined;
  /** Content of sent emails whose Jira activity comment failed, for the retry. */
  private readonly pendingActivity = new Map<string, { subject: string; text: string }>();
  private readonly gaps = new Map<string, number>();
  private readonly spaces = new Map<string, SpaceRuntime>();

  constructor(private readonly deps: SendLoopDeps) {
    this.rng = deps.rng ?? Math.random;
    for (const s of deps.spaces) this.spaces.set(s.cfg.spaceKey, s);
  }

  /**
   * Rebuilds the queue from the lead cache and the approved drafts of every space this loop serves. When a tick is
   * running the rebuild is not dropped: it runs right after the tick and the promise resolves then.
   */
  async rebuild(now: DateTime): Promise<number> {
    if (this.running) {
      return new Promise<number>((resolve) => {
        const pending = this.pendingRebuild ?? { now, waiters: [] };
        if (now > pending.now) pending.now = now;
        pending.waiters.push(resolve);
        this.pendingRebuild = pending;
      });
    }
    return (await this.exclusive(() => this.doRebuild(now))) ?? 0;
  }

  /** Runs `fn` unless a tick or rebuild is in flight (they share one flag); returns undefined when busy. */
  private async exclusive<T>(fn: () => Promise<T>): Promise<T | undefined> {
    if (this.running) return undefined;
    this.running = true;
    try {
      return await fn();
    } finally {
      await this.runPendingRebuild();
      this.running = false;
    }
  }

  /** The rebuild requested during the run that just ended; a failure resolves its callers with 0. */
  private async runPendingRebuild(): Promise<void> {
    while (this.pendingRebuild) {
      const { now, waiters } = this.pendingRebuild;
      this.pendingRebuild = undefined;
      let n = 0;
      try {
        n = await this.doRebuild(now);
      } catch {
        // the next sync or tick rebuilds again
      }
      for (const resolve of waiters) resolve(n);
    }
  }

  private async doRebuild(now: DateTime): Promise<number> {
    const source = this.deps.drafts ?? noDrafts;
    const leads: Lead[] = [];
    const drafts: ApprovedDraft[] = [];
    for (const spaceKey of this.spaces.keys()) {
      leads.push(...leadsFromCache(this.deps.db, spaceKey));
      drafts.push(...(await source.listApproved(spaceKey)));
    }
    return rebuildQueue(this.deps.db, leads, now, drafts, [...this.spaces.keys()]);
  }

  async tick(now: DateTime): Promise<TickResult> {
    return (
      (await this.exclusive(() => this.doTick(now))) ?? { sent: [], closed: [], skipped: [], warnings: [], finalized: [], busy: true }
    );
  }

  private async doTick(now: DateTime): Promise<TickResult> {
    const result: TickResult = { sent: [], closed: [], skipped: [], warnings: [], finalized: [] };
    const leaseOk = new Map<string, boolean>();
    const hasLease = async (spaceKey: string): Promise<boolean> => {
      let ok = leaseOk.get(spaceKey);
      if (ok === undefined) {
        ok = await this.leaseHeld(spaceKey, now);
        leaseOk.set(spaceKey, ok);
      }
      return ok;
    };

    await this.finalizePending(result, hasLease);
    for (const space of this.spaces.values()) {
      if (await hasLease(space.cfg.spaceKey)) result.warnings.push(...await syncCommercial(this.deps.client, this.deps.db, space.cfg));
    }

    const controls = new Map<string, ScheduleControls>();
    for (const spaceKey of this.spaces.keys()) {
      try {
        controls.set(spaceKey, await readSchedule(this.deps.client, spaceKey));
      } catch {
        result.warnings.push(`${spaceKey}: programmazione Jira non disponibile; invii rinviati`);
      }
    }
    const items = dueItems(this.deps.db, [...controls.keys()], now, new Map([...controls.values()].flatMap((c) => [...c])));
    const byMailbox = new Map<string, QueueRow[]>();
    for (const item of items) {
      if (item.kind === 'close') {
        await this.close(item, now, result, hasLease);
        continue;
      }
      const address = this.mailboxOf(item);
      if (!address) continue;
      const list = byMailbox.get(address) ?? [];
      list.push(item);
      byMailbox.set(address, list);
    }

    for (const [address, list] of byMailbox) {
      const mb = this.deps.mailbox(address);
      if (!mb) continue;
      if (this.deps.health.mailboxBlocked(mb.settings.address)) {
        for (const item of list) result.skipped.push({ spaceKey: item.spaceKey, issueKey: item.issueKey, reason: 'mailbox-blocked' });
        continue;
      }
      if (this.deps.mailboxPaused?.(mb.settings.address)) {
        for (const item of list) result.skipped.push({ spaceKey: item.spaceKey, issueKey: item.issueKey, reason: 'mailbox-paused' });
        continue;
      }
      const lock = this.deps.sendLock ?? (<T>(fn: () => Promise<T>) => fn());
      let attempts = 0;
      // A closed gate stays closed for the rest of the tick (other sends can only close it further).
      const closed = new Set<string>();
      for (const item of list) {
        const space = this.spaces.get(item.spaceKey)!;
        if (closed.has(item.spaceKey) || space.cfg.paused || !(await hasLease(item.spaceKey))) continue;
        if (attempts >= MAX_CANDIDATES_PER_MAILBOX) break;
        // The gate is read again under the lock for every candidate: another loop may have sent meanwhile.
        const step = await lock(async () => {
          if (!this.gateOpen(mb, space.cfg, now)) return 'closed' as const;
          return this.prepare(item, space.cfg, mb, now, result, controls.get(item.spaceKey)!);
        });
        if (step === 'closed') {
          closed.add(item.spaceKey);
          continue;
        }
        attempts++;
        const outcome = typeof step === 'string' ? step : await this.deliver(step, now, result);
        if (outcome === 'skipped' && result.skipped.at(-1)?.reason === 'first-approval-required') attempts--;
        if (outcome !== 'skipped') break; // one email per mailbox per tick
      }
    }
    return result;
  }

  async sendNow(spaceKey: string, issueKey: string, kind: TemplateKind, confirmation: string, now: DateTime, test = false): Promise<TickResult> {
    const result: TickResult = { sent: [], closed: [], skipped: [], warnings: [], finalized: [] };
    const fail = (reason: string): TickResult => {
      result.skipped.push({ spaceKey, issueKey, reason });
      return result;
    };
    return (await this.exclusive(async () => {
      const cfg = this.spaces.get(spaceKey)?.cfg;
      const mb = cfg && this.deps.mailbox(cfg.mailbox);
      if (!cfg || !mb || cfg.paused || cfg.mailboxPaused || this.deps.mailboxPaused?.(mb.settings.address) || this.deps.health.mailboxBlocked(mb.settings.address)) return fail('mailbox-blocked');
      if (!(await this.leaseHeld(spaceKey, now))) return fail('lease-lost');
      const lock = this.deps.sendLock ?? (<T>(fn: () => Promise<T>) => fn());
      await lock(async () => {
        if (!this.gateOpen(mb, cfg, now, true)) { fail('mailbox-limit'); return; }
        const item = this.deps.db.select().from(queue).where(and(eq(queue.spaceKey, spaceKey), eq(queue.issueKey, issueKey), eq(queue.kind, kind), eq(queue.state, 'pending'))).get();
        if (test) {
          await this.deliverTest({ id: 0, spaceKey, issueKey, kind, dueAt: iso(now), retryAt: null, payload: null, state: 'pending' }, cfg, mb, now, confirmation, result);
          return;
        }
        if (!item) { fail('not-queued'); return; }
        const controls = await readSchedule(this.deps.client, spaceKey);
        const claim = await this.prepare(item, cfg, mb, now, result, controls, confirmation);
        if (typeof claim !== 'string') await this.deliver(claim, now, result);
      });
      return result;
    })) ?? fail('busy');
  }

  private async deliverTest(item: QueueRow, cfg: SpaceConfig, mb: MailboxRuntime, now: DateTime, confirmation: string, result: TickResult): Promise<void> {
    const lead = await this.readLead(item, cfg);
    if (!lead) { this.skip(result, item, 'preview-unavailable'); return; }
    const kind = item.kind as TemplateKind;
    let subject: string;
    let text: string;
    if (cfg.preparationMode === 'jira') {
      ({ subject, text } = await prepareJiraContent(this.deps.client, cfg, lead, kind, mb.settings.displayName));
    } else {
      const language = resolveLanguage(lead, cfg);
      const templates = await this.deps.templates.list(cfg.spaceKey, language, kind);
      const rendered = renderOutreachTemplate(this.deps.db, cfg, lead, language, templates, defaultSender(cfg, mb.settings));
      if ('error' in rendered) { this.skip(result, item, rendered.error); return; }
      const withFooter = await outreachFooter(cfg, language, rendered.text, () => this.deps.optOutLine?.(cfg.spaceKey, language) ?? Promise.resolve(null));
      if (!withFooter) { this.skip(result, item, 'optout-missing'); return; }
      subject = rendered.subject;
      text = withFooter;
    }
    if (renderPreview(cfg, mb.settings.displayName, lead.email, subject, text).confirmation !== confirmation) {
      this.skip(result, item, 'preview-changed'); return;
    }
    const to = mb.settings.address;
    const excluded = await (this.deps.readExclusions ?? readExclusionsDefault)(this.deps.client, cfg.spaceKey);
    if (excluded.some((entry) => entry.address.trim().toLowerCase() === to.toLowerCase())) {
      this.skip(result, item, 'recipient-excluded'); return;
    }
    const signature = resolveSignature(cfg, mb.settings.displayName);
    const testSubject = `[PROVA] ${subject}`;
    const { raw, messageId } = await composeEmail({
      from: { address: to, name: mb.settings.displayName }, to, subject: testSubject, text,
      style: cfg.emailStyle, ...(signature.html ? { signature: { text: signature.text, html: signature.html } } : {}), unsubscribeSubject: UNSUBSCRIBE_SUBJECT,
    });
    const password = await mb.getPassword();
    if (!(await this.leaseHeld(cfg.spaceKey, this.deps.clock?.() ?? now))) { this.skip(result, item, 'lease-lost'); return; }
    const row = this.deps.db.insert(sendLog).values({
      mailbox: to, spaceKey: cfg.spaceKey, issueKey: item.issueKey, recipient: to, messageId,
      kind: 'test', subject: testSubject, sentAt: iso(now), result: 'claimed',
    }).returning().get();
    try {
      await this.deps.smtp.send(mb.settings, password, raw, { from: to, to });
    } catch (err) {
      this.deps.db.update(sendLog).set({ result: 'failed' }).where(eq(sendLog.id, row.id)).run();
      this.skip(result, item, `smtp-failed: ${smtpErrorText(err, password)}`);
      return;
    }
    this.recordAcceptance(row.id, this.deps.clock?.() ?? now);
    this.gaps.delete(to);
    result.sent.push({ spaceKey: cfg.spaceKey, issueKey: item.issueKey, mailbox: to, kind: item.kind as QueueKind, messageId });
  }

  private recordAcceptance(id: number, at: DateTime): void {
    this.deps.db.transaction((tx) => {
      const row = tx.update(sendLog).set({ result: 'sent', sentAt: iso(at), finalizationPending: true }).where(eq(sendLog.id, id)).returning().get();
      if (row.kind === 'test') tx.update(sendLog).set({ finalizationPending: false }).where(eq(sendLog.id, row.id)).run();
      const cfg = this.spaces.get(row.spaceKey)?.cfg;
      if (row.kind !== 'test' && row.kind !== 'reply' && cfg?.commercialWorkflow?.targets[row.kind]) {
        tx.insert(commercialSync).values({ messageId: row.messageId, issueKey: row.issueKey, spaceKey: row.spaceKey, kind: row.kind, at: row.sentAt }).onConflictDoNothing().run();
      }
      this.deps.emailSent?.(row);
    });
  }

  /** Retries step 8 for emails already sent whose lead is still `invio in corso` in the cache. */
  private async finalizePending(
    result: TickResult,
    hasLease: (spaceKey: string) => Promise<boolean>,
  ): Promise<void> {
    const { db, client } = this.deps;
    const pending = db.select().from(sendLog).where(and(eq(sendLog.finalizationPending, true), eq(sendLog.result, 'sent'), ne(sendLog.kind, 'test'))).all();
    for (const row of pending) {
      const space = this.spaces.get(row.spaceKey);
      if (!space) continue;
      const lead = { spaceKey: row.spaceKey, issueKey: row.issueKey };
      if (!(await hasLease(lead.spaceKey))) continue;
      try {
        await finalizeSent(client, db, space.cfg, row, this.pendingActivity.get(row.messageId));
        db.update(sendLog).set({ finalizationPending: false }).where(eq(sendLog.id, row.id)).run();
        this.pendingActivity.delete(row.messageId);
        result.finalized.push(lead.issueKey);
      } catch (err) {
        result.warnings.push(`${lead.issueKey}: finalization retry failed: ${message(err)}`);
      }
    }
  }

  private mailboxOf(item: QueueRow): string | undefined {
    const space = this.spaces.get(item.spaceKey);
    if (!space) return undefined;
    if (item.kind === 'reply') return (item.payload as { mailbox?: string } | null)?.mailbox ?? space.cfg.mailbox;
    return space.cfg.mailbox;
  }

  private async leaseHeld(spaceKey: string, now: DateTime): Promise<boolean> {
    try {
      const holder = await this.spaces.get(spaceKey)!.lease.holder();
      return (
        holder !== null &&
        holder.machineId === this.deps.machineId &&
        DateTime.fromISO(holder.expiresAt).toMillis() > now.toMillis()
      );
    } catch {
      return false;
    }
  }

  /** Window, daily allowance, hourly cap and the random gap since the last send of the mailbox. */
  private gateOpen(mb: MailboxRuntime, cfg: SpaceConfig, now: DateTime, manual = false): boolean {
    if (!manual && !isInWindow(now, cfg.limits.windows)) return false;
    const dayStart = iso(now.setZone(SCHEDULE_ZONE).startOf('day'));
    const hourAgo = iso(now.minus({ hours: 1 }));
    // Anything older than both horizons cannot affect the day count, the hourly count or the gap.
    const rows = this.deps.db
      .select({ sentAt: sendLog.sentAt })
      .from(sendLog)
      .where(and(eq(sendLog.mailbox, mb.settings.address), gte(sendLog.sentAt, dayStart < hourAgo ? dayStart : hourAgo)))
      .all();
    let sentToday = 0;
    let sentLastHour = 0;
    let last: string | undefined;
    for (const { sentAt } of rows) {
      if (sentAt >= dayStart) sentToday++;
      if (sentAt >= hourAgo) sentLastHour++;
      if (last === undefined || sentAt > last) last = sentAt;
    }
    let gap = this.gaps.get(mb.settings.address);
    if (gap === undefined) {
      gap = randomGapSec(cfg.limits.delaySec, this.rng);
      this.gaps.set(mb.settings.address, gap);
    }
    return canSendNow(
      { sentToday, sentLastHour, ...(last ? { lastSentAt: DateTime.fromISO(last) } : {}), requiredGapSec: gap },
      dailyAllowance(mb.settings.firstUseDate, now, cfg.limits),
      ionosHourlyCap(mb.settings.firstUseDate, now),
      now,
    );
  }

  private skip(result: TickResult, item: QueueRow, reason: string): 'skipped' {
    result.skipped.push({ spaceKey: item.spaceKey, issueKey: item.issueKey, reason });
    return 'skipped';
  }

  private async readLead(item: QueueRow, cfg: SpaceConfig): Promise<Lead | null> {
    const fieldIds = [...new Set(Object.values(cfg.fieldMap))];
    const issue = await this.deps.client.getIssue(item.issueKey, fieldIds);
    return parseLead(cfg.spaceKey, issue.key, issue.fields, cfg);
  }

  /** Ends the sequence once the last follow-up has had no reply for 5 business days. Sends nothing. */
  private async close(
    item: QueueRow,
    now: DateTime,
    result: TickResult,
    hasLease: (spaceKey: string) => Promise<boolean>,
  ): Promise<void> {
    if (!(await hasLease(item.spaceKey))) return;
    const cfg = this.spaces.get(item.spaceKey)!.cfg;
    try {
      const lead = await this.readLead(item, cfg);
      const due = lead?.nextSendAt ? DateTime.fromISO(lead.nextSendAt) : null;
      if (!lead || lead.status !== EXPECTED_STATUS.close) {
        setItemState(this.deps.db, item.id, 'cancelled');
        this.skip(result, item, 'status-changed');
        return;
      }
      if (!due?.isValid || due > now) {
        this.skip(result, item, 'not-due');
        if (due?.isValid) postponeItem(this.deps.db, item.id, due);
        else setItemState(this.deps.db, item.id, 'cancelled');
        return;
      }
      await setLeadStatus(this.deps.client, cfg, item.issueKey, 'nessuna risposta', {}, this.deps.db);
      setItemState(this.deps.db, item.id, 'done');
      result.closed.push(item.issueKey);
    } catch (err) {
      this.skip(result, item, `close-failed: ${message(err)}`);
    }
  }

  /**
   * Steps 2-4 up to the local claim: re-reads the lead, checks exclusions, recipient and same-day rule, builds the
   * content and inserts the `claimed` row in send_log. Runs under the send lock. Returns the outcome when nothing is
   * to be sent, or the claim to deliver.
   */
  private async prepare(
    item: QueueRow,
    cfg: SpaceConfig,
    mb: MailboxRuntime,
    now: DateTime,
    result: TickResult,
    controls: ScheduleControls,
    confirmation?: string,
  ): Promise<Outcome | Claimed> {
    const { db } = this.deps;
    const client = this.deps.client;
    const kind = item.kind as SendKind;
    const windows = cfg.limits.windows;
    const defer = (to: DateTime, reason: string): Outcome => {
      postponeItem(db, item.id, to);
      return this.skip(result, item, reason);
    };
    const cancel = (reason: string): Outcome => {
      setItemState(db, item.id, 'cancelled');
      return this.skip(result, item, reason);
    };

    const control = controls.get(item.issueKey);
    const step = stepControl(item.kind, control);
    if (control?.suspended || step?.paused) return this.skip(result, item, 'send-paused');
    if (confirmation && item.retryAt && item.retryAt > iso(now)) return this.skip(result, item, 'retry-pending');

    if ((kind === 'followup1' || kind === 'followup2') && this.deps.checkInbox) {
      const checked = await this.deps.checkInbox(mb.settings.address).catch(() => false);
      if (!checked) return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), 'imap-unavailable');
      if (this.deps.health.mailboxBlocked(mb.settings.address)) return this.skip(result, item, 'mailbox-blocked');
    }

    // Step 2: re-read the lead from Jira; a changed state means somebody else acted on it.
    let lead: Lead | null;
    try {
      lead = await this.readLead(item, cfg);
    } catch (err) {
      return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), `jira-unreachable: ${message(err)}`);
    }
    if (!lead) return cancel('invalid-lead');
    if (lead.status !== EXPECTED_STATUS[kind]) return cancel(`status-changed: ${lead.status}`);
    // No Outreach stato in Jira: a lead only when the space's contact filter still matches it.
    if (kind === 'first' && lead.implicitStatus) {
      let marked: boolean;
      try {
        marked = await matchesContactFilter(client, cfg, lead.issueKey);
      } catch (err) {
        return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), `jira-unreachable: ${message(err)}`);
      }
      if (!marked) return cancel('not-marked');
    }
    if (kind !== 'reply' && lead.nextSendAt) {
      const due = DateTime.fromISO(lead.nextSendAt);
      if (due.isValid && due > now) {
        const overridden = step?.dueAt && step.basisAt === lead.nextSendAt;
        const autoReply = (kind === 'followup1' || kind === 'followup2') && db.select({ id: inboundLog.id })
          .from(inboundLog).where(and(eq(inboundLog.issueKey, lead.issueKey), eq(inboundLog.kind, 'autoreply'))).get();
        if (autoReply || (!confirmation && !overridden)) return defer(due, 'rescheduled-in-jira');
      }
    }

    if (kind !== 'reply') {
      const previous = db.select({ id: sendLog.messageId }).from(sendLog).where(and(
        eq(sendLog.issueKey, lead.issueKey), eq(sendLog.kind, kind),
        sql`${sendLog.result} IN ('sent', 'foreign', 'claimed', 'failed')`,
      )).all();
      if (previous.length > 0) return cancel('step-already-sent');
    }

    if (kind !== 'reply') {
      const history = await readActivity(client, lead.issueKey);
      if (history.some((entry) => entry.direction === 'in' && entry.note === undefined)) return cancel('reply-received');
      if (kind === 'first' && (lead.threadIds.length || history.some(isSentEmail))) return cancel('first-already-sent');
      if (kind === 'first' && !(await firstApprovalValid(client, cfg, lead, mb.settings.displayName))) return this.skip(result, item, 'first-approval-required');
    }

    // Step 3: exclusion list and recipient validity, rechecked right before sending.
    let exclusions: Exclusion[];
    try {
      exclusions = await (this.deps.readExclusions ?? readExclusionsDefault)(client, cfg.spaceKey);
    } catch (err) {
      return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), `jira-unreachable: ${message(err)}`);
    }
    const excluded = new Set(exclusions.map((e) => e.address.trim().toLowerCase()));
    const recipient = await checkRecipient(lead.email, this.deps.resolver, {
      // Never refuse to answer somebody who wrote to us because of a role-style address.
      skipRoleAddresses: kind === 'reply' ? false : cfg.skipRoleAddresses,
      isExcluded: (a) => excluded.has(a.trim().toLowerCase()),
    });
    if (!recipient.ok) {
      const note = `destinatario non valido: ${recipient.reason}`;
      cancel(note);
      await this.flagForAttention(cfg, lead, now, note, result);
      return 'skipped';
    }
    if (recipient.unverified) return defer(now.plus({ minutes: UNVERIFIED_RETRY_MIN }), 'recipient-unverified');

    const to = lead.email.trim().toLowerCase();
    // One cold email per address per day, from any mailbox. Not for replies: the person wrote to us and
    // an approved answer must not wait a day because the first contact went out earlier today.
    if (kind !== 'reply') {
      const dayStart = iso(now.setZone(SCHEDULE_ZONE).startOf('day'));
      const already = db
        .select({ id: sendLog.id })
        .from(sendLog)
        .where(and(sql`lower(${sendLog.recipient}) = ${to}`, gte(sendLog.sentAt, dayStart)))
        .limit(1)
        .all();
      if (already.length > 0) return defer(tomorrowWindowStart(now, windows), 'recipient-already-contacted-today');
    }

    // Content: approved draft for replies, rotated template otherwise.
    let subject: string;
    let text: string;
    let templateId: string | null = null;
    let inReplyTo: string | undefined;
    let references: string[] | undefined;
    if (kind === 'reply') {
      // The approval is bound to one version of the draft: re-read it now and send only that text.
      const queued = item.payload as unknown as ApprovedDraft;
      let draft: StoredDraft | null;
      try {
        draft = (await this.deps.drafts?.current?.(lead.issueKey)) ?? null;
      } catch (err) {
        return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), `jira-unreachable: ${message(err)}`);
      }
      if (!draft) return cancel('draft-changed: no draft');
      if (!draft.approved) return cancel('draft-changed: not approved');
      if (!queued.createdAt || draft.createdAt !== queued.createdAt) return cancel('draft-changed: newer version');
      if (draft.mailbox.toLowerCase() !== mb.settings.address.toLowerCase()) return cancel('draft-changed: other mailbox');
      subject = draft.subject;
      text = draft.body;
      inReplyTo = draft.inReplyTo;
      references = draft.references;
    } else if (cfg.preparationMode === 'jira') {
      try {
        ({ subject, text, inReplyTo, references } = await prepareJiraContent(client, cfg, lead, kindToTemplateKind[kind]!, mb.settings.displayName));
      } catch (err) {
        if (!(err instanceof JiraContentError)) return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), `jira-unreachable: ${message(err)}`);
        await this.flagForAttention(cfg, lead, now, err.message, result);
        return cancel(`jira-content-missing: ${err.message}`);
      }
    } else {
      const language = resolveLanguage(lead, cfg);
      if (!(await (this.deps.languageReady ?? (() => true))(cfg.spaceKey, language))) {
        return defer(tomorrowWindowStart(now, windows), 'language-not-ready');
      }
      let candidates: Template[];
      try {
        candidates = await this.deps.templates.list(cfg.spaceKey, language, kindToTemplateKind[kind]!);
      } catch (err) {
        return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), `jira-unreachable: ${message(err)}`);
      }
      // The email cannot be built: tried again tomorrow, and after a few days in a row the lead goes to a person.
      const contentDefer = async (reason: string): Promise<Outcome> => {
        if (this.countContentDeferral(lead.issueKey, reason, now) < CONTENT_DEFER_DAYS) {
          return defer(tomorrowWindowStart(now, windows), reason);
        }
        db.delete(deferStreaks).where(eq(deferStreaks.issueKey, lead.issueKey)).run();
        const note = `invio rimandato per ${CONTENT_DEFER_DAYS} giorni di fila (${reason}): controllare template, testo di disiscrizione e dati del lead`;
        await this.flagForAttention(cfg, lead, now, note, result);
        return cancel(`gave-up: ${reason}`);
      };
      const rendered = renderOutreachTemplate(db, cfg, lead, language, candidates, (this.deps.sender ?? defaultSender)(cfg, mb.settings));
      if ('error' in rendered) return contentDefer(rendered.error);
      const withFooter = await outreachFooter(cfg, language, rendered.text, () => this.deps.optOutLine?.(cfg.spaceKey, language) ?? Promise.resolve(null));
      if (!withFooter) return contentDefer('optout-missing');
      subject = rendered.subject;
      text = withFooter;
      templateId = rendered.templateId;
    }

    if ((kind === 'followup1' || kind === 'followup2') && cfg.preparationMode !== 'jira') {
      const root = lead.threadIds[0];
      const original = root && (await readActivity(client, lead.issueKey)).find((entry) => entry.messageId === root && isSentEmail(entry));
      if (!original || !/^<[^<>\s]+>$/.test(root!)) return cancel('thread-missing');
      subject = original.subject;
      inReplyTo = lead.threadIds.at(-1);
      references = lead.threadIds;
    }

    if (confirmation && renderPreview(cfg, mb.settings.displayName, lead.email, subject, text).confirmation !== confirmation) {
      return this.skip(result, item, 'preview-changed');
    }
    try {
      const latest = (await readSchedule(client, cfg.spaceKey)).get(lead.issueKey);
      if (latest?.suspended || stepControl(kind, latest)?.paused) return this.skip(result, item, 'send-paused');
      if (!confirmation && effectiveDue(item, latest) > iso(now)) return this.skip(result, item, 'rescheduled-in-jira');
    } catch {
      return defer(now.plus({ minutes: CLAIM_RETRY_MIN }), 'schedule-unavailable');
    }

    let raw: Buffer;
    let messageId: string;
    let password: string;
    const resolvedSignature = resolveSignature(cfg, mb.settings.displayName);
    const htmlSignature = resolvedSignature.html ? { text: resolvedSignature.text, html: resolvedSignature.html } : undefined;
    try {
      ({ raw, messageId } = await composeEmail({
        from: { address: mb.settings.address, name: mb.settings.displayName },
        to: lead.email.trim(),
        subject,
        text,
        style: cfg.emailStyle,
        ...(htmlSignature ? { signature: htmlSignature } : {}),
        ...(inReplyTo ? { inReplyTo } : {}),
        ...(references ? { references } : {}),
        unsubscribeSubject: UNSUBSCRIBE_SUBJECT,
      }));
      password = await mb.getPassword();
    } catch (err) {
      return defer(now.plus({ minutes: UNVERIFIED_RETRY_MIN }), `compose-failed: ${message(err)}`);
    }

    // Step 4a: the local claim. From here on every other send decision sees this send in send_log.
    const sentAt = iso(now);
    const logRow = db
      .insert(sendLog)
      .values({
        mailbox: mb.settings.address,
        spaceKey: cfg.spaceKey,
        issueKey: lead.issueKey,
        recipient: to,
        messageId,
        kind,
        templateId,
        subject,
        body: text,
        sentAt,
        result: 'claimed',
      })
      .returning({ id: sendLog.id })
      .get();
    return { item, cfg, mb, lead, kind, raw, messageId, password, subject, text, logRowId: logRow.id };
  }

  /** Steps 4b-8: the claim in Jira, SMTP and the bookkeeping. Runs outside the send lock. */
  private async deliver(claim: Claimed, now: DateTime, result: TickResult): Promise<Outcome> {
    const { db, client } = this.deps;
    const { item, cfg, mb, lead, kind, raw, messageId, password, subject, text } = claim;
    const logRow = { id: claim.logRowId };

    // Step 4b: nothing is sent unless "invio in corso" + the planned Message-ID are in Jira.
    try {
      await setLeadStatus(client, cfg, lead.issueKey, 'invio in corso', { threadIds: [...lead.threadIds, messageId] }, db);
    } catch (err) {
      db.delete(sendLog).where(eq(sendLog.id, logRow.id)).run();
      postponeItem(db, item.id, now.plus({ minutes: CLAIM_RETRY_MIN }));
      return this.skip(result, item, `claim-failed: ${message(err)}`);
    }
    setItemState(db, item.id, 'claimed');
    this.gaps.delete(mb.settings.address);

    // The lease may have moved to another PC while the claim was written: then this PC must not send.
    if (!(await this.leaseHeld(cfg.spaceKey, this.deps.clock?.() ?? now))) {
      db.delete(sendLog).where(eq(sendLog.id, logRow.id)).run();
      postponeItem(db, item.id, now.plus({ minutes: CLAIM_RETRY_MIN }));
      try {
        await setLeadStatus(client, cfg, lead.issueKey, lead.status, { threadIds: lead.threadIds }, db);
      } catch (err) {
        // The new holder finds the lead in "invio in corso" with no send and hands it to a person.
        result.warnings.push(`${lead.issueKey}: could not undo the claim after losing the lease: ${message(err)}`);
      }
      return this.skip(result, item, 'lease-lost');
    }

    // Step 5: SMTP. Any failure from here on leaves the lead for a person to check in Sent.
    try {
      await this.deps.smtp.send(mb.settings, password, raw, { from: mb.settings.address, to: lead.email.trim() });
    } catch (err) {
      const detail = smtpErrorText(err, password);
      db.update(sendLog).set({ result: 'failed' }).where(eq(sendLog.id, logRow.id)).run();
      setItemState(db, item.id, 'done');
      await this.flagForAttention(cfg, lead, now, `${NOT_CONFIRMED_NOTE} (errore SMTP: ${detail})`, result, messageId);
      this.skip(result, item, `smtp-failed: ${detail}`);
      return 'failed';
    }

    // The email is out. Record it locally first (cannot fail because of Jira), then do the rest
    // best-effort: none of these failures may cause a second send.
    const acceptedAt = this.deps.clock?.() ?? now;
    this.recordAcceptance(logRow.id, acceptedAt);
    db.delete(deferStreaks).where(eq(deferStreaks.issueKey, item.issueKey)).run();
    setItemState(db, item.id, 'done');
    result.sent.push({ spaceKey: cfg.spaceKey, issueKey: lead.issueKey, mailbox: mb.settings.address, kind, messageId });

    try {
      await mb.imap.appendToSent(raw); // step 6
    } catch (err) {
      result.warnings.push(`${lead.issueKey}: copy to Sent failed: ${message(err)}`);
    }
    try {
      await logActivity(client, lead.issueKey, { direction: 'out', at: iso(acceptedAt), subject, body: text, messageId }); // step 7
    } catch (err) {
      this.pendingActivity.set(messageId, { subject, text });
      result.warnings.push(`${lead.issueKey}: activity log failed: ${message(err)}`);
    }
    try {
      await applyNextState(client, db, cfg, lead.issueKey, kind, acceptedAt); // step 8
    } catch (err) {
      result.warnings.push(`${lead.issueKey}: status update failed, retried on the next tick: ${message(err)}`);
    }
    result.warnings.push(...await syncCommercial(client, db, cfg));
    if (kind === 'reply') {
      try {
        await this.deps.drafts?.markSent?.(item.payload as unknown as ApprovedDraft, messageId);
      } catch (err) {
        result.warnings.push(`${lead.issueKey}: clearing the sent draft failed: ${message(err)}`);
      }
    }
    return 'sent';
  }

  /** Counts a content deferral of the lead, once per calendar day; returns the days in a row so far. */
  private countContentDeferral(issueKey: string, reason: string, now: DateTime): number {
    const { db } = this.deps;
    const today = now.setZone(SCHEDULE_ZONE).toISODate()!;
    const row = db.select().from(deferStreaks).where(eq(deferStreaks.issueKey, issueKey)).get();
    if (row?.lastDay === today) return row.days;
    const days = (row?.days ?? 0) + 1;
    const next = { issueKey, reason, days, lastDay: today };
    db.insert(deferStreaks).values(next).onConflictDoUpdate({ target: deferStreaks.issueKey, set: next }).run();
    return days;
  }

  /** Puts the lead in `richiede attenzione` and leaves the reason as a Jira comment. Best effort. */
  private async flagForAttention(
    cfg: SpaceConfig,
    lead: Lead,
    now: DateTime,
    note: string,
    result: TickResult,
    messageId = 'n/a',
  ): Promise<void> {
    try {
      await setLeadStatus(this.deps.client, cfg, lead.issueKey, 'richiede attenzione', {}, this.deps.db);
      emitLeadTransition(this.deps.events, { spaceKey: cfg.spaceKey, issueKey: lead.issueKey, from: lead.status, to: 'richiede attenzione' });
    } catch (err) {
      result.warnings.push(`${lead.issueKey}: could not set "richiede attenzione": ${message(err)}`);
    }
    try {
      await logActivity(this.deps.client, lead.issueKey, {
        direction: 'out',
        at: iso(now),
        subject: note,
        body: note,
        messageId,
        note,
      });
    } catch (err) {
      result.warnings.push(`${lead.issueKey}: activity log failed: ${message(err)}`);
    }
  }
}

/**
 * At startup: leads left in `invio in corso` (the app died between the claim and the confirmation)
 * go to `richiede attenzione`, to be checked in the Sent folder. When the local send_log shows the claimed
 * message as `sent`, the lead is finalized instead. Returns the issue keys touched.
 */
export async function recoverClaims(
  client: JiraClient,
  cfg: SpaceConfig,
  db?: Db,
  now: DateTime = DateTime.utc(),
  events?: EventSink,
  /** A lead that could not be recovered; the others are still handled. Without it the failure is logged. */
  onLeadError: (issueKey: string, err: unknown) => void = (issueKey, err) =>
    console.warn(`${issueKey}: recovery of interrupted send failed: ${message(err)}`),
): Promise<string[]> {
  const map = cfg.fieldMap;
  const fieldNumber = /^customfield_(\d+)$/.exec(map.outreachStatus)?.[1];
  const jql =
    `project = "${cfg.spaceKey}"` + (fieldNumber ? ` AND cf[${fieldNumber}] = "invio in corso"` : '');
  const stuck: { key: string; lastMessageId: string }[] = [];
  for await (const issue of client.search(jql, [map.outreachStatus, map.threadIds])) {
    const raw = issue.fields[map.outreachStatus];
    const status = typeof raw === 'object' && raw !== null && 'value' in raw ? raw.value : raw;
    if (status !== 'invio in corso') continue;
    const threads = readThreadIds(issue.fields[map.threadIds]);
    stuck.push({ key: issue.key, lastMessageId: threads.map((t) => t.trim()).filter(Boolean).at(-1) ?? 'n/a' });
  }
  const touched: string[] = [];
  for (const { key, lastMessageId } of stuck) {
    try {
      // The email did leave (local send_log says so): finish the bookkeeping instead of flagging.
      const sent = db
        ? db.select().from(sendLog).where(and(eq(sendLog.messageId, lastMessageId), eq(sendLog.result, 'sent'))).get()
        : undefined;
      if (sent) {
        await finalizeSent(client, db!, cfg, sent);
        touched.push(key);
        continue;
      }
      await setLeadStatus(client, cfg, key, 'richiede attenzione', {}, db);
      emitLeadTransition(events, { spaceKey: cfg.spaceKey, issueKey: key, from: 'invio in corso', to: 'richiede attenzione' });
      touched.push(key);
      await logActivity(client, key, {
        direction: 'out',
        at: iso(now),
        subject: NOT_CONFIRMED_NOTE,
        body: NOT_CONFIRMED_NOTE,
        messageId: lastMessageId,
        note: NOT_CONFIRMED_NOTE,
      });
    } catch (err) {
      // The lead stays in "invio in corso" (never sent from there) and is tried again at the next activation.
      onLeadError(key, err);
    }
  }
  return touched;
}
