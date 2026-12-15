import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../../src/server/app.js';
import { createMockApp, type MockApp } from '../../../src/server/mock/index.js';
import { readSpaceConfig, readExclusions, addExclusion } from '../../../src/server/jira/space-config.js';
import { readSchedule } from '../../../src/server/scheduler/controls.js';
import { readThreadIds } from '../../../src/server/jira/leads.js';
import { readActivityWithText } from '../../../src/server/jira/activity.js';
import { jiraContentText } from '../../../src/server/jira/content.js';
import { sendLog } from '../../../src/server/db/schema.js';

let mock: MockApp;
let app: FastifyInstance;
const headers = { host: '127.0.0.1:4780' };
async function request(method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) {
  const res = await app.inject({ method, url: `/api${url}`, headers, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, json: res.json() };
}
const base = '/spaces/SOICOM/leads/SOICOM-2';
beforeEach(async () => { mock = await createMockApp(); app = await buildApp(mock.deps); });
afterEach(async () => { await app.close(); await mock.stop(); });

describe('1.4.2 simulated SOICOM / Tommaso Prova and second project', () => {
  it('uses project-specific field/status IDs and a different mailbox, language and follow-up interval', async () => {
    const client = mock.deps.jira();
    const a = (await readSpaceConfig(client, 'SOICOM'))!;
    const b = (await readSpaceConfig(client, 'HCASA'))!;
    expect(a.fieldMap.email).not.toBe(b.fieldMap.email);
    expect(a.mailbox).not.toBe(b.mailbox);
    expect(a.defaultLanguage).not.toBe(b.defaultLanguage);
    expect(a.limits.followUpDays).toEqual([3, 7]);
    const sa = (await request('GET', '/spaces/SOICOM/commercial-statuses')).json.statuses;
    const sb = (await request('GET', '/spaces/HCASA/commercial-statuses')).json.statuses;
    expect(sa[0].name).toBe('Oportunidad'); expect(sb[0].name).toBe('Nuovo'); expect(sa[0].id).not.toBe(sb[0].id);
    const lead = (await request('GET', `${base}/edit`)).json.lead;
    expect(lead.firstName).toBe('Tommaso Prova');
  });
  it('writes all editable content to the mapped Jira fields and refreshes the cache', async () => {
    const detail = (await request('GET', `${base}/edit`)).json;
    const response = await request('PUT', `${base}/edit`, { revision: detail.revision, emailSubject: 'Nuovo oggetto', emailBody: 'Testo prima\nSeconda riga', followup1Body: 'Primo seguito', followup2Body: 'Secondo seguito', nextSendAt: '2026-12-21T09:00:00.000Z' });
    expect(response.status).toBe(200);
    const cfg = (await readSpaceConfig(mock.deps.jira(), 'SOICOM'))!;
    const issue = await mock.deps.jira().getIssue('SOICOM-2', Object.values(cfg.fieldMap));
    expect(issue.fields[cfg.fieldMap.emailSubject!]).toBe('Nuovo oggetto');
    expect(jiraContentText(issue.fields[cfg.fieldMap.emailBody!])).toBe('Testo prima\nSeconda riga');
    expect(jiraContentText(issue.fields[cfg.fieldMap.followup1Body!])).toBe('Primo seguito');
    expect(jiraContentText(issue.fields[cfg.fieldMap.followup2Body!])).toBe('Secondo seguito');
    expect(issue.fields[cfg.fieldMap.nextSendAt]).toBe('2026-12-21T09:00:00.000Z');
    expect((await request('GET', '/spaces/SOICOM/leads')).json.leads.find((l: { issueKey: string }) => l.issueKey === 'SOICOM-2').nextSendAt).toBe('2026-12-21T09:00:00.000Z');
  });
  it('rejects stale edits and preserves the newer Jira text', async () => {
    const detail = (await request('GET', `${base}/edit`)).json;
    await mock.deps.jira().updateFields('SOICOM-2', { [detail.fieldMap.emailBody]: 'Modifica esterna più recente' });
    const response = await request('PUT', `${base}/edit`, { revision: detail.revision, emailBody: 'Testo vecchio' });
    expect(response.status).toBe(409); expect(response.json.error).toBe('jira-conflict');
    expect(jiraContentText((await mock.deps.jira().getIssue('SOICOM-2', [])).fields[detail.fieldMap.emailBody])).toBe('Modifica esterna più recente');
  });
  it('commercial changes use a live transition and never approve, schedule or send mail', async () => {
    const detail = (await request('GET', `${base}/edit`)).json;
    const transition = detail.transitions.find((t: { to: { name: string } }) => t.to.name === 'Caliente');
    expect((await request('PUT', `${base}/edit`, { revision: detail.revision, commercialStatusId: transition.to.id })).status).toBe(200);
    expect((await readSchedule(mock.deps.jira(), 'SOICOM')).size).toBe(0);
    expect(await mock.deps.jira().getProperty('SOICOM-2', 'lead-outreach.first-approval')).toBeNull();
    expect(mock.deps.db.select().from(sendLog).all().filter((r) => r.issueKey === 'SOICOM-2')).toEqual([]);
  });
  it('serializes competing commercial edits and rejects the second stale revision without sending', async () => {
    const detail = (await request('GET', `${base}/edit`)).json;
    const targets = detail.transitions.filter((t: { to?: { id: string } }) => t.to && t.to.id !== detail.lead.commercialStatus?.id).slice(0, 2);
    const responses = await Promise.all(targets.map((t: { to: { id: string } }) => request('PUT', `${base}/edit`, { revision: detail.revision, commercialStatusId: t.to.id })));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await readSchedule(mock.deps.jira(), 'SOICOM')).toHaveProperty('size', 0);
    expect(mock.deps.db.select().from(sendLog).all().filter((r) => r.issueKey === 'SOICOM-2')).toEqual([]);
  });
  it('approves new first contacts separately from AI replies, bound to the exact preview', async () => {
    const cfg = (await readSpaceConfig(mock.deps.jira(), 'SOICOM'))!;
    await mock.deps.jira().updateFields('SOICOM-2', { [cfg.fieldMap.nextSendAt]: '2027-01-20T09:00:00.000Z' });
    const detail = (await request('GET', `${base}/edit`)).json;
    const preview = (await request('GET', `${base}/preview?kind=first`)).json;
    const response = await request('POST', '/spaces/SOICOM/leads/approve-first', { leads: [{ issueKey: 'SOICOM-2', revision: detail.revision, confirmation: preview.confirmation }] });
    expect(response.json.results).toEqual([{ issueKey: 'SOICOM-2', ok: true }]);
    expect(await mock.deps.jira().getProperty('SOICOM-2', 'lead-outreach.first-approval')).toMatchObject({ confirmation: preview.confirmation });
    expect((await request('GET', '/spaces/SOICOM/leads/scheduling')).json.items.some((i: { issueKey: string }) => i.issueKey === 'SOICOM-2')).toBe(true);
    expect(await mock.deps.jira().getProperty('SOICOM-2', 'lead-outreach.draft')).toBeNull();
    expect((await mock.deps.jira().getIssue('SOICOM-2', [])).fields[cfg.fieldMap.nextSendAt]).toBe('2027-01-20T09:00:00.000Z');
  });
  it('reports individual bulk failures without approving an AI conversation or a lead from another project', async () => {
    const detail = (await request('GET', `${base}/edit`)).json;
    const preview = (await request('GET', `${base}/preview?kind=first`)).json;
    const response = await request('POST', '/spaces/SOICOM/leads/approve-first', { leads: [
      { issueKey: 'SOICOM-2', revision: detail.revision, confirmation: preview.confirmation },
      { issueKey: 'SOICOM-7', revision: detail.revision, confirmation: preview.confirmation },
      { issueKey: 'HCASA-2', revision: detail.revision, confirmation: preview.confirmation },
    ] });
    expect(response.json.results.map((r: { ok: boolean }) => r.ok)).toEqual([true, false, false]);
  });
  it('recovers a follow-up with valid original history but no date, preserving Message-IDs and comments', async () => {
    const path = '/spaces/SOICOM/leads/SOICOM-3';
    const client = mock.deps.jira(); const cfg = (await readSpaceConfig(client, 'SOICOM'))!;
    const before = await client.getIssue('SOICOM-3', []); const history = await readActivityWithText(client, 'SOICOM-3');
    expect(before.fields[cfg.fieldMap.nextSendAt]).toBeUndefined();
    const preview = (await request('GET', `${path}/preview?kind=followup1`)).json;
    expect(preview.subject).toBe('Propuesta original');
    expect((await request('POST', `${path}/activate`, { kind: 'followup1', confirmation: preview.confirmation, dueAt: '2026-12-22T09:00:00.000Z' })).status).toBe(200);
    const after = await client.getIssue('SOICOM-3', []);
    expect(readThreadIds(after.fields[cfg.fieldMap.threadIds])).toEqual(readThreadIds(before.fields[cfg.fieldMap.threadIds]));
    expect(await readActivityWithText(client, 'SOICOM-3')).toEqual(history);
    expect((await request('GET', '/spaces/SOICOM/leads/scheduling')).json.items.some((i: { issueKey: string; kind: string }) => i.issueKey === 'SOICOM-3' && i.kind === 'followup1')).toBe(true);
  });
  it.each(['SOICOM-5', 'SOICOM-7', 'SOICOM-9'])('cannot reactivate protected lead %s or change Outreach to bypass its protections', async (issueKey) => {
    const path = `/spaces/SOICOM/leads/${issueKey}`;
    const detail = (await request('GET', `${path}/edit`)).json;
    const response = await request('POST', `${path}/activate`, { kind: 'first', confirmation: 'a'.repeat(64), dueAt: '2026-12-22T09:00:00.000Z' });
    expect(response.status).toBe(409);
    expect((await request('PUT', `${path}/edit`, { revision: detail.revision, status: 'da contattare' })).status).toBe(409);
    expect((await request('PUT', `${path}/schedule`, { action: 'suspend', value: false })).status).toBe(409);
  });
  it('honors exclusions even if Outreach has been manually reset to da contattare', async () => {
    await addExclusion(mock.deps.jira(), 'SOICOM', { address: 'test-0@example.test', reason: 'unsubscribe', at: new Date().toISOString() });
    const preview = (await request('GET', `${base}/preview?kind=first`)).json;
    expect((await request('POST', `${base}/activate`, { kind: 'first', confirmation: preview.confirmation, dueAt: '2026-12-22T09:00:00.000Z' })).status).toBe(409);
    expect(await readExclusions(mock.deps.jira(), 'SOICOM')).toHaveLength(1);
  });
  it('returns evidence and explicitly reports a missing reason', async () => {
    expect((await request('GET', `${base}/status-info`)).json.reason).toMatch(/non disponibile/);
    const error = (await request('GET', '/spaces/SOICOM/leads/SOICOM-6/status-info')).json;
    expect(error.error).toContain('SMTP'); expect(error.reason).toContain('Invio non confermato');
    expect(error.at).toBeTruthy();
  });
  it('copies portable configuration without mailbox, credentials, IDs, queue, history, exclusions or leases', async () => {
    const template = (await request('GET', '/spaces/SOICOM/config-template')).json.template;
    for (const key of ['mailbox', 'fieldMap', 'commercialWorkflow', 'workflowTransitions', 'autoMode', 'spaceKey', 'paused', 'mailboxPaused']) expect(template).not.toHaveProperty(key);
    const client = mock.deps.jira(); const before = (await readSpaceConfig(client, 'HCASA'))!;
    const result = await request('PUT', '/spaces/HCASA/config', template);
    expect(result.status).toBe(200); expect(result.json.config.mailbox).toBe(before.mailbox); expect(result.json.config.fieldMap).toEqual(before.fieldMap);
    expect(result.json.config.limits.followUpDays).toEqual([3, 7]);
  });
  it('sync is exclusive, refreshes external Jira changes, records success and never invokes SMTP', async () => {
    const count = mock.deps.db.select().from(sendLog).all().length;
    const detail = (await request('GET', `${base}/edit`)).json;
    await mock.deps.jira().updateFields('SOICOM-2', { [detail.fieldMap.emailSubject]: 'Oggetto cambiato in Jira' });
    expect((await request('POST', '/spaces/SOICOM/sync', {})).status).toBe(200);
    expect((await request('GET', `${base}/edit`)).json.lead.emailSubject).toBe('Oggetto cambiato in Jira');
    const success = (await request('GET', '/spaces/SOICOM/sync')).json.lastSuccessAt;
    expect(success).toBeTruthy();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mock.deps.runtime.synchronize = vi.fn(async () => gate);
    const first = request('POST', '/spaces/SOICOM/sync', {});
    await vi.waitFor(() => expect(mock.deps.runtime.synchronize).toHaveBeenCalledOnce());
    expect((await request('POST', '/spaces/SOICOM/sync', {})).status).toBe(409);
    release(); await first;
    mock.deps.runtime.synchronize = async () => { throw new Error('IMAP unavailable'); };
    expect((await request('POST', '/spaces/SOICOM/sync', {})).status).toBe(500);
    expect((await request('GET', '/spaces/SOICOM/sync')).json.busy).toBe(false);
    expect(mock.deps.db.select().from(sendLog).all()).toHaveLength(count);
  });
  it('connects existing project fields for a team-managed project without creating fields, screens or a config issue', async () => {
    const client = mock.deps.jira();
    const cfg = (await readSpaceConfig(client, 'HHR'))!;
    vi.spyOn(client, 'getSpace').mockResolvedValue({ key: 'HHR', id: '11', name: 'Team project', style: 'next-gen', simplified: true });
    const create = vi.spyOn(client, 'createField'); const screen = vi.spyOn(client, 'addScreenTabField'); const issue = vi.spyOn(client, 'createIssue');
    const body = { confirm: true, configIssueKey: 'HHR-1', company: cfg.company, mailbox: cfg.mailbox, defaultLanguage: cfg.defaultLanguage, fieldMap: cfg.fieldMap };
    const result = await request('POST', '/setup/spaces/HHR/connect-existing', body);
    expect(result.status).toBe(200); expect(result.json.config.paused).toBe(true); expect(result.json.config.fieldMap).toEqual(cfg.fieldMap);
    expect(create).not.toHaveBeenCalled(); expect(screen).not.toHaveBeenCalled(); expect(issue).not.toHaveBeenCalled();
    expect((await request('POST', '/setup/spaces/HHR/connect-existing', { ...body, fieldMap: { ...cfg.fieldMap, email: 'unknown-field' } })).status).toBe(400);
    expect((await request('POST', '/setup/spaces/HHR/connect-existing', { ...body, configIssueKey: 'SOICOM-1' })).status).toBe(400);
  });

  it('distinguishes an uncontacted da approvare lead from an AI reply draft', async () => {
    const client = mock.deps.jira(); const cfg = (await readSpaceConfig(client, 'SOICOM'))!;
    await client.updateFields('SOICOM-2', { [cfg.fieldMap.outreachStatus]: { value: 'da approvare' } });
    const detail = (await request('GET', `${base}/edit`)).json;
    const preview = (await request('GET', `${base}/preview?kind=first`)).json;
    const result = await request('POST', '/spaces/SOICOM/leads/approve-first', { leads: [{ issueKey: 'SOICOM-2', revision: detail.revision, confirmation: preview.confirmation }] });
    expect(result.json.results).toEqual([{ issueKey: 'SOICOM-2', ok: true }]);
    expect((await client.getIssue('SOICOM-2', [])).fields[cfg.fieldMap.outreachStatus]).toEqual({ value: 'da contattare' });
    expect(await client.getProperty('SOICOM-2', 'lead-outreach.draft')).toBeNull();
  });

});
