import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('imports a WAL snapshot without carrying over the machine identity or allowing automatic sending', () => {
  const roaming = mkdtempSync(join(tmpdir(), 'hermes-migration-'));
  roots.push(roaming);
  const previous = join(roaming, 'lead-outreach');
  mkdirSync(previous);
  const source = new DatabaseSync(join(previous, 'lead-outreach.sqlite'));
  source.exec('PRAGMA journal_mode=WAL; CREATE TABLE leads_cache(space_key TEXT)');
  source.prepare('INSERT INTO leads_cache VALUES (?)').run('TEST');
  writeFileSync(join(previous, 'settings.json'), JSON.stringify({
    ai: { provider: 'claude' },
    mailboxes: [],
    webhooks: [{ id: 'wh_1234567890', enabled: true }],
    autoUpdate: true,
  }));
  writeFileSync(join(previous, 'machine.json'), JSON.stringify({ id: 'previous-machine' }));

  const script = join(process.cwd(), 'windows', 'migrate.mjs');
  const environment = { ...process.env, APPDATA: roaming };
  execFileSync(process.execPath, [script], { env: environment });

  const destination = join(roaming, 'hermes-sender');
  const copied = new DatabaseSync(join(destination, 'hermes-sender.sqlite'), { readOnly: true });
  expect(copied.prepare('SELECT space_key FROM leads_cache').get()?.space_key).toBe('TEST');
  copied.close();
  const settings = JSON.parse(readFileSync(join(destination, 'settings.json'), 'utf8'));
  expect(settings).toMatchObject({ migrationPending: true, migrationApprovedSpaces: [], handedOverSpaces: ['TEST'] });
  expect(settings.webhooks[0].enabled).toBe(false);
  expect(existsSync(join(destination, 'machine.json'))).toBe(false);
  expect(source.prepare('SELECT space_key FROM leads_cache').get()?.space_key).toBe('TEST');
  expect(() => execFileSync(process.execPath, [script], { env: environment, stdio: 'pipe' })).toThrow();
  source.close();
});
