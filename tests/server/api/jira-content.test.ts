import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { http, HttpResponse } from 'msw';
import { readSpaceConfig } from '../../../src/server/jira/space-config.js';
import { BASE, makeHarness, server, testConfig } from './harness.js';
import { textToAdf } from '../../../src/server/jira/adf.js';

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('Jira content configuration and preview', () => {
  it('updates existing mappings additively and switches both ways without touching credentials or local settings', async () => {
    const h = await makeHarness();
    const original = testConfig({ signatureHtml: '<b>Signature</b>', offer: 'Existing offer' });
    h.seedSpace(original);
    await h.secrets.set('jira-token', 'synthetic-token');
    const settings = structuredClone(h.settings.current);
    const changed = await h.inject('PUT', '/api/spaces/LO/config', { preparationMode: 'jira', jiraContent: { subjectMode: 'fixed', fixedSubject: 'Test subject' }, fieldMap: { emailBody: 'customfield_51', followup1Body: 'customfield_52', followup2Body: 'customfield_53', emailSubject: 'customfield_54' } });
    expect(changed.status).toBe(200);
    expect(changed.json.config.fieldMap).toEqual({ ...original.fieldMap, emailBody: 'customfield_51', followup1Body: 'customfield_52', followup2Body: 'customfield_53', emailSubject: 'customfield_54' });
    expect(changed.json.config.signatureHtml).toBe(original.signatureHtml);
    expect(changed.json.config.limits).toEqual(original.limits);
    const back = await h.inject('PUT', '/api/spaces/LO/config', { preparationMode: 'ai' });
    expect(back.status).toBe(200);
    expect(back.json.config.preparationMode).toBe('ai');
    expect(back.json.config.fieldMap).toEqual(changed.json.config.fieldMap);
    expect(h.settings.current).toEqual(settings);
    expect(await h.secrets.get('jira-token')).toBe('synthetic-token');
    expect(h.prompts).toEqual([]);
  });
  it('allows clearing optional mappings but rejects removing required fields or unknown names', async () => {
    const h = await makeHarness();
    h.seedSpace(testConfig({ fieldMap: { ...testConfig().fieldMap, emailBody: 'customfield_51' } }));
    expect((await h.inject('PUT', '/api/spaces/LO/config', { fieldMap: { emailBody: null } })).status).toBe(200);
    expect((await readSpaceConfig(h.client, 'LO'))?.fieldMap.emailBody).toBeUndefined();
    expect((await h.inject('PUT', '/api/spaces/LO/config', { fieldMap: { email: null } })).status).toBe(400);
    expect((await h.inject('PUT', '/api/spaces/LO/config', { fieldMap: { typo: 'something' } })).status).toBe(400);
    expect((await readSpaceConfig(h.client, 'LO'))?.fieldMap.email).toBe(testConfig().fieldMap.email);
  });
  it('previews current Jira fields with signature and opt-out, without writing or creating jobs', async () => {
    const h = await makeHarness();
    h.seedSpace(testConfig({ preparationMode: 'jira', signatureHtml: '<b>Signature</b>', jiraContent: { subjectMode: 'field', fixedSubject: '', optOutLine: 'Reply STOP.' }, fieldMap: { ...testConfig().fieldMap, emailBody: 'customfield_51', emailSubject: 'customfield_54' } }));
    const { key } = h.seedLead({ status: 'da contattare' });
    Object.assign(h.fake.find(key)!.fields, { customfield_51: textToAdf('Hola {nome}\nTexto de prueba.'), customfield_54: 'Propuesta' });
    const before = structuredClone(h.fake.issues);
    const res = await h.inject('GET', `/api/spaces/LO/leads/${key}/preview?kind=first`);
    expect(res.status).toBe(200);
    expect(res.json.subject).toBe('Propuesta');
    expect(res.json.text).toBe('Hola {nome}\n\nTexto de prueba.\n\nSignature\n\nReply STOP.');
    expect(res.json.html).toContain('<b>Signature</b>');
    expect(h.fake.issues).toEqual(before);
    expect(h.jobs.list()).toEqual([]);
    expect(h.prompts).toEqual([]);
  });
  it('reports absent content and refuses cross-project previews or AI rewrites in Jira mode', async () => {
    const h = await makeHarness();
    h.seedSpace(testConfig({ preparationMode: 'jira' }));
    const { key } = h.seedLead({ status: 'da contattare' });
    const res = await h.inject('GET', `/api/spaces/LO/leads/${key}/preview`);
    expect(res.status).toBe(409);
    expect(res.json.error).toBe('jira-content-missing');
    expect((await h.inject('GET', '/api/spaces/LO/leads/XX-1/preview')).status).toBe(400);
    expect((await h.inject('POST', '/api/spaces/LO/templates/generate', { kind: 'first', language: 'it' })).status).toBe(409);
    expect(h.jobs.list()).toHaveLength(0);
    expect(h.prompts).toHaveLength(0);
  });
  it('marks fields available in the selected project and gracefully falls back when metadata is forbidden', async () => {
    const h = await makeHarness();
    const f1 = h.fake.addField('Available', 'text');
    const f2 = h.fake.addField('Other project', 'text');
    server.use(
      http.get(`${BASE}/rest/api/3/issue/createmeta/LO/issuetypes`, () => HttpResponse.json({ issueTypes: [{ id: '1' }], total: 1 })),
      http.get(`${BASE}/rest/api/3/issue/createmeta/LO/issuetypes/1`, () => HttpResponse.json({ fields: [{ fieldId: f1.id }], total: 1 })),
    );
    const res = await h.inject('GET', '/api/setup/fields?project=LO');
    expect(res.status).toBe(200);
    expect(res.json.fields.find((f: { id: string }) => f.id === f1.id).projectAvailable).toBe(true);
    expect(res.json.fields.find((f: { id: string }) => f.id === f2.id).projectAvailable).toBe(false);
    server.use(http.get(`${BASE}/rest/api/3/issue/createmeta/LO/issuetypes`, () => new HttpResponse(null, { status: 403 })));
    const fallback = await h.inject('GET', '/api/setup/fields?project=LO');
    expect(fallback.status).toBe(200);
    expect(fallback.json.fields.every((f: { projectAvailable: null }) => f.projectAvailable === null)).toBe(true);
  });
});

it('rejects whitespace-only opt-out text and multiline fixed subjects without modifying saved configuration', async () => {
  const h = await makeHarness();
  h.seedSpace();
  for (const jiraContent of [{ optOutLine: '   ' }, { subjectMode: 'fixed', fixedSubject: 'Line\nBcc: other@example.test' }]) {
    expect((await h.inject('PUT', '/api/spaces/LO/config', { jiraContent })).status).toBe(400);
  }
  expect((await readSpaceConfig(h.client, 'LO'))?.preparationMode).toBe('ai');
});
