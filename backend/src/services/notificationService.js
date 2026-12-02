import { config } from '../config.js';
import { all, one, run } from '../db/index.js';
import { render } from '../i18n/notifications.js';
import { now } from '../lib/clock.js';
import { reportError } from '../lib/alerts.js';
import { localizeParams } from './placeNames.js';

/**
 * Sends an in-app notification rendered in the recipient's language (see i18n/notifications.js
 * for every type). The params are also stored, so the text can be re-rendered if needed.
 */
export function notify(userId, type, params = {}, data = {}) {
  const lang = one('SELECT language FROM users WHERE id = ?', userId)?.language ?? 'en';
  const { title, body } = render(type, lang, localizeParams(params, lang));
  const info = run(
    'INSERT INTO notifications (user_id, type, title, body, data, params, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    userId, type, title, body, JSON.stringify(data), JSON.stringify(params ?? {}), now().toISOString(),
  );
  if (config.pushEnabled) setImmediate(() => sendPush(userId, title, body, { ...data, type }).catch((e) => reportError(e, 'Push notification failed')));
  return Number(info.lastInsertRowid);
}

/** Notifies every active admin (used for SOS alerts). */
export function notifyAdmins(type, params, data) {
  for (const a of all("SELECT id FROM users WHERE role = 'admin' AND is_active = 1")) notify(a.id, type, params, data);
}

let pushFetch = (...a) => fetch(...a);
/** Tests replace the network call. */
export function setPushFetch(fn) { pushFetch = fn ?? ((...a) => fetch(...a)); }

/**
 * Best-effort Expo push delivery (the in-app notification centre stays the source of truth).
 * Tokens Expo reports as DeviceNotRegistered (app removed, token rotated) are deleted.
 */
export async function sendPush(userId, title, body, data) {
  const tokens = all('SELECT token FROM push_tokens WHERE user_id = ?', userId).map((r) => r.token);
  for (let i = 0; i < tokens.length; i += 100) {
    const batch = tokens.slice(i, i + 100);
    const res = await pushFetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(batch.map((to) => ({ to, title, body, data, sound: 'default', channelId: 'default', priority: 'high' }))),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Expo push HTTP ${res.status}`);
    const tickets = (await res.json())?.data ?? [];
    tickets.forEach((t, j) => {
      if (t?.status === 'error' && t.details?.error === 'DeviceNotRegistered') run('DELETE FROM push_tokens WHERE token = ?', batch[j]);
    });
  }
}

export function listNotifications(userId, { limit = 50, unreadOnly = false } = {}) {
  const rows = all(
    `SELECT * FROM notifications WHERE user_id = ? ${unreadOnly ? 'AND read_at IS NULL' : ''}
     ORDER BY id DESC LIMIT ?`,
    userId, limit,
  );
  const unread = one('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId).n;
  const lang = one('SELECT language FROM users WHERE id = ?', userId)?.language ?? 'en';
  return {
    unread,
    items: rows.map((r) => ({
      id: r.id, type: r.type, ...inLanguage(r, lang),
      data: r.data ? JSON.parse(r.data) : {}, read: !!r.read_at, createdAt: r.created_at,
    })),
  };
}

/** An alert in the user's current language (alerts saved before params were kept stay as written). */
function inLanguage(r, lang) {
  if (!r.params) return { title: r.title, body: r.body };
  try {
    return render(r.type, lang, localizeParams(JSON.parse(r.params), lang));
  } catch {
    return { title: r.title, body: r.body };
  }
}

export function markRead(userId, id) {
  run('UPDATE notifications SET read_at = ? WHERE id = ? AND user_id = ? AND read_at IS NULL', now().toISOString(), id, userId);
}

export function markAllRead(userId) {
  run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', now().toISOString(), userId);
}

export const isExpoPushToken = (t) => typeof t === 'string' && /^Expo(nent)?PushToken\[[\w-]+\]$/.test(t);

/** A device belongs to whoever signed in on it last. */
export function registerPushToken(userId, token) {
  run('INSERT INTO push_tokens (token, user_id) VALUES (?, ?) ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id',
    token, userId);
}

/** Sign-out: this device stops receiving the user's notifications. */
export function removePushToken(userId, token) {
  run('DELETE FROM push_tokens WHERE token = ? AND user_id = ?', token, userId);
}
