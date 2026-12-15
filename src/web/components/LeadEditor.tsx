import { useState } from 'react';
import { DateTime } from 'luxon';
import { api, type LeadEdit } from '../api';
import { errorText, fmtDateTime } from '../format';
import { useAsync } from '../useAsync';
import { Dialog } from './Dialog';
import { Loaded } from './Loaded';
import { Notice } from './Notice';

export function LeadEditor({ spaceKey, issueKey, onClose, onSaved }: { spaceKey: string; issueKey: string; onClose: () => void; onSaved: () => void }) {
  const data = useAsync(() => api.leadEdit(spaceKey, issueKey), [spaceKey, issueKey]);
  return <Dialog open title={`Modifica lead · ${issueKey}`} onClose={onClose} actions={<button className="btn" onClick={onClose}>Chiudi</button>}>
    <Loaded state={data} what="i dati Jira">{(value) => <Editor key={value.revision} value={value} spaceKey={spaceKey} issueKey={issueKey} onSaved={onSaved} onReload={data.reload} />}</Loaded>
  </Dialog>;
}
function Editor({ value, spaceKey, issueKey, onSaved, onReload }: { value: LeadEdit; spaceKey: string; issueKey: string; onSaved: () => void; onReload: () => void }) {
  const [form, setForm] = useState({ ...value.lead });
  const [commercial, setCommercial] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [latest, setLatest] = useState<LeadEdit | null>(null);
  const save = async (commercialOnly = false) => {
    setBusy(true); setError(null);
    try {
      const changes: Record<string, unknown> = { revision: value.revision };
      if (commercialOnly) changes.commercialStatusId = commercial;
      else for (const prop of ['emailSubject', 'emailBody', 'followup1Body', 'followup2Body', 'status', 'nextSendAt'] as const) {
        if (form[prop] !== value.lead[prop]) changes[prop] = form[prop] || (prop === 'nextSendAt' ? null : '');
      }
      await api.saveLead(spaceKey, issueKey, changes); onSaved();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return <div className="stack-sm">
    <p className="muted small">I dati vengono salvati in Jira. Un cambio commerciale non avvia invii. Le risposte IA si approvano da Conversazioni.</p>
    <div className="row">
      <div className="field grow"><label htmlFor="commercial-edit">Stato commerciale Jira · {value.lead.commercialStatus?.name ?? 'non disponibile'}</label>
        <select id="commercial-edit" value={commercial} onChange={(e) => setCommercial(e.target.value)}><option value="">Scegli transizione disponibile</option>{value.transitions.filter((t) => t.to).map((t) => <option key={t.id} value={t.to!.id}>{t.to!.name}</option>)}</select></div>
      <button className="btn" disabled={!commercial || busy || JSON.stringify(form) !== JSON.stringify(value.lead)} title="Salva prima eventuali modifiche ai testi o agli altri campi" onClick={() => void save(true)}>Salva stato commerciale</button>
    </div>
    <div className="field"><label htmlFor="outreach-edit">Stato Outreach</label><select id="outreach-edit" value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
      {[...new Set([value.lead.status, 'da contattare', 'richiede attenzione', 'conclusa'])].map((s) => <option key={s}>{s}</option>)}
    </select><small className="muted">Le esclusioni e lo storico vengono verificati dal server.</small></div>
    {(['emailSubject', 'emailBody', 'followup1Body', 'followup2Body'] as const).map((prop, i) => <div className="field" key={prop}>
      <label htmlFor={`edit-${prop}`}>{['Oggetto email', 'Prima email', 'Follow-up 1', 'Follow-up 2'][i]}</label>
      {prop === 'emailSubject' ? <input id={`edit-${prop}`} className="input" disabled={!value.fieldMap[prop]} value={form[prop] ?? ''} onChange={(e) => setForm({ ...form, [prop]: e.target.value })} /> :
        <textarea id={`edit-${prop}`} rows={4} disabled={!value.fieldMap[prop]} value={form[prop] ?? ''} onChange={(e) => setForm({ ...form, [prop]: e.target.value })} />}
      {!value.fieldMap[prop] && <small className="muted">Campo da configurare nelle impostazioni dello spazio.</small>}
    </div>)}
    <div className="field"><label htmlFor="edit-next">Prossimo invio (Italia)</label><input id="edit-next" type="datetime-local" className="input" value={form.nextSendAt ? DateTime.fromISO(form.nextSendAt).setZone('Europe/Rome').toFormat("yyyy-MM-dd'T'HH:mm") : ''} onChange={(e) => {
      const date = DateTime.fromISO(e.target.value, { zone: 'Europe/Rome' });
      setForm({ ...form, nextSendAt: date.isValid ? date.toUTC().toISO()! : undefined });
    }} /><small className="muted">Per recuperare un follow-up senza data usa Programma: verrà mostrata l’email da confermare.</small></div>
    {error != null && <Notice tone="bad">{errorText(error)} <button className="btn" onClick={() => void api.leadEdit(spaceKey, issueKey).then(setLatest).catch(setError)}>Confronta con Jira</button></Notice>}
    {latest && <div className="panel panel-pad"><strong>Versione attuale su Jira</strong><pre className="lead-compare">{JSON.stringify(latest.lead, null, 2)}</pre><p>Il testo inserito resta sopra. Copialo se necessario prima di ricaricare.</p><button className="btn" onClick={onReload}>Ricarica dati Jira</button></div>}
    <button className="btn btn-primary" disabled={busy} onClick={() => void save()}>Salva campi in Jira</button>
  </div>;
}

export function LeadStatusInfo({ spaceKey, issueKey, onClose }: { spaceKey: string; issueKey: string; onClose: () => void }) {
  const data = useAsync(() => api.statusInfo(spaceKey, issueKey), [spaceKey, issueKey]);
  return <Dialog open title={`Dettagli stato · ${issueKey}`} onClose={onClose} actions={<button className="btn" onClick={onClose}>Chiudi</button>}><Loaded state={data} what="lo storico">{(value) => <div className="stack-sm">
    <strong>{value.status}</strong><p>{value.reason}</p><p className="muted small">Evento: {value.at ? fmtDateTime(value.at) : 'Data non disponibile per il motivo dello stato'}</p>
    <p>Errore SMTP / IMAP: {value.error ?? 'Non disponibile nello storico'}</p>
    {value.inbound && <p>Ultimo messaggio registrato: {value.inbound.kind} · {fmtDateTime(value.inbound.at)}</p>}
    {value.event && <p>Ultimo evento applicativo: {value.event.type} · {fmtDateTime(value.event.at)}</p>}
    {value.reply && <div><strong>Messaggio ricevuto · {fmtDateTime(value.reply.at)}</strong><pre className="lead-compare">{value.reply.text}</pre></div>}
    <div><strong>Ultima operazione registrata</strong><p>{value.lastOperation ? `${fmtDateTime(value.lastOperation.at)} · ${value.lastOperation.subject}` : 'Non disponibile nello storico'}</p>{value.lastOperation && <pre className="lead-compare">{value.lastOperation.note ?? value.lastOperation.text}</pre>}</div>
    {value.syncErrors.map((s, i) => <Notice key={i} tone="warn">{s}</Notice>)}<Notice tone="info">{value.actions}</Notice>
  </div>}</Loaded></Dialog>;
}
