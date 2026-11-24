// npm run backup — saves a copy of the database now (into BACKUP_DIR, default data/backups).
import { getDb } from '../src/db/index.js';
import { backupNow } from '../src/services/backupService.js';

getDb();
const file = backupNow();
console.log(file ? `Backup saved: ${file}` : 'Backups are switched off (BACKUP_DIR=off).');
