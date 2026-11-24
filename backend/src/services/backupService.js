import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { reportError } from '../lib/alerts.js';

/**
 * Consistent copy of the live database (SQLite VACUUM INTO works while the app is running).
 * Keeps the newest `backupKeep` files. Copy the backup folder — and data/uploads — to another
 * machine or cloud storage as well: a backup on the same disk does not survive a lost server.
 */
export function backupNow(dir = config.backupDir) {
  if (!dir) return null;
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `splitt-${stamp}.db`);
  getDb().exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  const old = fs.readdirSync(dir).filter((f) => /^splitt-.*\.db$/.test(f)).sort().reverse().slice(config.backupKeep);
  for (const f of old) fs.rmSync(path.join(dir, f), { force: true });
  return file;
}

export function startBackupJob() {
  if (!config.backupDir || !(config.backupEveryHours > 0)) return null;
  const run = () => {
    try {
      const file = backupNow();
      console.log(`[backup] saved ${file}`);
    } catch (e) {
      reportError(e, 'Database backup failed');
    }
  };
  setTimeout(run, 60_000).unref(); // first backup a minute after start
  return setInterval(run, config.backupEveryHours * 3_600_000).unref();
}
