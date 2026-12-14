import { useState } from 'react';
import { STATUS_OPTIONS, jiraContentSchema, type FieldMap, type SpaceConfig, type TemplateKind } from '../../shared/schemas';
import { api } from '../api';
import { errorText } from '../format';
import { useAsync } from '../useAsync';
import { JiraFieldCombobox } from './JiraFieldCombobox';
import { Loaded } from './Loaded';
import { Notice } from './Notice';

export const CONTENT_MAPPING_FIELDS = [
  { key: 'emailBody', label: 'Testo della prima email' },
  { key: 'followup1Body', label: 'Testo del primo follow-up' },
  { key: 'followup2Body', label: 'Testo del secondo follow-up' },
  { key: 'emailSubject', label: 'Oggetto dell’email' },
] as const;
const MAPPING_FIELDS: { key: keyof FieldMap; label: string; required?: boolean }[] = [
  { key: 'email', label: 'Email del lead', required: true },
  { key: 'firstName', label: 'Nome' }, { key: 'lastName', label: 'Cognome' },
  { key: 'company', label: 'Azienda del lead' }, { key: 'language', label: 'Lingua' },
  { key: 'country', label: 'Paese' }, { key: 'source', label: 'Provenienza' },
  ...CONTENT_MAPPING_FIELDS,
  { key: 'outreachStatus', label: 'Stato outreach', required: true },
  { key: 'nextSendAt', label: 'Prossimo invio', required: true },
  { key: 'threadIds', label: 'ID del thread', required: true },
  { key: 'draftState', label: 'Stato della bozza', required: true },
];

