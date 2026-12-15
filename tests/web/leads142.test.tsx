// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Leads } from '../../src/web/routes/Leads';
import { JiraSync } from '../../src/web/components/JiraSync';
import { LeadEditor } from '../../src/web/components/LeadEditor';
import { ApiError, api } from '../../src/web/api';
import { mockFetch } from './fetch-mock';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const lead = (n: number, status: string, commercial: string) => ({ issueKey: `XX-${n}`, spaceKey: 'XX', email: `test${n}@example.test`, firstName: 'Test', lastName: String(n), company: `Company ${n}`, status, commercialStatus: { id: commercial, name: commercial }, nextSendAt: null, seen: false, draftApproved: false, language: 'it', country: null, source: null });
const preview = { html: '<p>Follow-up originale</p>', text: 'Follow-up originale', subject: 'Oggetto originale', to: 'test@example.test', confirmation: 'a'.repeat(64) };
const edit = { revision: 'b'.repeat(64), lead: { issueKey: 'XX-1', status: 'da contattare', emailBody: 'Testo originale', emailSubject: 'Oggetto', commercialStatus: { id: 'Nuovo', name: 'Nuovo' } }, fieldMap: { emailBody: 'customfield_11', emailSubject: 'customfield_12' }, transitions: [] };
function setup() {
  const leads = [lead(1, 'da contattare', 'Nuovo'), lead(2, 'primo contatto inviato', 'Contactado'), lead(3, 'rimbalzato', 'Contactado'), lead(4, 'da approvare', 'Caliente'), lead(5, 'da contattare', 'Nuovo')];
  return mockFetch({
    'GET /api/spaces/XX/leads': { leads },
    'GET /api/spaces/XX/leads/scheduling': { jiraMode: true, mailbox: 'sender@example.test', paused: false, heldByThisPc: true, days: [], items: [], leads: leads.map((l) => ({ issueKey: l.issueKey, jiraUrl: `https://jira.example.test/browse/${l.issueKey}`, excerpt: 'Anteprima testo Jira', suspended: false, firstApproved: false, nextKind: l.status === 'da contattare' ? 'first' : l.status === 'primo contatto inviato' ? 'followup1' : null })) },
    'GET /api/spaces/XX/leads/XX-2/preview?kind=followup1': preview,
    'POST /api/spaces/XX/leads/XX-2/activate': { ok: true },
    'GET /api/spaces/XX/leads/XX-1/preview?kind=first': preview,
    'GET /api/spaces/XX/leads/XX-5/preview?kind=first': preview,
    'GET /api/spaces/XX/leads/XX-1/edit': edit,
    'GET /api/spaces/XX/leads/XX-5/edit': { ...edit, lead: { ...edit.lead, issueKey: 'XX-5' } },
    'POST /api/spaces/XX/leads/approve-first': { results: [{ issueKey: 'XX-1', ok: true }, { issueKey: 'XX-5', ok: true }] },
  });
}

