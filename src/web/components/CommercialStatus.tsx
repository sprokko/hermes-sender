import { useState } from 'react';
import { api, type LeadEdit } from '../api';
import { errorText } from '../format';
import { CommercialChip } from './Badges';

/** Reads the current Jira revision and transitions when opened, never from a cached menu. */
export function CommercialStatus({ spaceKey, issueKey, status, onSaved }: {
  spaceKey: string; issueKey: string; status?: { id: string; name: string } | null; onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [data, setData] = useState<LeadEdit | null>(null);
  const [target, setTarget] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const load = async () => {
    setEditing(true); setBusy(true); setError(null); setData(null); setTarget('');
    try { setData(await api.leadEdit(spaceKey, issueKey)); } catch (e) { setError(e); } finally { setBusy(false); }
  };
  const save = async () => {
    if (!data || !target || busy) return;
    setBusy(true); setError(null);
    try {
      await api.saveLead(spaceKey, issueKey, { revision: data.revision, commercialStatusId: target });
      setEditing(false); onSaved();
    } catch (e) { setError(e); } finally { setBusy(false); }
  };
  return <div className="commercial-cell">
    <button className="commercial-status-button" type="button" title="Modifica lo stato commerciale in Jira; non avvia invii" aria-label={`Modifica stato commerciale Jira ${issueKey}`} aria-expanded={editing} disabled={busy} onClick={() => void load()}>
      <CommercialChip name={status?.name ?? 'Non disponibile'} />
    </button>
    {editing && <div className="commercial-editor stack-sm">
      <label className="small" htmlFor={`commercial-row-${issueKey}`}>Transizione Jira</label>
      <select id={`commercial-row-${issueKey}`} disabled={busy || !data} value={target} onChange={(e) => setTarget(e.target.value)}>
        <option value="">Scegli stato</option>{data?.transitions.filter((t) => t.to).map((t) => <option key={t.id} value={t.to!.id}>{t.to!.name}</option>)}
      </select>
      {data && !data.transitions.some((t) => t.to) && <small>Nessuna transizione disponibile con i permessi Jira attuali.</small>}
      <small>Il cambio non approva né invia email.</small>
      {error != null && <div role="alert" className="small">{errorText(error)} <button className="btn btn-sm" disabled={busy} onClick={() => void load()}>Ricarica da Jira</button></div>}
      <div className="row"><button className="btn btn-sm btn-primary" disabled={busy || !target} onClick={() => void save()}>Salva stato</button><button className="btn btn-sm" disabled={busy} onClick={() => setEditing(false)}>Annulla</button></div>
    </div>}
  </div>;
}
