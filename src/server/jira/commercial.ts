import { and, eq } from 'drizzle-orm';
import type { SpaceConfig, TemplateKind } from '../../shared/schemas.js';
import type { Db } from '../db/index.js';
import { commercialSync, leadsCache } from '../db/schema.js';
import { withKeyedLock } from '../util/keyed-mutex.js';
import type { JiraClient } from './client.js';

const ADVANCED = new Set(['caliente', 'en negociacion', 'ganado', 'perdido']);
const normalize = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

/** A retry only reads Jira and applies a currently available transition; SMTP is never involved. */
export async function syncCommercial(client: JiraClient, db: Db, cfg: SpaceConfig): Promise<string[]> {
  const warnings: string[] = [];
  const tasks = db.select().from(commercialSync).where(and(eq(commercialSync.spaceKey, cfg.spaceKey), eq(commercialSync.state, 'pending'))).orderBy(commercialSync.at).all();
  for (const task of tasks) await withKeyedLock(`lead:${task.issueKey}`, async () => {
    try {
      const workflow = cfg.commercialWorkflow;
      const kind = task.kind as TemplateKind;
      const target = workflow?.targets[kind];
      if (!workflow || !target) throw new Error('Mappatura commerciale non configurata');
      const issue = await client.getIssue(task.issueKey, ['status']);
      const current = issue.fields.status as { id?: string; name?: string } | undefined;
      if (!current?.id || !current.name) throw new Error('Stato commerciale Jira non disponibile');
      const sequence = [workflow.targets.first, workflow.targets.followup1, workflow.targets.followup2];
      const progressed = sequence.indexOf(current.id) > sequence.indexOf(target);
      if (current.id !== target && !progressed && !ADVANCED.has(normalize(current.name)) &&
          !workflow.protectedStatusIds.includes(current.id) && workflow.automaticFromStatusIds.includes(current.id)) {
        const transitions = await client.availableTransitions(task.issueKey);
        const transition = transitions.find((t) => t.to?.id === target);
        if (!transition) throw new Error('Transizione commerciale non disponibile da questo stato');
        const fresh = await client.getIssue(task.issueKey, ['status']);
        if ((fresh.fields.status as { id?: string } | undefined)?.id !== current.id) throw new Error('Stato commerciale modificato durante la sincronizzazione');
        await client.transitionIssue(task.issueKey, transition.id);
        const confirmed = await client.getIssue(task.issueKey, ['status']);
        const actual = confirmed.fields.status as { id?: string; name?: string } | undefined;
        if (actual?.id !== target) throw new Error('Transizione Jira non confermata');
        db.update(leadsCache).set({ commercialStatus: { id: actual.id, name: actual.name ?? target } }).where(eq(leadsCache.issueKey, task.issueKey)).run();
      }
      db.update(commercialSync).set({ state: 'done', error: null }).where(eq(commercialSync.messageId, task.messageId)).run();
    } catch {
      const error = 'Sincronizzazione commerciale Jira in attesa: verificare connessione, mappatura e transizioni. L’email non verrà reinviata.';
      db.update(commercialSync).set({ error }).where(eq(commercialSync.messageId, task.messageId)).run();
      warnings.push(`${task.issueKey}: ${error}`);
    }
  });
  return warnings;
}
