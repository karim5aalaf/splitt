# Splitt (سبليت) — Requirements Analysis & Design Decisions

Splitt is a scheduled, two-passenger ride-sharing platform. Two passengers going to the
same destination, at the same time, from compatible areas, meet at a fixed checkpoint
and split the fare 50/50. The driver pays the platform a fixed EGP 5 per completed ride.

## 1. Business rules (as specified) and where they are enforced

| # | Rule | Enforced in (backend) |
|---|------|------------------------|
| R1 | Two roles: passenger, driver (separate experiences) | `users.role` CHECK, `requireRole()` middleware |
| R2 | Registration collects personal + national ID info and Terms acceptance | `authService.register` (zod schema, `acceptTerms` must be `true`) |
| R3 | Rides must be booked on the **previous calendar day** (Africa/Cairo); no same-day bookings | `domain/bookingRules.assertBookable` — used by create-request **and** join-request |
| R4 | Matching = same destination + same date + same departure time + compatible area + a valid checkpoint | `domain/matching.assertPairCompatible` |
| R5 | Both passengers explicitly agree (B requests, A accepts) before driver matching | `matchService.accept` is the only code path that creates a `shared_ride` |
| R6 | Exactly two passengers per ride; no duplicate/conflicting assignments | Atomic transaction + conditional updates + unique indexes |
| R7 | Fixed, predefined checkpoints; no arbitrary pickup addresses | API has no free-text pickup field; checkpoints come from `checkpoints` table |
| R8 | Automatic checkpoint selection, shown to both passengers before finalising, sent to driver | `domain/checkpointSelector.selectCheckpoint` (preview → join request → ride) |
| R9 | Distant areas never matched just because the destination is the same | Area compatibility (same area or admin-defined link) **and** max-distance filter |
| R10 | Driver dashboard: 2 passengers, destination, date, time, checkpoint, checkpoint arrival time, fare, earnings | `driverService.listAvailable` |
| R11 | Driver accepts / rejects; passengers notified | `driverService.accept/reject` |
| R12 | Seating: M+F → female rear, male front; M+M → one front, one rear; F+F → both rear; vehicle must fit | `domain/seating.assignSeats` + capacity check on driver accept |
| R13 | Passenger fare = total / 2; no passenger service fee | `domain/fare.splitFare` |
| R14 | Driver pays a fixed EGP 5 per completed ride, never a percentage | `PLATFORM_FEE_PIASTERS = 500` constant + DB `CHECK (platform_fee = 500)` |
| R15 | Driver net = total − EGP 5; platform revenue = EGP 5 × completed rides | `splitFare`, `platform_fees` ledger written on completion only |
| R16 | All important rules enforced on the backend | The app only displays values computed by the server |

## 2. Missing decisions — what we chose and why

The brief left these open. Each choice keeps the business model intact and is easy to change
(most are a constant in `backend/src/config.js` or an admin setting).

