import { useState } from 'react';
import { api } from '../api';
import { Chip } from '../components/Badges';
import { Loaded } from '../components/Loaded';
import { useSpaces } from '../components/spaces';
import { fmtDate, fmtTime, KIND_LABEL } from '../format';
import { useAsync } from '../useAsync';

const status = { sent: 'Accettata SMTP', failed: 'Errore SMTP', claimed: 'Da verificare' } as const;

export function SendLog() {
  const { spaces } = useSpaces();
  const [filters, setFilters] = useState({ q: '', project: '', kind: '', result: '' });
  const [page, setPage] = useState(1);
  const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value !== ''));
  const log = useAsync(() => api.sendLog(`${query}&page=${page}`.replace(/^&/, '')), [query.toString(), page]);
  function update(key: keyof typeof filters, value: string) {
    setPage(1);
    setFilters({ ...filters, [key]: value });
  }

  return <div className="page stack">
    <h1>Registro invii</h1>
    <div className="row">
      <div className="field"><label htmlFor="log-search">Cerca nel registro</label><input id="log-search" className="input" type="search" placeholder="Oggetto, indirizzo o Jira" value={filters.q} onChange={(e) => update('q', e.target.value)} /></div>
      <div className="field"><label htmlFor="log-project">Progetto</label><select id="log-project" value={filters.project} onChange={(e) => update('project', e.target.value)}>
        <option value="">Tutti</option>{spaces.map((s) => <option key={s.key} value={s.key}>{s.name}</option>)}
      </select></div>
      <div className="field"><label htmlFor="log-kind">Tipo</label><select id="log-kind" value={filters.kind} onChange={(e) => update('kind', e.target.value)}>
        <option value="">Tutti</option>{Object.entries(KIND_LABEL).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></div>
      <div className="field"><label htmlFor="log-status">Esito</label><select id="log-status" value={filters.result} onChange={(e) => update('result', e.target.value)}>
        <option value="">Tutti</option>{Object.entries(status).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
      </select></div>
      <a className="btn" href={`/api/send-log.csv?${query}`} download>Esporta CSV</a>
    </div>
    <Loaded state={log} what="il registro">
      {({ rows, next }) => <>
        <div className="panel table-wrap">
          <table className="table send-log-table">
            <colgroup><col style={{ width: '13%' }} /><col style={{ width: '6.5%' }} /><col style={{ width: '17%' }} /><col style={{ width: '19%' }} />
              <col style={{ width: '9%' }} /><col style={{ width: '15.5%' }} /><col style={{ width: '13%' }} /><col style={{ width: '7%' }} /></colgroup>
            <thead><tr><th>Data e ora</th><th>Progetto</th><th>Mittente</th><th>Destinatario</th><th>Tipo</th><th>Oggetto</th><th>Esito</th><th>Jira</th></tr></thead>
            <tbody>{rows.map((row) => <tr key={row.id}>
              <td className="nowrap">{fmtDate(row.sentAt)} · {fmtTime(row.sentAt)}</td>
              <td>{row.spaceKey}</td><td className="log-ellipsis" title={row.mailbox}>{row.mailbox}</td><td className="log-ellipsis" title={row.recipient}>{row.recipient}</td>
              <td>{KIND_LABEL[row.kind]}</td><td className="log-ellipsis" title={row.subject ?? undefined}>{row.subject ?? '—'}</td>
              <td><Chip tone={row.result === 'sent' ? 'ok' : row.result === 'failed' ? 'bad' : 'warn'}>{status[row.result]}</Chip></td>
              <td className="nowrap">{row.jiraUrl ? <a href={row.jiraUrl} target="_blank" rel="noreferrer">{row.issueKey}</a> : row.issueKey}</td>
            </tr>)}</tbody>
          </table>
          {!rows.length && <div className="empty"><h3>Nessun invio trovato</h3></div>}
        </div>
        {(page > 1 || next) && <div className="row">
          <button className="btn" disabled={page === 1} onClick={() => setPage(page - 1)}>Precedente</button>
          <span>Pagina {page}</span>
          <button className="btn" disabled={!next} onClick={() => setPage(page + 1)}>Successiva</button>
        </div>}
      </>}
    </Loaded>
  </div>;
}
