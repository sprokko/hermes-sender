// CI-only: original stable 1.4.1 package/updater (and 1.4.0 compatibility), synthetic data only.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createReadStream, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { createLauncher } from '../launcher/launcher.mjs';
import { openDb } from '../dist/server/db/index.js';
import { saveSettings } from '../dist/server/config/local-settings.js';
import { getMachine } from '../dist/server/config/machine.js';
import { KeyringSecretStore } from '../dist/server/config/secrets.js';
import { leadsCache, sendLog, inboundLog, mailboxState, jobs, queue } from '../dist/server/db/schema.js';

assert.equal(process.platform, 'win32', 'Run on the Windows validation runner');
assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Never run against a personal installation');
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const previousVersion = process.env.HERMES_TEST_PREVIOUS ?? '1.4.1';
assert.ok(['1.4.0', '1.4.1'].includes(previousVersion));
const migration = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')).entries.at(-1);
assert.equal(migration.tag, '0009_tranquil_smiling_tiger', 'Reassess the stable SQLite fixture for newer migrations');
const originalHash = '91bab48def3f18815b38ef833260ee5756c76a4407185a6ce76ca2fb164a3b11';
const canonicalLauncher = readFileSync('launcher/launcher.mjs', 'utf8').replace(/\r\n/g, '\n');
assert.equal(createHash('sha256').update(canonicalLauncher).digest('hex'), originalHash, 'Installed 1.4.0 updater source changed: reassess compatibility');
const zipName = `hermes-sender-v${version}-win-x64.zip`;
const zipFile = resolve('release', zipName);
const checksum = readFileSync(`${zipFile}.sha256`, 'utf8');
assert.equal(createHash('sha256').update(readFileSync(zipFile)).digest('hex'), checksum.trim().split(/\s+/)[0]);
const sandbox = mkdtempSync(join(process.env.RUNNER_TEMP, 'hermes-package-update-'));
const rootDir = join(sandbox, 'application');
const dataDir = join(sandbox, 'data');
const oldDir = join(rootDir, 'versions', previousVersion);
mkdirSync(join(oldDir, 'dist', 'server'), { recursive: true });
mkdirSync(dataDir, { recursive: true });
const cfg = { spaceKey: 'XX', company: 'Synthetic company', mailbox: 'sender@example.test', defaultLanguage: 'it', autoMode: false, paused: true, mailboxPaused: true,
  fieldMap: { email: 'customfield_1', firstName: 'customfield_2', outreachStatus: 'customfield_8', nextSendAt: 'customfield_9', threadIds: 'customfield_10', draftState: 'customfield_8' },
  offer: 'Synthetic commercial configuration', signatureHtml: '<b>Synthetic signature</b>', skipRoleAddresses: true };
const template = { id: 't_aaaaaaaaaa', spaceKey: 'XX', language: 'it', kind: 'first', subject: 'Saved subject', body: 'Saved template {nome}', createdAt: new Date().toISOString() };
const lease = { machineId: 'other-synthetic-machine', machineName: 'Existing sender PC',
  acquiredAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 15 * 60_000).toISOString() };
