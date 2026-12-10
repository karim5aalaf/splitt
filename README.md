# Splitt (سبليت) — two-passenger shared rides

Two passengers going to the same place (or places up to 3 km apart) at the same time share one car and split the fare 50/50. Each is picked up at a public meeting point near them, or at home for a small extra charge. Drivers pay a fixed EGP 5 per completed ride.

**Plain-language guide to everything the app does: [docs/00-app-guide.md](docs/00-app-guide.md).**

| Welcome | Book a shared ride | Find rides |
|---|---|---|
| <img src="docs/screenshots/welcome-en.png" width="240" alt="Welcome screen"> | <img src="docs/screenshots/passenger-book.png" width="240" alt="Booking a shared ride"> | <img src="docs/screenshots/passenger-find.png" width="240" alt="Finding rides by area and destination"> |

| Arabic | Wallet | Driver earnings |
|---|---|---|
| <img src="docs/screenshots/passenger-home-ar.png" width="240" alt="Passenger trips in Arabic"> | <img src="docs/screenshots/passenger-wallet.png" width="240" alt="Passenger wallet"> | <img src="docs/screenshots/driver-earnings.png" width="240" alt="Driver earnings"> |

**Admin: reviewing a new driver's documents** (sample data)

![Admin verification screen](docs/screenshots/admin-people.png)

### Highlights

- **One app, three roles:** passengers, drivers and admins, on iOS, Android and the web (Expo / React Native), in English and Arabic (right-to-left).
- **Matching:** two passengers going to the same place, or to places up to 3 km apart, at the same time; meeting points near each passenger or home pickup; women-only rides; repeating bookings.
- **Money:** fare split 50/50, cash or in-app wallet (reserved on match, refunded on cancel), no-show rules, and a fixed EGP 5 fee per completed ride for drivers.
- **Safety:** driver and passenger ID verification with document photos, ratings, trip sharing, SOS, checkpoint photos and live driver position.
- **Backend:** Node.js and Express with SQLite; every business rule is enforced on the server; **190 automated tests**.
- **Ready for launch:** Terms, Privacy Policy and Driver Agreement in English and Arabic, plus a launch guide (server, SMS, push notifications, backups).


* `backend/` — Node.js 22.13+ API (Express, built-in SQLite). All business rules are enforced here.
* `mobile/` — Expo SDK 58 / React Native app: passenger, driver and admin experiences in English and Arabic (RTL). Runs on iOS, Android and web.
* `docs/01-requirements-and-decisions.md` — rule-by-rule analysis, the 26 open decisions and the defaults chosen.
* `docs/02-architecture.md` — data model, API, concurrency.
* `docs/03-phase-2-features.md` — the 8 extra features and the new decisions to confirm:
  * flexible time
  * women-only rides
  * automatic match suggestions
  * repeating bookings
  * wallet payments and no-shows
  * ratings, trip sharing and SOS
  * checkpoint photos, map and GPS
  * Arabic
* `docs/04-legal-and-launch.md` — the Terms of Use, Privacy Policy and Driver Partner Agreement (EN + AR), how consent is recorded, and what the company must do before launch.
* `docs/05-launch-setup.md` — the real server, SMS provider, push notifications, backups, error alerts and the security protections.

**Sign-up on a development server:** no real SMS is sent. The code appears on screen under "Test mode" and in the server log.

## Run it

**On the owner's Windows computer:** double-click the **Splitt** icon on the Desktop (or `Start Splitt.cmd` in this folder). It starts the server and the app if they aren't running, waits until both are ready, then opens http://localhost:8081. Running it again is safe. To stop Splitt, close the two minimised windows it opened. Restarting keeps all data. **`Reset Splitt demo data.cmd`** saves a backup, then reloads fresh demo data (demo trips dated for the next day) and starts Splitt; use it before testing on a later day. Accounts waiting for approval (Salma, Tarek) come with sample documents marked "Not a real document" so the admin review can be practised; an admin can only approve someone once every required document is uploaded.

Manual start:

```bash
cd backend
npm install
npm run seed     # reset DB + demo data (areas, checkpoints, destinations, users, 2 open requests on the first day still 12+ hours away)
npm run demo     # API on :4000; --demo lets drivers arrive/start/no-show immediately
```

```bash
cd mobile
npm install
npx expo start   # press w for web, or scan the QR code with Expo Go
```

On a phone, the app calls the API at `http://<your PC's LAN IP>:4000` automatically. To use a different server, set `EXPO_PUBLIC_API_URL`. Set `PUBLIC_WEB_URL` on the API to the address where the web app is served, so trip-share links point to it.

### Demo accounts (password `Passw0rd!`)

