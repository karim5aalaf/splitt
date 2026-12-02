# Splitt: what the app does (plain-language guide)

This guide describes the app as it is now, then what is still being built. It is updated after every build phase.

## The idea in one line

Two passengers going to the same place at the same time share one car, meet at a fixed public meeting point near them ("checkpoint"), and each pays half the fare. The driver pays Splitt a fixed EGP 5 per completed ride.

## Who uses it

| Who | What they do |
|---|---|
| **Passenger** | Books a trip, finds a partner, rides, pays half |
| **Driver** | Takes matched rides, picks both passengers up, drives them, gets paid |
| **Admin (you)** | Approves people, manages places and prices, watches rides and payments |

The app works in **English and Arabic** (right-to-left), on phones (iPhone and Android) and in a web browser.

---

## 1. Signing up

1. **Welcome screen:** shows the four steps of Splitt and the language switch. The passenger or driver chooses who they are.
2. **Sign-up steps:** name, phone, password, gender, date of birth (must be 18+), national ID number and home area. Each step shows its own clear errors.
3. **Phone check:** an SMS code proves the phone belongs to them. In test mode the code is shown on screen.
4. **Documents:**
   - passengers upload their ID
   - drivers upload ID, driving licence, car licence and car details
5. **Terms:** they must accept the Terms of Use, Privacy Policy and, for drivers, the Driver Partner Agreement. Each acceptance is recorded.
6. **Waiting for approval:** the account can sign in but cannot book or drive until an admin approves it. **The admin can only approve once every required document is uploaded.**

Also available: sign in, forgot password (SMS code), and admin sign-in with a second SMS code in production.

**Profile → Change phone number or password:** a new password needs the current one, and every other phone is signed out. A new phone number needs the password and the SMS code sent to the new number. The person gets an alert after each change.

## 2. Booking a trip (passenger)

On **Book**:
1. **Where to?** Search any place (university, office, mall) or tap a popular destination.
2. **Where from?** "Use my current location", search a street, or pick the area from a list.
3. **How do you want to be picked up?**
   - **Meeting point (free):** Splitt picks a public place near them, on the way.
   - **At my home (from EGP 5):** the driver comes to the door. They pay the extra road distance (EGP 6/km, rounded up to EGP 5, at least EGP 5); the exact amount is shown when they match. Only the driver sees the home, never the other passenger. The home is remembered for next time.
4. **When?** A date from tomorrow up to **7 days ahead**, then **the time they want to arrive** (every 30 minutes). Times less than **12 hours away** are greyed out.
5. **Flexibility:** "Exact time" or "±30 min" (they can share with someone arriving 30 minutes earlier or later).
6. **Women only** (for female passengers): matched only with women.
7. **Book the way back too:** choose when you want to be back (at least 1 hour after arriving). The way back goes from your destination to the meeting point near you, and is matched with others coming back at the same time.
8. **Repeat every week:** for university or work. Each trip (and the way back) is posted automatically 2 days before.
9. **Review:** from, to, date, arrive-by time, pickup ("worked out for you"), "You pay 50%", payment method, no service fee.
10. **Done:** shows the **estimated pickup time** (for example "arrive 9:00 → pickup 7:25"), the proposed meeting point on a map, the estimated share, and any passengers they can join right away.

**How the pickup time is worked out:** arrival time − expected drive time (30% slower on Sunday–Thursday 7–10 am and 3–7 pm) − a safety margin (10 minutes + 20% of the drive), rounded down to 5 minutes.

## 3. Finding a partner