const properties = new Map([
  ['lead-outreach.lease', lease],
  ['lead-outreach.config', cfg],
  ['lead-outreach.templates.it.first.meta', { chunks: 1 }],
  ['lead-outreach.templates.it.first.0', [template]],
]);
const beforeProperties = JSON.stringify([...properties]);
let projectsVisible = false;
let initialProjectReads = 0;
const mutations = [];
const jira = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const json = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (url.pathname === '/rest/api/3/project/search') {
    if (!projectsVisible) initialProjectReads++;
    return json({ values: projectsVisible ? [{ id: '1', key: 'XX', name: 'Synthetic project' }] : [], isLast: true });
  }
  if (req.method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { jql } = JSON.parse(body);
    return json({ issues: /AND labels = lead-outreach-config/.test(jql) ? [{ key: 'XX-99', id: '99', fields: { summary: 'Synthetic config' } }] : [], isLast: true });
  }
  const property = /^\/rest\/api\/3\/issue\/XX-99\/properties\/(.+)$/.exec(url.pathname);
  if (property && req.method === 'GET') {
    const value = properties.get(decodeURIComponent(property[1]));
    return json({ value }, value === undefined ? 404 : 200);
  }
  if (url.pathname === '/rest/api/3/issue/XX-99/properties' && req.method === 'GET') return json({ keys: [...properties.keys()].map((key) => ({ key })) });
  if (req.method !== 'GET') mutations.push(`${req.method} ${url.pathname}`);
  json({ error: 'Unexpected synthetic Jira request' }, 404);
});
const releases = createServer((req, res) => {
  if (req.url === `/assets/${zipName}`) return createReadStream(zipFile).pipe(res);
  if (req.url === `/assets/${zipName}.sha256`) return res.end(checksum);
  if (req.url === '/releases/latest') {
    const base = `http://127.0.0.1:${releases.address().port}/assets/`;
    res.setHeader('Content-Type', 'application/json');
    return res.end(JSON.stringify({ tag_name: `v${version}`, draft: false, prerelease: false, assets: [zipName, `${zipName}.sha256`].map((name) => ({ name, browser_download_url: base + name })) }));
  }
  res.writeHead(404); res.end();
});
const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', done));
const close = (server) => new Promise((done) => server.close(done));
const credentials = new KeyringSecretStore();
const credentialKeys = ['jira-token', 'mailbox:sender@example.test'];
const createdKeys = [];
let launcher;
try {
  await listen(jira);
  await listen(releases);
  const jiraUrl = `http://127.0.0.1:${jira.address().port}`;
  const settings = saveSettings({ jira: { baseUrl: jiraUrl, email: 'operator@example.test' }, ai: { provider: 'codex' }, autoUpdate: true, handedOverSpaces: ['XX'],
    mailboxes: [{ address: cfg.mailbox, displayName: 'Synthetic sender', smtpHost: '127.0.0.1', smtpPort: 3025, imapHost: '127.0.0.1', imapPort: 3143, firstUseDate: '2026-01-01' }] }, dataDir);
  const machine = getMachine(dataDir);
  const settingsBytes = readFileSync(join(dataDir, 'settings.json'));
  const machineBytes = readFileSync(join(dataDir, 'machine.json'));
  const values = credentialKeys.map(() => `synthetic-${randomUUID()}`);
  for (const [i, key] of credentialKeys.entries()) {
    assert.equal(await credentials.get(key), null, 'Refusing to overwrite an existing credential');
    await credentials.set(key, values[i]); createdKeys.push(key);
  }
  const at = new Date().toISOString();
  const db = openDb(join(dataDir, 'hermes-sender.sqlite'));
  db.insert(leadsCache).values({ issueKey: 'XX-1', spaceKey: 'XX', email: 'lead@example.test', outreachStatus: 'in conversazione', threadMessageIds: ['<synthetic@example.test>'], updatedAt: at }).run();
  db.insert(sendLog).values({ mailbox: cfg.mailbox, spaceKey: 'XX', issueKey: 'XX-1', recipient: 'lead@example.test', messageId: '<synthetic@example.test>', kind: 'first', sentAt: at, result: 'sent' }).run();
  db.insert(inboundLog).values({ mailbox: cfg.mailbox, uid: 3, messageId: '<reply@example.test>', issueKey: 'XX-1', kind: 'reply', receivedAt: at, processedAt: at }).run();
  db.insert(mailboxState).values({ mailbox: cfg.mailbox, lastUid: 3, uidValidity: '123' }).run();
  db.insert(jobs).values({ type: 'generate-templates', params: '{"spaceKey":"XX"}', state: 'done', updatedAt: at }).run();
  db.insert(queue).values({ spaceKey: 'XX', issueKey: 'XX-2', kind: 'followup1', dueAt: at }).run();
  const tables = [leadsCache, sendLog, inboundLog, mailboxState, jobs, queue];
  const snapshots = tables.map((table) => db.select().from(table).all());
  // Restore the 1.4.0 schema in this synthetic fixture before the packaged service ever opens it.
  db.$client.exec(`
    DROP TABLE commercial_sync;
    ALTER TABLE leads_cache DROP COLUMN commercial_status;
    ALTER TABLE leads_cache DROP COLUMN jira_updated_at;
    ALTER TABLE send_log DROP COLUMN body;
    ALTER TABLE send_log DROP COLUMN finalization_pending;
    DELETE FROM __drizzle_migrations WHERE created_at >= 1797277406572;
    ${previousVersion === '1.4.0' ? `DROP TABLE webhook_outbox;
    DROP TABLE webhook_email_events;
    ALTER TABLE leads_cache DROP COLUMN jira_excerpt;
    ALTER TABLE queue DROP COLUMN retry_at;
    ALTER TABLE send_log DROP COLUMN subject;
    DELETE FROM __drizzle_migrations WHERE created_at >= 1797236764741;` : ''}
  `);
  db.$client.close();
  const portServer = createServer();
  await listen(portServer);
  const port = previousVersion === '1.4.1' ? 4780 : portServer.address().port;
  await close(portServer);
  const base = `http://127.0.0.1:${port}`;
  if (previousVersion === '1.4.0') {
  writeFileSync(join(oldDir, 'package.json'), JSON.stringify({ type: 'module', version: previousVersion }));
  writeFileSync(join(oldDir, 'dist', 'server', 'index.js'), `
import { createServer } from 'node:http';
const server = createServer((req,res) => {
  res.setHeader('Content-Type','application/json');
  if (req.url === '/api/version/check' && req.method === 'POST') { process.send({type:'check-updates'}); res.end('{"ok":true}'); return; }
  res.end('{"ok":true,"product":"hermes-sender","version":"${previousVersion}"}');
});
server.listen(Number(process.env.PORT),'127.0.0.1');
process.on('message', msg => { if(msg.type==='shutdown') server.close(()=>process.exit(0)); });
process.on('disconnect',()=>process.exit(0));
`);
  } else {
    const { execFileSync } = await import('node:child_process');
    const originalZip = process.env.HERMES_STABLE_141_ZIP;
    assert.ok(originalZip, 'Actual 1.4.1 package required');
    execFileSync('7z', ['x', '-y', `-o${oldDir}`, originalZip], { stdio: 'ignore' });
    assert.equal(JSON.parse(readFileSync(join(oldDir, 'package.json'), 'utf8')).version, '1.4.1');
  }
  writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: previousVersion, previous: null, rejected: [] }));
  const { pathToFileURL } = await import('node:url');
  const original = previousVersion === '1.4.1' ? await import(pathToFileURL(join(oldDir, 'launcher/launcher.mjs')).href) : null;
  const launch = previousVersion === '1.4.1' ? original.createLauncher : createLauncher;
  launcher = launch({ rootDir, dataDir, port,
    env: { ...process.env, MOCK: '', PORT: String(port), HERMES_SENDER_HOME: rootDir, HERMES_SENDER_DATA_DIR: dataDir },
    releasesUrl: `http://127.0.0.1:${releases.address().port}/releases/latest`, checkOnStart: false, checkIntervalMs: 0,
    healthTimeoutMs: 30_000, healthIntervalMs: 100, shutdownTimeoutMs: 15_000, silentChild: true });
  assert.equal((await launcher.start()).healthy, true);
  assert.equal((await (await fetch(`${base}/api/health`)).json()).version, previousVersion);
  assert.equal((await fetch(`${base}/api/version/check`, { method: 'POST' })).status, 200);
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const state = JSON.parse(readFileSync(join(rootDir, 'current.json'), 'utf8'));
    if (state.current === version) break;
    const status = JSON.parse(readFileSync(join(rootDir, 'update-status.json'), 'utf8'));
    assert.notEqual(status.state, 'error', status.error ?? 'Update failed');
    await setTimeout(200);
  }
  assert.equal(JSON.parse(readFileSync(join(rootDir, 'current.json'), 'utf8')).current, version, 'Real package upgrade failed');
  const api = async (path) => {
    const response = await fetch(`${base}/api/${path}`);
    assert.equal(response.status, 200, path);
    return response.json();
  };
  assert.equal((await api('version')).version, version);
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200, 'Installed application UI must respond, not only API health');
  assert.match(await home.text(), /<html|<!doctype html/i);
  const readyDeadline = Date.now() + 10_000;
  while (initialProjectReads === 0 && Date.now() < readyDeadline) await setTimeout(100);
  assert.ok(initialProjectReads > 0, 'Packaged runtime did not read synthetic Jira');
  const installed = await api('settings');
  assert.equal(installed.machine.id, machine.id);
  assert.equal(installed.jira.credentialsStored, true);
  assert.equal(installed.mailboxes[0].credentialsStored, true);
  assert.deepEqual(installed.ai, settings.ai);
  const config = (await api('spaces/XX/config')).config;
  assert.deepEqual(config.fieldMap, cfg.fieldMap);
  assert.equal(config.signatureHtml, cfg.signatureHtml);
  assert.equal(config.offer, cfg.offer);
  assert.equal(config.preparationMode, 'ai', 'Legacy projects must retain AI mode');
  const templates = await api('spaces/XX/templates?lang=it');
  assert.deepEqual(templates.templates, [template]);
  projectsVisible = true;
  const [space] = (await api('spaces')).spaces;
  assert.equal(space.key, 'XX');
  assert.equal(space.heldByThisPc, false);
  assert.equal(space.handedOver, true);
  assert.deepEqual(space.leaseHolder, { machineName: lease.machineName, expiresAt: lease.expiresAt });
  // This fixture stores cached lead/history rows but does not publish lead issues in fake Jira.
  // Reuse its initial catalog visibility so restart checks storage preservation, not removal
  // of a lead missing from the central Jira source (covered separately by sync tests).
  projectsVisible = false;
  await launcher.stop(); launcher = undefined;
  // Reopen the actual updated installation on the same port and data directory.
  launcher = createLauncher({ rootDir, dataDir, port,
    env: { ...process.env, MOCK: '', PORT: String(port), HERMES_SENDER_HOME: rootDir, HERMES_SENDER_DATA_DIR: dataDir },
    releasesUrl: `http://127.0.0.1:${releases.address().port}/releases/latest`, checkOnStart: false, checkIntervalMs: 0,
    healthTimeoutMs: 30_000, healthIntervalMs: 100, shutdownTimeoutMs: 15_000, silentChild: true });
  assert.equal((await launcher.start()).healthy, true, 'Updated installation did not restart');
  assert.equal((await api('version')).version, version);
  assert.equal((await fetch(`${base}/`)).status, 200);
  await launcher.stop(); launcher = undefined;
  const migrated = new DatabaseSync(join(dataDir, 'hermes-sender.sqlite'), { readOnly: true });
  assert.ok(migrated.prepare('SELECT 1 FROM __drizzle_migrations WHERE created_at = ?').get(migration.when), 'The installed service did not apply the 1.4.2 migration');
  migrated.close();
  const reopened = openDb(join(dataDir, 'hermes-sender.sqlite'));
  tables.forEach((table, i) => assert.deepEqual(reopened.select().from(table).all(), snapshots[i]));
  reopened.$client.close();
  assert.deepEqual(readFileSync(join(dataDir, 'settings.json')), settingsBytes);
  assert.deepEqual(readFileSync(join(dataDir, 'machine.json')), machineBytes);
  for (const [i, key] of credentialKeys.entries()) assert.equal(await credentials.get(key), values[i]);
  assert.equal(JSON.stringify([...properties]), beforeProperties);
  assert.deepEqual(mutations, [], 'Synthetic Jira configuration was modified');
  assert.equal(readdirSync(join(dataDir, 'backups')).length, 1);
  mkdirSync('reports', { recursive: true });
  writeFileSync(`reports/packaged-update-${previousVersion}.json`, JSON.stringify({ from: previousVersion, to: version, platform: 'win-x64', port, ui: 'HTTP 200', result: 'passed',
    trigger: 'POST /api/version/check', restart: 'passed', originalUpdaterSha256: originalHash, checksum: 'passed', backup: 'passed',
    settings: 'preserved', machine: 'preserved', jiraCredentials: 'preserved (synthetic)', ionosCredentials: 'preserved (synthetic)',
    mailboxes: 'preserved', jiraSpaces: 'preserved (simulated)', mappings: 'preserved', ai: 'preserved', templates: 'preserved', htmlSignature: 'preserved',
    sqliteMigration: 'passed', queue: 'preserved', sendingLease: 'preserved', sendHistory: 'preserved', conversations: 'preserved', commercialConfiguration: 'preserved', jiraWrites: 0, realEmails: 0 }, null, 2));
  console.log(`Real Windows update package verified: ${previousVersion} -> ${version}.`);
} finally {
  await launcher?.stop();
  for (const key of createdKeys) await credentials.delete(key);
  await close(jira);
  await close(releases);
  // Retain synthetic files on the disposable runner. Windows can still hold native DLL handles;
  // a cleanup EPERM must never replace a useful assertion failure or discard diagnostic data.
  console.log(`Synthetic update fixture retained at ${sandbox}`);
}
