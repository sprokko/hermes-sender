import { DateTime } from 'luxon';
import { spaceConfigSchema } from '../../shared/schemas.js';
import { logActivity } from '../jira/activity.js';
import { syncLeads } from '../jira/leads.js';
import { writeSpaceConfig } from '../jira/space-config.js';
import { LeaseManager } from '../scheduler/lease.js';
import { rebuildQueue, leadsFromCache } from '../scheduler/queue.js';
import type { MockWorld } from './seed.js';

/** Entirely fictitious SOICOM / Tommaso Prova fixture. No live project or address is accessed. */
export async function seed142({ jira, client, db, machine }: MockWorld) {
  jira.addProject('SOICOM', 'SOICOM · test simulati');
  const roles = ['email', 'firstName', 'lastName', 'company', 'outreachStatus', 'nextSendAt', 'threadIds', 'draftState', 'emailSubject', 'emailBody', 'followup1Body', 'followup2Body'] as const;
  const fieldMap = Object.fromEntries(roles.map((role, i) => [role, `customfield_${21000 + i}`]));
  for (const role of roles) jira.addField(fieldMap[role]!, `Test SOICOM · ${role}`, `com.atlassian.jira.plugin.system.customfieldtypes:${role.endsWith('Body') || role === 'threadIds' ? 'textarea' : role === 'outreachStatus' ? 'select' : role === 'nextSendAt' ? 'datetime' : 'textfield'}`);
  const statuses = await client.projectStatuses('SOICOM');
  const cfg = spaceConfigSchema.parse({
    spaceKey: 'SOICOM', company: 'Azienda di prova', mailbox: 'vendite@stilonit.example', defaultLanguage: 'es',
    preparationMode: 'jira', fieldMap, offer: 'Dimostrazione locale', signatureHtml: '<p><strong>Tommaso Prova</strong><br>Azienda di prova</p>',
    jiraContent: { subjectMode: 'field', optOutLine: 'Si no desea más mensajes, responda BAJA.' },
    limits: { followUpDays: [3, 7] },
    commercialWorkflow: { targets: { first: statuses[1]!.id, followup1: statuses[2]!.id, followup2: statuses[3]!.id }, automaticFromStatusIds: statuses.slice(0, 3).map((s) => s.id), protectedStatusIds: statuses.slice(4).map((s) => s.id) },
  });
  await writeSpaceConfig(client, 'SOICOM', cfg);
  const samples = [
    { name: 'Tommaso Prova', company: 'Primo contatto · da approvare', status: 'da contattare', commercial: 0 },
    { name: 'Lucia Esempio', company: 'Follow-up da recuperare', status: 'primo contatto inviato', commercial: 1, history: true },
    { name: 'Marco Demo', company: 'Forniture Demo', status: 'follow-up 1', commercial: 2, history: true, scheduled: true },
    { name: 'Anna Test', company: 'Casella non valida', status: 'rimbalzato', commercial: 1, note: 'Rimbalzo registrato nel test: 550 mailbox unavailable' },
    { name: 'Paolo Prova', company: 'Controllo invio SMTP', status: 'richiede attenzione', commercial: 0, note: 'Invio non confermato nel test: errore SMTP, controllare Inviati' },
    { name: 'Elena Demo', company: 'Risposta da leggere', status: 'in conversazione', commercial: 4, history: true, reply: true },
    { name: 'Gianni Esempio', company: 'Trattativa avviata', status: 'primo contatto inviato', commercial: 5, history: true },
    { name: 'Sara Demo', company: 'Disiscrizione registrata', status: 'disiscritto', commercial: 7 },
  ];
  for (const [index, sample] of samples.entries()) {
    const issue = jira.addIssue('SOICOM', sample.company, []);
    const root = `<original-soicom-${index}@example.test>`;
    issue.fields = {
      ...issue.fields, status: statuses[sample.commercial], [cfg.fieldMap.email]: `test-${index}@example.test`,
      [cfg.fieldMap.firstName!]: sample.name, [cfg.fieldMap.company!]: sample.company,
      [cfg.fieldMap.outreachStatus]: { value: sample.status }, [cfg.fieldMap.emailSubject!]: 'Una propuesta para su empresa',
      [cfg.fieldMap.emailBody!]: `Buenos días ${sample.name},\n\nMe gustaría presentarle nuestra propuesta. ¿Podemos enviarle más información?`,
      [cfg.fieldMap.followup1Body!]: `Buenos días ${sample.name},\n\nRetomo el mensaje anterior. ¿Le interesa recibir el catálogo?`,
      [cfg.fieldMap.followup2Body!]: 'Buenos días,\n\nLe dejo mi contacto por si desea retomar la propuesta.',
      ...(sample.history ? { [cfg.fieldMap.threadIds]: root } : {}),
      ...(sample.scheduled ? { [cfg.fieldMap.nextSendAt]: DateTime.now().plus({ days: 1 }).toUTC().toISO() } : {}),
    };
    if (sample.history) await logActivity(client, issue.key, { direction: 'out', at: DateTime.now().minus({ days: 6 }).toUTC().toISO()!, subject: 'Propuesta original', body: 'Texto original importado en Jira.', messageId: root });
    if (sample.reply) await logActivity(client, issue.key, { direction: 'in', at: new Date().toISOString(), subject: 'Re: Propuesta original', body: 'Gracias, envíeme más detalles.', messageId: `<reply-${index}@example.test>` });
    if (sample.note) await logActivity(client, issue.key, { direction: 'out', at: new Date().toISOString(), subject: 'Evento di prova', body: sample.note, note: sample.note, messageId: 'n/a' });
  }
  await syncLeads(client, cfg, db);
  rebuildQueue(db, leadsFromCache(db, 'SOICOM'), DateTime.now());
  await new LeaseManager(client, 'SOICOM', machine, { sleep: async () => undefined }).tryAcquire();
}
