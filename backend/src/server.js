import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { config } from './config.js';
import { all, getDb, one, run } from './db/index.js';
import { seed } from './db/seed.js';
import { reportError } from './lib/alerts.js';
import { encrypt, isEncrypted } from './lib/fileCrypto.js';
import { productionProblems } from './lib/productionCheck.js';
import { startBackupJob } from './services/backupService.js';
import { startExpiryJob } from './services/expiryService.js';

// 1. Refuse to run a production server with development settings.
const problems = productionProblems();
if (problems.length) {
  console.error(`\nSplitt will not start in production until these are fixed:\n${problems.map((p) => `  • ${p}`).join('\n')}\n`);
  process.exit(1);
}

// 2. Crashes and forgotten promise errors are reported, not silent.
process.on('unhandledRejection', (e) => reportError(e, 'Unhandled promise rejection'));
process.on('uncaughtException', (e) => {
  reportError(e, 'Server crashed');
  setTimeout(() => process.exit(1), 1000); // give the alert a moment; the process manager restarts us
});

getDb();
if (!one('SELECT 1 FROM areas LIMIT 1')) {
  console.log('Empty database — loading seed data.');
  seed();
}

// 3. Identity documents uploaded before encryption existed are encrypted in place.
let converted = 0;
for (const d of all("SELECT id, file_name FROM user_documents WHERE file_name NOT LIKE '%.enc'")) {
  const from = path.join(config.uploadDir, path.basename(d.file_name));
  if (!fs.existsSync(from)) continue;
  const buf = fs.readFileSync(from);
  const name = `${path.basename(d.file_name)}.enc`;
  fs.writeFileSync(path.join(config.uploadDir, name), isEncrypted(buf) ? buf : encrypt(buf), { mode: 0o600 });
  run('UPDATE user_documents SET file_name = ? WHERE id = ?', name, d.id);
  fs.rmSync(from, { force: true });
  converted++;
}
if (converted) console.log(`[security] encrypted ${converted} identity document(s) stored before encryption was added.`);

startExpiryJob();
startBackupJob();

const server = createApp().listen(config.port, '0.0.0.0', () => {
  console.log(`Splitt API listening on http://localhost:${config.port}${config.isProduction ? ' (production)' : ''}`);
});

// 4. Clean shutdown (deploys, restarts): finish open requests, then close the database.
const shutdown = (signal) => {
  console.log(`${signal} received — shutting down.`);
  server.close(() => {
    try { getDb().close(); } catch { /* already closed */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
