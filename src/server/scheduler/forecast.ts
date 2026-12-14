import { gte } from 'drizzle-orm';
import { DateTime } from 'luxon';
import type { SpaceConfig } from '../../shared/schemas.js';
import type { MailboxLocal } from '../config/local-settings.js';
import type { Db } from '../db/index.js';
import { sendLog } from '../db/schema.js';
import { nextWindowStart, SCHEDULE_ZONE } from './calendar.js';
import type { ScheduleControls } from './controls.js';
import { dailyAllowance, ionosHourlyCap } from './limits.js';
import { effectiveDue, orderItems, stepControl, type QueueRow } from './queue.js';

export const FORECAST_DAYS = 14;

export function forecast(
  db: Db, cfg: SpaceConfig, now: DateTime, items: QueueRow[], controls: ScheduleControls,
  mailboxes: MailboxLocal[], recipientOf: (row: QueueRow) => string | null, blocked: (address: string) => boolean,
  neighbors: { cfg: SpaceConfig; controls: ScheduleControls }[] = [],
) {
  const planned = new Map<number, { position: number; scheduledAt: string }>();
  const days = new Map<string, number>();
  if (cfg.paused || cfg.mailboxPaused) return { planned, days };
  const time = now.setZone(SCHEDULE_ZONE);
  const end = time.startOf('day').plus({ days: FORECAST_DAYS });
  const start = time.startOf('day');
  const history: { mailbox: string; recipient: string; at: DateTime }[] = db.select().from(sendLog).where(gte(sendLog.sentAt, start.minus({ hours: 1 }).toUTC().toISO()!)).all().map((row) => ({
    mailbox: row.mailbox.toLowerCase(), recipient: row.recipient.toLowerCase(),
    at: DateTime.fromISO(row.sentAt).setZone(SCHEDULE_ZONE),
  }));
  const addresses = new Map(mailboxes.map((m) => [m.address.toLowerCase(), m]));
  const historyByMailbox = new Map<string, DateTime[]>();
  const dayCounts = new Map<string, number>();
  for (const record of history) {
    const list = historyByMailbox.get(record.mailbox) ?? [];
    list.push(record.at);
    historyByMailbox.set(record.mailbox, list);
    const key = `${record.mailbox}/${record.at.toISODate()}`;
    dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
  }
  for (const list of historyByMailbox.values()) list.sort((a, b) => a.toMillis() - b.toMillis());
  const spaces = new Map([{ cfg, controls }, ...neighbors].map((space) => [space.cfg.spaceKey, space]));
  const pending = [...spaces.keys()].sort().flatMap((key) => {
    const space = spaces.get(key)!;
    if (space.cfg.paused || space.cfg.mailboxPaused) return [];
    return orderItems(items.filter((row) => {
      if (row.spaceKey !== key || row.state !== 'pending' || row.kind === 'close') return false;
      const control = space.controls.get(row.issueKey);
      return !control?.suspended && !stepControl(row.kind, control)?.paused;
    }), space.controls);
  });
  const mailboxOf = (row: QueueRow) => ((row.payload?.mailbox as string | undefined) ?? spaces.get(row.spaceKey)!.cfg.mailbox).toLowerCase();
  const eligibleAt = new Map(pending.map((row) => [row.id, DateTime.fromISO(effectiveDue(row, spaces.get(row.spaceKey)!.controls.get(row.issueKey))).setZone(SCHEDULE_ZONE)]));
  const recipients = new Set(history.filter((r) => r.at >= start).map((r) => `${r.at.toISODate()}/${r.recipient}`));
  const available = pending.filter((row) => addresses.has(mailboxOf(row)) && !blocked(mailboxOf(row)));
  let cursor: DateTime = time;
  while (available.length && cursor < end) {
    let candidate: QueueRow | undefined;
    let next: DateTime | undefined;
    for (const row of available) {
      const { limits } = spaces.get(row.spaceKey)!.cfg;
      const windows = limits.windows;
      const address = mailboxOf(row);
      const mailbox = addresses.get(address)!;
      const to = recipientOf(row)?.toLowerCase();
      let slot = nextWindowStart(DateTime.max(cursor, eligibleAt.get(row.id)!), windows);
      while (slot < end) {
        const date = slot.toISODate()!;
        const hourly = historyByMailbox.get(address)?.filter((at) => at >= slot.minus({ hours: 1 }) && at <= slot) ?? [];
        if ((dayCounts.get(`${address}/${date}`) ?? 0) >= dailyAllowance(mailbox.firstUseDate, slot, limits) || (row.kind !== 'reply' && to && recipients.has(`${date}/${to}`))) {
          slot = nextWindowStart(slot.plus({ days: 1 }).startOf('day'), windows);
          continue;
        }
        const oldest = hourly[hourly.length - ionosHourlyCap(mailbox.firstUseDate, slot)];
        const latest = hourly.at(-1);
        const gap = Math.max(30, limits.delaySec[1]);
        const allowed = DateTime.max(slot, oldest?.plus({ hours: 1, seconds: 1 }) ?? slot, latest?.plus({ seconds: gap }) ?? slot);
        if (allowed <= slot) break;
        slot = nextWindowStart(allowed, windows);
      }
      if (!next || slot < next) {
        candidate = row;
        next = slot;
      }
    }
    if (!candidate || !next || next >= end) break;
    cursor = next;
    available.splice(available.indexOf(candidate), 1);
    const date = cursor.toISODate()!;
    const to = recipientOf(candidate)?.toLowerCase() ?? '';
    if (candidate.spaceKey === cfg.spaceKey) {
      planned.set(candidate.id, { position: planned.size + 1, scheduledAt: cursor.toUTC().toISO()! });
      days.set(date, (days.get(date) ?? 0) + 1);
    }
    const address = mailboxOf(candidate);
    const list = historyByMailbox.get(address) ?? [];
    list.push(cursor);
    historyByMailbox.set(address, list);
    const key = `${address}/${date}`;
    dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
    recipients.add(`${date}/${to}`);
  }
  return { planned, days };
}
