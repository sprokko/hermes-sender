import { openDb } from '../../src/server/db/index.js';
import { leadsCache, sendLog, inboundLog, queue, jobs, mailboxState, uiSeen } from '../../src/server/db/schema.js';
import { loadSettings, saveSettings } from '../../src/server/config/local-settings.js';
import { getMachine } from '../../src/server/config/machine.js';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  backupDatabase,
  compareSemver,
  createLauncher,
  expectedAssetName,
  getDataDir,
  isDirectExecution,
  isNewerVersion,
  parseSemver,
  parseSha256Text,
  readAutoUpdateSetting,
  readCurrentState,
  readUpdateStatus,
  recordCrash,
  resolveTarCommand,
  selectReleaseAssets,
  type GithubRelease,
  type LauncherController,
} from '../../launcher/launcher.mjs';

const tarCmd = resolveTarCommand();

const tempDirs: string[] = [];
const activeLaunchers: LauncherController[] = [];
const activeServers: Server[] = [];

function makeTempDir(prefix = 'hermes-sender-launcher-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createNetServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close();
        reject(new Error('Failed to allocate port'));
        return;
      }
      const { port } = addr;
      srv.close(() => resolve(port));
    });
  });
}

function healthyServerScript(version: string): string {
  return `
import http from 'node:http';
import process from 'node:process';

const port = Number(process.env.PORT);
const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      ok: true,
      product: 'hermes-sender',
      version: ${JSON.stringify(version)},
      launcher: process.env.HERMES_SENDER_LAUNCHER ?? null,
      statusFile: process.env.HERMES_SENDER_UPDATE_STATUS ?? null,
    }));
    return;
  }
  if (req.url === '/trigger-check' && req.method === 'POST') {
    if (typeof process.send === 'function') process.send({ type: 'check-updates' });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  res.writeHead(404);
  res.end();
});

process.on('message', (msg) => {
  if (msg && typeof msg === 'object' && msg.type === 'shutdown') {
    server.close(() => process.exit(0));
  }
});
process.on('disconnect', () => process.exit(0));

server.listen(port, '127.0.0.1');
`;
}

function crashingServerScript(): string {
  return `
import process from 'node:process';
process.exit(1);
`;
}

/** Writes an extracted version directory under <rootDir>/versions/<version>. */
function installVersionDir(
  rootDir: string,
  version: string,
  opts: { healthy?: boolean; launcherContent?: string; startCmdContent?: string } = {},
): string {
  const versionDir = join(rootDir, 'versions', version);
  mkdirSync(join(versionDir, 'dist', 'server'), { recursive: true });
  writeFileSync(join(versionDir, 'package.json'), JSON.stringify({ name: 'fake-server', version, type: 'module' }));
  writeFileSync(
    join(versionDir, 'dist', 'server', 'index.js'),
    opts.healthy === false ? crashingServerScript() : healthyServerScript(version),
  );
  if (opts.launcherContent !== undefined || opts.startCmdContent !== undefined) {
    mkdirSync(join(versionDir, 'launcher'), { recursive: true });
    if (opts.launcherContent !== undefined) {
      writeFileSync(join(versionDir, 'launcher', 'launcher.mjs'), opts.launcherContent);
    }
    if (opts.startCmdContent !== undefined) {
      writeFileSync(join(versionDir, 'launcher', 'start.cmd'), opts.startCmdContent);
    }
  }
  return versionDir;
}

/** Creates a release zip + sha256 using bsdtar (`tar -a -cf <zip> -C <dir> .`). */
function buildPackageZip(
  outDir: string,
  version: string,
  opts: {
    healthy?: boolean;
    serverScript?: string;
    launcherContent?: string;
    startCmdContent?: string;
    corruptSha?: boolean;
  } = {},
): { zipName: string; shaName: string; zipPath: string; sha256Content: string } {
  const stageDir = makeTempDir(`pkg-stage-${version}-`);
  mkdirSync(join(stageDir, 'dist', 'server'), { recursive: true });
  writeFileSync(join(stageDir, 'package.json'), JSON.stringify({ name: 'fake-server', version, type: 'module' }));
  writeFileSync(
    join(stageDir, 'dist', 'server', 'index.js'),
    opts.serverScript ?? (opts.healthy === false ? crashingServerScript() : healthyServerScript(version)),
  );
  if (opts.launcherContent !== undefined || opts.startCmdContent !== undefined) {
    mkdirSync(join(stageDir, 'launcher'), { recursive: true });
    if (opts.launcherContent !== undefined) {
      writeFileSync(join(stageDir, 'launcher', 'launcher.mjs'), opts.launcherContent);
    }
    if (opts.startCmdContent !== undefined) {
      writeFileSync(join(stageDir, 'launcher', 'start.cmd'), opts.startCmdContent);
    }
  }

  mkdirSync(outDir, { recursive: true });
  const zipName = expectedAssetName(version);
  const shaName = `${zipName}.sha256`;
  const zipPath = join(outDir, zipName);
  execFileSync(tarCmd, ['-a', '-cf', zipPath, '-C', stageDir, '.'], { windowsHide: true });

  const realHash = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
  const hash = opts.corruptSha ? '0'.repeat(64) : realHash;
  const sha256Content = `${hash}  ${zipName}\n`;
  return { zipName, shaName, zipPath, sha256Content };
}

