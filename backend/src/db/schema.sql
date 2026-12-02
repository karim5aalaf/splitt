-- Splitt database schema (SQLite dialect; portable to PostgreSQL).
-- Money is stored as INTEGER piasters (EGP 1 = 100).

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id                  INTEGER PRIMARY KEY,
  role                TEXT NOT NULL CHECK (role IN ('passenger','driver','admin')),
  full_name           TEXT NOT NULL,
  phone               TEXT NOT NULL UNIQUE,
  email               TEXT UNIQUE,
  password_hash       TEXT NOT NULL,
  gender              TEXT NOT NULL CHECK (gender IN ('male','female')),
  date_of_birth       TEXT NOT NULL,
  national_id         TEXT NOT NULL UNIQUE,
  verification_status TEXT NOT NULL DEFAULT 'pending'
                      CHECK (verification_status IN ('pending','approved','rejected')),
  verification_note   TEXT,
  terms_version       TEXT NOT NULL,
  terms_accepted_at   TEXT NOT NULL,
  is_active           INTEGER NOT NULL DEFAULT 1,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS areas (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  governorate TEXT NOT NULL,
  center_lat  REAL NOT NULL,
  center_lng  REAL NOT NULL,
  is_active   INTEGER NOT NULL DEFAULT 1
);

-- Undirected "these two areas may share a checkpoint" relation (stored with area_id < linked_area_id).
CREATE TABLE IF NOT EXISTS area_links (
  area_id        INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  linked_area_id INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  PRIMARY KEY (area_id, linked_area_id),
  CHECK (area_id < linked_area_id)
);

CREATE TABLE IF NOT EXISTS checkpoints (
  id          INTEGER PRIMARY KEY,
  area_id     INTEGER NOT NULL REFERENCES areas(id),
  name        TEXT NOT NULL,
  landmark    TEXT,
  lat         REAL NOT NULL,
  lng         REAL NOT NULL,
  is_active   INTEGER NOT NULL DEFAULT 1,
  UNIQUE (area_id, name)
);

