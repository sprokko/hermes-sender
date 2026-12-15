import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import dns from 'node:dns/promises';
import fastifyStatic from '@fastify/static';
// A separate entrypoint: production Runtime, the updater and the keyring are never instantiated.
const root = dirname(fileURLToPath(import.meta.url));
const require = createRequire(join(root, 'package.json'));
const { DateTime } = require('luxon');
process.env.MOCK = '1';
process.env.NODE_ENV = 'test';
delete process.env.HERMES_SENDER_DEV;
delete process.env.HERMES_SENDER_DATA_DIR;
process.env.HERMES_SENDER_MIGRATIONS_DIR = join(root, 'drizzle');
const denied = () => { throw new Error('Pacchetto di prova: connessioni in uscita disabilitate'); };
// Even accidentally introduced SMTP/HTTP clients cannot connect to another process or host.
net.Socket.prototype.connect = denied;
globalThis.fetch = async () => denied();
for (const name of ['resolve', 'resolve4', 'resolve6', 'resolveMx', 'resolveTxt', 'lookup']) dns[name] = async () => denied();
const fromApp = (relative) => import(pathToFileURL(join(root, relative)).href);
const proof = JSON.parse(readFileSync(join(root, 'build-info.json'), 'utf8'));
if (! /^[a-f0-9]{40}$/.test(proof.sourceCommit) || proof.mode !== 'isolated-windows-review') throw new Error('Build di prova non valida');
const commit = proof.sourceCommit;
const sessionId = process.env.HERMES_REVIEW_SESSION_ID ?? 'manual-review';
const port = 4782;
const { createMockApp } = await fromApp('dist/server/mock/index.js');
const { buildApp } = await fromApp('dist/server/app.js');
const { SendLoop } = await fromApp('dist/server/scheduler/sender.js');
const { LeaseManager } = await fromApp('dist/server/scheduler/lease.js');
const { readSpaceConfig, writeSpaceConfig } = await fromApp('dist/server/jira/space-config.js');
const { syncLeads } = await fromApp('dist/server/jira/leads.js');
const { syncCommercial } = await fromApp('dist/server/jira/commercial.js');
const { TemplateStore } = await fromApp('dist/server/templates/store.js');
const { readActivityWithText } = await fromApp('dist/server/jira/activity.js');
const { HttpError } = await fromApp('dist/server/api/deps.js');
const mock = await createMockApp();
const deps = mock.deps;
const client = deps.jira();
let clock = DateTime.now().setZone('Europe/Rome').startOf('week').plus({ weeks: 1, hours: 10 });
let transitionFailure = false;
let imapFailure = false;
let smtpCalls = 0;
let imapChecks = 0;
const sender = 'tommaso.prova@demo.example';
const sampleBox = { ...deps.settings.load().mailboxes[0], address: sender, displayName: 'Tommaso Prova', smtpHost: 'smtp.mock.invalid', imapHost: 'imap.mock.invalid', firstUseDate: '2026-01-01' };
deps.settings.save({ ...deps.settings.load(), mailboxes: [...deps.settings.load().mailboxes, sampleBox] });
await deps.secrets.set(`mailbox:${sender}`, 'mock-password');
const originalFirst = await client.getIssue('SOICOM-2', []);
let cfg = await readSpaceConfig(client, 'SOICOM');
await writeSpaceConfig(client, 'SOICOM', { ...cfg, mailbox: sender });
for (const check of ['mx', 'spf', 'dkim', 'smtp', 'dmarc']) deps.db.$client.prepare('INSERT INTO health_checks (mailbox, domain, "check", status, detail, checked_at) VALUES (?, ?, ?, ?, ?, ?)').run(sender, 'demo.example', check, 'ok', 'Controllo simulato: nessuna connessione esterna', new Date().toISOString());
const transition = client.transitionIssue.bind(client);
client.transitionIssue = async (...args) => { if (transitionFailure) throw new Error('Errore transizione simulato'); return transition(...args); };
client.issueUrl = (key) => `/__preview/jira/${encodeURIComponent(key)}`;
deps.now = () => clock.toJSDate();
const oldSync = deps.runtime.synchronize.bind(deps.runtime);
deps.runtime.synchronize = async (key) => {
  await oldSync(key);
  const cfg = await readSpaceConfig(client, key);
  const warnings = await syncCommercial(client, deps.db, cfg);
  if (warnings.length) throw new HttpError(409, 'commercial-sync-pending', warnings.join(' '));
};
let sending = false;
deps.runtime.sendNow = async (key, issueKey, kind, confirmation, test) => {
  if (sending) throw new HttpError(409, 'busy', 'Invio simulato già in corso');
  sending = true;
  try {
    const cfg = await readSpaceConfig(client, key);
    if (cfg.mailbox !== sender) throw new HttpError(409, 'review-project', 'Per provare gli invii usa SOICOM e la casella Tommaso Prova');
    const lease = new LeaseManager(client, key, deps.machine, { sleep: async () => {} });
    if (!(await lease.renew(clock))) throw new HttpError(409, 'lease-required', 'Riprendi l’incarico sul PC simulato');
    const loop = new SendLoop({
      db: deps.db, client, machineId: deps.machine.id,
      spaces: [{ cfg, lease }],
      mailbox: () => ({ settings: sampleBox, getPassword: async () => 'mock-password', imap: { appendToSent: async () => {} } }),
      smtp: { send: async () => { smtpCalls++; } },
      health: { mailboxBlocked: (address) => deps.health.status(address).blocked },
      resolver: { resolveMx: async () => [{ exchange: 'mx.mock.invalid', priority: 10 }], resolveTxt: async () => [], resolve4: async () => ['192.0.2.10'] },
      templates: new TemplateStore(client),
      checkInbox: async () => { imapChecks++; return !imapFailure; },
      events: deps.events, clock: () => clock, rng: () => 0,
    });
    await loop.rebuild(clock);
    const result = await loop.sendNow(key, issueKey, kind, confirmation, clock, test);
    if (result.sent.length) clock = clock.plus({ minutes: 8 });
    await syncLeads(client, cfg, deps.db);
    await deps.runtime.requeue(key);
    return result;
  } finally { sending = false; }
};
const app = await buildApp(deps, { port, dev: false });
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
app.get('/__preview/build', async () => ({ ...proof, sessionId, temporaryData: mock.dir, clock: clock.toISO(), smtpCalls, imapChecks, transitionFailure, imapFailure }));
app.post('/__preview/faults', async (req) => {
  if (typeof req.body?.transitionFailure === 'boolean') transitionFailure = req.body.transitionFailure;
  if (typeof req.body?.imapFailure === 'boolean') imapFailure = req.body.imapFailure;
  return { transitionFailure, imapFailure };
});
app.get('/__preview/jira/:issueKey', async (req, reply) => {
  const key = req.params.issueKey;
  if (!/^SOICOM-(?:[2-9]|[1-9]\d+)$/.test(key)) return reply.code(400).send({ message: 'Usa uno dei lead SOICOM di prova' });
  const cfg = await readSpaceConfig(client, 'SOICOM');
  const issue = await client.getIssue(key, Object.values(cfg.fieldMap));
  const { jiraContentText } = await fromApp('dist/server/jira/content.js');
  const history = await readActivityWithText(client, key);
  return reply.type('text/html').send(`<!doctype html><html lang="it"><meta charset="utf-8"><title>Jira simulato ${esc(key)}</title><style>body{font:16px system-ui;max-width:900px;margin:2rem auto;padding:1rem;background:#f4f6f9;color:#15283a}label{display:block;margin:1rem 0}textarea,input{box-sizing:border-box;width:100%;padding:.7rem;font:inherit}button{padding:.7rem}pre{white-space:pre-wrap}aside{padding:1rem;background:#fff0c8}</style><aside>Jira simulato · commit 8507c0a · nessuna modifica a Jira reale</aside><h1>${esc(key)} · ${esc(issue.fields[cfg.fieldMap.firstName])}</h1><p>Stato commerciale: <strong>${esc(issue.fields.status?.name)}</strong> · Stato Outreach: ${esc(issue.fields[cfg.fieldMap.outreachStatus]?.value)}</p><form id="edit">${['emailSubject','emailBody','followup1Body','followup2Body'].map((role) => `<label>${esc(({emailSubject:'Oggetto email',emailBody:'Prima email',followup1Body:'Follow-up 1',followup2Body:'Follow-up 2'})[role])}<textarea name="${role}" rows="${role === 'emailSubject' ? 1 : 4}">${esc(jiraContentText(issue.fields[cfg.fieldMap[role]]) ?? '')}</textarea></label>`).join('')}<button>Salva come modifica esterna Jira</button></form><p id="result" role="status"></p><h2>Storico originale e Message-ID</h2>${history.map((h) => `<p><strong>${esc(h.at)} · ${esc(h.subject)} · ${esc(h.messageId)}</strong></p><pre>${esc(h.note ?? h.text)}</pre>`).join('')}<script>document.getElementById('edit').onsubmit=async e=>{e.preventDefault();const response=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(e.target)))});document.getElementById('result').textContent=response.ok?'Modifica salvata nel Jira simulato. Torna all’app e sincronizza.':'Modifica non riuscita';};</script></html>`);
});
app.post('/__preview/jira/:issueKey', async (req, reply) => {
  const key = req.params.issueKey;
  if (!/^SOICOM-(?:[2-9]|[1-9]\d+)$/.test(key)) return reply.code(400).send({ message: 'Lead di prova non valido' });
  const cfg = await readSpaceConfig(client, 'SOICOM');
  const { literalTextToAdf } = await fromApp('dist/server/jira/content.js');
  const fields = {};
  for (const role of ['emailSubject','emailBody','followup1Body','followup2Body']) if (typeof req.body?.[role] === 'string') fields[cfg.fieldMap[role]] = role === 'emailSubject' ? req.body[role] : literalTextToAdf(req.body[role]);
  await client.updateFields(key, fields);
  return { ok: true };
});
app.post('/__preview/new-lead', async () => {
  const cfg = await readSpaceConfig(client, 'SOICOM');
  const created = await client.createIssue('SOICOM', 'Task', 'Nuovo contatto di prova', []);
  const fields = {};
  for (const role of ['emailSubject','emailBody','followup1Body','followup2Body']) fields[cfg.fieldMap[role]] = originalFirst.fields[cfg.fieldMap[role]];
  fields[cfg.fieldMap.email] = `prova-${created.key.toLowerCase()}@example.test`;
  fields[cfg.fieldMap.firstName] = `Tommaso Prova ${created.key}`;
  fields[cfg.fieldMap.company] = `Prova interattiva ${created.key}`;
  fields[cfg.fieldMap.outreachStatus] = { value: 'da contattare' };
  await client.updateFields(created.key, fields);
  await syncLeads(client, cfg, deps.db);
  await deps.runtime.requeue('SOICOM');
  return { issueKey: created.key };
});
app.get('/__preview/lab', async (req, reply) => reply.type('text/html').send(`<!doctype html><html lang="it"><meta charset="utf-8"><title>Scenari di verifica 8507c0a</title><style>body{font:16px system-ui;max-width:850px;margin:2rem auto;padding:1rem}button{padding:.7rem;margin:.4rem}pre{white-space:pre-wrap}</style><h1>Scenari di prova · ${commit.slice(0,7)}</h1><p>Tutti i dati sono simulati. Il motore di invio è quello compilato dal commit ${commit.slice(0,7)}, con SMTP/IMAP e Jira finti. Non vengono usati credenziali o database reali.</p><p>Dopo ogni invio accettato l’orologio di prova avanza di 8 minuti: fasce, limiti, esclusioni e controlli originali restano nel motore.</p><p><a href="/#/spazi/SOICOM/lead">Apri tabella Lead</a> · <a href="/__preview/build" target="_blank">Verifica commit e hash degli asset</a> · <a href="/__preview/jira/SOICOM-2" target="_blank">Modifica Tommaso sul Jira simulato</a></p><button onclick="newLead()">Crea un nuovo contatto di prova</button><button onclick="fault(true)">Simula errore transizione Jira</button><button onclick="fault(false)">Ripristina transizioni Jira</button><p>Per provare il recupero: attiva l’errore, invia Tommaso dalla tabella, poi ripristina le transizioni e premi Aggiorna / Sincronizza Jira. Il contatore SMTP deve restare invariato durante il recupero.</p><pre id="status"></pre><script>async function newLead(){await fetch('/__preview/new-lead',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});location.href='/#/spazi/SOICOM/lead'}async function refresh(){document.getElementById('status').textContent=JSON.stringify(await (await fetch('/__preview/build')).json(),null,2)}async function fault(value){await fetch('/__preview/faults',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({transitionFailure:value})});await refresh()}refresh();setInterval(refresh,5000);</script></html>`));
await app.register(fastifyStatic, { root: join(root, 'dist/web'), index: false });
app.get('/', async (_req, reply) => {
  const html = readFileSync(join(root, 'dist/web/index.html'), 'utf8');
  const banner = `<aside style="background:#16394e;color:white;padding:10px;font:14px system-ui">PROVA ISOLATA 1.4.2 · COMMIT ${commit.slice(0,7)} · SMTP/IMAP/Jira simulati · <a style="color:white" href="/__preview/lab">Scenari di prova</a> · <a style="color:white" href="/__preview/build">Verifica build</a></aside><script>if(!location.hash)location.hash='/spazi/SOICOM/lead';document.title='hermes sender 1.4.2 — PROVA ISOLATA';</script>`;
  return reply.header('Cache-Control', 'no-store').type('text/html').send(html.replace(/<body([^>]*)>/i, `<body$1>${banner}`));
});
await app.listen({ host: '127.0.0.1', port });
for (let i=0;i<2;i++) await app.inject({ method:'POST',url:'/__preview/new-lead',headers:{host:`127.0.0.1:${port}`},payload:{} });
console.log(JSON.stringify({ reviewReady: true, commit, version: '1.4.2', mockDir: mock.dir, port, sessionId }));
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  await app.close();
  // Retain every temporary SQLite file. Only the fake in-memory Jira is recreated next launch.
  deps.webhooks?.stop();
  await deps.jobs?.stop();
  deps.db.$client.close();
  process.exit(0);
}
process.stdin.setEncoding('utf8');
process.stdin.on('data', data => { if (data.includes('shutdown')) void stop(); });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop());