export function JiraMapping({ cfg, onSaved }: { cfg: SpaceConfig; onSaved: (cfg: SpaceConfig) => void }) {
  const fields = useAsync(() => api.setup.fields(cfg.spaceKey), [cfg.spaceKey]);
  const [map, setMap] = useState<Record<string, string>>({ ...cfg.fieldMap });
  const [mode, setMode] = useState(cfg.preparationMode ?? 'ai');
  const [content, setContent] = useState(cfg.jiraContent ?? jiraContentSchema.parse({}));
  const [transitions, setTransitions] = useState(cfg.workflowTransitions ?? {});
  const [footer, setFooter] = useState(cfg.optOutFooter ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [issueKey, setIssueKey] = useState('');
  const [kind, setKind] = useState<TemplateKind>('first');
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof api.previewJiraEmail>> | null>(null);
  const changed = () => { setDirty(true); setSaved(false); setPreview(null); };
  const valid = MAPPING_FIELDS.filter((m) => m.required).every((m) => map[m.key]) && (mode !== 'jira' ||
    (map.emailBody && map.followup1Body && map.followup2Body && content.optOutLine.trim() &&
      (content.subjectMode === 'field' ? map.emailSubject : content.fixedSubject.trim() && !/[\r\n]/.test(content.fixedSubject))));
  const validTransitions = Object.values(transitions).every((id) => !id || /^\d+$/.test(id));
  async function save() {
    setBusy(true); setError(null);
    try {
      onSaved(await api.saveConfig(cfg.spaceKey, { preparationMode: mode, jiraContent: content, optOutFooter: footer.trim() || null,
        workflowTransitions: Object.fromEntries(Object.entries(transitions).filter(([, id]) => id)),
        fieldMap: Object.fromEntries(MAPPING_FIELDS.map((m) => [m.key, map[m.key] || null])) }));
      setSaved(true); setDirty(false);
    } catch (err) { setError(err); } finally { setBusy(false); }
  }
  async function showPreview() {
    setBusy(true); setError(null); setPreview(null);
    try { setPreview(await api.previewJiraEmail(cfg.spaceKey, issueKey.trim(), kind)); }
    catch (err) { setError(err); } finally { setBusy(false); }
  }
  return <section className="panel panel-pad stack" aria-labelledby="jira-mapping-title">
    <h2 id="jira-mapping-title">Preparazione email e mappatura Jira</h2>
    <div className="field">
      <label htmlFor="preparation-mode">Modalità di preparazione</label>
      <select id="preparation-mode" value={mode} onChange={(e) => { setMode(e.target.value as typeof mode); changed(); }}>
        <option value="ai">Generazione IA</option><option value="jira">Testi precompilati in Jira</option>
      </select>
      <span className="hint">In modalità Jira i testi vengono letti a ogni invio, senza generazione o traduzione IA. Le risposte ricevute fermano i follow-up e passano alla gestione manuale. Limiti e approvazioni delle bozze esistenti continuano ad applicarsi.</span>
    </div>
    {mode === 'jira' && <>
      <div className="field"><label htmlFor="jira-subject-mode">Modalità oggetto</label>
        <select id="jira-subject-mode" value={content.subjectMode} onChange={(e) => { setContent({ ...content, subjectMode: e.target.value as 'field' | 'fixed' }); changed(); }}>
          <option value="field">Campo Jira della scheda</option><option value="fixed">Oggetto fisso per il progetto</option>
        </select>
      </div>
      {content.subjectMode === 'fixed' && <div className="field"><label htmlFor="jira-fixed-subject">Oggetto fisso</label>
        <input id="jira-fixed-subject" className="input" maxLength={300} value={content.fixedSubject} onChange={(e) => { setContent({ ...content, fixedSubject: e.target.value }); changed(); }} />
      </div>}
      <div className="field"><label htmlFor="jira-optout">Testo di disiscrizione</label>
        <textarea id="jira-optout" maxLength={2000} value={content.optOutLine} onChange={(e) => { setContent({ ...content, optOutLine: e.target.value }); changed(); }} />
        <span className="hint">Aggiunto una sola volta insieme alla firma configurata. Scrivilo nella lingua desiderata: non viene tradotto. I segnaposto nei testi Jira restano letterali. I follow-up mantengono l’oggetto della prima email.</span>
      </div>
    </>}
    {mode === 'ai' && <div className="field">
      <label htmlFor="outreach-footer">Testo di disiscrizione per il progetto</label>
      <textarea id="outreach-footer" maxLength={2000} value={footer} onChange={(e) => { setFooter(e.target.value); changed(); }} />
      <span className="hint">Lascia vuoto per usare il testo previsto per la lingua del lead.</span>
    </div>}
    <details className="stack-sm">
      <summary>Transizioni del workflow Jira</summary>
      <p className="hint">Per gli stati da sincronizzare, inserisci l’ID numerico della transizione Jira. L’app la applica quando è disponibile per la scheda.</p>
      <div className="form-grid">
        {STATUS_OPTIONS.map((status, index) => <div key={status} className="field">
          <label htmlFor={`jira-transition-${index}`}>{status}</label>
          <input id={`jira-transition-${index}`} className="input" inputMode="numeric" pattern="[0-9]*" value={transitions[status] ?? ''}
            onChange={(event) => { setTransitions({ ...transitions, [status]: event.target.value }); changed(); }} />
        </div>)}
      </div>
    </details>
    <Loaded state={fields} what="i campi Jira">
      {(list) => <>
        {list.some((f) => f.projectAvailable === null) && <Notice tone="warn">Jira non ha fornito i campi disponibili nel progetto: puoi cercare in tutti i campi del sito.</Notice>}
        <div className="form-grid">{MAPPING_FIELDS.map((m) => <div className="field" key={m.key}>
          <label htmlFor={`settings-map-${m.key}`}>{m.label}{m.required ? ' *' : ''}</label>
          <JiraFieldCombobox id={`settings-map-${m.key}`} label={m.label} fields={list} value={map[m.key] ?? ''} required={m.required ?? false}
            onChange={(v) => { setMap({ ...map, [m.key]: v }); changed(); }} />
        </div>)}</div>
      </>}
    </Loaded>
    {mode === 'jira' && !valid && <Notice tone="warn">Mappa i tre testi e configura l’oggetto. Un testo mancante nella scheda blocca il relativo invio e segnala il lead come «richiede attenzione».</Notice>}
    <div><button className="btn btn-primary" disabled={busy || !valid || !validTransitions || !dirty} onClick={() => void save()}>Salva modalità e mappatura</button></div>
    {saved && <Notice tone="ok" live>Mappatura salvata.</Notice>}
    {mode === 'jira' && <div className="stack">
      <h3>Anteprima dalla scheda Jira</h3>
      <div className="form-grid"><div className="field"><label htmlFor="preview-issue">Chiave del lead</label>
        <input id="preview-issue" className="input" placeholder={`${cfg.spaceKey}-123`} value={issueKey} onChange={(e) => { setIssueKey(e.target.value); setPreview(null); }} />
      </div><div className="field"><label htmlFor="preview-kind">Email da visualizzare</label>
        <select id="preview-kind" value={kind} onChange={(e) => { setKind(e.target.value as TemplateKind); setPreview(null); }}>
          <option value="first">Prima email</option><option value="followup1">Primo follow-up</option><option value="followup2">Secondo follow-up</option>
        </select></div></div>
      <div><button className="btn" disabled={busy || dirty || cfg.preparationMode !== 'jira' || !issueKey.trim()} onClick={() => void showPreview()}>Mostra anteprima</button></div>
      <span className="hint">Usa la configurazione salvata e non invia email. I follow-up richiedono lo storico della prima email.</span>
      {preview && <><p>A: {preview.to}<br />Oggetto: {preview.subject}</p>
        <iframe title="Anteprima email Jira" sandbox="" srcDoc={preview.html} style={{ width: '100%', height: 360, background: '#fff' }} />
        <pre style={{ whiteSpace: 'pre-wrap' }}>{preview.text}</pre></>}
    </div>}
    {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </section>;
}