- **Find rides:** a list of other passengers' requests that fit: the same destination or one **up to 3 km away**, same date, arrival within the flexibility, a shared meeting point, and women-only respected. Each card shows the person (verified badge, reliability), the meeting point, pickup time, arrival time and **your exact share**.
- **Ask to join:** sends a request. The other passenger sees it under **Requests** and taps **Accept** or **Decline**.
- **Automatic suggestions:** when a compatible passenger books, both are notified.
- **Two drop-offs:** when the two destinations differ (up to 3 km apart), the car drops the nearer one first. That passenger pays exactly half. The other pays half plus the extra road distance beyond the first free km (EGP 6/km, rounded up to EGP 5). Both see this before they agree.
- **Pickup order:** meeting point + home → the meeting-point passenger first, then the home. Home + home → the shorter route; the extra is shared by how far each home is from the meeting point. In the meeting point + home case, the meeting-point passenger may wait at another nearby meeting point (free) if it keeps the trip short.
- **Changing the pickup:** home ↔ meeting point, until 1 hour before the first pickup. The driver approves nothing: stops, times and charges update by themselves, and the driver and partner are told. Your change never raises your partner's charge.
- **Weekly partner:** after sharing a ride, either passenger can invite the other to ride together on chosen weekdays. Once accepted, both get a repeating ride and their trips are matched automatically every week, with no request to answer. Either can stop at any time.
- When both agree, the **shared ride is created**: the meeting point, pickup time and fare become final.
- A request with no partner closes **12 hours before its arrival time** ("No partner was found in time"). Nobody pays.

## 4. The driver

