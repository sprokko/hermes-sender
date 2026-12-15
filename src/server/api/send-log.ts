import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { FastifyPluginAsync } from 'fastify';
import { z } from 'zod';
import { sendLog } from '../db/schema.js';
import { type ApiDeps } from './deps.js';
import { parse } from './errors.js';

const filters = z.object({
  q: z.string().trim().max(200).optional(),
  project: z.string().regex(/^[A-Z][A-Z0-9_]+$/).optional(),
  kind: z.enum(['first', 'followup1', 'followup2', 'reply', 'test']).optional(),
  result: z.enum(['sent', 'failed', 'claimed']).optional(),
  from: z.iso.datetime().optional(),
  until: z.iso.datetime().optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});
const PAGE_SIZE = 50;
const COLUMNS = ['Data e ora UTC', 'Progetto', 'Mittente', 'Destinatario', 'Tipo', 'Oggetto', 'Esito', 'Jira', 'Message-ID'];
const csvCell = (value: string) => {
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value;
  return `"${safe.replaceAll('"', '""')}"`;
};

export const sendLogRoutes = (deps: ApiDeps): FastifyPluginAsync => async (app) => {
  function read(query: unknown, forExport = false) {
    const filter = parse(filters, query);
    const where = and(
      filter.project ? eq(sendLog.spaceKey, filter.project) : undefined,
      filter.kind ? eq(sendLog.kind, filter.kind) : undefined,
      filter.result === 'sent' ? inArray(sendLog.result, ['sent', 'foreign']) : filter.result ? eq(sendLog.result, filter.result) : undefined,
      filter.from ? gte(sendLog.sentAt, filter.from) : undefined,
      filter.until ? lt(sendLog.sentAt, filter.until) : undefined,
      filter.q ? sql`instr(lower(${sendLog.subject} || ' ' || ${sendLog.recipient}), lower(${filter.q})) > 0
        OR instr(lower(${sendLog.mailbox} || ' ' || ${sendLog.recipient} || ' ' || ${sendLog.issueKey} || ' ' || ${sendLog.messageId}), lower(${filter.q})) > 0` : undefined,
    );
    const base = deps.settings.load().jira?.baseUrl.replace(/\/+$/, '');
    const queryRows = deps.db.select().from(sendLog).where(where).orderBy(desc(sendLog.sentAt), desc(sendLog.id));
    const rows = (forExport ? queryRows.all() : queryRows.limit(PAGE_SIZE + 1).offset((filter.page - 1) * PAGE_SIZE).all())
      .map((row) => ({
        ...row, result: row.result === 'foreign' ? 'sent' : row.result,
        jiraUrl: base ? `${base}/browse/${encodeURIComponent(row.issueKey)}` : null,
      }));
    return { next: !forExport && rows.length > PAGE_SIZE, rows: forExport ? rows : rows.slice(0, PAGE_SIZE) };
  }

  app.get('/send-log', async (req) => read(req.query));
  app.get('/send-log.csv', async (req, reply) => {
    const { rows } = read(req.query, true);
    const data = rows.map((r) => [r.sentAt, r.spaceKey, r.mailbox, r.recipient, r.kind, r.subject ?? '', r.result, r.jiraUrl ?? '', r.messageId]);
    return reply.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename="hermes-sender-invii.csv"')
      .send('\uFEFF' + [COLUMNS, ...data].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n');
  });
};
