# Splitt — Architecture

```
┌──────────────────────────────┐      HTTPS/JSON       ┌───────────────────────────────────────┐
│ Mobile app (Expo / RN)       │ ───────────────────▶  │ API (Node.js + Express)                │
│  • Passenger tabs            │                       │  routes → services → domain (pure)     │
│  • Driver tabs               │ ◀── notifications ─── │  expiry job (every minute)             │
│  • Admin tabs (web-friendly) │      (poll + push)    │  SQLite (node:sqlite) – Postgres-ready │
└──────────────────────────────┘                       └───────────────────────────────────────┘
```

## Backend layout (`backend/src`)

| Layer | Files | Responsibility |
|-------|-------|----------------|
| Domain (pure, unit-tested) | `domain/fare.js`, `seating.js`, `bookingRules.js`, `checkpointSelector.js`, `matching.js` | The business rules. No I/O. |
| Services | `services/*.js` | Use cases: transactions, permissions, notifications. |
| Views | `services/views.js` | One serializer per entity, so passenger, driver and admin always see the same numbers. |
| HTTP | `app.js` | Routing, auth middleware, validation errors → JSON. |
| Data | `db/schema.sql`, `db/index.js`, `db/seed.js` | Schema with CHECK constraints, transactions, demo data. |

### Concurrency & integrity
* Every state change runs in `tx()` = `BEGIN IMMEDIATE … COMMIT`, so "check, then update" is atomic.
* Conditional updates (`… WHERE status = 'open'`, `… WHERE driver_id IS NULL`) make the first writer win when two users act at the same moment. The second one gets a 409.
* DB-level guards:
  * Unique active request per passenger per slot.
  * `UNIQUE(match_request_id)` on rides.
  * `CHECK (platform_fee = 500)`.
  * `CHECK (passenger_share * 2 = total_fare)`.
  * `CHECK (driver_net = total_fare - 500)`.
  * Ledger `UNIQUE(ride_id)`, so the fee can never be charged twice.
* Moving to PostgreSQL: the SQL is standard. Replace `db/index.js` with a `pg` pool and use `SELECT … FOR UPDATE` inside the same transaction boundaries.

### Data model (main tables)

```
users ─┬─ passenger_profiles (home_area)
       ├─ driver_profiles (license, vehicle, seat capacity) ── driver_service_areas ── areas
       ├─ user_documents (ID / license photos)
       └─ notifications, push_tokens

areas ── area_links (compatible neighbours)
areas ── checkpoints (fixed meeting points)
destinations

ride_requests (one passenger, one slot) ──┐
match_requests (B asks to join A; holds   │ proposed checkpoint + locked fare)
shared_rides (exactly 2 requests, checkpoint, fare split, seating needs, driver, status)
  ├─ ride_seats (front/rear, 50% share, payment status)
  ├─ driver_ride_rejections
  ├─ ride_events (timeline / audit)
  └─ platform_fees (EGP 5 ledger, created on completion only)
settings (fare tariff)

Phase 2:
recurring_bookings → posts ride_requests (recurring_id) on the day before each trip
match_suggestions (one "compatible passenger booked" notification per pair)
wallet_transactions (signed ledger: topup / hold / release / capture / no_show_charge / ride_earning / platform_fee / payout)
payment_intents (top-ups through a payment provider adapter)
ratings · trip_shares (public follow-my-trip tokens) · sos_alerts
new columns: users.language, users.payment_method, ride_requests.flex_minutes / women_only,
             ride_seats.board_status / payment_method, checkpoints.photo_file (added by db/index.js migrations)
```

Phase 2 endpoints:
* `GET/POST /wallet`, `/wallet/topups`
* `POST /rides/:id/ratings`, `/rides/:id/sos`
* `POST /passenger/rides/:id/share[/revoke]`
* `GET /share/:token` (public)
* `GET|POST /passenger/recurring`, `/passenger/recurring/:id/pause|resume|delete`
* `POST /driver/rides/:id/passengers/:pid/board|no-show`
* `GET /areas/nearest`, `GET /checkpoints/:id/photo`
* admin: `POST /admin/checkpoints/:id/photo`, `GET /admin/sos`, `POST /admin/sos/:id/resolve`, `GET /admin/driver-balances`, `POST /admin/drivers/:id/payout`

See `03-phase-2-features.md`.

## API summary

| Area | Endpoints |
|------|-----------|
| Public | `GET /meta` (areas, destinations, checkpoints, bookable dates, slots), `GET /terms`, `POST /auth/register`, `POST /auth/login` |
| Account | `GET/PATCH /me`, `POST /me/documents/:type` (multipart), `POST /me/push-token`, `GET /notifications`, `POST /notifications/:id/read`, `POST /notifications/read-all` |
| Passenger | `POST/GET /passenger/requests`, `GET /passenger/requests/:id/matches`, `POST /passenger/requests/:id/cancel`, `GET /passenger/available`, `GET /passenger/join-requests/preview`, `POST/GET /passenger/join-requests`, `POST /passenger/join-requests/:id/accept\|reject\|cancel`, `GET /passenger/rides[/:id]`, `POST /passenger/rides/:id/cancel` |
| Driver | `GET /driver/available`, `GET /driver/rides[/:id]`, `POST /driver/rides/:id/accept\|reject\|withdraw\|arrive\|start\|complete`, `GET /driver/earnings` |
| Admin | `GET /admin/stats`, CRUD `/admin/areas`, `/admin/area-links`, `/admin/checkpoints`, `/admin/destinations`, `GET /admin/users`, `POST /admin/users/:id/verification`, `GET /admin/users/:id/documents/:type`, `GET /admin/rides`, `GET /admin/fees`, `POST /admin/drivers/:id/settle-fees`, `GET/PUT /admin/tariff` |

Errors always look like `{ "error": { "code": "SAME_DAY_NOT_ALLOWED", "message": "…" } }`.

## Mobile app layout (`mobile/src`)

```
app/
  _layout.tsx           root stack + session provider
  index.tsx             role-based redirect
  welcome / login / register (5-step) / terms
  passenger/            stack: (tabs) + ride/[id]
    (tabs)/ index (My trips) · book · find · requests · alerts · profile
  driver/               stack: (tabs) + ride/[id]
    (tabs)/ index (Ride requests) · rides · earnings · alerts · profile
  admin/                tabs: overview (revenue, fees, tariff) · people (verification) · places (areas/links/checkpoints/destinations) · rides
components/  ui kit, ride widgets (FareBox, SeatMap, CheckpointCard, Timeline), FeedCard, shared screens
lib/         api client, session (auth + polling), formatting, types
```

The app never calculates money or eligibility itself. It only displays what the API returns.
