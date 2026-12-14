import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { TEMPLATE_KINDS } from '../../shared/schemas.js';
import type { JiraClient } from '../jira/client.js';
import { findConfigIssue } from '../jira/space-config.js';
import { readChunked, writeChunked } from '../jira/chunked-property.js';
import { withKeyedLock } from '../util/keyed-mutex.js';

const PROPERTY = 'lead-outreach.schedule';
const ACTIVE = `${PROPERTY}.active`;
type Revision = { generation: string; count: number };
const stepSchema = z.object({ paused: z.boolean().optional(), dueAt: z.iso.datetime().optional(), basisAt: z.string().nullable().optional() });
const controlSchema = z.object({
  issueKey: z.string(),
  ranked: z.boolean().optional(),
  suspended: z.boolean().optional(),
  steps: z.partialRecord(z.enum(TEMPLATE_KINDS), stepSchema).optional(),
});

export type ScheduleControl = z.infer<typeof controlSchema>;
export type ScheduleControls = Map<string, ScheduleControl>;

export async function readSchedule(client: JiraClient, spaceKey: string): Promise<ScheduleControls> {
  const key = await findConfigIssue(client, spaceKey);
  return key ? readControls(client, key) : new Map();
}

async function readRevision(client: JiraClient, key: string, revision: Revision | null): Promise<ScheduleControls> {
  if (!revision) return new Map();
  const rows = z.array(controlSchema).parse(await readChunked(client, key, revision.generation));
  if (rows.length !== revision.count) throw new Error('Programmazione Jira incompleta');
  return new Map(rows.map((row) => [row.issueKey, row]));
}

async function readControls(client: JiraClient, key: string): Promise<ScheduleControls> {
  const revision = await client.getProperty<Revision>(key, ACTIVE);
  try {
    return await readRevision(client, key, revision);
  } catch (error) {
    // A reader of an old manifest can overlap deletion of that generation.
    const latest = await client.getProperty<Revision>(key, ACTIVE);
    if (latest?.generation === revision?.generation) throw error;
    return readRevision(client, key, latest);
  }
}

async function removeRevision(client: JiraClient, key: string, generation: string): Promise<void> {
  await writeChunked(client, key, generation, []);
  await client.deleteProperty(key, `${generation}.meta`);
}

export async function updateSchedule(client: JiraClient, spaceKey: string, change: (rows: ScheduleControls) => ScheduleControls): Promise<void> {
  const key = await findConfigIssue(client, spaceKey);
  if (!key) throw new Error('Progetto non configurato');
  await withKeyedLock(`schedule:${key}`, async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const current = await client.getProperty<Revision>(key, ACTIVE);
      const next = [...change(await readRevision(client, key, current)).values()];
      const generation = `${PROPERTY}.${randomUUID()}`;
      await writeChunked(client, key, generation, next, 50);
      const active = await client.getProperty<Revision>(key, ACTIVE);
      if (active?.generation !== current?.generation) {
        await removeRevision(client, key, generation).catch(() => undefined);
        continue;
      }
      // Publish only after every chunk is complete.
      await client.setProperty(key, ACTIVE, { generation, count: next.length });
      const confirmed = await client.getProperty<Revision>(key, ACTIVE);
      if (confirmed?.generation !== generation) {
        await removeRevision(client, key, generation).catch(() => undefined);
        continue;
      }
      if (current) await removeRevision(client, key, current.generation).catch(() => undefined);
      return;
    }
    throw new Error('Programmazione modificata da un altro PC. Riprova.');
  });
}
