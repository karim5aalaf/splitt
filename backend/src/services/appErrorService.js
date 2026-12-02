import { z } from 'zod';
import { all, one, run } from '../db/index.js';
import { reportError } from '../lib/alerts.js';
import { now } from '../lib/clock.js';

/**
 * Crash and error reports sent by the phone and web app. Each one is kept for 90 days (the admin
 * Overview shows the latest) and goes to the same alert channel as server problems
 * (ALERT_WEBHOOK_URL). Reports carry no personal details beyond the account number.
 */
const KEEP_DAYS = 90;

const reportSchema = z.object({
  message: z.string().trim().min(1).max(500),
  stack: z.string().max(4000).optional(),
  screen: z.string().trim().max(120).optional(),
  platform: z.enum(['ios', 'android', 'web']),
  appVersion: z.string().trim().max(40).optional(),
  fatal: z.boolean().optional(),
});

export function recordAppError(raw, userId = null) {
  const r = reportSchema.parse(raw);
  const t = now();
  run('INSERT INTO app_errors (user_id, platform, app_version, screen, message, stack, fatal, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    userId, r.platform, r.appVersion ?? null, r.screen ?? null, r.message, r.stack ?? null, r.fatal ? 1 : 0, t.toISOString());
  run('DELETE FROM app_errors WHERE created_at < ?', new Date(t.getTime() - KEEP_DAYS * 86_400_000).toISOString());
  const err = new Error(r.message);
  err.stack = r.stack ?? r.message;
  reportError(err, `Phone app (${r.platform}${r.appVersion ? ` ${r.appVersion}` : ''})${r.screen ? ` on ${r.screen}` : ''}${r.fatal ? ', crashed' : ''}`);
  return { ok: true };
}

/** Admin Overview: how many in the last 7 days, and the latest ones grouped by message. */
export function recentAppErrors() {
  const since = new Date(now().getTime() - 7 * 86_400_000).toISOString();
  const latest = all(`SELECT message, platform, screen, MAX(created_at) AS last_at, COUNT(*) AS n, MAX(fatal) AS fatal,
                             COUNT(DISTINCT user_id) AS people
                      FROM app_errors WHERE created_at >= ? GROUP BY message, platform ORDER BY last_at DESC LIMIT 10`, since);
  return {
    lastWeek: one('SELECT COUNT(*) AS n FROM app_errors WHERE created_at >= ?', since).n,
    latest: latest.map((e) => ({ message: e.message, platform: e.platform, screen: e.screen, lastAt: e.last_at, count: e.n, people: e.people, crashed: !!e.fatal })),
  };
}
