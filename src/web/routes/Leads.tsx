import { useJiraSyncRefresh } from '../components/JiraSync';
import { useState } from 'react';
import { DateTime } from 'luxon';
import { TEMPLATE_KINDS, STATUS_OPTIONS, type TemplateKind } from '../../shared/schemas';
import { api, type EmailPreview, type ScheduleChange } from '../api';
import { LeadEditor, LeadStatusInfo } from '../components/LeadEditor';
import { ActionIcon } from '../components/ActionIcon';
import { CommercialStatus } from '../components/CommercialStatus';
import { Chip, StatusChip } from '../components/Badges';
import { Dialog } from '../components/Dialog';
import { Loaded } from '../components/Loaded';
import { SendForecast } from '../components/SendForecast';
import { Notice } from '../components/Notice';
import { errorText, fmtDateTime, KIND_LABEL, leadName } from '../format';
import { Link, path } from '../router';
import { useAsync } from '../useAsync';

const ZONE = 'Europe/Rome';
type PreviewTarget = { issueKey: string; kind: TemplateKind; mode: 'preview' | 'send' | 'test' | 'activate' };

const iconLabel = (label: string) => ({ title: label, 'aria-label': label });
function EmailBody({ data, testTo }: { data: EmailPreview; testTo?: string | null }) {
  return (
    <div className="stack-sm">
      <dl className="kv">
        <dt>A</dt><dd>{testTo ?? data.to}</dd>
        <dt>Oggetto</dt><dd><strong>{testTo ? '[PROVA] ' : ''}{data.subject}</strong></dd>
      </dl>
      <iframe className="lead-email-body" title="Corpo, firma e disiscrizione" sandbox="" srcDoc={data.html} />
    </div>
  );
}

