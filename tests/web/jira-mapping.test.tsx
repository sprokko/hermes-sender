// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JiraMapping } from '../../src/web/components/JiraMapping';
import { spaceConfigSchema } from '../../src/shared/schemas';
import { mockFetch, type Call } from './fetch-mock';

const cfg = () => spaceConfigSchema.parse({ spaceKey: 'XX', company: 'Test', mailbox: 'sender@example.test', defaultLanguage: 'it', offer: 'Existing offer', fieldMap: { email: 'email', firstName: 'first', outreachStatus: 'status', nextSendAt: 'next', threadIds: 'thread', draftState: 'status' } });
const fields = [
  { id: 'email', name: 'Lead email', projectAvailable: true },
  { id: 'body', name: 'Commercial text', projectAvailable: true },
  { id: 'follow1', name: 'Follow-up 1', projectAvailable: true },
  { id: 'follow2', name: 'Follow-up 2', projectAvailable: true },
  { id: 'subject', name: 'Email subject', projectAvailable: true },
];
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
function selectField(label: string, search: string) {
  const input = screen.getByRole('combobox', { name: label });
  fireEvent.change(input, { target: { value: search } });
  fireEvent.keyDown(input, { key: 'Enter' });
}

describe('project email preparation settings', () => {
  it('keeps saved IDs visible, saves optional deletion and enables Jira mode with an explicit fixed subject', async () => {
    const config = cfg();
    const onSaved = vi.fn();
    const { calls } = mockFetch({
      'GET /api/setup/fields?project=XX': { fields },
      'PUT /api/spaces/XX/config': (c: Call) => ({ config: { ...config, ...(c.body as object) } }),
    });
    render(<JiraMapping cfg={config} onSaved={onSaved} />);
    expect((await screen.findByRole('combobox', { name: /Email del lead/ }) as HTMLInputElement).value).toBe('Lead email (email)');
    expect((screen.getByRole('combobox', { name: 'Nome' }) as HTMLInputElement).value).toBe('first');
    fireEvent.change(screen.getByLabelText('Modalità di preparazione'), { target: { value: 'jira' } });
    fireEvent.change(screen.getByLabelText('Modalità oggetto'), { target: { value: 'fixed' } });
    fireEvent.change(screen.getByLabelText('Oggetto fisso'), { target: { value: 'Propuesta' } });
    selectField('Testo della prima email', 'body');
    selectField('Testo del primo follow-up', 'follow1');
    selectField('Testo del secondo follow-up', 'follow2');
    fireEvent.click(screen.getByRole('button', { name: 'Cancella selezione settings-map-firstName' }));
    fireEvent.click(screen.getByRole('button', { name: 'Salva modalità e mappatura' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    const patch = calls.find((c) => c.method === 'PUT')!.body;
    expect(patch).toMatchObject({ preparationMode: 'jira', jiraContent: { subjectMode: 'fixed', fixedSubject: 'Propuesta' }, fieldMap: { email: 'email', firstName: null, emailBody: 'body', followup1Body: 'follow1', followup2Body: 'follow2', outreachStatus: 'status', threadIds: 'thread' } });
  });
  it('requires a mapped subject when field mode is selected and previews only saved settings', async () => {
    const config = cfg();
    config.preparationMode = 'jira';
    config.fieldMap = { ...config.fieldMap, emailBody: 'body', followup1Body: 'follow1', followup2Body: 'follow2', emailSubject: 'subject' };
    const { calls } = mockFetch({
      'GET /api/setup/fields?project=XX': { fields },
      'GET /api/spaces/XX/leads/XX-42/preview?kind=first': { subject: 'Literal', text: 'Original', html: '<p>Original</p>', to: 'lead@example.test' },
    });
    render(<JiraMapping cfg={config} onSaved={vi.fn()} />);
    await screen.findByRole('combobox', { name: 'Oggetto dell’email' });
    fireEvent.change(screen.getByLabelText('Chiave del lead'), { target: { value: 'XX-42' } });
    fireEvent.click(screen.getByRole('button', { name: 'Mostra anteprima' }));
    await screen.findByText(/Oggetto: Literal/);
    expect(screen.getByTitle('Anteprima email Jira').getAttribute('sandbox')).toBe('');
    expect(calls.filter((c) => c.method !== 'GET')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Cancella selezione settings-map-emailSubject' }));
    expect((screen.getByRole('button', { name: 'Salva modalità e mappatura' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Mostra anteprima' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTitle('Anteprima email Jira')).toBeNull();
  });
});
