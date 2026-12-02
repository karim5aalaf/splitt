import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

/**
 * Central configuration. Business constants that the brief fixes (EGP 5 fee, two
 * passengers) live in src/domain and are NOT configurable on purpose.
 */
export const config = {
  port: Number(env.PORT ?? 4000),
  dbFile: env.DB_FILE ?? path.join(root, 'data', 'splitt.db'),
  uploadDir: env.UPLOAD_DIR ?? path.join(root, 'data', 'uploads'),
  jwtSecret: env.JWT_SECRET ?? 'dev-only-secret-change-me',
  jwtExpiresIn: '30d',
  timezone: 'Africa/Cairo',
  termsVersion: '2026-12-v3', // keep equal to LEGAL_DOCS.terms.version

  // Help & support contacts shown in the app (leave empty to show only in-app messages).
  // WhatsApp: the number in international form without + (e.g. 201001234567).
  support: { phone: env.SUPPORT_PHONE ?? '', whatsapp: env.SUPPORT_WHATSAPP ?? '', email: env.SUPPORT_EMAIL ?? '' },
  // Drivers are reminded this many days before their driving licence expires.
  licenseReminderDays: 14,
  // The driver's live position is shown to waiting passengers from this long before pickup, and is
  // hidden when it is older than freshMinutes (the driver closed the app or lost signal).
  liveLocation: { leadMinutes: 60, freshMinutes: 5 },

  // No-show policy (owner decision): the passenger who came decides within this many minutes
  // whether to travel alone and pay the full fare; otherwise the driver may cancel.
  soloDecisionMinutes: 10,
  // A driver who accepted but has not marked arrival this long after departure is a no-show: ride cancelled, money refunded.
  driverNoShowMinutes: 60,
  // 1st no-show = warning only; from this count on, the absent passenger is charged their 50% share.
  noShowChargeFromCount: 2,
  // Who receives the no-show charge: 'driver' (compensation for the wasted trip) or 'platform'.
  noShowChargeRecipient: 'driver',

  // Booking (owner decision, launch months): passengers choose the time they want to ARRIVE.
  // A ride must be booked at least 12 hours before that arrival time, and at most 7 days ahead.
  // Open requests stop matching at the same 12-hour point.
  bookingMinHoursAhead: 12,
  bookingMaxDaysAhead: 7,
  // Arrival times are 30-minute slots at launch (concentrates passengers → more matches).
  slotMinutes: 30,
  // D24: a passenger cannot hold two active requests closer than this.
  passengerRequestGapMinutes: 60,
  // D8: a checkpoint further than this from either passenger is never used.
  maxCheckpointDistanceKm: 8,

  // Pickup planning: pickup = arrival − drive time (× rush factor) − safety margin − extra stops.
  // The margin absorbs the driver's 10 free minutes plus traffic surprises.
  safetyMarginMinutes: 10,
  safetyMarginShare: 0.2, // + 20% of the drive time
  rushHourFactor: 1.3, // without live traffic data, rush-hour drives are assumed 30% slower
  rushHours: [['07:00', '10:00'], ['15:00', '19:00']], // Cairo time, on working days
  rushWeekdays: [0, 1, 2, 3, 4], // Sunday–Thursday
  pickupStopMinutes: 3, // each extra pickup stop

  // Drivers: a matched ride is shown to drivers only from 2 hours before pickup. If nobody has
  // taken it 45 minutes before pickup, Splitt adds a bonus; 30 minutes before, it expires.
  driverVisibleMinutes: 120,
  driverBonusMinutes: 45,
  driverBonusPiasters: 1000, // EGP 10, paid by Splitt to the driver on completion
  driverAcceptCutoffMinutes: 30,
  // D18: the driver is at the meeting point this long before pickup; passengers this long before.
  checkpointArrivalLeadMinutes: 10,
  passengerArrivalLeadMinutes: 5,
  // Repeating rides post each trip this many days ahead (always respecting the 12-hour rule).
  recurringPostDaysAhead: 2,
  // Trip actions (arrive/start) are only possible close to departure, unless relaxed for demos.
  tripActionWindowMinutes: 120,
  // `node src/server.js --demo` lets a driver run arrive/start/complete immediately for demos.
  relaxTripTimeGates: env.RELAX_TRIP_TIME_GATES === 'true' || process.argv.includes('--demo'),
  // D16
  minimumAge: 18,
  // Average speed used to estimate trip duration for driver conflict checks.
  averageSpeedKmh: 40,
  roadDistanceFactor: 1.3,

  // Phase 2
  flexOptions: [0, 30], // minutes a passenger accepts around their arrival slot (one 30-min slot either way)
  maxSuggestionsPerRequest: 20,
  maxAreaDetectKm: 15, // GPS → nearest area
  ratingWindowDays: 7,
  publicWebUrl: env.PUBLIC_WEB_URL ?? 'http://localhost:8081', // where /share/<token> pages are served
  // Payments: 'sandbox' credits top-ups instantly (dev/test only). A real gateway plugs in via paymentProviders.js.
  paymentProvider: env.PAYMENT_PROVIDER ?? 'sandbox',
  maxTopUpEgp: 5000,
  emergencyNumbers: { police: '122', ambulance: '123', touristPolice: '126' },

  // Maps: 'osm' (free OpenStreetMap services, default) | 'offline' (no network). A Google key switches to Google.
  mapsProvider: env.MAPS_PROVIDER ?? 'osm',
  // Google Maps Platform (Places API (New), Routes API, Maps Static API).
  googleMapsApiKey: env.GOOGLE_MAPS_API_KEY ?? '',
  // Free OpenStreetMap services (public servers are for testing; self-host them for launch).
  osm: {
    photonUrl: env.PHOTON_URL ?? 'https://photon.komoot.io',
    osrmUrl: env.OSRM_URL ?? 'https://router.project-osrm.org',
  },
  // A passenger should reach the meeting checkpoint within this many minutes by car.
  maxPickupDriveMinutes: 15,
  // Two destinations closer than this are treated as the same place (e.g. two gates of a campus).
  sameDestinationMeters: 300,
  // Nearby destinations (owner decision): two passengers whose destinations are within this distance
  // can share one car with two drop-offs. The shortest route decides who is dropped first; the second
  // passenger pays the extra road distance beyond the first free km (rounded up to EGP 5).
  nearbyDestinationKm: 3,
  dropoffFreeKm: 1,
  dropoffStopMinutes: 2,
  // Home pickup (owner decision): a passenger may be picked up at home instead of the meeting point.
  // It costs the extra road km it adds × the per-km price, rounded up to EGP 5 (at least EGP 5).
  // A home that would add more than this is not offered with that partner (the trip would get too long).
  homePickupMaxDetourKm: 6,
  // Case "meeting point + home": the meeting-point passenger may wait at another meeting point
  // if it adds at most this much to the route.
  spotToleranceKm: 1,
  // Lateness (owner decisions). Passengers: waiting starts at the later of the driver's arrival and
  // the pickup time; 5 free minutes, then EGP 2.50 per minute to the driver; a no-show from 10 minutes.
  // Drivers: 10 free minutes after the pickup time, then EGP 2.50 per minute to each waiting passenger
  // (up to the EGP 50 no-show fine); from 15 minutes late the passengers may cancel free (driver no-show).
  lateness: {
    passengerFreeMinutes: 5,
    passengerNoShowMinutes: 10,
    perMinutePiasters: 250,
    driverFreeMinutes: 10,
    driverCancelMinutes: 15,
    driverCompCapPiasters: 5000,
  },
  // Strikes over the last 90 days: 1st warning, 2nd EGP 50 fine, 3rd suspension (admin review).
  strikes: { windowDays: 90, finePiasters: 5000, suspendAt: 3, lateWithdrawMinutes: 120 },
  // Passengers can switch between home and meeting point until this long before pickup.
  pickupSwitchLockMinutes: 60,
  // Two meeting places closer than this are the same checkpoint.
  sameCheckpointMeters: 80,

  pushEnabled: env.PUSH_ENABLED === 'true',
  expiryJobIntervalMs: 60_000,

  // ---------- launch hardening ----------
  // NODE_ENV=production turns on the startup safety checks in src/lib/productionCheck.js.
  isProduction: env.NODE_ENV === 'production',
  // SMS: 'console' prints codes in the server log (development only) | 'twilio'.
  smsProvider: env.SMS_PROVIDER ?? 'console',
  twilio: { accountSid: env.TWILIO_ACCOUNT_SID ?? '', authToken: env.TWILIO_AUTH_TOKEN ?? '', from: env.TWILIO_FROM ?? '' },
  // New accounts must prove they own the phone number with an SMS code.
  requirePhoneVerification: env.REQUIRE_PHONE_VERIFICATION !== 'false',
  phoneCode: { length: 6, ttlMinutes: 10, maxAttempts: 5, resendSeconds: 60, maxPerHour: 5, maxPerIpPerHour: 30 },
  // Admins confirm each sign-in with an SMS code (on by default in production).
  adminTwoFactor: env.ADMIN_2FA ? env.ADMIN_2FA === 'true' : env.NODE_ENV === 'production',
  // Wrong passwords: lock the account for lockMinutes after maxFailures in a row; per-IP cap on sign-in attempts.
  login: { maxFailures: 5, lockMinutes: 15, maxPerIpPer15Min: 50 },
  // Websites allowed to call the API (comma-separated). Empty = any (development). Phone apps send no Origin.
  corsOrigins: (env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
  // Set to 1 when the API runs behind one reverse proxy / load balancer (for correct client IPs).
  trustProxy: env.TRUST_PROXY ? (Number.isNaN(Number(env.TRUST_PROXY)) ? env.TRUST_PROXY : Number(env.TRUST_PROXY)) : false,
  // 32-byte key (base64) that encrypts identity documents on disk. Generate: npm run gen-key
  fileEncryptionKey: env.FILE_ENCRYPTION_KEY ?? '',
  // Automatic database backups (VACUUM INTO). Set BACKUP_DIR=off to disable.
  backupDir: env.BACKUP_DIR === 'off' ? null : (env.BACKUP_DIR ?? path.join(root, 'data', 'backups')),
  backupKeep: Number(env.BACKUP_KEEP ?? 14),
  backupEveryHours: Number(env.BACKUP_EVERY_HOURS ?? 24),
  // Errors and crashes are posted here (Slack, Discord or any webhook that accepts JSON).
  alertWebhookUrl: env.ALERT_WEBHOOK_URL ?? '',
};