| # | Open question | Decision (default) | Why / how to change |
|---|---------------|--------------------|---------------------|
| D1 | Which timezone defines "previous calendar day"? | **Africa/Cairo** (DST-aware). | Egypt-only service. |
| D2 | Can you book 2+ days ahead? | **No — travel date must be exactly tomorrow** (`BOOKING_MIN_DAYS_AHEAD = BOOKING_MAX_DAYS_AHEAD = 1`). | The brief says rides are booked "on the previous calendar day". Raising the max is a one-line config change. |
| D3 | Does joining someone's ride count as booking? | **Yes.** Joining also has to happen on the previous day. | Otherwise people could book same-day by joining. |
| D4 | What happens to unmatched requests? | They **expire at midnight** (start of travel day). Both sides are notified. | Follows from D3: nobody can join on the travel day. |
| D5 | What counts as "same departure time"? | **The same 15-minute slot** (e.g. 09:00, 09:15). Free times are not accepted. | Free times like 09:07 vs 09:05 would never match. A ±15 min flexible option is listed as a UX suggestion. |
| D6 | How is "same destination" decided? | Destinations are an **admin-managed list** (MSA University, Cairo University, …) with coordinates. Passengers search/select. | "MSA" vs "MSA Univ." typed freely would never match. |
| D7 | How is a passenger's location known? | Passenger picks their **area** (required). Optional approximate GPS location (lat/lng) improves checkpoint choice. Otherwise the area centre is used. | Keeps the fixed-checkpoint model; no home addresses stored. |
| D8 | When are two areas "compatible"? | Same area, **or** an admin-defined **area link** (e.g. Fifth Settlement ↔ New Cairo). In addition, the chosen checkpoint must be ≤ `MAX_CHECKPOINT_DISTANCE_KM` (8 km) from both passengers. | Explicit and controllable by operations; 6th of October and New Cairo are never linked. |
| D9 | Checkpoint selection algorithm | Candidates = active checkpoints in both passengers' areas. Drop any > 8 km from either passenger. Pick the **smallest worst-case distance** (fairest for both), then smallest total, then closest to destination, then lowest id. | Fair to both passengers and always gives the same answer for the same input. |
| D10 | Who sets the total fare? | **The platform tariff**: `max(min_fare, base + per_km × road_km)`, road_km = straight-line km × 1.3, rounded **up to the nearest EGP 5**. Fare is **locked** when the pair is formed. Tariff is admin-editable. | Passengers must see the exact share before agreeing. Whole-pound totals split exactly. A maps routing API can replace the 1.3 factor later. |
| D11 | Money representation | Integer **piasters** everywhere (EGP 1 = 100 pt). | No floating-point rounding errors. |
| D12 | Payment method | **Cash to the driver** (each passenger pays their 50% share). The EGP 5 fee goes into a **driver fee ledger** when the ride completes. Admin marks fees as settled. | No payment gateway was specified. Paymob/Fawry/wallet is listed as a next step. |
| D13 | M+M seating: who sits in front? | The passenger who **created** the original request (Passenger A). | Brief doesn't specify; deterministic. |
| D14 | Vehicle capacity | Each driver records front passenger seats (normally 1) and rear seats (normally 3). A driver can only accept a ride whose seating fits. | Required by R12. |
| D15 | Identity verification | National ID is **validated against the Egyptian 14-digit format**: date of birth and gender are decoded from it and must match what the user entered. ID photos are uploaded. **An admin approves the account** before a passenger can book/join or a driver can see rides. | Strangers share a car — verification is a safety requirement. |
| D16 | Minimum age | 18 for drivers and passengers. | Safety. Configurable. |
| D17 | Driver deadline | Drivers can accept until **60 min before departure**. A ride with no driver by then expires; both passengers are notified. | Gives passengers time to make other plans. |
| D18 | Driver must arrive at checkpoint | **10 min before departure** (`CHECKPOINT_ARRIVAL_LEAD_MIN`). Passengers are asked to be there 5 min before. | Shown as "required arrival time" on the driver card. |
| D19 | Driver rejection | The ride is hidden from that driver and stays open for other drivers; passengers get a "still searching" notification. | Spec requires the driver-rejection notification. |
| D20 | Passenger cancels after pairing | The shared ride is cancelled. The partner's request **goes back to "open"** if it's still the booking day; otherwise it is cancelled. The driver (if assigned) is notified. Not allowed once the driver has arrived. | Protects the partner as much as possible. |
| D21 | Driver withdraws after accepting | Ride returns to "awaiting driver"; counts as that driver's rejection. Allowed only before arrival. | Same as D19. |
| D22 | Multiple pending join requests | A passenger may send several join requests. The **first one accepted wins**, all other pending requests involving either passenger's request are automatically closed (`superseded`) and those passengers are notified. | Faster matching, still guarantees R6. |
| D23 | Privacy | Before a ride is confirmed, other passengers see first name + last initial, gender, verified badge, area. Phone numbers are shown only to the 3 people in a confirmed ride. | Minimal exposure of personal data. |
| D24 | Overlapping commitments | A passenger cannot hold two active requests within 60 minutes of each other. A driver cannot accept rides whose time windows overlap. | Prevents double-booking. |
| D25 | One account per person | National ID and phone are unique. A person who wants to both drive and ride needs two accounts for now. | Simple. Dual-role accounts are listed as a suggestion. |
| D26 | Notifications delivery | Stored in-app notification centre (polled by the app). Expo push is also sent when a device token exists and `PUSH_ENABLED=true`. | Works offline/in dev; push is a delivery channel on top. |

## 3. State machines

### Ride request (per passenger)
```
open ──(join accepted)──▶ matched ──(ride completed)──▶ completed
 │                          │
 │                          ├─(partner cancels, still booking day)──▶ open
 │                          ├─(ride cancelled / no driver)──────────▶ cancelled / expired
 ├─(passenger cancels)──▶ cancelled
 └─(midnight, unmatched)─▶ expired
```

### Join (match) request
```
pending ─▶ accepted | rejected | cancelled (by requester) | superseded (other match won) | expired
```

### Shared ride
```
awaiting_driver ─(driver accepts)─▶ driver_assigned ─▶ driver_arrived ─▶ in_progress ─▶ completed
      │  ▲                               │
      │  └──────(driver withdraws)───────┘
      ├─(passenger cancels)─▶ cancelled        (also from driver_assigned)
      └─(T-60 min, no driver)─▶ expired
```
The EGP 5 fee ledger entry is created **only** on `completed`.