describe('1.4.2 lead workflows', () => {
  it('changes the commercial status from the row using live Jira transitions and a revision, without sending', async () => {
    setup();
    vi.spyOn(api, 'leadEdit').mockResolvedValue({ ...edit, fieldMap: edit.fieldMap as never, transitions: [{ id: 'transition-735', to: { id: 'status-810', name: 'Contratto firmato' } }] });
    const save = vi.spyOn(api, 'saveLead').mockResolvedValue({ ok: true });
    render(<Leads spaceKey="XX" />); await screen.findByText('Company 1');
    fireEvent.click(screen.getByRole('button', { name: 'Modifica stato commerciale Jira XX-1' }));
    const select = await screen.findByLabelText('Transizione Jira');
    fireEvent.change(select, { target: { value: 'status-810' } });
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Salva stato' }));
    await waitFor(() => expect(save).toHaveBeenCalledWith('XX', 'XX-1', { revision: edit.revision, commercialStatusId: 'status-810' }));
    expect(screen.queryByRole('button', { name: 'Conferma invio' })).toBeNull();
  });
  it('keeps a failed inline commercial edit visible and refuses to silently overwrite a Jira conflict', async () => {
    setup();
    vi.spyOn(api, 'leadEdit').mockResolvedValue({ ...edit, fieldMap: edit.fieldMap as never, transitions: [{ id: '21', to: { id: '37', name: 'Won' } }] });
    vi.spyOn(api, 'saveLead').mockRejectedValue(new ApiError(409, 'jira-conflict', 'Jira è stato modificato dopo l’apertura.'));
    render(<Leads spaceKey="XX" />); await screen.findByText('Company 1');
    fireEvent.click(screen.getByRole('button', { name: 'Modifica stato commerciale Jira XX-1' }));
    fireEvent.change(await screen.findByLabelText('Transizione Jira'), { target: { value: '37' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salva stato' }));
    await screen.findByRole('alert');
    expect((screen.getByLabelText('Transizione Jira') as HTMLSelectElement).value).toBe('37');
    expect(screen.getByRole('button', { name: 'Ricarica da Jira' })).toBeTruthy();
  });
  it('shows separate states and every main action without a dropdown; explains disabled actions', async () => {
    setup(); render(<Leads spaceKey="XX" />); await screen.findByText('Company 2');
    expect(screen.getByRole('columnheader', { name: 'Stato commerciale Jira' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Stato Outreach' })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Prossima email' })).toBeTruthy();
    const row = screen.getByText('Company 2').closest('tr')!;
    for (const name of ['Anteprima email', 'Modifica testo prossima email e dati lead', 'Invia ora', 'Programma o riprogramma invio', 'Metti in pausa invio', 'Sposta in cima alla coda', 'Approva primo contatto e inserisci in coda', 'Sospendi lead', 'Invia email di prova']) expect(within(row).getByRole('button', { name })).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'Apri scheda Jira' })).toBeTruthy(); expect(within(row).getByRole('link', { name: 'Apri conversazione e storico' })).toBeTruthy();
    const send = within(row).getByRole('button', { name: 'Invia ora' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true); expect(send.parentElement!.title).toContain('Approva o programma');
    expect(screen.queryByRole('button', { name: 'Altre azioni' })).toBeNull();
  });
  it('combines commercial and Outreach filters independently', async () => {
    setup(); render(<Leads spaceKey="XX" />); await screen.findByText('Company 2');
    fireEvent.change(screen.getByLabelText('Stato commerciale Jira'), { target: { value: 'Contactado' } });
    expect(screen.queryByText('Company 1')).toBeNull(); expect(screen.getByText('Company 3')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Stato Outreach'), { target: { value: 'primo contatto inviato' } });
    expect(screen.getByText('Company 2')).toBeTruthy(); expect(screen.queryByText('Company 3')).toBeNull();
  });
  it('recovers an unscheduled follow-up only after showing the exact email and confirming', async () => {
    const { calls } = setup(); render(<Leads spaceKey="XX" />); await screen.findByText('Company 2');
    const row = screen.getByText('Company 2').closest('tr')!;
    fireEvent.click(within(row).getByRole('button', { name: 'Programma o riprogramma invio' }));
    const dialog = await screen.findByRole('dialog'); await within(dialog).findByText('Oggetto originale');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    fireEvent.change(within(dialog).getByLabelText('Data e ora richieste (Italia)'), { target: { value: '2026-12-22T10:00' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Conferma e inserisci in coda' }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/activate'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/activate'))!.body).toMatchObject({ kind: 'followup1', confirmation: preview.confirmation, dueAt: '2026-12-22T09:00:00.000Z' });
    expect(calls.some((c) => c.path.endsWith('/send'))).toBe(false);
  });
  it('bulk approval selects first contacts and keeps AI reply approvals separate', async () => {
    const { calls } = setup(); render(<Leads spaceKey="XX" />); await screen.findByText('Company 1');
    expect((screen.getByLabelText('Seleziona primo contatto XX-4') as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Seleziona primo contatto XX-1')); fireEvent.click(screen.getByLabelText('Seleziona primo contatto XX-5'));
    fireEvent.click(screen.getByRole('button', { name: 'Approva primi contatti (2)' }));
    const confirm = screen.getByRole('button', { name: 'Conferma approvazione e coda' });
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(confirm);
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/approve-first'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/approve-first'))!.body).toEqual({ leads: ['XX-1', 'XX-5'].map((issueKey) => ({ issueKey, revision: edit.revision, confirmation: preview.confirmation })) });
    expect(calls.some((c) => c.path === '/api/drafts/approve')).toBe(false);
  });
  it('preserves local editor input on conflicts and shows the newer Jira text for comparison', async () => {
    setup(); vi.spyOn(api, 'saveLead').mockRejectedValue(new ApiError(409, 'jira-conflict', 'Jira è stato modificato dopo l’apertura.'));
    render(<LeadEditor spaceKey="XX" issueKey="XX-1" onClose={() => {}} onSaved={() => {}} />);
    const input = await screen.findByLabelText('Prima email'); fireEvent.change(input, { target: { value: 'Mio testo non salvato' } });
    fireEvent.click(screen.getByRole('button', { name: 'Salva campi in Jira' })); await screen.findByText('Jira è stato modificato dopo l’apertura.');
    expect((input as HTMLTextAreaElement).value).toBe('Mio testo non salvato');
    vi.spyOn(api, 'leadEdit').mockResolvedValue({ ...edit, fieldMap: edit.fieldMap as never, lead: { ...edit.lead, emailBody: 'Testo Jira più recente' } });
    fireEvent.click(screen.getByRole('button', { name: 'Confronta con Jira' })); await screen.findByText(/Testo Jira più recente/);
    expect((input as HTMLTextAreaElement).value).toBe('Mio testo non salvato');
  });
  it('disables duplicate syncs and reports the last successful data refresh independently from software updates', async () => {
    mockFetch({ 'GET /api/spaces/XX/sync': { busy: false, lastSuccessAt: null } });
    let release!: (value: { lastSuccessAt: string }) => void;
    const sync = vi.spyOn(api, 'syncJira').mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const updates = vi.spyOn(api, 'checkUpdates'); render(<JiraSync spaceKey="XX" onSynced={() => {}} />);
    const button = screen.getByRole('button', { name: 'Aggiorna / Sincronizza Jira' }); await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(button); fireEvent.click(button);
    expect(sync).toHaveBeenCalledOnce(); expect((button as HTMLButtonElement).disabled).toBe(true);
    release({ lastSuccessAt: '2026-12-14T09:00:00.000Z' }); await screen.findByText(/Ultimo aggiornamento:/); expect(updates).not.toHaveBeenCalled();
  });
});