function Preview({ spaceKey, target, mailbox, onClose, onSent }: {
  spaceKey: string; target: PreviewTarget; mailbox?: string | null; onClose: () => void; onSent: (text: string) => void;
}) {
  const email = useAsync(() => api.previewJiraEmail(spaceKey, target.issueKey, target.kind), [spaceKey, target.issueKey, target.kind]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [date, setDate] = useState(DateTime.now().setZone(ZONE).toFormat("yyyy-MM-dd'T'HH:mm"));
  const activate = target.mode === 'activate';
  const test = target.mode === 'test';
  const send = async () => {
    if (!email.data) return;
    setBusy(true);
    setError(null);
    try {
      if (activate) {
        const due = DateTime.fromISO(date, { zone: ZONE });
        if (!due.isValid || due.toFormat("yyyy-MM-dd'T'HH:mm") !== date) throw new Error('Data o ora non valida');
        await api.activateLead(spaceKey, target.issueKey, target.kind, email.data.confirmation, due.toUTC().toISO()!);
        onSent('Email confermata e inserita in coda. Si applicano limiti, fasce orarie e controlli.');
        return;
      }
      const result = await api.sendLead(spaceKey, target.issueKey, target.kind, email.data.confirmation, test);
      onSent((test ? 'Email di prova accettata da SMTP.' : 'Email accettata da SMTP.') + (result.warnings.length ? ` ${result.warnings.join(' ')}` : ''));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return <Dialog open onClose={() => { if (!busy) onClose(); }}
    title={activate ? 'Conferma email e inserimento in coda' : test ? 'Invia email di prova' : target.mode === 'send' ? 'Conferma invio ora' : 'Anteprima email'}
    actions={<>
      <button className="btn" disabled={busy} onClick={onClose}>Chiudi</button>
      {target.mode !== 'preview' && <button className="btn btn-primary" disabled={busy || !email.data} onClick={() => void send()}>{activate ? 'Conferma e inserisci in coda' : test ? 'Invia alla casella mittente' : 'Conferma invio'}</button>}
    </>}>
    <p className="muted">{target.issueKey} · {KIND_LABEL[target.kind]}</p>
    {target.mode === 'send' && <p>L’invio manuale può partire fuori fascia. Si applicano i limiti e i controlli della casella.</p>}
    {activate && <><p>Verrà inviata <strong>{KIND_LABEL[target.kind]}</strong>. Rivedi il contenuto prima di approvare o riprendere il lead.</p><div className="field"><label htmlFor="activation-date">Data e ora richieste (Italia)</label><input id="activation-date" className="input" type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} /></div></>}
    {test && <p>La prova arriva alla casella mittente. La sequenza del lead resta invariata.</p>}
    <Loaded state={email} what="l’anteprima">{(data) => <EmailBody data={data} testTo={test ? mailbox : null} />}</Loaded>
    {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </Dialog>;
}

function LeadAction({ name, label, reason, onClick }: { name: string; label: string; reason?: string; onClick: () => void }) {
  return <span className="action-tooltip" title={reason ? `${label}: ${reason}` : label}><button className="icon-btn" aria-label={label} disabled={Boolean(reason)} onClick={onClick}><ActionIcon name={name} /></button></span>;
}
function BulkFirst({ spaceKey, issueKeys, onClose, onDone }: { spaceKey: string; issueKeys: string[]; onClose: () => void; onDone: (message: string) => void }) {
  const previews = useAsync(() => Promise.all(issueKeys.map(async (issueKey) => {
    try {
      const [email, edit] = await Promise.all([api.previewJiraEmail(spaceKey, issueKey, 'first'), api.leadEdit(spaceKey, issueKey)]);
      return { issueKey, email, revision: edit.revision, error: null };
    } catch (error) { return { issueKey, email: null, revision: '', error: errorText(error) }; }
  })), [spaceKey]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return <Dialog open title="Approva primi contatti Jira" onClose={() => { if (!busy) onClose(); }} actions={<>
    <button className="btn" disabled={busy} onClick={onClose}>Annulla</button>
    <button className="btn btn-primary" disabled={busy || !previews.data?.length || previews.data.some((p) => p.error)} onClick={() => {
      setBusy(true); setError(null);
      void api.approveFirst(spaceKey, previews.data!.map((p) => ({ issueKey: p.issueKey, revision: p.revision, confirmation: p.email!.confirmation }))).then((result) => {
        const failed = result.results.filter((r) => !r.ok);
        onDone(`${result.results.length - failed.length} primi contatti approvati.${failed.length ? ' ' + failed.map((r) => `${r.issueKey}: ${r.error}`).join(' · ') : ''}`);
      }).catch(setError).finally(() => setBusy(false));
    }}>Conferma approvazione e coda</button></>}>
    <p>Questa approvazione riguarda solo la prima email dei nuovi contatti. Controlla i testi. Le bozze di risposta IA si approvano da Conversazioni.</p>
    <Loaded state={previews} what="le email selezionate">{(rows) => <div className="stack-sm">{rows.map((row) => <details key={row.issueKey} open={rows.length === 1}><summary>{row.issueKey} · {row.email?.to} · {row.email?.subject}</summary>{row.email ? <EmailBody data={row.email} /> : <Notice tone="bad">{row.error}</Notice>}</details>)}</div>}</Loaded>
    {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </Dialog>;
}

export function Leads({ spaceKey }: { spaceKey: string }) {
  const leads = useAsync(() => api.leads(spaceKey), [spaceKey]);
  useJiraSyncRefresh(spaceKey, () => { leads.reload(); scheduling.reload(); });
  const scheduling = useAsync(() => api.scheduling(spaceKey), [spaceKey]);
  const [status, setStatus] = useState('');
  const [commercial, setCommercial] = useState('');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [drag, setDrag] = useState<string | null>(null);
  const data = scheduling.data;
  const items = new Map(data?.items.filter((r) => TEMPLATE_KINDS.some((kind) => kind === r.kind)).map((r) => [r.issueKey, r]));
  const details = new Map(data?.leads.map((r) => [r.issueKey, r]));
  const t = text.trim().toLowerCase();
  const rows = (leads.data ?? []).filter((l) => (!status || l.status === status) && (!commercial || l.commercialStatus?.id === commercial) &&
    (!t || [l.company, l.email, l.firstName, l.lastName, l.issueKey].some((v) => v?.toLowerCase().includes(t))))
    .sort((a, b) => (items.get(a.issueKey)?.position ?? Infinity) - (items.get(b.issueKey)?.position ?? Infinity));
  const commercials = [...new Map((leads.data ?? []).flatMap((l) => l.commercialStatus ? [[l.commercialStatus.id, l.commercialStatus] as const] : [])).values()];
  const reload = () => { leads.reload(); scheduling.reload(); };
  const done = (message: string) => { setNotice(message); setPreview(null); setBulk(null); setSelected(new Set()); reload(); };
  async function change(issueKey: string, value: ScheduleChange) {
    setError(null); setBusy(true);
    try { await api.scheduleLead(spaceKey, issueKey, value); reload(); }
    catch (err) { setError(err); } finally { setBusy(false); }
  }
  return <div className="stack">
    {data && <SendForecast days={data.days} />}
    <div className="row lead-filters">
      <div className="field"><label htmlFor="lead-search">Cerca lead</label><input id="lead-search" className="input" type="search" placeholder="Azienda, nome o email" value={text} onChange={(e) => setText(e.target.value)} /></div>
      <div className="field"><label htmlFor="lead-commercial">Stato commerciale Jira</label><select id="lead-commercial" value={commercial} onChange={(e) => setCommercial(e.target.value)}><option value="">Tutti gli stati commerciali</option>{commercials.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></div>
      <div className="field"><label htmlFor="lead-status">Stato Outreach</label><select id="lead-status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Tutti gli stati Outreach ({leads.data?.length ?? 0})</option>{STATUS_OPTIONS.filter((s) => leads.data?.some((l) => l.status === s)).map((s) => <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)}</option>)}</select></div>
      <button className="btn" disabled={!selected.size || busy} onClick={() => setBulk([...selected])}>Approva primi contatti ({selected.size})</button>
    </div>
    <p className="muted small">Lo stato commerciale descrive il lead. Il tipo di prossima email indica la comunicazione prevista. Le risposte IA si gestiscono da Conversazioni.</p>
    {notice && <Notice tone="info" live>{notice}</Notice>}
    {error != null && <Notice tone="bad" live>{errorText(error)}</Notice>}
    {scheduling.error != null && <Notice tone="warn">Programmazione non disponibile. <button className="btn" onClick={scheduling.reload}>Riprova</button></Notice>}
    <Loaded state={leads} what="i lead">{() => <section className="panel" aria-label="Elenco dei lead">
      {!rows.length ? <div className="empty"><h3>Nessun lead</h3><p>Nessun lead corrisponde alla ricerca.</p></div> : <div className="table-wrap"><table className="table lead-table">
        <colgroup><col style={{ width: '7%' }} /><col style={{ width: '12%' }} /><col style={{ width: '15%' }} /><col style={{ width: '10%' }} /><col style={{ width: '13%' }} /><col style={{ width: '10%' }} /><col style={{ width: '8%' }} /><col style={{ width: '12%' }} /><col style={{ width: '13%' }} /></colgroup>
        <thead><tr><th>Posizione in coda</th><th>Azienda</th><th>Contatto</th><th>Stato commerciale Jira</th><th>Stato Outreach</th><th>Prossimo invio</th><th>Prossima email</th><th>Anteprima testo Jira</th><th>Azioni</th></tr></thead>
        <tbody>{rows.map((l) => {
          const item = items.get(l.issueKey);
          const detail = details.get(l.issueKey);
          const kind = detail?.nextKind ?? (item?.kind as TemplateKind | undefined) ?? ({ 'da contattare': 'first', 'primo contatto inviato': 'followup1', 'follow-up 1': 'followup2' } as Record<string, TemplateKind>)[l.status];
          const target = kind ? { issueKey: l.issueKey, kind } : null;
          const firstEligible = kind === 'first' && data?.jiraMode && ['da contattare', 'da approvare'].includes(l.status);
          const protectedLead = ['disiscritto', 'rimbalzato', 'in conversazione', 'da approvare', 'invio in corso'].includes(l.status) && !firstEligible;
          const unavailable = busy ? 'Operazione in corso' : !target ? 'Nessuna email commerciale prevista in questo stato' : protectedLead ? 'Lead protetto: controllare la conversazione' : undefined;
          const movable = item?.state === 'pending';
          const sendReason = unavailable ?? (!movable ? 'Approva o programma prima l’email' : !data?.heldByThisPc ? 'Invia dal PC incaricato' : data?.paused || item?.sendPaused || detail?.suspended ? 'Invio o lead in pausa' : undefined);
          return <tr key={l.issueKey} onDragOver={(e) => { if (drag && movable) e.preventDefault(); }} onDrop={(e) => { e.preventDefault(); if (drag && movable && drag !== l.issueKey) void change(drag, { action: 'move', before: l.issueKey }); setDrag(null); }}>
            <td><span className="lead-rank"><input type="checkbox" aria-label={`Seleziona primo contatto ${l.issueKey}`} disabled={!firstEligible || busy} checked={selected.has(l.issueKey)} onChange={(e) => { const next = new Set(selected); if (e.target.checked) next.add(l.issueKey); else next.delete(l.issueKey); setSelected(next); }} />
              <span className="lead-grip" draggable={movable && !busy} title={movable ? 'Trascina per riordinare' : 'Lead non in coda'} onDragStart={() => setDrag(l.issueKey)} onDragEnd={() => setDrag(null)}><ActionIcon name="grip" /></span>{item?.position ?? '—'}</span></td>
            <td className="lead-identity" title={l.company ?? l.issueKey}><strong>{l.company ?? '—'}</strong><span className="muted small mono lead-subline">{l.issueKey}</span></td>
            <td className="lead-identity" title={l.email ?? ''}><span>{leadName({ ...l, email: null })}</span><span className="muted small lead-subline">{l.email ?? 'senza email'}</span></td>
            <td><CommercialStatus spaceKey={spaceKey} issueKey={l.issueKey} status={l.commercialStatus} onSaved={() => done('Stato commerciale aggiornato in Jira. Nessuna email inviata.')} /></td>
            <td><div className="lead-state"><StatusChip status={l.status} /><LeadAction name="info" label={`Motivo stato ${l.issueKey}`} onClick={() => setInfo(l.issueKey)} /></div>{detail?.suspended && <span className="lead-subline"><Chip tone="warn" plain>Sospeso</Chip></span>}{firstEligible && detail?.firstApproved === false && <small className="muted lead-subline">Primo contatto da approvare</small>}</td>
            <td className="small">{item?.sendPaused ? <Chip tone="warn" plain>In pausa</Chip> : item?.scheduledAt ? fmtDateTime(item.scheduledAt) : l.nextSendAt ? fmtDateTime(l.nextSendAt) : kind && kind !== 'first' ? <span className="muted">Da programmare</span> : '—'}</td>
            <td className="small">{kind ? KIND_LABEL[kind] : '—'}</td>
            <td><div className="lead-text"><span title={detail?.excerpt ?? ''}>{detail?.excerpt ?? '—'}</span></div></td>
            <td><div className="lead-actions">
              {detail?.jiraUrl ? <a className="icon-btn" {...iconLabel('Apri scheda Jira')} href={detail.jiraUrl} target="_blank" rel="noreferrer"><ActionIcon name="external" /></a> : <LeadAction name="external" label="Apri scheda Jira" reason="Collegamento Jira non disponibile" onClick={() => {}} />}
              <Link className="icon-btn" to={path(['spazi', spaceKey, 'conversazioni', l.issueKey])} {...iconLabel('Apri conversazione e storico')}><ActionIcon name="conversation" /></Link>
              <LeadAction name="info" label="Anteprima email" reason={unavailable} onClick={() => target && setPreview({ ...target, mode: 'preview' })} />
              <LeadAction name="edit" label="Modifica testo prossima email e dati lead" reason={busy ? 'Operazione in corso' : undefined} onClick={() => setEditing(l.issueKey)} />
              <LeadAction name="send" label="Invia ora" reason={sendReason} onClick={() => target && setPreview({ ...target, mode: 'send' })} />
              <LeadAction name="calendar" label="Programma o riprogramma invio" reason={unavailable} onClick={() => target && setPreview({ ...target, mode: 'activate' })} />
              <LeadAction name={item?.sendPaused ? 'play' : 'pause'} label={item?.sendPaused ? 'Riprendi invio' : 'Metti in pausa invio'} reason={unavailable ?? (!movable ? 'Email non in coda' : undefined)} onClick={() => target && (item?.sendPaused ? setPreview({ ...target, mode: 'activate' }) : void change(l.issueKey, { action: 'pause', kind: target.kind, value: true }))} />
              <LeadAction name="top" label="Sposta in cima alla coda" reason={busy ? 'Operazione in corso' : !movable ? 'Email non in coda' : undefined} onClick={() => void change(l.issueKey, { action: 'move', before: null })} />
              <LeadAction name="approve" label="Approva primo contatto e inserisci in coda" reason={busy ? 'Operazione in corso' : !firstEligible ? 'Disponibile solo per nuovi contatti con testi Jira; le bozze IA sono in Conversazioni' : undefined} onClick={() => setBulk([l.issueKey])} />
              <LeadAction name={detail?.suspended ? 'play' : 'suspend'} label={detail?.suspended ? 'Riattiva lead' : 'Sospendi lead'} reason={detail?.suspended ? unavailable : busy ? 'Operazione in corso' : undefined} onClick={() => detail?.suspended ? target && setPreview({ ...target, mode: 'activate' }) : void change(l.issueKey, { action: 'suspend', value: true })} />
              <LeadAction name="mail" label="Invia email di prova" reason={busy ? 'Operazione in corso' : !target ? 'Nessuna email prevista' : !data?.heldByThisPc ? 'Invia dal PC incaricato' : undefined} onClick={() => target && setPreview({ ...target, mode: 'test' })} />
            </div></td>
          </tr>;
        })}</tbody>
      </table></div>}
    </section>}</Loaded>
    {preview && <Preview key={`${preview.issueKey}/${preview.mode}`} spaceKey={spaceKey} target={preview} mailbox={data?.mailbox} onClose={() => setPreview(null)} onSent={done} />}
    {editing && <LeadEditor spaceKey={spaceKey} issueKey={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); done('Dati aggiornati in Jira.'); }} />}
    {info && <LeadStatusInfo spaceKey={spaceKey} issueKey={info} onClose={() => setInfo(null)} />}
    {bulk && <BulkFirst spaceKey={spaceKey} issueKeys={bulk} onClose={() => setBulk(null)} onDone={done} />}
  </div>;
}
