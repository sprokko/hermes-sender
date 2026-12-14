import { createHash } from 'node:crypto';
import type { SpaceConfig } from '../../shared/schemas.js';
import { renderEmailHtml } from './compose.js';
import { resolveSignature } from './signature.js';

export function renderPreview(cfg: SpaceConfig, senderName: string, to: string, subject: string, text: string) {
  const resolved = resolveSignature(cfg, senderName);
  const html = renderEmailHtml(text, {
    ...(resolved.html ? { signature: { text: resolved.text, html: resolved.html } } : {}),
    style: cfg.emailStyle,
  });
  const confirmation = createHash('sha256').update(JSON.stringify([cfg.mailbox, to, subject, text, html])).digest('hex');
  return { to, subject, text, html, confirmation };
}
