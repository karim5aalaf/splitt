# Launch setup: server, SMS, push notifications, security

This is the technical checklist for putting Splitt on a real server. The business and legal steps are in `04-legal-and-launch.md`.

## 1. What protects the app now

| Protection | How it works |
|---|---|
| **Phone ownership** | Sign-up needs a 6-digit SMS code. Codes last 10 minutes and allow 5 attempts. A new code can be requested after 60 s, with at most 5 per number per hour and 30 per network per hour. Only a hash of each code is stored. |
| **Forgot password** | An SMS code plus a new password. It unlocks the account and signs out every other phone. The screen never reveals whether a number has an account. |
| **Password guessing** | 5 wrong passwords lock the account for 15 minutes. Each network gets 50 sign-in attempts per 15 minutes. |
| **Admin accounts** | Every admin sign-in also needs an SMS code (on by default in production, `ADMIN_2FA`). |
| **ID documents** | Uploads are checked by their real content (JPG, PNG, WEBP or PDF) and encrypted (AES-256-GCM) before they reach the disk. Only an admin can open them, and they are never cached. Replaced files are deleted. Files uploaded before encryption are encrypted at the next start. |
| **Browser security** | Security headers are set. Only the websites listed in `CORS_ORIGINS` can call the API. |
| **Production check** | With `NODE_ENV=production` the server **refuses to start** and lists what to fix if anything is unsafe: missing secrets, test SMS, fake payments, demo mode, open CORS or no error alerts. |
| **Error alerts** | Server errors, crashes and failed background jobs are posted to `ALERT_WEBHOOK_URL` (Slack or Discord), at most once per 10 minutes per problem. Crashes in the phone and web app are reported too, and listed on the admin Overview (App problems). |
| **Backups** | A copy of the database is made every 24 hours and the newest 14 are kept. `npm run backup` makes one now. |
| **Push notifications** | Phones register when you sign in and unregister when you sign out. Tapping a notification opens the right screen, and dead tokens are removed automatically. |
| **Cash-only mode** | `PAYMENT_PROVIDER=disabled` turns off the wallet and top-ups. Admins record cash paid for no-show charges with **People → Cash received**. |

## 2. Server

1. **Rent a small cloud server.**
   - 1–2 vCPU and 2 GB RAM is enough to start: a Linux VPS, roughly $10–25 a month.
   - Install Node.js 22.13 or newer.
2. **Put the API behind HTTPS.**
   - Use Caddy or Nginx with a free Let's Encrypt certificate, at a domain such as `api.yourdomain`.
   - Set `TRUST_PROXY=1`.
3. **Keep the API running with a process manager** (systemd or PM2). It should restart on crashes and after reboots.
   - Use `npm start`, **not** `npm run demo`.
4. **Create `backend/.env`** from `.env.example`:
   - `NODE_ENV=production`
   - Run `npm run gen-key` and paste in `JWT_SECRET` and `FILE_ENCRYPTION_KEY`. **Store a copy of the key in a password manager.** If it's lost, the ID photos can't be opened.
   - `CORS_ORIGINS=https://app.yourdomain` (the web admin or web app address).
   - `SMS_PROVIDER`, its keys, and `ALERT_WEBHOOK_URL`.
   - `PAYMENT_PROVIDER=disabled` for a cash-only start.
   - `PUSH_ENABLED=true`.
   - `SUPPORT_PHONE`, `SUPPORT_WHATSAPP` and `SUPPORT_EMAIL`: shown on the app's Help screen. Without them, people can still write to support inside the app.
5. **Back up off the server.**
   - Copy `data/backups/` and `data/uploads/` daily to separate storage, such as object storage in another region.
   - A backup on the same disk does not survive a lost server.
6. **Monitor uptime.**
   - Point a free uptime monitor at `https://api.yourdomain/health`. It returns 503 if the database is down.

## 3. SMS provider

The server sends codes through `src/services/smsService.js`.

- **Twilio** is built in: set `SMS_PROVIDER=twilio` plus `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_FROM`. It is not tested against a live account yet; send yourself a test code before launch.
- A **local Egyptian SMS gateway** is usually cheaper per message. Add one by writing a `send(phone, text)` function in the same file; it's about 20 lines.
- Codes are sent in the user's language (English or Arabic).
- Development (`SMS_PROVIDER=console`) prints codes in the server log and shows them on screen as "Test mode". This mode is refused in production.

## 4. Push notifications (phones)

Push needs real app builds. Expo Go cannot receive push notifications.

1. Create a free Expo account, then run `npx eas-cli@latest init` in `mobile/`. This adds the project id that push needs.
2. **Android:** create a Firebase project and upload its FCM V1 key to Expo (`eas credentials`).
3. **iOS:** you need an Apple Developer account ($99 a year). `eas build` creates the push key for you.
4. Build with `npx eas-cli@latest build --profile development` (or `production`) and install the build on a phone.
5. Set `PUSH_ENABLED=true` on the server.
6. Sign in on the phone and allow notifications, then trigger something: ask to join a ride, accept it, assign a driver. Each should buzz the phone, and tapping it should open the ride or request.

Until this is done, the app still works: it checks for new notifications every 15 seconds while it's open.

## 5. Before opening to the public

- [ ] Run `npm test` in `backend/` (190 tests). Run `npx tsc --noEmit` and `npm run i18n:check` in `mobile/`.
- [ ] The server starts with `NODE_ENV=production` and shows no warnings.
- [ ] A real SMS code arrives on an Egyptian number from each network (Vodafone, Orange, Etisalat/e&, WE).
- [ ] Push works on one Android and one iPhone.
- [ ] Restore a backup onto a test machine once, to prove backups work.
- [ ] Trigger an error and check the alert reaches your Slack or Discord.
- [ ] Run a closed pilot on one route before the public launch.
