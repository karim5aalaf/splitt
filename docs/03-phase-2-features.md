# Splitt — Phase 2 features and decisions

All eight UX improvements are built end to end: database, API rules, tests and app screens.
The original business model is unchanged. Two passengers split the fare 50/50, the driver pays a fixed EGP 5 per completed ride, rides are booked the day before, and pickup is always at a fixed checkpoint.

| # | Feature | What it does | Where |
|---|---------|--------------|-------|
| 1 | **Flexible time** | A passenger can choose ±15 or ±30 min. They can then join rides leaving within that window. The shared ride always leaves at the **posted** request's time, and both passengers see that time before agreeing. Default is "exact time", which keeps the original rule. | `domain/matching.js` (`timeCompatible`), Book & Find screens |
| 2 | **Women-only rides** | Only female passengers can post them. They are hidden from male passengers and can only be joined by female passengers. A woman can also filter the feed to female passengers only. | `genderCompatible`, Book & Find toggles |
| 3 | **Automatic suggestions** | When a request is posted, owners of compatible open requests get a "matching passenger just booked" notification. Each pair is suggested once. Tapping it opens the matches. | `passengerService.suggestMatchesFor`, `match_suggestions` table |
| 4 | **Repeating bookings** | "Every Sun–Thu at 08:00". The previous-day rule still holds: the minute job posts a real request at the start of the day before each trip. Clashes are skipped and the passenger is told why. Can be paused or deleted. | `recurringService.js`, `recurring_bookings` table, My trips |
| 5 | **In-app payments + no-show rule** | Each passenger chooses cash or wallet. A wallet share is **held** at matching, **refunded** on cancel/expiry and **captured** on completion. The driver's wallet is credited with in-app shares and the EGP 5 fee is deducted automatically. The admin marks payouts. At the checkpoint the driver confirms each passenger as boarded or no-show. | `walletService.js`, `paymentProviders.js`, wallet screen, driver boarding card |
| 6 | **Ratings, reliability, trip sharing, SOS** | 1–5 stars for each other person after completion (once, within 7 days). Reliability % comes from completions vs. no-shows/cancellations. A private, revocable "follow my trip" link shows no phone numbers. SOS sends an alert to admins with location and offers to call 122. | `safetyService.js`, ride screens, `/share/[token]` page, admin SOS panel |
| 7 | **Checkpoint photos, map, GPS** | Admins upload a photo for each checkpoint. Ride screens show a tile map with a pin; tapping it opens directions. "Use my location" picks the nearest area. The approximate position (~100 m) is used to choose the fairest checkpoint. | `MiniMap.tsx`, `/areas/nearest`, admin Checkpoints |
| 8 | **Arabic + RTL** | Every screen is available in Arabic (532 strings + 74 error messages), with right-to-left layout and Arabic numerals and dates. Notifications and Terms are produced in each user's language by the server. | `lib/i18n.ts`, `lib/ar.ts`, `backend/src/i18n/notifications.js`, `npm run i18n:check` |

## New decisions you should confirm

| # | Question | Default chosen |
|---|----------|----------------|
| P1 | No-show: what happens to the trip? | **Owner decision:** the present passenger chooses in the app: travel alone and pay the **full fare**, or **cancel at no cost**. Only that passenger can accept the full fare. If they don't answer within 10 minutes the driver may cancel. The driver can mark a no-show only **after** the departure time. |
| P1b | No-show: does the absent passenger pay? | **Owner decision:** 1st no-show = **warning only**. From the 2nd no-show = **charged half the fare** (their share). For a cash payer this becomes a debt that blocks new bookings until paid. The charge goes to the **driver** as compensation (`config.noShowChargeRecipient`, can be switched to the platform). |
| P2 | If nobody shows up | The driver cancels the trip. No EGP 5 fee (it applies to completed rides only). Each absent passenger gets a warning or the half-fare charge per P1b. |
| P3 | Flexible time: whose time wins? | The time of the person who **posted** the request. The joiner opts in to flexibility; the poster sees the time before accepting. |
| P4 | When is a wallet share taken? | Held at matching, captured at completion, refunded on cancellation or no-driver expiry. Passenger cancellation has no fee for now. |
| P5 | Payment gateway | Only a **sandbox** adapter exists: top-ups are credited instantly for testing. A real gateway (Paymob, Fawry, Kashier…) needs merchant credentials and implements the same 2-function adapter in `paymentProviders.js`. Driver payouts are recorded by an admin; the bank transfer itself happens outside the app. |
| P6 | Reliability formula | Passenger: completed ÷ (completed + no-shows + rides they cancelled after matching). Driver: completed ÷ (completed + withdrawals after accepting). Shown as "New member" until there is history. |
| P7 | Map tiles | OpenStreetMap public tiles, with no API key and no extra native module. Their usage policy is for light traffic only, so production needs a tile provider contract (e.g. MapTiler, Mapbox) — a one-line URL change. |
| P8 | Arabic place names | Areas, checkpoints and destinations come from admin data and are shown as entered. Adding an Arabic name column for them is a small follow-up. |
| P9 | RTL on phones | React Native only flips layout direction after an app restart. The app asks the user to reopen it after switching language. The web flips immediately. |

## Tests

`backend/test/phase2.test.js` adds 18 tests:
- flexible windows and their limits
- women-only rules
- suggestion de-duplication
- repeating bookings (posting, no double posting, skipping, pausing)
- wallet hold/refund/capture and the automatic fee
- payouts
- no-show charging, debt blocking and reliability
- ratings and their rules
- share-link privacy and revocation
- SOS
- checkpoint photos
- GPS area detection
- Arabic notifications and terms

The full backend suite: **63 tests, all passing.**
