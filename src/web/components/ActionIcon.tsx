import type { ReactNode } from 'react';

// Lucide icon paths (ISC). Kept inline with the other interface icons.
const paths: Record<string, ReactNode> = {
  refresh: <><path d="M20 7a9 9 0 1 0 1 8M20 3v5h-5" /></>,
  edit: <><path d="m16 3 5 5-12 12-6 1 1-6Z M14 5l5 5" /></>,
  approve: <><circle cx="12" cy="12" r="10" /><path d="m7 12 3 3 7-7" /></>,
  conversation: <path d="M21 11a9 9 0 0 1-9 9H3l2-4a9 9 0 1 1 16-5Z" />,
  grip: <><circle cx="9" cy="5" r="1" /><circle cx="9" cy="12" r="1" /><circle cx="9" cy="19" r="1" /><circle cx="15" cy="5" r="1" /><circle cx="15" cy="12" r="1" /><circle cx="15" cy="19" r="1" /></>,
  send: <><path d="M22 2 7 17" /><path d="M22 2 15 22l-4-9-9-4Z" /></>,
  calendar: <><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18M12 14v4m-2-2h4" /></>,
  pause: <><rect x="6" y="4" width="4" height="16" rx="1" /><rect x="14" y="4" width="4" height="16" rx="1" /></>,
  play: <path d="m8 5 12 7-12 7Z" />,
  info: <><circle cx="12" cy="12" r="10" /><path d="M12 16v-4m0-4h.01" /></>,
  more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
  top: <path d="M5 4h14m-7 16V8m-6 6 6-6 6 6" />,
  external: <path d="M13 5h6v6m0-6-9 9m7-2v6a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h6" />,
  mail: <><rect x="2" y="4" width="20" height="16" rx="2" /><path d="m22 6-10 7L2 6" /></>,
  suspend: <><circle cx="12" cy="12" r="10" /><path d="m4.9 4.9 14.2 14.2" /></>,
};

export function ActionIcon({ name }: { name: string }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
}
