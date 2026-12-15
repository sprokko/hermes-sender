import { useState } from 'react';
import { fieldMapSchema } from '../../shared/schemas';
import { api } from '../api';
import { errorText } from '../format';
import { Link, path } from '../router';
import { useAsync } from '../useAsync';
import { JiraFieldCombobox } from './JiraFieldCombobox';
import { useSpaces } from './spaces';
import { Loaded } from './Loaded';
import { Notice } from './Notice';

/** A manual path for projects whose fields are already provisioned, including team-managed projects. */
export function ExistingSpaceConnect({ spaceKey, company, mailbox, language }: { spaceKey: string; company: string; mailbox: string; language: string }) {
  const [open, setOpen] = useState(false);
  return <details onToggle={(e) => setOpen(e.currentTarget.open)}><summary>Collega campi già esistenti · anche progetti gestiti dal team</summary>
    {open && <Connect spaceKey={spaceKey} company={company} mailbox={mailbox} language={language} />}
  </details>;
}
function Connect({ spaceKey, company, mailbox, language }: { spaceKey: string; company: string; mailbox: string; language: string }) {
  const shell = useSpaces();
  const fields = useAsync(() => api.setup.fields(spaceKey), [spaceKey]);
  const [map, setMap] = useState<Record<string, string>>({});
  const [issueKey, setIssueKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const required = ['email', 'outreachStatus', 'nextSendAt', 'threadIds', 'draftState'];
  const labels: Record<string, string> = { email: 'Email lead', firstName: 'Nome', lastName: 'Cognome', company: 'Azienda', language: 'Lingua', country: 'Paese', source: 'Provenienza', emailSubject: 'Oggetto email', emailBody: 'Prima email', followup1Body: 'Follow-up 1', followup2Body: 'Follow-up 2', outreachStatus: 'Stato Outreach', nextSendAt: 'Prossimo invio', threadIds: 'Message-ID thread', draftState: 'Stato bozza' };
  return <div className="stack-sm" style={{ paddingTop: '1rem' }}>
    <p>Prepara i campi nel progetto e una scheda dedicata alla configurazione, priva di email e storico lead. L’app collega i campi selezionati senza creare campi o modificare schermate Jira. Usa un campo a scelta singola per lo stato Outreach, una data e ora per il prossimo invio e testo multilinea per thread e testi email.</p>
    <p className="small muted">Stati Outreach: da contattare, invio in corso, primo contatto inviato, follow-up 1, follow-up 2, nessuna risposta, in conversazione, da approvare, richiede attenzione, conclusa, disiscritto, rimbalzato.</p>
    <div className="field"><label htmlFor={`existing-issue-${spaceKey}`}>Scheda di configurazione dedicata</label><input id={`existing-issue-${spaceKey}`} className="input" placeholder={`${spaceKey}-123`} value={issueKey} onChange={(e) => setIssueKey(e.target.value.trim())} /></div>
    <Loaded state={fields} what="i campi Jira">{(rows) => <div className="form-grid">{Object.keys(fieldMapSchema.shape).map((role) => <div className="field" key={role}>
      <label htmlFor={`existing-${spaceKey}-${role}`}>{labels[role]}{required.includes(role) ? ' *' : ''}</label>
      <JiraFieldCombobox id={`existing-${spaceKey}-${role}`} label={labels[role]!} fields={rows} value={map[role] ?? ''} required={required.includes(role)} onChange={(value) => setMap({ ...map, [role]: value })} />
    </div>)}</div>}</Loaded>
    <div><button className="btn btn-primary" disabled={busy || !issueKey.startsWith(`${spaceKey}-`) || required.some((role) => !map[role])} onClick={() => {
      setBusy(true); setError(null);
      void api.setup.connectExisting(spaceKey, { confirm: true, configIssueKey: issueKey, company, mailbox, defaultLanguage: language,
        fieldMap: Object.fromEntries(Object.entries(map).filter(([, value]) => value)) }).then(() => { setDone(true); shell.reload(); }).catch(setError).finally(() => setBusy(false));
    }}>Conferma collegamento dei campi esistenti</button></div>
    {done && <Notice tone="ok">Spazio collegato in pausa. <Link to={path(['spazi', spaceKey, 'impostazioni'])}>Apri impostazioni per verificare testi, workflow e regole</Link>, poi prendi l’incarico e riprendi quando pronto.</Notice>}
    {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </div>;
}
