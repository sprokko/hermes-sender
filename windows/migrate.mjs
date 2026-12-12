/* global fetch, AbortSignal */
import { backup, DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import console from 'node:console';

const roaming = process.env.APPDATA;
if (!roaming) throw new Error('APPDATA unavailable');

const source = join(roaming, 'lead-outreach');
const destination = join(roaming, 'hermes-sender');
const sourceDb = join(source, 'lead-outreach.sqlite');
const destinationDb = join(destination, 'hermes-sender.sqlite');
const destinationSettings = join(destination, 'settings.json');
if (!existsSync(sourceDb)) throw new Error('No previous installation data found');
if (existsSync(destinationDb) || existsSync(destinationSettings) || existsSync(join(destination, 'machine.json'))) {
  throw new Error('hermes sender already contains data; import requires an empty installation');
}

try {
  const response = await fetch('http://127.0.0.1:4780/api/health', { signal: AbortSignal.timeout(1_000) });
  if (response.ok) throw new Error('Close the previous application before importing data');
} catch (error) {
  if (error?.message === 'Close the previous application before importing data') throw error;
}

// The installer presents import as an unchecked task. Never copy the machine identity or secrets.
mkdirSync(destination, { recursive: true });
const temporaryDb = `${destinationDb}.importing`;
const temporarySettings = `${destinationSettings}.importing`;
const oldDb = new DatabaseSync(sourceDb, { readOnly: true });
try {
  await backup(oldDb, temporaryDb);
  const spaceKeys = oldDb.prepare('SELECT DISTINCT space_key FROM leads_cache').all().map((row) => row.space_key);
  const settingsPath = join(source, 'settings.json');
  const oldSettings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, 'utf8')) : {};
  delete oldSettings.pausedSpaces;
  oldSettings.handedOverSpaces = [...new Set([...(oldSettings.handedOverSpaces ?? []), ...spaceKeys])];
  oldSettings.migrationPending = true;
  oldSettings.migrationApprovedSpaces = [];
  oldSettings.webhooks = (oldSettings.webhooks ?? []).map((webhook) => ({ ...webhook, enabled: false }));
  writeFileSync(temporarySettings, JSON.stringify(oldSettings, null, 2));
  renameSync(temporaryDb, destinationDb);
  renameSync(temporarySettings, destinationSettings);
  console.log('Import completed. Sending remains inactive until credentials and space ownership are confirmed.');
} catch (error) {
  rmSync(temporaryDb, { force: true });
  rmSync(temporarySettings, { force: true });
  throw error;
} finally {
  oldDb.close();
}