- A matched ride appears in the driver's **Available rides** list **2 hours before pickup**, only in the driver's own areas.
- If nobody has taken it **45 minutes before pickup**, Splitt adds an **EGP 10 bonus**.
- If still no driver **30 minutes before pickup**, the ride is cancelled, both passengers are told, and nobody pays.
- A driver cannot take two rides whose times overlap.
- **On the trip, one step at a time:** the screen always shows the next step with directions: go to pickup 1 → "I've arrived" → mark who got in (**Boarded** / **No-show**) → pickup 2 (if any) → drop-off 1 (if two) → **Complete trip**. Each passenger is told when the driver reaches *their* pickup; a home passenger sees "Your driver is on the way" while the partner is collected first.
- **Earnings:** each trip's fare, the EGP 5 Splitt fee, any bonus, and the total. Tap a trip for its **trip statement** (what each passenger paid, no-show fees, bonus, the fee, lateness paid to passengers, what the driver keeps).
- **Live position:** while the trip screen is open, from an hour before pickup until everyone is in the car, the driver's phone shares the car's position every 20 seconds. Only the passengers still waiting see it ("About 1.5 km from your pickup", on a small map). It disappears once they are in the car, or after 5 minutes without an update.
- **Licence and car:** a driver can only accept rides on days their driving licence is still valid. They are reminded 14 days before it ends and when it has ended. **Profile → Renew licence or change car** sends the new licence (or the new car's details and vehicle licence) with a photo; the driver keeps driving with the current details until an admin approves.

## 5. Money

- **Fare:** EGP 25 start + **EGP 6 per km**, minimum EGP 60 (the admin can change these). The shared fare is split exactly **half and half**. Each passenger adds only their own extras: home pickup, a farther second drop-off, and late fees. All extras go to the driver and are shown before anyone agrees.
- **Paying:** cash to the driver, or from the **Splitt wallet**. The wallet is topped up in the app (test mode for now; a real payment gateway is still to be connected). The share is reserved when the ride is confirmed and paid when the trip is completed.
- **Splitt's income:** a fixed **EGP 5 per completed ride**, paid by the driver. Passengers pay no service fee.
- **Receipts:** after a completed trip, each passenger can open a receipt (half the fare, their own extras, any late fee, no service fee, how they paid) and share it or save it as a PDF.

## 6. Lateness, no-shows and strikes

**A passenger is late**
- Waiting starts at the later of the driver's arrival and the passenger's pickup time.
- 5 minutes are free. Minutes 6 to 10 cost EGP 2.50 each, paid to the driver (at most EGP 12.50).
- From minute 10 the driver may mark a no-show (after calling). The passenger sees a live countdown.
- If one passenger doesn't come, the other chooses: travel alone and pay the full fare (plus their own extras), or cancel at no cost.

**The driver is late**
- 10 minutes after each pickup time are free. After that, each waiting passenger receives EGP 2.50 per minute (up to EGP 50) in their Splitt wallet, paid by the driver.
- From 15 minutes late (before the first pickup), the passengers can cancel free. This counts as a driver no-show.
- A driver who never arrives is cancelled automatically 60 minutes after pickup (driver no-show). Nobody pays.

**Strikes (counted over the last 90 days)**
- Drivers: a no-show, or withdrawing within 2 hours of pickup. Passengers: a no-show.
- 1st: warning. 2nd: fine (drivers EGP 50, shared by the passengers they let down; passengers pay their half of the fare). 3rd: account suspended until an admin reviews it.
- Admin → Verification → **Strikes**: waive a strike for a genuine emergency (its fine is refunded) and reactivate an account.

## 7. Safety and trust

- Every account is checked by an admin, with ID documents.
- **Verified** badge, **reliability** (attended rides vs no-shows) and **ratings** after each trip.
- **Women-only** rides.
- Phone numbers are shown only inside a confirmed ride.
- **Share my trip:** a live link for family.
- **SOS** button with Egypt's emergency numbers (police 122, ambulance 123, tourist police 126).
- Identity documents are encrypted on the server.
- **Help & support** (Profile, and "Report a problem with this ride" on every ride): write to the Splitt team about a ride, a lost item, payment, safety or the account, and follow their answers in the app. Phone, WhatsApp and email buttons appear once the company sets them.
- **Delete account** (Profile): removes the person's name, phone, email, national ID and ID photos at once; ride and payment records stay without those details, as the law and the Privacy Policy require. It is refused while a ride is coming up or money is left in the wallet, and the screen says what to do first.

## 8. Notifications (Alerts)

Join requests, accepted rides, driver assigned, driver arrived, trip started, ride expired, no-shows, bonus offers and reminders, in the person's language.

## 9. Admin

- **Overview:** numbers at a glance.
- **People:** approve or reject passengers and drivers after viewing their documents. **Find a person** searches every account by name, phone, national ID or account number. Suspend an account or reactivate it.
- **Places:** areas, which areas are neighbours, meeting points (with photos), destinations, and the fare settings. **Import for all areas** finds well-known public places in every area at once (malls, stations, mosques, pharmacies, banks, schools, squares); new ones work straight away and are marked "To review" (Looks good / Disable).
- **Rides:** every ride with its status, passengers, driver and money.
- **App problems:** crashes and errors from the phone and web app, last 7 days, on the Overview (also sent to the team chat when `ALERT_WEBHOOK_URL` is set). When a screen crashes the person sees "Something went wrong" with Try again, instead of a blank screen.
- **Support:** messages from Help & support, waiting ones first; answer in the app (the person gets an alert) and close them when solved.
- **Verification → Licence & car:** renewed licences and new cars, shown as "before → after" with the new photo; approve, or reject with a note.

## 10. For testing on your computer

- **Splitt icon on the Desktop** (or `Start Splitt.cmd`): starts everything and opens the app.
- **`Reset Splitt demo data.cmd`:** saves a backup, then reloads fresh demo people and trips.
- Demo accounts are listed in `README.md` (password `Passw0rd!`).

---

## Build status

| Phase | What | Status |
|---|---|---|
| 1 | Booking by arrival time, 2-hour driver dispatch, EGP 10 bonus, EGP 6/km | ✅ Done and on GitHub |
| 2 | Nearby destinations (within 3 km) with two drop-offs; the second passenger pays the distance beyond the first free km | ✅ Done and on GitHub |
| 3 | Home pickup (extra distance, minimum EGP 5), the three pickup cases, switching until 1 hour before | ✅ Done and on GitHub |
| 4 | Driver trip stop by stop | ✅ Done and on GitHub |
| 5 | Lateness: passengers 5 free minutes then EGP 2.50/min; drivers 10 free minutes then pay passengers; strikes over 90 days | ✅ Done and on GitHub |
| 6 | Round trip and weekly plan with the same partner | ✅ Done and on GitHub |
| 7 | Import many more meeting points for all areas | ✅ Done and on GitHub |
| 8 | Updated legal texts (EN + AR, new versions to accept), Arabic everywhere, updated Test Run checklist, final checks | ✅ Done and on GitHub |
| 9 | Delete account, Help & support (with admin inbox), drivers' licence expiry and licence/car updates | ✅ Done and on GitHub |
| 10 | Change phone and password, admin search and suspend, crash reports, the driver's live position, receipts and trip statements | ✅ Done and on GitHub |

## Still needed outside the app (before a public launch)

- Legal advice on Egypt's ride-hailing licence.
- A real server, an SMS provider and a payment gateway (see `docs/05-launch-setup.md`).
- Apple and Google developer accounts to publish the app.
