import type { ReactNode } from 'react';
import { capital } from '../format';

const STATUS_TONE: Record<string, string> = {
  'da contattare': '',
  'invio in corso': 'info',
  'primo contatto inviato': 'info',
  'follow-up 1': 'info',
  'follow-up 2': 'info',
  'nessuna risposta': '',
  'in conversazione': 'ok',
  'da approvare': 'warn',
  'richiede attenzione': 'bad',
  conclusa: 'ok',
  disiscritto: '',
  rimbalzato: 'bad',
};

/** The outreach status of a lead: always the Italian word, with a coloured dot. */
export function StatusChip({ status }: { status: string }) {
  const tone = STATUS_TONE[status] ?? '';
  return <span className={`chip${tone ? ` chip-${tone}` : ''}`}>{capital(status)}</span>;
}

export function Chip({ tone, children, plain }: { tone?: 'ok' | 'warn' | 'bad' | 'info'; children: ReactNode; plain?: boolean }) {
  return <span className={`chip${tone ? ` chip-${tone}` : ''}${plain ? ' chip-plain' : ''}`}>{children}</span>;
}

/** Colour expresses the stage; unfamiliar project-specific names receive a stable palette colour. */
export function CommercialChip({ name }: { name: string }) {
  const normalized = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
  const stages: Record<string, number> = {
    oportunidad: 0, opportunita: 0, opportunity: 0, nuovo: 0, new: 0,
    contactado: 1, contattato: 1, contacted: 1,
    'follow-up 1': 2, 'follow-up 2': 3,
    caliente: 4, caldo: 4, hot: 4,
    'en negociacion': 5, 'in negoziazione': 5, negotiation: 5,
    ganado: 6, vinto: 6, won: 6, perdido: 7, perso: 7, lost: 7,
  };
  const fallback = [...normalized].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) >>> 0, 0) % 8;
  return <span className={`chip chip-plain commercial-chip commercial-${stages[normalized] ?? fallback}`}>{name}</span>;
}

/** A number on a tab: what needs a person. Hidden when zero. */
export function Count({ n, tone, label }: { n: number; tone?: 'bad' | 'quiet'; label: string }) {
  if (n <= 0) return null;
  return (
    <span className={`count${tone ? ` count-${tone}` : ''}`} aria-label={`${n} ${label}`}>
      {n}
    </span>
  );
}

const LIGHT: Record<'green' | 'yellow' | 'red', { label: string; glyph: string }> = {
  green: { label: 'Verde', glyph: '✓' },
  yellow: { label: 'Giallo', glyph: '!' },
  red: { label: 'Rosso', glyph: '✕' },
};

/** The traffic light: colour plus a word plus a glyph, so it never relies on colour alone. */
export function Light({ light }: { light: 'green' | 'yellow' | 'red' }) {
  return (
    <span className={`light light-${light}`} role="img" aria-label={`Semaforo ${LIGHT[light].label.toLowerCase()}`}>
      {LIGHT[light].glyph}
    </span>
  );
}
export const lightLabel = (light: 'green' | 'yellow' | 'red'): string => LIGHT[light].label;
