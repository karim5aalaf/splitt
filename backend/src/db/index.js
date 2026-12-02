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
  renameColumns(db); // before the schema, so its indexes find the new column names
  db.exec(fs.readFileSync(schemaPath, 'utf8'));
  migrate(db);
  return db;
}

/**
 * Renamed columns. Passengers now choose the time they want to ARRIVE (owner decision), so
 * "departure_time" became "arrival_time"; the pickup instant stays in shared_rides.departure_at.
 * SQLite updates indexes that use a renamed column by itself.
 */
const RENAMES = [
  ['ride_requests', 'departure_time', 'arrival_time'],
  ['shared_rides', 'departure_time', 'arrival_time'],
  ['recurring_bookings', 'departure_time', 'arrival_time'],
];

function renameColumns(d) {
  for (const [table, from, to] of RENAMES) {
    const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (cols.includes(from) && !cols.includes(to)) d.exec(`ALTER TABLE ${table} RENAME COLUMN ${from} TO ${to}`);
  }
}

/** Columns added after the first release. ADD COLUMN is idempotent here: we skip existing ones. */
const MIGRATIONS = [
  ['shared_rides', 'driver_lat', 'REAL'], // the driver's live position on the way to the pickups
  ['shared_rides', 'driver_lng', 'REAL'],
  ['shared_rides', 'driver_located_at', 'TEXT'],
  ['users', 'deleted_at', 'TEXT'], // the person deleted their account (details removed, records kept)
  ['driver_profiles', 'license_reminded', 'TEXT'], // '<expiry>:soon' / '<expiry>:expired' once told
  ['notifications', 'params', 'TEXT'], // raw values, so an alert can be shown again in another language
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
  // Arrival-time booking and late driver dispatch
  ['ride_requests', 'est_duration_min', 'INTEGER'], // drive estimate, for the "pickup around" preview
  ['shared_rides', 'arrival_at', 'TEXT'], // UTC: when the passengers want to arrive
  ['shared_rides', 'drivers_notified_at', 'TEXT'], // when the ride was opened to drivers (2 h before pickup)
  ['shared_rides', 'driver_bonus', 'INTEGER NOT NULL DEFAULT 0'], // piasters Splitt adds if no driver took it in time
  ['shared_rides', 'bonus_offered_at', 'TEXT'],
  // Nearby destinations: two drop-offs. Fares stay 'shared base split 50/50' + each passenger's own extras.
  ['match_requests', 'target_extra', 'INTEGER NOT NULL DEFAULT 0'], // piasters the posting passenger pays on top of half
  ['match_requests', 'requester_extra', 'INTEGER NOT NULL DEFAULT 0'],
  ['match_requests', 'dropoff_first', "TEXT CHECK (dropoff_first IN ('target','requester'))"], // NULL = one drop-off
  ['match_requests', 'second_leg_km', 'REAL'],
  ['shared_rides', 'extras_fare', 'INTEGER NOT NULL DEFAULT 0'], // sum of the passengers' extras (all to the driver)
  ['ride_seats', 'extra_fare', 'INTEGER NOT NULL DEFAULT 0'], // included in fare_share
  ['ride_seats', 'destination_id', 'INTEGER REFERENCES destinations(id)'],
  ['ride_seats', 'dropoff_order', 'INTEGER NOT NULL DEFAULT 1'],
  ['ride_seats', 'dropped_at', 'TEXT'],
  // Home pickup. Exact home positions are kept only on the request/seat and shown only to the ride's driver.
  ['ride_requests', 'pickup_mode', "TEXT NOT NULL DEFAULT 'checkpoint' CHECK (pickup_mode IN ('checkpoint','home'))"],
  ['ride_requests', 'home_lat', 'REAL'],
  ['ride_requests', 'home_lng', 'REAL'],
  ['ride_requests', 'home_address', 'TEXT'],
  ['passenger_profiles', 'saved_home_lat', 'REAL'], // remembered for the next booking
  ['passenger_profiles', 'saved_home_lng', 'REAL'],
  ['passenger_profiles', 'saved_home_address', 'TEXT'],
  ['match_requests', 'plan_json', 'TEXT'], // pickup order, stops and the extras breakdown both passengers saw
  ['ride_seats', 'pickup_mode', "TEXT NOT NULL DEFAULT 'checkpoint' CHECK (pickup_mode IN ('checkpoint','home','spot'))"],
  ['ride_seats', 'pickup_checkpoint_id', 'INTEGER REFERENCES checkpoints(id)'], // the meeting point (or chosen spot)
  ['ride_seats', 'pickup_lat', 'REAL'],
  ['ride_seats', 'pickup_lng', 'REAL'],
  ['ride_seats', 'pickup_address', 'TEXT'],
  ['ride_seats', 'pickup_order', 'INTEGER NOT NULL DEFAULT 1'],
  ['ride_seats', 'pickup_at', 'TEXT'], // UTC: when the driver picks this passenger up
  ['ride_seats', 'home_fare', 'INTEGER NOT NULL DEFAULT 0'], // part of extra_fare
  ['ride_seats', 'dropoff_fare', 'INTEGER NOT NULL DEFAULT 0'], // part of extra_fare
  ['shared_rides', 'pickup_changed_at', 'TEXT'],
  ['shared_rides', 'after_first_drop_min', 'INTEGER NOT NULL DEFAULT 0'],
  // Stop-by-stop trip: when the driver reached each passenger's pickup.
  ['ride_seats', 'pickup_arrived_at', 'TEXT'],
  // Lateness: the passenger's late fee (part of fare_share, to the driver) and the driver's lateness pay to the passenger.
  ['ride_seats', 'boarded_at', 'TEXT'],
  ['ride_seats', 'late_fee', 'INTEGER NOT NULL DEFAULT 0'],
  ['ride_seats', 'driver_late_comp', 'INTEGER NOT NULL DEFAULT 0'],
  // Round trip: the way back is its own request, linked to the outbound one.
  ['ride_requests', 'return_of', 'INTEGER REFERENCES ride_requests(id)'],
  ['recurring_bookings', 'return_arrival_time', 'TEXT'], // weekly plan: also post the way back (same day)
  ['recurring_bookings', 'pickup_mode', "TEXT NOT NULL DEFAULT 'checkpoint'"],
  ['recurring_bookings', 'home_lat', 'REAL'],
  ['recurring_bookings', 'home_lng', 'REAL'],
  ['recurring_bookings', 'home_address', 'TEXT'],
  // Meeting points added by the bulk import wait for a quick admin review (they are usable meanwhile).
  ['checkpoints', 'needs_review', 'INTEGER NOT NULL DEFAULT 0'], // second drop-off leg + stop, kept when pickups change
];

function migrate(d) {
  for (const [table, column, def] of MIGRATIONS) {
    const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(column)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  }
  // Rides made before home pickup: their whole extra was the second drop-off.
  d.exec('UPDATE ride_seats SET dropoff_fare = extra_fare WHERE dropoff_fare = 0 AND home_fare = 0 AND extra_fare > 0');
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
