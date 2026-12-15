import { useState } from 'react';
import type { SpaceConfig } from '../../shared/schemas';
import { api } from '../api';
import { errorText } from '../format';
import { useAsync } from '../useAsync';
import { Loaded } from './Loaded';
import { Notice } from './Notice';

export function CommercialWorkflow({ cfg, onSaved }: { cfg: SpaceConfig; onSaved: (cfg: SpaceConfig) => void }) {
  const statuses = useAsync(() => api.commercialStatuses(cfg.spaceKey), [cfg.spaceKey]);
  const [workflow, setWorkflow] = useState(cfg.commercialWorkflow ?? { targets: {}, automaticFromStatusIds: [], protectedStatusIds: [] });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState<unknown>(null);
  return <section className="panel panel-pad stack" aria-labelledby="commercial-title">
    <h2 id="commercial-title">Stati commerciali Jira</h2>
    <p className="muted small">Scegli gli stati di questo progetto. Dopo la conferma SMTP l’app cerca la transizione disponibile verso lo stato scelto. Gli errori ritentano solo la sincronizzazione.</p>
    <Loaded state={statuses} what="gli stati del progetto">{(rows) => <>
      <div className="form-grid">{(['first', 'followup1', 'followup2'] as const).map((kind, index) => <div className="field" key={kind}>
        <label htmlFor={`commercial-${kind}`}>{['Prima email inviata', 'Follow-up 1 inviato', 'Follow-up 2 inviato'][index]}</label>
        <select id={`commercial-${kind}`} value={workflow.targets[kind] ?? ''} onChange={(e) => setWorkflow({ ...workflow, targets: { ...workflow.targets, [kind]: e.target.value || undefined } })}>
          <option value="">Nessuna transizione automatica</option>{rows.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></div>)}</div>
      <div className="form-grid"><fieldset><legend>Stati da cui è consentito avanzare automaticamente</legend>{rows.map((row) => <label className="row small" key={row.id}><input type="checkbox" checked={workflow.automaticFromStatusIds.includes(row.id)} onChange={(e) => setWorkflow({ ...workflow, automaticFromStatusIds: e.target.checked ? [...workflow.automaticFromStatusIds, row.id] : workflow.automaticFromStatusIds.filter((id) => id !== row.id) })} />{row.name}</label>)}</fieldset>
        <fieldset><legend>Stati commerciali protetti</legend>{rows.map((row) => <label className="row small" key={row.id}><input type="checkbox" checked={workflow.protectedStatusIds.includes(row.id)} onChange={(e) => setWorkflow({ ...workflow, protectedStatusIds: e.target.checked ? [...workflow.protectedStatusIds, row.id] : workflow.protectedStatusIds.filter((id) => id !== row.id) })} />{row.name}</label>)}</fieldset></div>
      <p className="hint">Caliente, En negociación, Ganado e Perdido restano sempre protetti. Aggiungi qui gli equivalenti del tuo workflow. Un cambio commerciale manuale non inserisce email in coda.</p>
      <div><button className="btn btn-primary" disabled={busy} onClick={() => {
        setBusy(true); setError(null); setMessage('');
        void api.saveConfig(cfg.spaceKey, { commercialWorkflow: workflow }).then((next) => { onSaved(next); setMessage('Workflow commerciale salvato.'); }).catch(setError).finally(() => setBusy(false));
      }}>Salva workflow commerciale</button></div>
    </>}</Loaded>
    {message && <Notice tone="ok">{message}</Notice>}{error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </section>;
}

export function CopySpaceConfig({ cfg, onSaved }: { cfg: SpaceConfig; onSaved: (cfg: SpaceConfig) => void }) {
  const spaces = useAsync(() => api.spaces(), [cfg.spaceKey]);
  const [source, setSource] = useState('');
  const [template, setTemplate] = useState<Partial<SpaceConfig> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return <section className="panel panel-pad stack-sm"><h2>Replica configurazione</h2>
    <p className="muted small">Copia azienda, lingua, modalità testi, firma, stile, offerta, limiti e intervalli dei follow-up. Casella, credenziali, campi e stati Jira dello spazio destinatario restano quelli configurati; lead, storico, coda e sospensioni non vengono copiati.</p>
    <div className="row"><select aria-label="Spazio di origine" value={source} onChange={(e) => { setSource(e.target.value); setTemplate(null); }}><option value="">Scegli spazio di origine</option>{spaces.data?.filter((s) => s.configured && s.key !== cfg.spaceKey).map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}</select>
      <button className="btn" disabled={!source || busy} onClick={() => { setBusy(true); setError(null); void api.configTemplate(source).then(setTemplate).catch(setError).finally(() => setBusy(false)); }}>Mostra configurazione da copiare</button></div>
    {template && <><pre className="lead-compare">{JSON.stringify(template, null, 2)}</pre><div><button className="btn btn-primary" disabled={busy} onClick={() => {
      setBusy(true); setError(null); void api.saveConfig(cfg.spaceKey, template).then((next) => { onSaved(next); setTemplate(null); }).catch(setError).finally(() => setBusy(false));
    }}>Copia regole e firma in {cfg.spaceKey}</button></div></>}
    {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </section>;
}
