import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { errorText, fmtDateTime } from '../format';
import { useAsync } from '../useAsync';
import { ActionIcon } from './ActionIcon';
import { Notice } from './Notice';

export function useJiraSyncRefresh(spaceKey: string, reload: () => void) {
  const latest = useRef(reload); latest.current = reload;
  useEffect(() => {
    const refresh = (event: Event) => { if ((event as CustomEvent<string>).detail === spaceKey) latest.current(); };
    window.addEventListener('hermes-jira-synced', refresh);
    return () => window.removeEventListener('hermes-jira-synced', refresh);
  }, [spaceKey]);
}
export function JiraSync({ spaceKey, onSynced }: { spaceKey: string; onSynced: () => void }) {
  const state = useAsync(() => api.syncState(spaceKey), [spaceKey]);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [error, setError] = useState<unknown>(null);
  return <div className="stack-sm jira-sync">
    <button className="btn" disabled={busy || state.loading || state.data?.busy} aria-busy={busy} onClick={() => {
      if (running.current) return;
      running.current = true; setBusy(true); setError(null);
      void api.syncJira(spaceKey).then((result) => {
        state.set({ busy: false, lastSuccessAt: result.lastSuccessAt });
        window.dispatchEvent(new CustomEvent('hermes-jira-synced', { detail: spaceKey }));
        onSynced();
      }).catch(setError).finally(() => { running.current = false; setBusy(false); });
    }}><span className={busy ? 'sync-spinner' : ''}><ActionIcon name="refresh" /></span>{busy ? 'Sincronizzazione in corso…' : 'Aggiorna / Sincronizza Jira'}</button>
    <small className="muted">{state.data?.lastSuccessAt ? `Ultimo aggiornamento: ${fmtDateTime(state.data.lastSuccessAt)}` : 'Sincronizza dati e conversazioni; nessun invio diretto.'}</small>
    {error != null && <Notice tone="bad">{errorText(error)}</Notice>}
  </div>;
}
