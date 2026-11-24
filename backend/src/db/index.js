import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { config } from '../config.js';

const schemaPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'schema.sql');

let db = null;

/** Opens (or re-opens) the database and applies the schema. ':memory:' is used by tests. */
export function openDb(file = config.dbFile) {
  if (db) db.close();
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
  db.exec(fs.readFileSync(schemaPath, 'utf8'));
  migrate(db);
  return db;
}

/** Columns added after the first release. ADD COLUMN is idempotent here: we skip existing ones. */
const MIGRATIONS = [
  ['users', 'language', "TEXT NOT NULL DEFAULT 'en' CHECK (language IN ('en','ar'))"],
  ['users', 'payment_method', "TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','wallet'))"],
  ['ride_requests', 'flex_minutes', 'INTEGER NOT NULL DEFAULT 0 CHECK (flex_minutes IN (0,15,30))'],
  ['ride_requests', 'women_only', 'INTEGER NOT NULL DEFAULT 0'],
  ['ride_requests', 'recurring_id', 'INTEGER REFERENCES recurring_bookings(id)'],
  ['shared_rides', 'women_only', 'INTEGER NOT NULL DEFAULT 0'],
  ['ride_seats', 'board_status', "TEXT NOT NULL DEFAULT 'pending' CHECK (board_status IN ('pending','boarded','no_show'))"],
  ['ride_seats', 'payment_method', "TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash','wallet'))"],
  ['checkpoints', 'photo_file', 'TEXT'],
  ['shared_rides', 'solo_status', "TEXT CHECK (solo_status IN ('pending','accepted','declined'))"],
  ['shared_rides', 'solo_requested_at', 'TEXT'],
  ['ride_seats', 'no_show_fee', 'INTEGER NOT NULL DEFAULT 0'],
  // Google Maps integration
  ['checkpoints', 'place_id', 'TEXT'],
  ['checkpoints', 'source', "TEXT NOT NULL DEFAULT 'admin'"],
  ['checkpoints', 'rating', 'REAL'],
  ['destinations', 'place_id', 'TEXT'],
  ['destinations', 'source', "TEXT NOT NULL DEFAULT 'admin'"],
  ['destinations', 'is_featured', 'INTEGER NOT NULL DEFAULT 1'],
  ['match_requests', 'proposed_distance_km', 'REAL'],
  ['match_requests', 'proposed_duration_min', 'INTEGER'],
  ['checkpoints', 'photo_mime', 'TEXT'],
  // Launch hardening
  ['users', 'token_version', 'INTEGER NOT NULL DEFAULT 0'], // bumped on password reset → signs out every device
  ['users', 'failed_logins', 'INTEGER NOT NULL DEFAULT 0'],
  ['users', 'locked_until', 'TEXT'],
  ['users', 'phone_verified_at', 'TEXT'],
];

function migrate(d) {
  for (const [table, column, def] of MIGRATIONS) {
    const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
}

export function getDb() {
  if (!db) openDb();
  return db;
}

let depth = 0;

/**
 * Runs fn inside a write transaction. BEGIN IMMEDIATE takes the write lock up front, so
 * check-then-update sequences (e.g. "is this request still open? then match it") are atomic.
 * Nested calls join the outer transaction.
 */
export function tx(fn) {
  const d = getDb();
  if (depth > 0) return fn(d);
  d.exec('BEGIN IMMEDIATE');
  depth++;
  try {
    const result = fn(d);
    d.exec('COMMIT');
    return result;
  } catch (err) {
    d.exec('ROLLBACK');
    throw err;
  } finally {
    depth--;
  }
}

export const one = (sql, ...params) => getDb().prepare(sql).get(...params);
export const all = (sql, ...params) => getDb().prepare(sql).all(...params);
export const run = (sql, ...params) => getDb().prepare(sql).run(...params);