CREATE TABLE IF NOT EXISTS destinations (
  id        INTEGER PRIMARY KEY,
  name      TEXT NOT NULL UNIQUE,
  address   TEXT,
  lat       REAL NOT NULL,
  lng       REAL NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS passenger_profiles (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  home_area_id INTEGER REFERENCES areas(id)
);

CREATE TABLE IF NOT EXISTS driver_profiles (
  user_id               INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  license_number        TEXT NOT NULL UNIQUE,
  license_expiry        TEXT NOT NULL,
  vehicle_make          TEXT NOT NULL,
  vehicle_model         TEXT NOT NULL,
  vehicle_year          INTEGER NOT NULL,
  vehicle_color         TEXT NOT NULL,
  plate_number          TEXT NOT NULL UNIQUE,
  front_passenger_seats INTEGER NOT NULL DEFAULT 1 CHECK (front_passenger_seats BETWEEN 0 AND 2),
  rear_seats            INTEGER NOT NULL DEFAULT 3 CHECK (rear_seats BETWEEN 0 AND 4)
);

CREATE TABLE IF NOT EXISTS driver_service_areas (
  driver_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  area_id   INTEGER NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
  PRIMARY KEY (driver_id, area_id)
);

CREATE TABLE IF NOT EXISTS user_documents (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc_type    TEXT NOT NULL CHECK (doc_type IN
               ('national_id_front','national_id_back','driver_license','vehicle_license','selfie')),
  file_name   TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (user_id, doc_type)
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ride_requests (
  id                     INTEGER PRIMARY KEY,
  passenger_id           INTEGER NOT NULL REFERENCES users(id),
  destination_id         INTEGER NOT NULL REFERENCES destinations(id),
  area_id                INTEGER NOT NULL REFERENCES areas(id),
  travel_date            TEXT NOT NULL,          -- YYYY-MM-DD (Cairo)
  arrival_time           TEXT NOT NULL,          -- HH:MM, 30-minute slot: when the passenger wants to ARRIVE
  pickup_lat             REAL,                   -- optional approximate location
  pickup_lng             REAL,
  proposed_checkpoint_id INTEGER REFERENCES checkpoints(id),
  estimated_total_fare   INTEGER,
  status                 TEXT NOT NULL DEFAULT 'open'
                         CHECK (status IN ('open','matched','completed','cancelled','expired')),
  shared_ride_id         INTEGER REFERENCES shared_rides(id),
  status_reason          TEXT,
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_request_active_slot
  ON ride_requests (passenger_id, travel_date, arrival_time) WHERE status IN ('open','matched');
CREATE INDEX IF NOT EXISTS ix_request_search
  ON ride_requests (status, travel_date, destination_id, arrival_time);

CREATE TABLE IF NOT EXISTS match_requests (
  id                     INTEGER PRIMARY KEY,
  requester_request_id   INTEGER NOT NULL REFERENCES ride_requests(id),
  target_request_id      INTEGER NOT NULL REFERENCES ride_requests(id),
  proposed_checkpoint_id INTEGER NOT NULL REFERENCES checkpoints(id),
  proposed_total_fare    INTEGER NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending','accepted','rejected','cancelled','superseded','expired')),
  created_at             TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  responded_at           TEXT,
  CHECK (requester_request_id <> target_request_id),
  UNIQUE (requester_request_id, target_request_id)
);

CREATE TABLE IF NOT EXISTS shared_rides (
  id                    INTEGER PRIMARY KEY,
  match_request_id      INTEGER NOT NULL UNIQUE REFERENCES match_requests(id),
  request_a_id          INTEGER NOT NULL REFERENCES ride_requests(id),
  request_b_id          INTEGER NOT NULL REFERENCES ride_requests(id),
  passenger_a_id        INTEGER NOT NULL REFERENCES users(id),
  passenger_b_id        INTEGER NOT NULL REFERENCES users(id),
  destination_id        INTEGER NOT NULL REFERENCES destinations(id),
  checkpoint_id         INTEGER NOT NULL REFERENCES checkpoints(id),
  travel_date           TEXT NOT NULL,
  arrival_time        TEXT NOT NULL,
  departure_at          TEXT NOT NULL,          -- UTC: pickup (the car leaves the meeting point), worked back from the arrival time
  checkpoint_arrival_at TEXT NOT NULL,          -- driver must be at checkpoint by this instant
  distance_km           REAL NOT NULL,
  est_duration_min      INTEGER NOT NULL,
  total_fare            INTEGER NOT NULL CHECK (total_fare > 500 AND total_fare % 2 = 0),
  passenger_share       INTEGER NOT NULL CHECK (passenger_share * 2 = total_fare),
  platform_fee          INTEGER NOT NULL CHECK (platform_fee = 500),
  driver_net            INTEGER NOT NULL CHECK (driver_net = total_fare - 500),
  required_front_seats  INTEGER NOT NULL,
  required_rear_seats   INTEGER NOT NULL,
  status                TEXT NOT NULL DEFAULT 'awaiting_driver'
                        CHECK (status IN ('awaiting_driver','driver_assigned','driver_arrived',
                                          'in_progress','completed','cancelled','expired')),
  driver_id             INTEGER REFERENCES users(id),
  driver_assigned_at    TEXT,
  arrived_at            TEXT,
  started_at            TEXT,
  completed_at          TEXT,
  cancelled_at          TEXT,
  cancelled_by          INTEGER REFERENCES users(id),
  status_reason         TEXT,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  CHECK (passenger_a_id <> passenger_b_id)
);
CREATE INDEX IF NOT EXISTS ix_ride_status ON shared_rides (status, travel_date);
CREATE INDEX IF NOT EXISTS ix_ride_driver ON shared_rides (driver_id, status);

-- Exactly two seats per ride: (ride, passenger) is unique and the seat column is constrained.
CREATE TABLE IF NOT EXISTS ride_seats (
  ride_id        INTEGER NOT NULL REFERENCES shared_rides(id) ON DELETE CASCADE,
  passenger_id   INTEGER NOT NULL REFERENCES users(id),
  seat           TEXT NOT NULL CHECK (seat IN ('front','rear')),
  fare_share     INTEGER NOT NULL,
  payment_status TEXT NOT NULL DEFAULT 'due' CHECK (payment_status IN ('due','paid','void')),
  PRIMARY KEY (ride_id, passenger_id)
);

CREATE TABLE IF NOT EXISTS driver_ride_rejections (
  ride_id    INTEGER NOT NULL REFERENCES shared_rides(id) ON DELETE CASCADE,
  driver_id  INTEGER NOT NULL REFERENCES users(id),
  reason     TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (ride_id, driver_id)
);

-- Platform revenue ledger: one fixed EGP 5 entry per COMPLETED ride.
CREATE TABLE IF NOT EXISTS platform_fees (
  id         INTEGER PRIMARY KEY,
  ride_id    INTEGER NOT NULL UNIQUE REFERENCES shared_rides(id),
  driver_id  INTEGER NOT NULL REFERENCES users(id),
  amount     INTEGER NOT NULL CHECK (amount = 500),
  status     TEXT NOT NULL DEFAULT 'due' CHECK (status IN ('due','settled')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  settled_at TEXT
);

CREATE TABLE IF NOT EXISTS ride_events (
  id         INTEGER PRIMARY KEY,
  ride_id    INTEGER NOT NULL REFERENCES shared_rides(id) ON DELETE CASCADE,
  actor_id   INTEGER REFERENCES users(id),
  event      TEXT NOT NULL,
  detail     TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type       TEXT NOT NULL,
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  data       TEXT,
  params     TEXT,
  read_at    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_notifications_user ON notifications (user_id, read_at, id);

CREATE TABLE IF NOT EXISTS push_tokens (
  token   TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE
);

-- One-time SMS codes (sign-up, password reset, admin sign-in). Only a keyed hash of the code is stored.
CREATE TABLE IF NOT EXISTS phone_codes (
  id          INTEGER PRIMARY KEY,
  phone       TEXT NOT NULL,
  purpose     TEXT NOT NULL CHECK (purpose IN ('register','reset','login')),
  code_hash   TEXT NOT NULL,
  ip          TEXT,
  attempts    INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  consumed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_phone_codes_phone ON phone_codes (phone, purpose, created_at);

-- ---------- Phase 2 ----------
-- Columns added to existing tables live in db/index.js (MIGRATIONS) so old databases upgrade in place.

-- Weekly repeating bookings. A real ride_request is posted automatically on the day before each trip.
CREATE TABLE IF NOT EXISTS recurring_bookings (
  id                 INTEGER PRIMARY KEY,
  passenger_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  destination_id     INTEGER NOT NULL REFERENCES destinations(id),
  area_id            INTEGER NOT NULL REFERENCES areas(id),
  arrival_time     TEXT NOT NULL,
  flex_minutes       INTEGER NOT NULL DEFAULT 0,
  women_only         INTEGER NOT NULL DEFAULT 0,
  weekdays           TEXT NOT NULL,             -- comma list, 0 = Sunday … 6 = Saturday
  is_active          INTEGER NOT NULL DEFAULT 1,
  last_generated_for TEXT,                      -- travel date of the last request posted
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- One "a compatible passenger just booked" notification per pair of requests.
CREATE TABLE IF NOT EXISTS match_suggestions (
  request_id           INTEGER NOT NULL REFERENCES ride_requests(id) ON DELETE CASCADE,
  suggested_request_id INTEGER NOT NULL REFERENCES ride_requests(id) ON DELETE CASCADE,
  created_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (request_id, suggested_request_id)
);

-- Wallet ledger (signed piasters). Balance = SUM(amount). Holds are negative entries released on cancel.
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id),
  ride_id    INTEGER REFERENCES shared_rides(id),
  kind       TEXT NOT NULL CHECK (kind IN ('topup','hold','release','capture','no_show_charge',
                                           'ride_earning','platform_fee','payout','adjustment')),
  amount     INTEGER NOT NULL,
  reference  TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_wallet_user ON wallet_transactions (user_id, id);
CREATE UNIQUE INDEX IF NOT EXISTS ux_wallet_hold ON wallet_transactions (user_id, ride_id, kind)
  WHERE kind IN ('hold','release','capture','no_show_charge');

CREATE TABLE IF NOT EXISTS payment_intents (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  amount       INTEGER NOT NULL CHECK (amount > 0),
  provider     TEXT NOT NULL,
  provider_ref TEXT,
  checkout_url TEXT,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','succeeded','failed')),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS ratings (
  id         INTEGER PRIMARY KEY,
  ride_id    INTEGER NOT NULL REFERENCES shared_rides(id),
  rater_id   INTEGER NOT NULL REFERENCES users(id),
  ratee_id   INTEGER NOT NULL REFERENCES users(id),
  stars      INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment    TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (ride_id, rater_id, ratee_id),
  CHECK (rater_id <> ratee_id)
);
CREATE INDEX IF NOT EXISTS ix_ratings_ratee ON ratings (ratee_id);

-- Public, revocable "follow my trip" links.
CREATE TABLE IF NOT EXISTS trip_shares (
  token        TEXT PRIMARY KEY,
  ride_id      INTEGER NOT NULL REFERENCES shared_rides(id) ON DELETE CASCADE,
  passenger_id INTEGER NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  revoked_at   TEXT,
  UNIQUE (ride_id, passenger_id)
);

-- Evidence of every legal document a user accepted (version, time, IP, device).
CREATE TABLE IF NOT EXISTS legal_acceptances (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document    TEXT NOT NULL,
  version     TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  ip          TEXT,
  user_agent  TEXT,
  UNIQUE (user_id, document, version)
);

CREATE TABLE IF NOT EXISTS sos_alerts (
  id          INTEGER PRIMARY KEY,
  ride_id     INTEGER NOT NULL REFERENCES shared_rides(id),
  user_id     INTEGER NOT NULL REFERENCES users(id),
  lat         REAL,
  lng         REAL,
  note        TEXT,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  resolved_at TEXT,
  resolved_by INTEGER REFERENCES users(id)
);

-- Reliability strikes (owner decision): counted over the last 90 days; an admin can waive one
-- (genuine emergency). Drivers: no-show, or withdrawing within 2 hours of pickup. Passengers: no-shows.
-- 1st = warning, 2nd = fine, 3rd = account suspended for admin review.
CREATE TABLE IF NOT EXISTS strikes (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  ride_id     INTEGER REFERENCES shared_rides(id),
  reason      TEXT NOT NULL CHECK (reason IN ('driver_no_show','late_withdraw','passenger_no_show')),
  consequence TEXT NOT NULL CHECK (consequence IN ('warning','fine','suspended')),
  fine        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  waived_at   TEXT,
  waived_by   INTEGER REFERENCES users(id),
  waive_note  TEXT
);
CREATE INDEX IF NOT EXISTS ix_strikes_user ON strikes (user_id, created_at);

-- Weekly partners: two passengers who agreed to ride together on given weekdays. Each keeps their own
-- repeating booking; when both trips are posted for the same day they are matched automatically.
CREATE TABLE IF NOT EXISTS partnerships (
  id              INTEGER PRIMARY KEY,
  passenger_a_id  INTEGER NOT NULL REFERENCES users(id),   -- proposed it
  passenger_b_id  INTEGER NOT NULL REFERENCES users(id),
  ride_id         INTEGER REFERENCES shared_rides(id),     -- the ride they shared when it was proposed
  weekdays        TEXT NOT NULL,                           -- comma list, 0 = Sunday … 6 = Saturday
  recurring_a_id  INTEGER REFERENCES recurring_bookings(id),
  recurring_b_id  INTEGER REFERENCES recurring_bookings(id),
  status          TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','active','declined','ended')),
  created_at      TEXT NOT NULL,
  responded_at    TEXT,
  ended_at        TEXT
);
CREATE INDEX IF NOT EXISTS ix_partnerships_users ON partnerships (passenger_a_id, passenger_b_id, status);

-- Arabic for place texts (names, landmarks, addresses), keyed by the English text.
CREATE TABLE IF NOT EXISTS place_names (
  en  TEXT PRIMARY KEY,
  ar  TEXT NOT NULL
);

-- Help & support: a conversation between one person and the Splitt team.
CREATE TABLE IF NOT EXISTS support_tickets (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  ride_id     INTEGER REFERENCES shared_rides(id),
  category    TEXT NOT NULL CHECK (category IN ('ride','lost_item','payment','safety','account','other')),
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','closed')),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_support_status ON support_tickets (status, updated_at);
CREATE INDEX IF NOT EXISTS ix_support_user ON support_tickets (user_id, id);

CREATE TABLE IF NOT EXISTS support_messages (
  id          INTEGER PRIMARY KEY,
  ticket_id   INTEGER NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id),
  from_team   INTEGER NOT NULL DEFAULT 0,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_support_messages ON support_messages (ticket_id, id);

-- A driver's renewed licence or new car, applied once an admin has checked the new document.
CREATE TABLE IF NOT EXISTS driver_changes (
  id          INTEGER PRIMARY KEY,
  driver_id   INTEGER NOT NULL REFERENCES users(id),
  kind        TEXT NOT NULL CHECK (kind IN ('license','vehicle')),
  details     TEXT NOT NULL,             -- JSON: the new licence or car details
  file_name   TEXT NOT NULL,             -- encrypted photo of the new licence / vehicle licence
  mime_type   TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  note        TEXT,
  created_at  TEXT NOT NULL,
  decided_at  TEXT,
  decided_by  INTEGER REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS ix_driver_changes ON driver_changes (status, driver_id);

-- Problems the phone and web app ran into (crashes and unexpected errors), so the team can fix them.
CREATE TABLE IF NOT EXISTS app_errors (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  platform    TEXT NOT NULL,
  app_version TEXT,
  screen      TEXT,
  message     TEXT NOT NULL,
  stack       TEXT,
  fatal       INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_app_errors_time ON app_errors (created_at);