interface FakeReleaseServer {
  url: string;
  baseUrl: string;
  setRelease: (release: GithubRelease | null, statusCode?: number) => void;
  addAsset: (name: string, body: Buffer | string) => string;
  requests: Array<{ url: string; userAgent?: string; accept?: string }>;
  close: () => Promise<void>;
}

async function startFakeReleaseServer(): Promise<FakeReleaseServer> {
  let currentRelease: GithubRelease | null = null;
  let releaseStatus = 200;
  const assets = new Map<string, Buffer>();
  const requests: Array<{ url: string; userAgent?: string; accept?: string }> = [];

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = req.url ?? '/';
    requests.push({
      url: reqUrl,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined,
      accept: typeof req.headers.accept === 'string' ? req.headers.accept : undefined,
    });

    if (reqUrl === '/releases/latest') {
      if (releaseStatus !== 200 || !currentRelease) {
        res.writeHead(releaseStatus === 200 ? 404 : releaseStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Not Found' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(currentRelease));
      return;
    }

    if (reqUrl.startsWith('/assets/')) {
      const name = decodeURIComponent(reqUrl.slice('/assets/'.length));
      const data = assets.get(name);
      if (!data) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(data);
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  activeServers.push(server);

  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind fake release server');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    url: `${baseUrl}/releases/latest`,
    requests,
    setRelease(release, statusCode = 200) {
      currentRelease = release;
      releaseStatus = statusCode;
    },
    addAsset(name, body) {
      assets.set(name, Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8'));
      return `${baseUrl}/assets/${encodeURIComponent(name)}`;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(async () => {
  while (activeLaunchers.length > 0) {
    const l = activeLaunchers.pop()!;
    await l.stop();
  }
  while (activeServers.length > 0) {
    const s = activeServers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});


/** Real app schema and synthetic installation state; no OS keyring or external services. */
function seedInstalledData(dir: string) {
  const settings = saveSettings({ jira: { baseUrl: 'https://example.atlassian.net', email: 'operator@example.test' },
    ai: { provider: 'codex' }, autoUpdate: true,
    mailboxes: [{ address: 'sender@example.test', displayName: 'Sender', firstUseDate: '2026-01-01' }],
    handedOverSpaces: ['XX'],
  }, dir);
  const machine = getMachine(dir);
  const db = openDb(join(dir, 'hermes-sender.sqlite'));
  db.insert(leadsCache).values({ issueKey: 'XX-1', spaceKey: 'XX', email: 'lead@example.test', outreachStatus: 'primo contatto inviato', threadMessageIds: ['<sent@example.test>'], updatedAt: '2026-12-01T10:00:00Z' }).run();
  db.insert(sendLog).values({ mailbox: 'sender@example.test', spaceKey: 'XX', issueKey: 'XX-1', recipient: 'lead@example.test', messageId: '<sent@example.test>', kind: 'first', sentAt: '2026-12-01T10:00:00Z', result: 'sent' }).run();
  const at = new Date().toISOString();
  db.insert(inboundLog).values({ mailbox: 'sender@example.test', uid: 3, messageId: '<reply@example.test>', issueKey: 'XX-1', kind: 'reply', receivedAt: at, processedAt: at }).run();
  db.insert(queue).values({ spaceKey: 'XX', issueKey: 'XX-2', kind: 'followup1', dueAt: at, state: 'pending' }).run();
  db.insert(jobs).values({ type: 'generate-templates', params: '{"spaceKey":"XX"}', state: 'done', updatedAt: at }).run();
  db.insert(mailboxState).values({ mailbox: 'sender@example.test', lastUid: 3, uidValidity: '123' }).run();
  db.insert(uiSeen).values({ spaceKey: 'XX', issueKey: 'XX-1', seenAt: at }).run();
  const conversation = db.select().from(inboundLog).all();
  const pending = db.select().from(queue).all();
  const aiJobs = db.select().from(jobs).all();
  const cursor = db.select().from(mailboxState).all();
  const seen = db.select().from(uiSeen).all();
  const history = db.select().from(sendLog).all();
  const leads = db.select().from(leadsCache).all();
  db.$client.close();
  const settingsBytes = readFileSync(join(dir, 'settings.json'));
  const machineBytes = readFileSync(join(dir, 'machine.json'));
  return () => {
    expect(readFileSync(join(dir, 'settings.json'))).toEqual(settingsBytes);
    expect(readFileSync(join(dir, 'machine.json'))).toEqual(machineBytes);
    expect(loadSettings(dir)).toEqual(settings);
    expect(getMachine(dir).id).toBe(machine.id);
    const reopened = openDb(join(dir, 'hermes-sender.sqlite'));
    try {
      expect(reopened.select().from(inboundLog).all()).toEqual(conversation);
      expect(reopened.select().from(queue).all()).toEqual(pending);
      expect(reopened.select().from(jobs).all()).toEqual(aiJobs);
      expect(reopened.select().from(mailboxState).all()).toEqual(cursor);
      expect(reopened.select().from(uiSeen).all()).toEqual(seen);
      expect(reopened.select().from(sendLog).all()).toEqual(history);
      expect(reopened.select().from(leadsCache).all()).toEqual(leads);
    } finally { reopened.$client.close(); }
  };
}

describe('launcher pure helpers', () => {
  it('compares semver numerically and ignores invalid or prerelease versions', () => {
    expect(parseSemver('v1.2.3')).toEqual([1, 2, 3]);
    expect(parseSemver('0.10.0')).toEqual([0, 10, 0]);
    expect(parseSemver('1.0.0-beta.1')).toBeNull();
    expect(parseSemver('not-a-version')).toBeNull();

    expect(compareSemver('0.10.0', '0.2.0')).toBe(1);
    expect(compareSemver('0.2.0', '0.10.0')).toBe(-1);
    expect(compareSemver('v0.2.0', '0.2.0')).toBe(0);
    expect(compareSemver('1.0.0', '0.99.99')).toBe(1);
    expect(isNewerVersion('1.0.0', '0.3.0')).toBe(true);
    expect(isNewerVersion('1.4.0', '0.3.0')).toBe(true);
    expect(isNewerVersion('0.2.1', '0.2.0')).toBe(true);
    expect(isNewerVersion('0.2.0', '0.2.0')).toBe(false);
    expect(isNewerVersion('0.1.9', '0.2.0')).toBe(false);
  });

  it('selects the single win-x64 package and ignores drafts/prereleases', () => {
    const release: GithubRelease = {
      tag_name: 'v0.3.0',
      draft: false,
      prerelease: false,
      assets: [
        { name: 'hermes-sender-v0.3.0-win-x64.zip', browser_download_url: 'http://x/pkg.zip' },
        { name: 'hermes-sender-v0.3.0-win-x64.zip.sha256', browser_download_url: 'http://x/pkg.sha' },
        { name: 'hermes-sender-v0.3.0-linux-x64.zip', browser_download_url: 'http://x/linux.zip' },
      ],
    };

    expect(expectedAssetName('v0.3.0')).toBe('hermes-sender-v0.3.0-win-x64.zip');
    expect(selectReleaseAssets(release)).toEqual({
      version: '0.3.0',
      zipAsset: { name: 'hermes-sender-v0.3.0-win-x64.zip', browser_download_url: 'http://x/pkg.zip' },
      sha256Asset: { name: 'hermes-sender-v0.3.0-win-x64.zip.sha256', browser_download_url: 'http://x/pkg.sha' },
    });

    expect(selectReleaseAssets({ ...release, assets: [] })).toEqual({ version: '0.3.0', zipAsset: null, sha256Asset: null });
    expect(selectReleaseAssets({ ...release, draft: true })).toBeNull();
    expect(selectReleaseAssets({ ...release, prerelease: true })).toBeNull();
    expect(selectReleaseAssets({ ...release, tag_name: 'v0.3.0-rc.1' })).toBeNull();
  });

  it('parses sha256 files, dataDir rules, settings defaults, crash window, and db backups', async () => {
    const hash = 'a'.repeat(64);
    expect(parseSha256Text(`${hash}  hermes-sender-v0.2.0-win-x64.zip\n`)).toBe(hash);
    expect(parseSha256Text(hash.toUpperCase())).toBe(hash);
    expect(parseSha256Text('not-a-hash')).toBeNull();

    const customDataDir = makeTempDir('data-dir-');
    expect(getDataDir({ HERMES_SENDER_DATA_DIR: customDataDir }, 'win32')).toBe(customDataDir);
    expect(getDataDir({ APPDATA: 'C:\\Users\\Test\\AppData\\Roaming' }, 'win32')).toBe(
      join('C:\\Users\\Test\\AppData\\Roaming', 'hermes-sender'),
    );

    expect(readAutoUpdateSetting(customDataDir)).toBe(true);
    writeFileSync(join(customDataDir, 'settings.json'), JSON.stringify({ autoUpdate: false }));
    expect(readAutoUpdateSetting(customDataDir)).toBe(false);
    writeFileSync(join(customDataDir, 'settings.json'), JSON.stringify({ ai: { provider: 'claude' } }));
    expect(readAutoUpdateSetting(customDataDir)).toBe(true);

    // Crash window: 2 old crashes expire, 3 within window exceed
    const w = 10 * 60 * 1000;
    const r1 = recordCrash([], 1000, w, 3);
    expect(r1.exceeded).toBe(false);
    const r2 = recordCrash(r1.timestamps, 2000, w, 3);
    expect(r2.exceeded).toBe(false);
    const r3 = recordCrash(r2.timestamps, 3000, w, 3);
    expect(r3.exceeded).toBe(true);
    const rExpired = recordCrash([1000, 2000], 1000 + w + 5000, w, 3);
    expect(rExpired.exceeded).toBe(false);
    expect(rExpired.timestamps).toHaveLength(1);

    // Database backup
    expect(await backupDatabase(customDataDir, '0.2.0')).toBeNull();
    const db = new DatabaseSync(join(customDataDir, 'hermes-sender.sqlite'));
    db.exec('CREATE TABLE sample(value TEXT)');
    db.prepare('INSERT INTO sample VALUES (?)').run('sqlite-content');
    const backup = await backupDatabase(customDataDir, '0.2.0', new Date('2026-12-09T10:20:30.000Z'));
    expect(backup).toBe(join(customDataDir, 'backups', 'pre-0.2.0-2026-12-09T10-20-30-000Z.sqlite'));
    const restored = new DatabaseSync(backup!, { readOnly: true });
    expect(restored.prepare('SELECT value FROM sample').get()?.value).toBe('sqlite-content');
    restored.close();
    db.close();
  });
});

describe('launcher end-to-end flows', () => {
  it('updates successfully, switches current.json, backs up db, syncs launcher files, and prunes old versions', async () => {
    const rootDir = makeTempDir('home-');
    const dataDir = makeTempDir('data-');
    const assertPreserved = seedInstalledData(dataDir);
    const zipOutDir = makeTempDir('zips-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();

    installVersionDir(rootDir, '0.0.9');
    installVersionDir(rootDir, '0.3.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.3.0', previous: '0.0.9', rejected: [] }));
    writeFileSync(join(rootDir, 'launcher.mjs'), '// old launcher\n');
    writeFileSync(join(rootDir, 'start.cmd'), '@echo off\r\n');
    const db = new DatabaseSync(join(dataDir, 'hermes-sender.sqlite'));
    db.exec('CREATE TABLE sample(value TEXT)');
    db.prepare('INSERT INTO sample VALUES (?)').run('fake-db-bytes');
    db.close();

    const pkg = buildPackageZip(zipOutDir, '1.4.0', {
      launcherContent: '// new launcher v1.4.0\n',
      startCmdContent: '@echo off\r\ntitle Lead Outreach v2\r\n',
    });
    const zipUrl = api.addAsset(pkg.zipName, readFileSync(pkg.zipPath));
    const shaUrl = api.addAsset(pkg.shaName, pkg.sha256Content);
    api.setRelease({
      tag_name: 'v1.4.0',
      draft: false,
      prerelease: false,
      assets: [
        { name: pkg.zipName, browser_download_url: zipUrl },
        { name: pkg.shaName, browser_download_url: shaUrl },
      ],
    });

    const logs: string[] = [];
    const launcher = createLauncher({
      rootDir,
      dataDir,
      port,
      env: { ...process.env, PORT: String(port), HERMES_SENDER_HOME: rootDir, HERMES_SENDER_DATA_DIR: dataDir },
      releasesUrl: api.url,
      checkOnStart: false,
      checkIntervalMs: 0,
      healthIntervalMs: 50,
      healthTimeoutMs: 5_000,
      shutdownTimeoutMs: 5_000,
      silentChild: true,
      log: (m) => logs.push(m),
      logError: (m) => logs.push(`ERR: ${m}`),
    });
    activeLaunchers.push(launcher);

    const started = await launcher.start();
    expect(started.healthy).toBe(true);

    // Verify old version is serving with contract env vars
    const healthBefore = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as {
      version: string;
      launcher: string;
      statusFile: string;
    };
    expect(healthBefore.version).toBe('0.3.0');
    expect(healthBefore.launcher).toBe('1');
    expect(healthBefore.statusFile).toBe(join(rootDir, 'update-status.json'));

    const result = await launcher.checkForUpdates();
    expect(result.outcome).toBe('updated');

    // Verify GitHub API headers
    const releaseReq = api.requests.find((r) => r.url === '/releases/latest');
    expect(releaseReq?.userAgent).toBe('hermes-sender-launcher');
    expect(releaseReq?.accept).toBe('application/vnd.github+json');

    // Verify new version is serving
    const healthAfter = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string };
    expect(healthAfter.version).toBe('1.4.0');

    // Verify current.json & update-status.json
    expect(readCurrentState(rootDir)).toEqual({ current: '1.4.0', previous: '0.3.0', rejected: [] });
    const status = readUpdateStatus(rootDir);
    expect(status?.current).toBe('1.4.0');
    expect(status?.latest).toBe('1.4.0');
    expect(status?.state).toBe('idle');
    expect(status?.error).toBeNull();
    expect(status?.autoUpdate).toBe(true);
    expect(status?.checkedAt).toBeTruthy();

    // Verify launcher self-update files copied and logged
    expect(readFileSync(join(rootDir, 'launcher.mjs'), 'utf8')).toBe('// new launcher v1.4.0\n');
    expect(readFileSync(join(rootDir, 'start.cmd'), 'utf8')).toBe('@echo off\r\ntitle Lead Outreach v2\r\n');
    expect(logs.some((l) => l.includes('Launcher aggiornato'))).toBe(true);

    // Verify old version 0.0.9 was pruned, keeping only 0.3.0 and 1.4.0
    const keptVersions = readdirSync(join(rootDir, 'versions')).sort();
    expect(keptVersions).toEqual(['0.3.0', '1.4.0']);

    // Verify DB backup was created
    const backups = readdirSync(join(dataDir, 'backups'));
    expect(backups).toHaveLength(1);
    expect(backups[0]).toMatch(/^pre-1\.4\.0-.*\.sqlite$/);
    const restored = new DatabaseSync(join(dataDir, 'backups', backups[0]), { readOnly: true });
    expect(restored.prepare('SELECT value FROM sample').get()?.value).toBe('fake-db-bytes');
    restored.close();
    assertPreserved();
  });

  it('rejects a package with mismatched SHA-256, deletes download, and keeps current version running', async () => {
    const rootDir = makeTempDir('home-sha-');
    const dataDir = makeTempDir('data-sha-');
    const zipOutDir = makeTempDir('zips-sha-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();

    installVersionDir(rootDir, '0.1.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.1.0', previous: null, rejected: [] }));

    const pkg = buildPackageZip(zipOutDir, '0.2.0', { corruptSha: true });
    const zipUrl = api.addAsset(pkg.zipName, readFileSync(pkg.zipPath));
    const shaUrl = api.addAsset(pkg.shaName, pkg.sha256Content);
    api.setRelease({
      tag_name: 'v0.2.0',
      assets: [
        { name: pkg.zipName, browser_download_url: zipUrl },
        { name: pkg.shaName, browser_download_url: shaUrl },
      ],
    });

    const launcher = createLauncher({
      rootDir,
      dataDir,
      port,
      env: { ...process.env, PORT: String(port) },
      releasesUrl: api.url,
      checkOnStart: false,
      checkIntervalMs: 0,
      healthIntervalMs: 50,
      healthTimeoutMs: 5_000,
      shutdownTimeoutMs: 5_000,
      silentChild: true,
      log: () => {},
      logError: () => {},
    });
    activeLaunchers.push(launcher);

    await launcher.start();
    const result = await launcher.checkForUpdates();
    expect(result.outcome).toBe('sha-mismatch');

    // No switch happened
    expect(readCurrentState(rootDir).current).toBe('0.1.0');
    expect(existsSync(join(rootDir, 'versions', '0.2.0'))).toBe(false);
    // Downloaded files deleted
    expect(existsSync(join(rootDir, 'downloads', pkg.zipName))).toBe(false);
    expect(existsSync(join(rootDir, 'downloads', pkg.shaName))).toBe(false);

    // Status records error, old server still serving
    const status = readUpdateStatus(rootDir);
    expect(status?.state).toBe('error');
    expect(status?.current).toBe('0.1.0');
    expect(status?.error).toContain('SHA-256');

    const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string };
    expect(health.version).toBe('0.1.0');
  });

  it('rolls back from the 1.4.1 migration to 1.4.0 and marks failed release as rejected when health check fails', async () => {
    const rootDir = makeTempDir('home-rb-');
    const dataDir = makeTempDir('data-rb-');
    const assertPreserved = seedInstalledData(dataDir);
    const oldDb = new DatabaseSync(join(dataDir, 'hermes-sender.sqlite'));
    oldDb.exec(`
      DROP TABLE commercial_sync;
      ALTER TABLE leads_cache DROP COLUMN commercial_status;
      ALTER TABLE leads_cache DROP COLUMN jira_updated_at;
      ALTER TABLE send_log DROP COLUMN body;
      ALTER TABLE send_log DROP COLUMN finalization_pending;
      DROP TABLE webhook_outbox;
      DROP TABLE webhook_email_events;
      ALTER TABLE leads_cache DROP COLUMN jira_excerpt;
      ALTER TABLE queue DROP COLUMN retry_at;
      ALTER TABLE send_log DROP COLUMN subject;
      DELETE FROM __drizzle_migrations WHERE created_at >= 1797236764741;
    `);
    oldDb.close();
    const migration = readFileSync(new URL('../../drizzle/0007_empty_madame_web.sql', import.meta.url), 'utf8');
    const changed = join(dataDir, 'upgrade-verified');
    const zipOutDir = makeTempDir('zips-rb-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();

    installVersionDir(rootDir, '1.4.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '1.4.0', previous: null, rejected: [] }));

    const badPkg = buildPackageZip(zipOutDir, '1.4.1', { healthy: false, serverScript: `
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
const db = new DatabaseSync(join(process.env.HERMES_SENDER_DATA_DIR, 'hermes-sender.sqlite'));
db.exec(${JSON.stringify(migration)});
const row = db.prepare('SELECT message_id, subject FROM send_log').get();
if (row?.message_id === '<sent@example.test>' && row.subject === null) writeFileSync(${JSON.stringify(changed)}, 'migrated');
db.exec('DELETE FROM send_log; DELETE FROM leads_cache');
db.close();
process.exit(1);
` });
    const badZipUrl = api.addAsset(badPkg.zipName, readFileSync(badPkg.zipPath));
    const badShaUrl = api.addAsset(badPkg.shaName, badPkg.sha256Content);
    api.setRelease({
      tag_name: 'v1.4.1',
      assets: [
        { name: badPkg.zipName, browser_download_url: badZipUrl },
        { name: badPkg.shaName, browser_download_url: badShaUrl },
      ],
    });

    const launcher = createLauncher({
      rootDir,
      dataDir,
      port,
      env: { ...process.env, PORT: String(port), HERMES_SENDER_DATA_DIR: dataDir },
      releasesUrl: api.url,
      checkOnStart: false,
      checkIntervalMs: 0,
      healthIntervalMs: 50,
      healthTimeoutMs: 2_000,
      shutdownTimeoutMs: 5_000,
      silentChild: true,
      log: () => {},
      logError: () => {},
    });
    activeLaunchers.push(launcher);

    await launcher.start();
    const result = await launcher.checkForUpdates();
    expect(result.outcome).toBe('rolled-back');
    expect(readFileSync(changed, 'utf8')).toBe('migrated');
    const restoredDb = new DatabaseSync(join(dataDir, 'hermes-sender.sqlite'), { readOnly: true });
    expect(restoredDb.prepare("SELECT name FROM sqlite_master WHERE name = 'webhook_outbox'").get()).toBeUndefined();
    restoredDb.close();
    assertPreserved();

    // Back to 1.4.0 and 1.4.1 is rejected
    expect(readCurrentState(rootDir)).toEqual({
      current: '1.4.0',
      previous: null,
      rejected: ['1.4.1'],
    });
    const status = readUpdateStatus(rootDir);
    expect(status?.state).toBe('error');
    expect(status?.current).toBe('1.4.0');
    expect(status?.rejected).toEqual(['1.4.1']);
    expect(status?.error).toBe('la versione 1.4.1 non è partita: tornati alla 1.4.0');

    // Restored 1.4.0 is healthy again
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string };
    expect(health.version).toBe('1.4.0');

    // A second check against the same rejected release skips it
    const secondCheck = await launcher.checkForUpdates();
    expect(secondCheck.outcome).toBe('rejected');

    // A newer release 1.4.2 is installed despite 1.4.1 being rejected
    const goodPkg = buildPackageZip(zipOutDir, '1.4.2', { healthy: true });
    const goodZipUrl = api.addAsset(goodPkg.zipName, readFileSync(goodPkg.zipPath));
    const goodShaUrl = api.addAsset(goodPkg.shaName, goodPkg.sha256Content);
    api.setRelease({
      tag_name: 'v1.4.2',
      assets: [
        { name: goodPkg.zipName, browser_download_url: goodZipUrl },
        { name: goodPkg.shaName, browser_download_url: goodShaUrl },
      ],
    });

    const thirdCheck = await launcher.checkForUpdates();
    expect(thirdCheck.outcome).toBe('updated');
    expect(readCurrentState(rootDir)).toEqual({
      current: '1.4.2',
      previous: '1.4.0',
      rejected: ['1.4.1'],
    });
  });

  it('records latest without installing when autoUpdate is false', async () => {
    const rootDir = makeTempDir('home-noauto-');
    const dataDir = makeTempDir('data-noauto-');
    const zipOutDir = makeTempDir('zips-noauto-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();

    installVersionDir(rootDir, '0.1.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.1.0', previous: null, rejected: [] }));
    writeFileSync(join(dataDir, 'settings.json'), JSON.stringify({ autoUpdate: false }));

    const pkg = buildPackageZip(zipOutDir, '0.2.0');
    const zipUrl = api.addAsset(pkg.zipName, readFileSync(pkg.zipPath));
    const shaUrl = api.addAsset(pkg.shaName, pkg.sha256Content);
    api.setRelease({
      tag_name: 'v0.2.0',
      assets: [
        { name: pkg.zipName, browser_download_url: zipUrl },
        { name: pkg.shaName, browser_download_url: shaUrl },
      ],
    });

    const launcher = createLauncher({
      rootDir,
      dataDir,
      port,
      env: { ...process.env, PORT: String(port) },
      releasesUrl: api.url,
      checkOnStart: false,
      checkIntervalMs: 0,
      healthIntervalMs: 50,
      healthTimeoutMs: 5_000,
      shutdownTimeoutMs: 5_000,
      silentChild: true,
      log: () => {},
      logError: () => {},
    });
    activeLaunchers.push(launcher);

    await launcher.start();
    const result = await launcher.checkForUpdates();
    expect(result.outcome).toBe('auto-update-disabled');

    expect(readCurrentState(rootDir).current).toBe('0.1.0');
    expect(existsSync(join(rootDir, 'versions', '0.2.0'))).toBe(false);
    // No asset download happened
    expect(api.requests.some((r) => r.url.startsWith('/assets/'))).toBe(false);

    const status = readUpdateStatus(rootDir);
    expect(status?.state).toBe('idle');
    expect(status?.latest).toBe('0.2.0');
    expect(status?.autoUpdate).toBe(false);
    expect(status?.error).toBeNull();
  });

  it('writes an error status when the release has no Windows package', async () => {
    const rootDir = makeTempDir('home-noasset-');
    const dataDir = makeTempDir('data-noasset-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();

    installVersionDir(rootDir, '0.1.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.1.0', previous: null, rejected: [] }));

    api.setRelease({
      tag_name: 'v0.2.0',
      assets: [
        { name: 'hermes-sender-v0.2.0-linux-x64.zip', browser_download_url: `${api.baseUrl}/assets/nope.zip` },
      ],
    });

    const launcher = createLauncher({
      rootDir,
      dataDir,
      port,
      nodeVersion: '26.15.0',
      env: { ...process.env, PORT: String(port) },
      releasesUrl: api.url,
      checkOnStart: false,
      checkIntervalMs: 0,
      healthIntervalMs: 50,
      healthTimeoutMs: 5_000,
      shutdownTimeoutMs: 5_000,
      silentChild: true,
      log: () => {},
      logError: () => {},
    });
    activeLaunchers.push(launcher);

    await launcher.start();
    const result = await launcher.checkForUpdates();
    expect(result.outcome).toBe('no-asset');

    const status = readUpdateStatus(rootDir);
    expect(status?.state).toBe('error');
    expect(status?.error).toBe('nessun pacchetto per Windows nella versione 0.2.0');
    expect(readCurrentState(rootDir).current).toBe('0.1.0');
  });

  it('refuses to update when the running Node is older than 26', async () => {
    const rootDir = makeTempDir('home-oldnode-');
    const dataDir = makeTempDir('data-oldnode-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();

    installVersionDir(rootDir, '0.1.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.1.0', previous: null, rejected: [] }));

    api.setRelease({
      tag_name: 'v0.2.0',
      assets: [
        { name: 'hermes-sender-v0.2.0-win-x64.zip', browser_download_url: `${api.baseUrl}/assets/nope.zip` },
      ],
    });

    const launcher = createLauncher({
      rootDir,
      dataDir,
      port,
      nodeVersion: '20.11.0',
      env: { ...process.env, PORT: String(port) },
      releasesUrl: api.url,
      checkOnStart: false,
      checkIntervalMs: 0,
      healthIntervalMs: 50,
      healthTimeoutMs: 5_000,
      shutdownTimeoutMs: 5_000,
      silentChild: true,
      log: () => {},
      logError: () => {},
    });
    activeLaunchers.push(launcher);

    await launcher.start();
    const result = await launcher.checkForUpdates();
    expect(result.outcome).toBe('unsupported-node');

    const status = readUpdateStatus(rootDir);
    expect(status?.state).toBe('error');
    expect(status?.error).toBe('Node 20.11.0 non è supportato: serve Node 26 o successivo');
    expect(readCurrentState(rootDir).current).toBe('0.1.0');
  });

  it('keeps running on network errors, prevents concurrent checks, and responds to IPC check-updates', async () => {
    const rootDir = makeTempDir('home-net-');
    const dataDir = makeTempDir('data-net-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();

    installVersionDir(rootDir, '0.1.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.1.0', previous: null, rejected: [] }));

    // Simulate HTTP 503 on releases API
    api.setRelease(null, 503);

    const launcher = createLauncher({
      rootDir,
      dataDir,
      port,
      env: { ...process.env, PORT: String(port) },
      releasesUrl: api.url,
      checkOnStart: false,
      checkIntervalMs: 0,
      healthIntervalMs: 50,
      healthTimeoutMs: 5_000,
      shutdownTimeoutMs: 5_000,
      silentChild: true,
      log: () => {},
      logError: () => {},
    });
    activeLaunchers.push(launcher);

    await launcher.start();

    // Concurrent calls: second must be skipped
    const [r1, r2] = await Promise.all([launcher.checkForUpdates(), launcher.checkForUpdates()]);
    expect(r1.outcome).toBe('network-error');
    expect(r2.outcome).toBe('skipped');
    expect(r2.reason).toBe('in-progress');

    // App is still running despite network failure
    const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string };
    expect(health.version).toBe('0.1.0');

    // Now make releases API return 0.1.0 and trigger check via child IPC
    api.setRelease({ tag_name: 'v0.1.0', assets: [] }, 200);
    const reqsBefore = api.requests.length;
    await fetch(`http://127.0.0.1:${port}/trigger-check`, { method: 'POST' });

    // Wait briefly for IPC-triggered check to complete
    const deadline = Date.now() + 3_000;
    while (Date.now() < deadline) {
      const st = readUpdateStatus(rootDir);
      if (api.requests.length > reqsBefore && st?.state === 'idle' && st?.latest === '0.1.0') break;
      await new Promise((r) => setTimeout(r, 30));
    }
    const statusAfterIpc = readUpdateStatus(rootDir);
    expect(statusAfterIpc?.state).toBe('idle');
    expect(statusAfterIpc?.latest).toBe('0.1.0');
  });

  it('restarts crashed server and gives up after 3 crashes in the crash window', async () => {
    const rootDir = makeTempDir('home-crash-');
    const dataDir = makeTempDir('data-crash-');
    const port = await getFreePort();

    installVersionDir(rootDir, '0.1.0', { healthy: false });
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.1.0', previous: null, rejected: [] }));

    let giveUpReason: string | null = null;
    const giveUpPromise = new Promise<string>((resolve) => {
      const launcher = createLauncher({
        rootDir,
        dataDir,
        port,
        env: { ...process.env, PORT: String(port) },
        checkOnStart: false,
        checkIntervalMs: 0,
        healthIntervalMs: 25,
        healthTimeoutMs: 500,
        restartDelayMs: 50,
        crashWindowMs: 10 * 60 * 1000,
        maxCrashes: 3,
        silentChild: true,
        log: () => {},
        logError: () => {},
        onGiveUp: (reason) => {
          giveUpReason = reason;
          resolve(reason);
        },
      });
      activeLaunchers.push(launcher);
      void launcher.start();
    });

    const reason = await giveUpPromise;
    expect(giveUpReason).toBe(reason);
    expect(reason).toContain('3 volte');
    const status = readUpdateStatus(rootDir);
    expect(status?.state).toBe('error');
    expect(status?.error).toContain('3 volte');
  });

  it('runs standalone via node launcher/launcher.mjs using env overrides', async () => {
    expect(isDirectExecution('file:///C:/WebDev/lead-outreach/launcher/launcher.mjs', 'c:\\WebDev\\lead-outreach\\launcher\\launcher.mjs', 'win32')).toBe(true);
    expect(isDirectExecution('file:///C:/WebDev/lead-outreach/launcher/launcher.mjs', 'c:\\other\\file.mjs', 'win32')).toBe(false);

    const rootDir = makeTempDir('home-cli-');
    const dataDir = makeTempDir('data-cli-');
    const port = await getFreePort();
    const api = await startFakeReleaseServer();
    api.setRelease({ tag_name: 'v0.1.0', assets: [] });

    installVersionDir(rootDir, '0.1.0');
    writeFileSync(join(rootDir, 'current.json'), JSON.stringify({ current: '0.1.0', previous: null, rejected: [] }));

    const launcherScript = join(process.cwd(), 'launcher', 'launcher.mjs');
    const child = spawn(process.execPath, [launcherScript], {
      env: {
        ...process.env,
        PORT: String(port),
        HERMES_SENDER_HOME: rootDir,
        HERMES_SENDER_DATA_DIR: dataDir,
        HERMES_SENDER_RELEASES_URL: api.url,
        NODE_ENV: 'test',
      },
      stdio: 'ignore',
    });

    try {
      const deadline = Date.now() + 8_000;
      let statusReady = false;
      while (Date.now() < deadline) {
        const st = readUpdateStatus(rootDir);
        if (st?.checkedAt && st.state === 'idle' && st.latest === '0.1.0') {
          statusReady = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }
      expect(statusReady).toBe(true);
      const health = (await (await fetch(`http://127.0.0.1:${port}/api/health`)).json()) as { version: string };
      expect(health.version).toBe('0.1.0');
    } finally {
      child.kill();
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        child.once('exit', () => resolve());
        setTimeout(resolve, 2_000);
      });
    }
  });
});
