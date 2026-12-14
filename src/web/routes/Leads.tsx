import { useMemo, useState } from 'react';
import { DateTime } from 'luxon';
import { TEMPLATE_KINDS, STATUS_OPTIONS, type TemplateKind } from '../../shared/schemas';
import { api, type EmailPreview, type ScheduleChange } from '../api';
import { ActionIcon } from '../components/ActionIcon';
import { Chip, StatusChip } from '../components/Badges';
import { Dialog } from '../components/Dialog';
import { Loaded } from '../components/Loaded';
import { SendForecast } from '../components/SendForecast';
import { Notice } from '../components/Notice';
import { errorText, fmtDateTime, KIND_LABEL, leadName } from '../format';
import { Link, path } from '../router';
import { useAsync } from '../useAsync';

const WITH_HISTORY = new Set<string>(STATUS_OPTIONS.filter((s) => s !== 'da contattare'));
const ZONE = 'Europe/Rome';
type PreviewTarget = { issueKey: string; kind: TemplateKind; mode: 'preview' | 'send' | 'test' };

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
  const test = target.mode === 'test';
  const send = async () => {
    if (!email.data) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.sendLead(spaceKey, target.issueKey, target.kind, email.data.confirmation, test);
      onSent((test ? 'Email di prova accettata da SMTP.' : 'Email accettata da SMTP.') + (result.warnings.length ? ` ${result.warnings.join(' ')}` : ''));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return <Dialog open onClose={() => { if (!busy) onClose(); }}
    title={test ? 'Invia email di prova' : target.mode === 'send' ? 'Conferma invio ora' : 'Anteprima email'}
    actions={<>
      <button className="btn" disabled={busy} onClick={onClose}>Chiudi</button>
      {target.mode !== 'preview' && <button className="btn btn-primary" disabled={busy || !email.data} onClick={() => void send()}>{test ? 'Invia alla casella mittente' : 'Conferma invio'}</button>}
    </>}>
    <p className="muted">{target.issueKey} · {KIND_LABEL[target.kind]}</p>
    {target.mode === 'send' && <p>L’invio manuale può partire fuori fascia. Si applicano i limiti e i controlli della casella.</p>}
    {test && <p>La prova arriva alla casella mittente. La sequenza del lead resta invariata.</p>}
    <Loaded state={email} what="l’anteprima">{(data) => <EmailBody data={data} testTo={test ? mailbox : null} />}</Loaded>
    {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </Dialog>;
}

function HoverPreview({ spaceKey, target }: { spaceKey: string; target: PreviewTarget }) {
  const email = useAsync(() => api.previewJiraEmail(spaceKey, target.issueKey, target.kind), [spaceKey, target.issueKey, target.kind]);
  return <div className="panel panel-pad lead-hover" aria-hidden="true">
    <Loaded state={email} what="l’anteprima">{(data) => <div className="stack-sm">
      <strong>{data.subject}</strong>
      <div className="lead-hover-text">{data.text}</div>
    </div>}</Loaded>
  </div>;
}

export function Leads({ spaceKey }: { spaceKey: string }) {
  const leads = useAsync(() => api.leads(spaceKey), [spaceKey]);
  const scheduling = useAsync(() => api.scheduling(spaceKey), [spaceKey]);
  const [status, setStatus] = useState('');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [hover, setHover] = useState<PreviewTarget | null>(null);
  const [menu, setMenu] = useState<{ issueKey: string; top?: number; bottom?: number; right: number } | null>(null);
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<{ issueKey: string; after: boolean } | null>(null);
  const [reschedule, setReschedule] = useState<{ issueKey: string; kind: TemplateKind } | null>(null);
  const [date, setDate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');

  const data = scheduling.data;
  const items = new Map(data?.items.filter((r) => TEMPLATE_KINDS.some((kind) => kind === r.kind)).map((r) => [r.issueKey, r]));
  const details = new Map(data?.leads.map((r) => [r.issueKey, r]));
  const t = text.trim().toLowerCase();
  const rows = (leads.data ?? []).filter(
    (l) => (!status || l.status === status) && (!t || [l.company, l.email, l.firstName, l.lastName, l.issueKey].some((v) => v?.toLowerCase().includes(t))),
  ).sort((a, b) => (items.get(a.issueKey)?.position ?? Infinity) - (items.get(b.issueKey)?.position ?? Infinity));
  const counts = useMemo(() => {
    const c = new Map<string, number>();
    for (const lead of leads.data ?? []) c.set(lead.status, (c.get(lead.status) ?? 0) + 1);
    return c;
  }, [leads.data]);

  async function change(issueKey: string, value: ScheduleChange) {
    setError(null);
    setNotice('');
    setMenu(null);
    setBusy(true);
    try {
      await api.scheduleLead(spaceKey, issueKey, value);
      setReschedule(null);
      scheduling.reload();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      {data && <SendForecast days={data.days} />}
      <div className="row">
        <div className="field" style={{ width: '16rem' }}>
          <label htmlFor="lead-search">Cerca</label>
          <input id="lead-search" className="input" type="search" placeholder="Azienda, nome o email" value={text} onChange={(e) => setText(e.target.value)} />
        </div>
        <div className="field" style={{ width: '14rem' }}>
          <label htmlFor="lead-status">Stato</label>
          <select id="lead-status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Tutti gli stati ({leads.data?.length ?? 0})</option>
            {STATUS_OPTIONS.filter((s) => counts.has(s)).map((s) => (
              <option key={s} value={s}>{s.charAt(0).toUpperCase() + s.slice(1)} ({counts.get(s)})</option>
            ))}
          </select>
        </div>
      </div>
      {notice && <Notice tone="ok" live>{notice}</Notice>}
      {scheduling.error != null && !data && <Notice tone="warn">Programmazione non disponibile. <button className="btn" onClick={scheduling.reload}>Riprova</button></Notice>}
      {error != null && !reschedule && <Notice tone="bad" live>{errorText(error)}</Notice>}
      <Loaded state={leads} what="i lead">
        {() => (
          <section className="panel" aria-label="Elenco dei lead">
            {rows.length === 0 ? (
              <div className="empty"><h3>Nessun lead</h3><p>Nessun lead corrisponde alla ricerca.</p></div>
            ) : (
              <div className="table-wrap">
                <table className="table lead-table">
                  <colgroup><col style={{ width: '5%' }} /><col style={{ width: '15%' }} /><col style={{ width: '17%' }} /><col style={{ width: '17%' }} />
                    <col style={{ width: '12%' }} /><col style={{ width: '10%' }} /><col style={{ width: '14%' }} /><col style={{ width: '10%' }} /></colgroup>
                  <thead><tr><th>Coda</th><th>Azienda</th><th>Contatto</th><th>Stato</th><th>Prossimo invio</th><th>Tipo</th><th>Testo Jira</th><th>Azioni</th></tr></thead>
                  <tbody>
                    {rows.map((l) => {
                      const item = items.get(l.issueKey);
                      const detail = details.get(l.issueKey);
                      const kind = item?.kind as TemplateKind | undefined;
                      const target = kind ? { issueKey: l.issueKey, kind } : null;
                      const movable = item?.state === 'pending';
                      const canSend = movable && data?.heldByThisPc && !data.paused && !item?.sendPaused && !detail?.suspended;
                      return (
                        <tr key={l.issueKey} data-drop={over?.issueKey === l.issueKey ? (over.after ? 'after' : 'before') : undefined}
                          onDragOver={(event) => { if (drag && drag !== l.issueKey && movable) { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); setOver({ issueKey: l.issueKey, after: event.clientY > rect.top + rect.height / 2 }); } }}
                          onDragLeave={() => setOver((target) => target?.issueKey === l.issueKey ? null : target)}
                          onDrop={(event) => { event.preventDefault(); if (drag && drag !== l.issueKey && movable) void change(drag, { action: 'move', before: l.issueKey, after: over?.after }); setDrag(null); setOver(null); }}>
                          <td className="nowrap"><span className="lead-rank">
                            {movable && <span className="lead-grip" draggable={!busy} title="Trascina per riordinare"
                              onDragStart={(event) => { setDrag(l.issueKey); event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', l.issueKey); }}
                              onDragEnd={() => { setDrag(null); setOver(null); }}><ActionIcon name="grip" /></span>}
                            {item?.position ?? '—'}</span></td>
                          <td className="lead-identity" title={[l.company, l.issueKey, l.source].filter(Boolean).join(' · ')}>
                            {WITH_HISTORY.has(l.status) ? <Link to={path(['spazi', spaceKey, 'conversazioni', l.issueKey])}><strong>{l.company ?? '—'}</strong></Link> : <strong>{l.company ?? '—'}</strong>}
                            <span className="muted small mono lead-subline">{l.issueKey}{l.source ? ` · ${l.source}` : ''}</span>
                          </td>
                          <td className="lead-identity" title={[leadName({ ...l, email: null }), l.email, l.language, l.country].filter(Boolean).join(' · ')}><span>{leadName({ ...l, email: null })}</span><span className="muted small lead-subline">{l.email ?? 'senza email'}{l.language ? ` · ${l.language.toUpperCase()}` : ''}{l.country ? ` · ${l.country}` : ''}</span></td>
                          <td><StatusChip status={l.status} />{detail?.suspended && <span className="lead-subline"><Chip tone="warn" plain>Sospeso</Chip></span>}</td>
                          <td className="nowrap">{item?.sendPaused ? <Chip tone="warn" plain>In pausa</Chip> : item?.scheduledAt ? fmtDateTime(item.scheduledAt) : item && !item.suspended && Date.parse(item.dueAt) > Date.now() ? <span className="muted" title="Orario richiesto, da confermare in base alla disponibilità">{fmtDateTime(item.dueAt)}</span> : '—'}</td>
                          <td className="nowrap small">{kind ? KIND_LABEL[kind] : '—'}</td>
                          <td><div className="lead-text">
                            <span>{detail?.excerpt ?? '—'}</span>
                            {target && <button className="icon-btn" {...iconLabel('Anteprima email')}
                              onMouseEnter={() => setHover({ ...target, mode: 'preview' })}
                              onMouseLeave={() => setHover(null)}
                              onClick={() => { setHover(null); setPreview({ ...target, mode: 'preview' }); }}><ActionIcon name="info" /></button>}
                          </div></td>
                          <td><div className="lead-actions">
                            {target && <button className="icon-btn" {...iconLabel('Invia ora')} disabled={!canSend || busy} onClick={() => setPreview({ ...target, mode: 'send' })}><ActionIcon name="send" /></button>}
                            {target && movable && <button className="icon-btn" {...iconLabel(item?.sendPaused ? 'Riprendi invio' : 'Metti in pausa l’invio')} disabled={busy}
                              onClick={() => void change(l.issueKey, { action: 'pause', kind: target.kind, value: !item?.sendPaused })}><ActionIcon name={item?.sendPaused ? 'play' : 'pause'} /></button>}
                            {detail && <div className="lead-menu-wrap" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setMenu(null); }}
                              onKeyDown={(event) => { if (event.key === 'Escape') setMenu(null); }}>
                              <button className="icon-btn" {...iconLabel('Altre azioni')} aria-expanded={menu?.issueKey === l.issueKey} onClick={(event) => {
                                if (menu?.issueKey === l.issueKey) { setMenu(null); return; }
                                const anchor = event.currentTarget.getBoundingClientRect();
                                const right = Math.max(12, window.innerWidth - anchor.right);
                                setMenu({ issueKey: l.issueKey, right, ...(window.innerHeight - anchor.bottom < 205 ? { bottom: window.innerHeight - anchor.top } : { top: anchor.bottom }) });
                              }}><ActionIcon name="more" /></button>
                              {menu?.issueKey === l.issueKey && <div className="lead-menu panel" style={{ top: menu.top, bottom: menu.bottom, right: menu.right }}>
                                {target && movable && <button disabled={busy} onClick={() => {
                                  setError(null); setMenu(null); setReschedule(target);
                                  setDate(DateTime.fromISO(item.scheduledAt ?? item.dueAt).setZone(ZONE).toFormat("yyyy-MM-dd'T'HH:mm"));
                                }}><ActionIcon name="calendar" />Riprogramma data e ora</button>}
                                {movable && <button disabled={busy} onClick={() => void change(l.issueKey, { action: 'move', before: null })}><ActionIcon name="top" />Sposta in cima</button>}
                                <button disabled={busy} onClick={() => void change(l.issueKey, { action: 'suspend', value: !detail.suspended })}><ActionIcon name={detail.suspended ? 'play' : 'suspend'} />{detail.suspended ? 'Riattiva lead' : 'Sospendi lead'}</button>
                                {target && data?.heldByThisPc && <button onClick={() => { setMenu(null); setPreview({ ...target, mode: 'test' }); }}><ActionIcon name="mail" />Invia email di prova</button>}
                                <a href={detail.jiraUrl} target="_blank" rel="noreferrer"><ActionIcon name="external" />Apri in Jira</a>
                              </div>}
                            </div>}
                          </div></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </Loaded>
      {hover && !preview && <HoverPreview spaceKey={spaceKey} target={hover} />}
      {preview && <Preview key={`${preview.issueKey}/${preview.mode}`} spaceKey={spaceKey} target={preview} mailbox={data?.mailbox}
        onClose={() => setPreview(null)} onSent={(message) => { setPreview(null); setNotice(message); leads.reload(); scheduling.reload(); }} />}
      {reschedule && <Dialog open title="Riprogramma invio" onClose={() => { if (!busy) setReschedule(null); }} actions={<>
        <button className="btn" disabled={busy} onClick={() => setReschedule(null)}>Annulla</button>
        <button className="btn btn-primary" disabled={!date || busy} onClick={() => {
          const when = DateTime.fromISO(date, { zone: ZONE });
          if (!when.isValid || when.toFormat("yyyy-MM-dd'T'HH:mm") !== date) {
            setError(new Error('Data o ora non valida per il fuso Europe/Rome'));
            return;
          }
          void change(reschedule.issueKey, { action: 'reschedule', kind: reschedule.kind, dueAt: when.toUTC().toISO()! });
        }}>Salva</button>
      </>}>
        <div className="field"><label htmlFor="send-on">Data e ora (Italia)</label><input id="send-on" className="input" type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} /></div>
        {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
      </Dialog>}
    </div>
  );
}
