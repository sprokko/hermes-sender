import { describe, expect, it } from 'vitest';
import { jiraContentText, prepareJiraContent } from '../../../src/server/jira/content.js';
import { parseLead } from '../../../src/server/jira/leads.js';
import type { JiraClient } from '../../../src/server/jira/client.js';
import { spaceConfigSchema } from '../../../src/shared/schemas.js';

const cfg = () => spaceConfigSchema.parse({ spaceKey: 'XX', company: 'Test company', mailbox: 'sender@example.test', defaultLanguage: 'it', offer: '', preparationMode: 'jira',
  fieldMap: { email: 'email', outreachStatus: 'status', nextSendAt: 'next', threadIds: 'thread', draftState: 'status', emailBody: 'body', emailSubject: 'subject' },
  jiraContent: { subjectMode: 'field', optOutLine: 'Stop.' }, signatureHtml: '<b>Signature</b>' });
const client = {} as JiraClient; // First email preparation must never call Jira, SMTP or AI.
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

describe('literal Jira content', () => {
  it('preserves string contents including whitespace, language and placeholders', () => {
    expect(jiraContentText('  Texto {nome}\n\nOtra línea.  ')).toBe('  Texto {nome}\n\nOtra línea.  ');
    expect(jiraContentText(' \n')).toBeUndefined();
    expect(jiraContentText(null)).toBeUndefined();
  });
  it('reads ADF paragraphs, hard breaks, inline marks, lists, and code without joining words', () => {
    expect(jiraContentText({ type: 'doc', version: 1, content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Hola', marks: [{ type: 'strong' }] }, { type: 'hardBreak' }, { type: 'text', text: 'Mundo' }] },
      { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('Uno')] }, { type: 'listItem', content: [paragraph('Dos')] }] },
      { type: 'codeBlock', content: [{ type: 'text', text: '{literal}' }] },
    ] })).toBe('Hola\nMundo\n\n- Uno\n- Dos\n\n{literal}');
  });
  it('rejects unsupported rich content instead of sending a partial text', () => {
    expect(() => jiraContentText({ type: 'doc', content: [paragraph('Start'), { type: 'mediaSingle' }] })).toThrow(/non supportato/);
    expect(jiraContentText({ type: 'doc', content: [] })).toBeUndefined();
  });
  it('maps arbitrary project fields and reads ADF without requiring an AI provider', async () => {
    const config = cfg();
    const lead = parseLead('XX', 'XX-1', { email: 'lead@example.test', status: { value: 'da contattare' }, body: { type: 'doc', content: [paragraph('Original')] }, subject: 'Literal {azienda}' }, config)!;
    const result = await prepareJiraContent(client, config, lead, 'first', 'Sender');
    expect(result).toEqual({ subject: 'Literal {azienda}', text: 'Original\n\nSignature\n\nStop.' });
  });
  it('does not duplicate a signature or opt-out already present, including CRLF text', async () => {
    const config = cfg();
    const text = 'Original\r\n\r\nSignature\r\n\r\nStop.';
    const result = await prepareJiraContent(client, config, { issueKey: 'XX-1', spaceKey: 'XX', email: 'lead@example.test', status: 'da contattare', threadIds: [], emailBody: text, emailSubject: 'Subject' }, 'first', 'Sender');
    expect(result.text).toBe(text);
  });
  it.each(['', '  ', 'injected\r\nBcc: other@example.test'])('blocks missing or invalid subjects: %j', async (subject) => {
    const config = cfg();
    config.jiraContent = { ...config.jiraContent, subjectMode: 'fixed', fixedSubject: subject };
    await expect(prepareJiraContent(client, config, { issueKey: 'XX-1', spaceKey: 'XX', email: 'lead@example.test', status: 'da contattare', threadIds: [], emailBody: 'Text' }, 'first', 'Sender')).rejects.toThrow(/Oggetto/);
  });
  it('defaults legacy configurations to AI without losing their mappings', () => {
    const legacy: Record<string, unknown> = { ...cfg() };
    delete legacy.preparationMode;
    delete legacy.jiraContent;
    const parsed = spaceConfigSchema.parse(legacy);
    expect(parsed.preparationMode).toBe('ai');
    expect(parsed.fieldMap).toEqual(legacy.fieldMap);
  });
});

it('reads legacy string and ADF thread IDs identically', async () => {
  const { readThreadIds } = await import('../../../src/server/jira/leads.js');
  const plain = '<first@example.test>\n<followup@example.test>';
  expect(readThreadIds(plain)).toEqual(['<first@example.test>', '<followup@example.test>']);
  expect(readThreadIds({ type: 'doc', version: 1, content: [paragraph('<first@example.test>'), paragraph('<followup@example.test>')] })).toEqual(readThreadIds(plain));
});

it('keeps link destinations when converting ADF to email text', () => {
  expect(jiraContentText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Catalogo', marks: [{ type: 'link', attrs: { href: 'https://example.test/catalog' } }] }] }] })).toBe('Catalogo (https://example.test/catalog)');
});
