import { useId, useRef, useState } from 'react';
import type { JiraFieldOption } from '../api';

export function searchJiraFields(fields: JiraFieldOption[], query: string): JiraFieldOption[] {
  const q = query.trim().toLocaleLowerCase();
  return fields.filter((f) => `${f.name} ${f.id}`.toLocaleLowerCase().includes(q))
    .sort((a, b) => Number(b.projectAvailable === true) - Number(a.projectAvailable === true) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** Editable WAI-ARIA combobox. The saved ID is independent from the search text. */
export function JiraFieldCombobox({ id, label = id, fields, value, onChange, required = false }: {
  id: string; label?: string; fields: JiraFieldOption[]; value: string; onChange: (id: string) => void; required?: boolean;
}) {
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const selected = fields.find((f) => f.id === value);
  const options = searchJiraFields(fields, query);
  const choose = (next: string) => { onChange(next); setQuery(''); setOpen(false); input.current?.focus(); };
  const show = () => { setOpen(true); setActive(0); };
  return (
    <div className="jira-combobox" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { setOpen(false); setQuery(''); } }}>
      <div className="jira-combobox-control">
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6" /></svg>
        <input ref={input} id={id} role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={listId}
          aria-activedescendant={open && options[active] ? `${listId}-${active}` : undefined} aria-required={required}
          autoComplete="off" placeholder="Cerca per nome o ID Jira…" value={open ? query : selected ? `${selected.name} (${selected.id})` : value}
          onClick={show} onChange={(e) => { setQuery(e.target.value); show(); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault(); setOpen(true);
              setActive((i) => open ? Math.max(0, Math.min(options.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1))) : 0);
            } else if (e.key === 'Enter' && open) { e.preventDefault(); if (options[active]) choose(options[active].id); }
            else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); setQuery(''); }
            else if (open && (e.key === 'Home' || e.key === 'End')) { e.preventDefault(); setActive(e.key === 'Home' ? 0 : Math.max(0, options.length - 1)); }
          }} />
        {value && <button type="button" className="btn btn-ghost btn-sm" aria-label={`Cancella selezione ${label}`} onClick={() => choose('')}>×</button>}
        <button type="button" className="btn btn-ghost btn-sm" aria-label={`Apri elenco ${label}`} aria-expanded={open} onClick={() => { setOpen(!open); setQuery(''); setActive(0); input.current?.focus(); }}>▾</button>
      </div>
      {open && <ul id={listId} role="listbox" className="jira-combobox-list" aria-label="Campi Jira">
        {!options.length && <li role="presentation" className="muted">Nessun campo trovato</li>}
        {options.map((f, i) => <li id={`${listId}-${i}`} key={f.id} role="option" aria-selected={f.id === value}
          data-active={active === i} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(f.id)}
          ref={(el) => { if (open && active === i) el?.scrollIntoView?.({ block: 'nearest' }); }}>
          <strong>{f.name}</strong> <span className="mono small">{f.id}</span>
          {f.projectAvailable === true && <span className="hint">Disponibile nel progetto</span>}
        </li>)}
      </ul>}
    </div>
  );
}
