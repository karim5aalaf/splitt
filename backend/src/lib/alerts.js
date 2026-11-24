import { config } from '../config.js';

/**
 * Reports a server problem: always to the log and, when ALERT_WEBHOOK_URL is set, to a chat
 * webhook (Slack uses `text`, Discord uses `content` — both are sent). The same message is sent
 * at most once every 10 minutes so an outage doesn't flood the channel.
 */
const lastSent = new Map();
const QUIET_MS = 10 * 60_000;

export function reportError(err, context = '') {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[error]${context ? ` ${context}:` : ''}`, err instanceof Error ? err.stack : err);
  if (!config.alertWebhookUrl) return;
  const key = `${context}|${message}`;
  const t = Date.now();
  if (lastSent.has(key) && t - lastSent.get(key) < QUIET_MS) return;
  lastSent.set(key, t);
  if (lastSent.size > 500) lastSent.delete(lastSent.keys().next().value);
  const text = `🚨 Splitt API${config.isProduction ? '' : ' (dev)'}: ${context ? `${context} — ` : ''}${message}`.slice(0, 1900);
  fetch(config.alertWebhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, content: text }),
    signal: AbortSignal.timeout(5000),
  }).catch((e) => console.error('[alerts] could not deliver alert:', e.message));
}