| Phone | Role | Notes |
|-------|------|-------|
| 01000000000 | Admin | |
| 01011111111 | Passenger · Ahmed (M) · Al Hosary | open MSA request, arrive 09:00 · pays cash |
| 01022222222 | Passenger · Mariam (F) · Al Hosary | pays from wallet (EGP 300 test balance) |
| 01033333333 | Passenger · Omar (M) · 6th of October (linked to Al Hosary) | |
| 01044444444 | Passenger · Nour (F) · New Cairo | open AUC 08:30 request |
| 01055555555 | Passenger · Youssef (M) · Fifth Settlement | |
| 01066666666 | Passenger · Salma (F) | **pending** verification |
| 01111111111 | Driver · Mahmoud · Al Hosary / October / Zayed | |
| 01122222222 | Driver · Hany · New Cairo / Fifth / Nasr City | |
| 01133333333 | Driver · Tarek | **pending** verification |

Try it:
1. Sign in as Mariam → **Find rides** → ask to join Ahmed.
2. Sign in as Ahmed → **Requests** → Accept.
3. Sign in as Mahmoud → accept the ride → arrive → mark both passengers **Boarded** → start → complete.
4. Rate each other, open Mariam's **Wallet**, and check the admin **Overview**.

Switch to Arabic on the welcome screen or in Profile.

Trips are booked by arrival time, 12 hours to 7 days ahead. Demo requests are created on the first day that is still 12+ hours away; an unmatched request closes 12 hours before its arrival time, so run `npm run seed` (or Reset Splitt demo data) again on another day. After a reset, use Admin → Checkpoints → Import for all areas to load many more meeting points.

## Maps: search, meeting points and drive times

Passengers type **Where to?** and **Where from?** like in other ride apps (or tap *Use my current location*). Splitt then picks the meeting point:

* **Candidates:** Splitt's own checkpoints, plus well-known public places near the pair found on the map (malls, metro/train/bus stations, petrol stations, big mosques, parks).
* **Drive times:** real road times from each passenger to each candidate, and on to the destination.
* **Who can meet:** only candidates both passengers reach within 15 minutes.
* **The choice:** the place with the **smallest total detour** compared with driving straight to the destination, shared fairly. Nobody is sent backwards for the other's sake.
* **Ties:** Splitt's existing checkpoints win unless a new place saves more than a minute.
* **New places:** a winning map place is saved as a fixed checkpoint. Admins can review it, add a photo or disable it, and a disabled place is never used again.

Areas still have to be the same or linked (rule R9) before any map lookup, so distant passengers are never matched. A destination picked from search is stored once. Anyone choosing the same place, or a spot within 300 m of it, gets the same destination and can be matched.

**Admin → Places:**
* *Find meeting points on the map* for an area
* search a place to add it as a checkpoint or as a popular destination
* show or hide destinations as popular quick picks

### Map providers (set in `backend/.env`, see `.env.example`)

| Mode | When | Cost | Notes |
|------|------|------|-------|
| **OpenStreetMap** (default) | no key set | Free | Photon search, Photon nearby places, OSRM road times. Shared public servers: good for testing, with no uptime promise and fair-use limits. English names are sometimes missing (many places are named only in Arabic). |
| **Google Maps** | `GOOGLE_MAPS_API_KEY=...` | Pay as you go, with a monthly free allowance per API | Better search and names, traffic-aware times, map images in the app. |
| Offline | `MAPS_PROVIDER=offline` | Free | Straight-line distances only (used by the tests). |

If a map service fails, Splitt falls back to the offline choice, so booking never breaks.

**To switch on Google Maps:**
1. In Google Cloud Console, create a project and add a billing account (Google requires one, even for the free allowance).
2. Enable **Places API (New)**, **Routes API** and **Maps Static API**.
3. Create an API key. Restrict it to those 3 APIs and to your server's IP address.
4. Copy `backend/.env.example` to `backend/.env`, paste the key and restart the server.
5. Set budget alerts and per-API quotas in the console so a bug can't run up a bill.

The key stays on the server: the app never sees it (map images come through `/maps/static`). Search is limited to 60 per user per minute, and results are cached for an hour. Check current prices at <https://developers.google.com/maps/billing-and-pricing/pricing>.

**For production without Google:** run your own Photon and OSRM servers (both free, open source) and point `PHOTON_URL` and `OSRM_URL` at them. Map tiles in the app come from openstreetmap.org, which is for light use only, so use a tile provider you have an agreement with.

## Checks

```bash
cd backend
npm test             # 190 tests: the owner's Test Run checklist end to end, domain rules, HTTP workflows, edge cases, phase-2 features, no-show rules, legal consent, maps (fake network), SMS codes, lockout, encryption, security and every endpoint's error paths
```

```bash
cd mobile
npx tsc --noEmit     # typecheck
npm run i18n:check   # every UI string has an Arabic translation
```

## License

**All rights reserved.** This code is published so you can see how I work. You may view it and run it locally to evaluate it, but not copy, reuse, resell or host it without my written permission. See [LICENSE](LICENSE).

The mobile app was started from Expo's open-source app template (MIT license, © 650 Industries).
