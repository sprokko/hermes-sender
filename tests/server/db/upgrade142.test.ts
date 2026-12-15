import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { expect, it } from 'vitest';
import { openDb } from '../../../src/server/db/index.js';
import { loadSettings, saveSettings } from '../../../src/server/config/local-settings.js';
import { MemorySecretStore } from '../../../src/server/config/secrets.js';
import { queue, sendLog } from '../../../src/server/db/schema.js';

it('upgrades a populated 1.4.1 SQLite file in place, preserving settings, secrets, queue and original Message-IDs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hermes-upgrade-142-'));
  try {
    const oldMigrations = join(dir, 'old-drizzle'); mkdirSync(join(oldMigrations, 'meta'), { recursive: true });
    const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8'));
    journal.entries = journal.entries.filter((entry: { idx: number }) => entry.idx <= 7);
    writeFileSync(join(oldMigrations, 'meta/_journal.json'), JSON.stringify(journal));
    for (const file of readdirSync('drizzle').filter((file) => /^000[0-7]_.*\.sql$/.test(file))) copyFileSync(join('drizzle', file), join(oldMigrations, file));
    const file = join(dir, 'hermes-sender.sqlite');
    const sqlite = new Database(file); migrate(drizzle(sqlite), { migrationsFolder: oldMigrations });
    sqlite.prepare("INSERT INTO leads_cache (issue_key,space_key,email,outreach_status,next_send_at,thread_message_ids,updated_at) VALUES (?,?,?,?,?,?,?)").run('SOICOM-1', 'SOICOM', 'test@example.test', 'primo contatto inviato', '2026-12-22T09:00:00Z', '["<original@example.test>"]', '2026-12-14T09:00:00Z');
    sqlite.prepare("INSERT INTO send_log (mailbox,space_key,issue_key,recipient,message_id,kind,subject,sent_at,result) VALUES (?,?,?,?,?,?,?,?,?)").run('sender@example.test', 'SOICOM', 'SOICOM-1', 'test@example.test', '<original@example.test>', 'first', 'Oggetto originale', '2026-12-01T09:00:00Z', 'sent');
    sqlite.prepare("INSERT INTO queue (space_key,issue_key,kind,due_at,retry_at,payload,state) VALUES (?,?,?,?,?,?,?)").run('SOICOM', 'SOICOM-1', 'followup1', '2026-12-22T09:00:00Z', '2026-12-22T10:00:00Z', '{"preserved":true}', 'pending');
    const before = ['leads_cache', 'send_log', 'queue'].map((table) => sqlite.prepare(`SELECT * FROM ${table}`).all()); sqlite.close();
    const settings = { jira: { baseUrl: 'https://test.atlassian.example', email: 'test@example.test' }, ai: { provider: 'codex' as const }, mailboxes: [{ address: 'sender@example.test', displayName: 'Test sender', smtpHost: 'smtp.example.test', smtpPort: 465, imapHost: 'imap.example.test', imapPort: 993, firstUseDate: '2026-01-01' }], handedOverSpaces: ['SOICOM'], autoUpdate: false };
    saveSettings(settings, dir); const settingsBytes = readFileSync(join(dir, 'settings.json'));
    const secrets = new MemorySecretStore(); await secrets.set('jira-token', 'test-jira-secret'); await secrets.set('mailbox:sender@example.test', 'test-mail-secret');
    const upgraded = openDb(file);
    for (const [index, table] of ['leads_cache', 'send_log', 'queue'].entries()) {
      const rows = upgraded.$client.prepare(`SELECT * FROM ${table}`).all();
      expect(rows).toEqual(expect.arrayContaining(before[index].map((row) => expect.objectContaining(row as object))));
    }
    expect(upgraded.select().from(sendLog).get()).toMatchObject({ finalizationPending: false, body: null, messageId: '<original@example.test>' });
    expect(upgraded.select().from(queue).get()).toMatchObject({ payload: { preserved: true }, retryAt: '2026-12-22T10:00:00Z' });
    upgraded.$client.close();
    expect(readFileSync(join(dir, 'settings.json'))).toEqual(settingsBytes); expect(loadSettings(dir)).toMatchObject(settings);
    expect(await secrets.get('jira-token')).toBe('test-jira-secret'); expect(await secrets.get('mailbox:sender@example.test')).toBe('test-mail-secret');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
