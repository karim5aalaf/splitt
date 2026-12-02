import fs from 'node:fs';
import path from 'node:path';
import cors from 'cors';
import express from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { config } from './config.js';
import { all, one, run } from './db/index.js';
import { allSlots, arrivalInstant, bookableDates, earliestBookable } from './domain/bookingRules.js';
import { PLATFORM_FEE_PIASTERS, toEgp } from './domain/fare.js';
import { cairoDate, now } from './lib/clock.js';
import { AppError, forbidden, unauthorized } from './lib/errors.js';
import * as admin from './services/adminService.js';
import * as auth from './services/authService.js';
import * as driver from './services/driverService.js';
import * as notifications from './services/notificationService.js';
import * as passenger from './services/passengerService.js';
import * as recurring from './services/recurringService.js';
import * as noShow from './services/noShowService.js';
import * as places from './services/placesService.js';
import { googleEnabled, mapsProvider, staticMap } from './services/googleMaps.js';
import * as safety from './services/safetyService.js';
import * as wallet from './services/walletService.js';
import { getTariff, nearestArea } from './services/geoService.js';
import * as pickup from './services/pickupService.js';
import * as reliability from './services/reliabilityService.js';
import * as partners from './services/partnerService.js';
import * as account from './services/accountService.js';
import * as support from './services/supportService.js';
import * as driverChanges from './services/driverChangeService.js';
import * as appErrors from './services/appErrorService.js';
import { rideReceipt } from './services/receiptService.js';
import { legalDoc, listLegalDocs } from './legal/index.js';
import * as legal from './services/legalService.js';
import * as phoneCodes from './services/phoneCodeService.js';
import { reportError } from './lib/alerts.js';
import { readDocumentFile, removeDocumentFile, writeDocumentFile } from './lib/documentFiles.js';
import { SAMPLE_DOC_NAMES, samplePdf } from './lib/sampleDocument.js';
import { createLimiter, resetAllLimiters } from './lib/rateLimit.js';
import { localizePlaces, seedPlaceNames } from './services/placeNames.js';

// ---------- middleware ----------
function authenticate(req, _res, next) {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return next(unauthorized());
  const payload = auth.verifyToken(token);
  const user = one('SELECT * FROM users WHERE id = ?', payload.sub);
  if (!user || !user.is_active) return next(unauthorized());
  // Password was reset since this token was issued → this device is signed out.
  if ((payload.tv ?? 0) !== (user.token_version ?? 0)) return next(unauthorized('Your password was changed. Please sign in again.'));
  req.user = user;
  next();
}

/** Basic browser-security headers (the API only serves JSON and images). */
function securityHeaders(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'cross-origin', // app (other origin) shows checkpoint photos and maps
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
}

const clientIp = (req) => req.ip ?? req.socket?.remoteAddress ?? 'unknown';

const requireRole = (...roles) => (req, _res, next) =>
  roles.includes(req.user.role) ? next() : next(forbidden('WRONG_ROLE', 'You do not have access to this feature.'));

const id = (req) => Number(req.params.id);

const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(config.uploadDir, { recursive: true });
      cb(null, config.uploadDir);
    },
    filename: (req, file, cb) => {
      const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'application/pdf': '.pdf' }[file.mimetype] ?? '';
      cb(null, `${req.user.id}-${req.params.type ?? `checkpoint${req.params.id}`}-${Date.now()}${ext}`);
    },
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, cb) =>
    ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.mimetype)
      ? cb(null, true)
      : cb(new AppError(400, 'INVALID_FILE', 'Upload a JPG, PNG, WEBP or PDF file.')),
});

// Identity documents stay in memory until they are checked and encrypted (never written in clear).
const docUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } });

/** Admin looked at an imported meeting point and kept it. */
function reliabilityFreeReviewed(checkpointId) {
  run('UPDATE checkpoints SET needs_review = 0 WHERE id = ?', checkpointId);
}

export function createApp() {
  resetAllLimiters();
  // Sign-in style endpoints: cap attempts per IP address (on top of the per-account lockout).
  const authLimiter = createLimiter({ windowMs: 15 * 60_000, max: config.login.maxPerIpPer15Min });
  const limitAuth = (req, _res, next) => {
    const ip = clientIp(req);
    if (authLimiter.hit(ip)) return next();
    next(new AppError(429, 'TOO_MANY_ATTEMPTS', 'Too many attempts from this network. Please wait a few minutes.', { retryAfterSeconds: authLimiter.retryAfter(ip) }));
  };

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(securityHeaders);
  // Websites allowed to call the API come from CORS_ORIGINS (phone apps send no Origin header).
  app.use(cors(config.corsOrigins.length ? { origin: config.corsOrigins } : {}));
  app.use(express.json({ limit: '1mb' }));
  seedPlaceNames();
  // Place names in Arabic for people using the app in Arabic (account language, or the app's
  // language before sign-in). Admin screens keep the English originals they edit.
  app.use((req, res, next) => {
    if (req.path.startsWith('/admin')) return next();
    const json = res.json.bind(res);
    res.json = (body) => {
      const lang = req.user?.language ?? (String(req.headers['accept-language'] ?? '').startsWith('ar') ? 'ar' : 'en');
      return json(res.statusCode < 400 ? localizePlaces(body, lang) : body);
    };
    next();
  });

  // ---------- public ----------
  app.get('/health', (_req, res) => {
    try {
      one('SELECT 1 AS ok');
      res.json({ ok: true, time: now().toISOString() });
    } catch (e) {
      reportError(e, 'Health check: database unavailable');
      res.status(503).json({ ok: false });
    }
  });

  app.get('/meta', (_req, res) => {
    res.json({
      timezone: config.timezone,
      today: cairoDate(),
      bookableDates: bookableDates(),
      arrivalSlots: allSlots(),
      slotMinutes: config.slotMinutes,
      // Booking window: at least 12 hours before the arrival time, up to 7 days ahead.
      earliestBookableAt: earliestBookable().toISOString(),
      // First arrival slot still bookable on each date (Cairo time), so the app can grey out the rest.
      earliestSlotByDate: Object.fromEntries(bookableDates().map((d) => [d, allSlots().find((s) => arrivalInstant(d, s) >= earliestBookable())])),
      bookingMinHoursAhead: config.bookingMinHoursAhead,
      bookingMaxDaysAhead: config.bookingMaxDaysAhead,
      platformFeePerRide: toEgp(PLATFORM_FEE_PIASTERS),
      checkpointArrivalLeadMinutes: config.checkpointArrivalLeadMinutes,
      passengerArrivalLeadMinutes: config.passengerArrivalLeadMinutes,
      driverVisibleMinutes: config.driverVisibleMinutes,
      driverAcceptCutoffMinutes: config.driverAcceptCutoffMinutes,
      // Demo server: trip steps (arrive, no-show…) are allowed at any time.
      demoMode: config.relaxTripTimeGates,
      // Home pickup: the extra km × per-km price, rounded up to EGP 5, at least EGP 5; switchable until 1 hour before.
      homePickup: { minimum: 5, roundTo: 5, perKm: getTariff().perKm / 100, switchLockMinutes: config.pickupSwitchLockMinutes },
      // Two drop-offs: destinations up to this far apart; the second passenger pays beyond the free km.
      nearbyDestinationKm: config.nearbyDestinationKm,
      // Lateness rules (minutes and EGP) for the live timers.
      lateness: {
        passengerFreeMinutes: config.lateness.passengerFreeMinutes, passengerNoShowMinutes: config.lateness.passengerNoShowMinutes,
        perMinute: config.lateness.perMinutePiasters / 100, driverFreeMinutes: config.lateness.driverFreeMinutes,
        driverCancelMinutes: config.lateness.driverCancelMinutes, driverNoShowFine: config.strikes.finePiasters / 100,
        strikeWindowDays: config.strikes.windowDays,
      },
      dropoffFreeKm: config.dropoffFreeKm,
      areas: all('SELECT id, name, governorate, center_lat AS lat, center_lng AS lng FROM areas WHERE is_active = 1 ORDER BY name'),
      // Popular destinations shown as quick picks; any other place is found through map search.
      destinations: all('SELECT id, name, address, lat, lng FROM destinations WHERE is_active = 1 AND is_featured = 1 ORDER BY name'),
      maps: { provider: mapsProvider(), staticImages: googleEnabled() },
      checkpoints: all(`SELECT c.id, c.name, c.landmark, c.lat, c.lng, c.area_id AS areaId FROM checkpoints c
                        JOIN areas a ON a.id = c.area_id WHERE c.is_active = 1 AND a.is_active = 1 AND c.source <> 'return_start' ORDER BY c.name`),
    });
  });

  app.get('/terms', (req, res) => res.json(legalDoc('terms', req.query.lang)));
  app.get('/legal', (req, res) => res.json(listLegalDocs(req.query.lang)));
  app.get('/legal/:doc', (req, res) => res.json(legalDoc(req.params.doc, req.query.lang)));
  app.post('/auth/register', (req, res) => res.status(201).json(auth.register(req.body, legal.requestMeta(req))));
  app.post('/auth/login', limitAuth, async (req, res) => res.json(await auth.login(req.body, { ip: clientIp(req) })));
  // SMS codes: sign-up (prove the number) and "Forgot password".
  app.post('/auth/phone-code', async (req, res) => res.json(await phoneCodes.requestCode(req.body, { ip: clientIp(req) })));
  app.post('/auth/phone-code/verify', limitAuth, (req, res) => res.json(phoneCodes.verifyRegistrationCode(req.body)));
  app.post('/auth/reset-password', limitAuth, (req, res) => res.json(auth.resetPassword(req.body)));
  app.get('/auth/settings', (_req, res) => res.json({
    phoneVerificationRequired: config.requirePhoneVerification,
    paymentsEnabled: config.paymentProvider !== 'disabled',
    // Test servers offer shortcuts such as sample ID documents; production never does.
    testMode: !config.isProduction,
    support: support.supportContacts(),
  }));
  // Crash and error reports from the phone and web app (signed in or not).
  const errorLimiter = createLimiter({ windowMs: 3_600_000, max: 30 });
  app.post('/app-errors', (req, res) => {
    if (!errorLimiter.hit(clientIp(req))) return res.status(429).json({ error: { code: 'TOO_MANY_REPORTS', message: 'Too many reports.' } });
    let userId = null;
    const header = req.headers.authorization ?? '';
    if (header.startsWith('Bearer ')) { try { userId = auth.verifyToken(header.slice(7)).sub ?? null; } catch { /* expired: report anyway */ } }
    if (userId && !one('SELECT 1 FROM users WHERE id = ?', userId)) userId = null;
    res.status(201).json(appErrors.recordAppError(req.body, userId));
  });
  app.get('/areas/nearest', (req, res) => res.json(nearestArea(Number(req.query.lat), Number(req.query.lng))));
  app.get('/checkpoints/:id/photo', (req, res) => {
    const c = admin.getCheckpointPhoto(id(req));
    res.type(c.photo_mime).sendFile(path.join(config.uploadDir, c.photo_file));
  });
  app.get('/share/:token', (req, res) => res.json(safety.publicTrip(req.params.token)));
  // Map preview image (Google Static Maps through the server, so the API key stays private).
  // c = checkpoint (red), d = destination (green), p = pickup (blue), each "lat,lng".
  app.get('/maps/static', async (req, res) => {
    if (!googleEnabled()) throw new AppError(404, 'MAPS_DISABLED', 'Map images need Google Maps.');
    const parse = (v) => {
      const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(String(v ?? ''));
      return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
    };
    const markers = [['c', 'red', 'C'], ['d', 'green', 'D'], ['p', 'blue', 'P']]
      .map(([k, color, label]) => { const pt = parse(req.query[k]); return pt && { ...pt, color, label }; })
      .filter(Boolean);
    if (markers.length === 0) throw new AppError(400, 'NO_MARKERS', 'Give at least one point.');
    const png = await staticMap(markers, { width: 600, height: 300 });
    res.set('Cache-Control', 'public, max-age=86400').type('png').send(png);
  });

  // ---------- any signed-in user ----------
  const me = express.Router();
  // Only authenticate the paths this router owns, so unknown URLs still return 404.
  const ME_PATHS = /^\/(me|notifications|wallet|rides|places|support)(\/|$)/;
  me.use((req, res, next) => (ME_PATHS.test(req.path) ? authenticate(req, res, next) : next('router')));
  me.get('/me', (req, res) => res.json(auth.profileView(req.user)));
  me.patch('/me', (req, res) => res.json(auth.updateProfile(req.user, req.body)));
  // New password (signs out the other phones), new phone number (SMS code to the new number).
  me.post('/me/password', limitAuth, (req, res) => res.json(account.changePassword(req.user, req.body)));
  me.post('/me/phone/code', limitAuth, async (req, res) => res.json(await account.requestPhoneChange(req.user, req.body, { ip: clientIp(req) })));
  me.post('/me/phone', limitAuth, (req, res) => res.json(account.confirmPhoneChange(req.user, req.body)));
  // Delete my account: what stops it now, then the deletion itself (password required).
  me.get('/me/deletion', (req, res) => res.json({ blockers: account.deletionBlockers(req.user) }));
  me.post('/me/delete', (req, res) => res.json(account.deleteAccount(req.user, req.body)));
  // Help & support conversations with the Splitt team.
  me.get('/support', (req, res) => res.json(support.myTickets(req.user)));
  me.post('/support', (req, res) => res.status(201).json(support.openTicket(req.user, req.body)));
  me.post('/support/:id/messages', (req, res) => res.json(support.addMessage(req.user, id(req), req.body)));
  me.post('/support/:id/close', (req, res) => res.json(support.closeMyTicket(req.user, id(req))));
  const DOC_TYPES = { passenger: ['national_id_front', 'national_id_back', 'selfie'], driver: ['national_id_front', 'national_id_back', 'driver_license', 'vehicle_license', 'selfie'], admin: [] };
  const checkDocType = (req, _res, next) => (DOC_TYPES[req.user.role].includes(req.params.type)
    ? next() : next(new AppError(400, 'INVALID_DOC_TYPE', 'Unknown document type.')));
  /** Encrypts and stores an identity document, replacing the previous one of the same type. */
  const storeDocument = (user, docType, buffer) => {
    const previous = one('SELECT file_name FROM user_documents WHERE user_id = ? AND doc_type = ?', user.id, docType);
    const { fileName, mimeType } = writeDocumentFile(user.id, docType, buffer);
    let profile;
    try {
      profile = auth.saveDocument(user, docType, fileName, mimeType);
    } catch (e) {
      removeDocumentFile(fileName);
      throw e;
    }
    if (previous && previous.file_name !== fileName) removeDocumentFile(previous.file_name);
    return profile;
  };
  me.post('/me/documents/:type', checkDocType, docUpload.single('file'), (req, res) => {
    if (!req.file) throw new AppError(400, 'FILE_REQUIRED', 'Choose a file to upload.');
    res.status(201).json(storeDocument(req.user, req.params.type, req.file.buffer));
  });
  // Test servers only: attach a document clearly marked "Not a real document", so sign-up and
  // admin review can be tried without real ID photos. Refused in production.
  me.post('/me/documents/:type/sample', checkDocType, (req, res) => {
    if (config.isProduction) throw new AppError(403, 'SAMPLES_DISABLED', 'Sample documents are only available on test servers.');
    res.status(201).json(storeDocument(req.user, req.params.type, samplePdf(SAMPLE_DOC_NAMES[req.params.type] ?? req.params.type)));
  });
  me.post('/me/push-token', (req, res) => {
    if (!notifications.isExpoPushToken(req.body?.token)) throw new AppError(400, 'TOKEN_REQUIRED', 'Push token required.');
    notifications.registerPushToken(req.user.id, req.body.token);
    res.json({ ok: true });
  });
  me.post('/me/push-token/remove', (req, res) => {
    if (typeof req.body?.token === 'string') notifications.removePushToken(req.user.id, req.body.token);
    res.json({ ok: true });
  });
  me.get('/notifications', (req, res) => res.json(notifications.listNotifications(req.user.id, { unreadOnly: req.query.unread === 'true' })));
  me.post('/notifications/read-all', (req, res) => { notifications.markAllRead(req.user.id); res.json({ ok: true }); });
  me.post('/notifications/:id/read', (req, res) => { notifications.markRead(req.user.id, id(req)); res.json({ ok: true }); });
  me.post('/me/legal/accept', (req, res) => {
    legal.acceptDocuments(req.user, req.body, legal.requestMeta(req));
    res.json(auth.profileView(one('SELECT * FROM users WHERE id = ?', req.user.id)));
  });
  me.get('/wallet', (req, res) => res.json(wallet.walletView(req.user)));
  me.post('/wallet/topups', (req, res) => res.status(201).json(wallet.topUp(req.user, req.body)));
  me.post('/rides/:id/ratings', (req, res) => res.status(201).json(safety.rateRide(req.user, id(req), req.body)));
  me.get('/rides/:id/receipt', (req, res) => res.json(rideReceipt(req.user, id(req))));
  me.post('/rides/:id/sos', (req, res) => res.status(201).json(safety.raiseSos(req.user, id(req), req.body)));
  // "Where to?" / "Where from?" search (Google or OpenStreetMap), and choosing a result.
  me.get('/places/search', async (req, res) => res.json(await places.searchPlaces(req.user, req.query)));
  me.get('/places/:placeId', async (req, res) => res.json(await places.choosePlace(req.user, req.params.placeId, req.query)));
  app.use(me);

  // ---------- passenger ----------
  const p = express.Router();
  p.use(authenticate, requireRole('passenger'), legal.requireCurrentLegal);
  p.post('/requests', async (req, res) => res.status(201).json(await passenger.createRequest(req.user, req.body)));
  p.get('/requests', (req, res) => res.json(passenger.listMyRequests(req.user)));
  p.get('/requests/:id', (req, res) => res.json(passenger.getMyRequest(req.user, id(req))));
  p.get('/requests/:id/matches', (req, res) => res.json(passenger.findCandidates(req.user, { requestId: id(req) })));
  p.post('/requests/:id/cancel', (req, res) => res.json(passenger.cancelRequest(req.user, id(req))));
  p.get('/available', (req, res) => res.json(passenger.findCandidates(req.user, req.query)));
  p.get('/join-requests/preview', async (req, res) => res.json(await passenger.previewJoin(req.user, req.query)));
  p.post('/join-requests', async (req, res) => res.status(201).json(await passenger.sendJoinRequest(req.user, req.body)));
  p.get('/join-requests', (req, res) => res.json(passenger.listMatchRequests(req.user)));
  p.post('/join-requests/:id/accept', (req, res) => res.json(passenger.acceptMatchRequest(req.user, id(req))));
  p.post('/join-requests/:id/reject', (req, res) => res.json(passenger.rejectMatchRequest(req.user, id(req))));
  p.post('/join-requests/:id/cancel', (req, res) => res.json(passenger.cancelMatchRequest(req.user, id(req))));
  p.get('/rides', (req, res) => res.json(passenger.listMyRides(req.user)));
  p.get('/rides/:id', (req, res) => res.json(passenger.getMyRide(req.user, id(req))));
  p.post('/rides/:id/cancel', (req, res) => res.json(passenger.cancelMyRide(req.user, id(req))));
  p.post('/rides/:id/solo', (req, res) => {
    noShow.soloDecision(req.user, id(req), req.body);
    res.json(passenger.getMyRide(req.user, id(req)));
  });
  // Home pickup: switch home ↔ meeting point (until 1 hour before), or pick another meeting point.
  p.post('/rides/:id/pickup', async (req, res) => {
    await pickup.changeRidePickup(req.user, id(req), req.body);
    res.json(passenger.getMyRide(req.user, id(req)));
  });
  p.get('/rides/:id/spots', (req, res) => res.json(pickup.spotOptions(req.user, id(req))));
  p.post('/requests/:id/pickup', (req, res) => res.json(passenger.changeRequestPickup(req.user, id(req), req.body)));
  p.post('/rides/:id/share', (req, res) => res.json(safety.shareTrip(req.user, id(req))));
  p.post('/rides/:id/share/revoke', (req, res) => res.json(safety.revokeShare(req.user, id(req))));
  // Weekly partners: ride together every week with someone you shared a ride with.
  p.post('/rides/:id/weekly-partner', (req, res) => res.status(201).json(partners.proposePartner(req.user, id(req), req.body)));
  p.get('/partnerships', (req, res) => res.json(partners.listPartnerships(req.user)));
  p.post('/partnerships/:id/accept', (req, res) => res.json(partners.acceptPartner(req.user, id(req))));
  p.post('/partnerships/:id/decline', (req, res) => res.json(partners.declinePartner(req.user, id(req))));
  p.post('/partnerships/:id/end', (req, res) => res.json(partners.endPartner(req.user, id(req))));
  p.get('/recurring', (req, res) => res.json(recurring.listRecurring(req.user)));
  p.post('/recurring', (req, res) => res.status(201).json(recurring.createRecurring(req.user, req.body)));
  p.post('/recurring/:id/pause', (req, res) => res.json(recurring.setRecurringActive(req.user, id(req), false)));
  p.post('/recurring/:id/resume', (req, res) => res.json(recurring.setRecurringActive(req.user, id(req), true)));
  p.post('/recurring/:id/delete', (req, res) => res.json(recurring.deleteRecurring(req.user, id(req))));
  app.use('/passenger', p);

  // ---------- driver ----------
  const d = express.Router();
  d.use(authenticate, requireRole('driver'), legal.requireCurrentLegal);
  d.get('/available', (req, res) => res.json(driver.listAvailable(req.user)));
  d.get('/rides', (req, res) => res.json(driver.myRides(req.user)));
  // Renewed licence or new car: details + a photo, applied after an admin checks them.
  d.get('/changes', (req, res) => res.json(driverChanges.myChanges(req.user)));
  d.post('/changes/:kind', docUpload.single('file'), (req, res) =>
    res.status(201).json(driverChanges.submitChange(req.user, req.params.kind, req.body, req.file?.buffer)));
  d.post('/changes/:id/cancel', (req, res) => res.json(driverChanges.cancelChange(req.user, id(req))));
  d.get('/rides/:id', (req, res) => res.json(driver.getRide(req.user, id(req))));
  // Live position on the way to the pickups (shown to the passengers who are waiting).
  d.post('/rides/:id/location', (req, res) => res.json(driver.shareLocation(req.user, id(req), req.body)));
  d.post('/rides/:id/accept', (req, res) => res.json(driver.acceptRide(req.user, id(req))));
  d.post('/rides/:id/reject', (req, res) => res.json(driver.rejectRide(req.user, id(req), req.body)));
  d.post('/rides/:id/withdraw', (req, res) => res.json(driver.withdrawRide(req.user, id(req), req.body)));
  d.post('/rides/:id/cancel-no-show', (req, res) => res.json(driver.cancelForNoShow(req.user, id(req))));
  // Stop by stop: arrive at pickup n, drop off at drop-off n.
  d.post('/rides/:id/stops/:order/arrive', (req, res) => res.json(driver.arriveAtStop(req.user, id(req), Number(req.params.order))));
  d.post('/rides/:id/dropoffs/:order/done', (req, res) => res.json(driver.dropOff(req.user, id(req), Number(req.params.order))));
  // board | no-show for one passenger at their pickup
  d.post('/rides/:id/passengers/:pid/:outcome', (req, res) =>
    res.json(driver.markPassenger(req.user, id(req), Number(req.params.pid), req.params.outcome)));
  // arrive | start | complete (validated in tripAction)
  d.post('/rides/:id/:action', (req, res) => res.json(driver.tripAction(req.user, id(req), req.params.action)));
  d.get('/earnings', (req, res) => res.json(driver.earnings(req.user)));
  app.use('/driver', d);

  // ---------- admin ----------
  const a = express.Router();
  a.use(authenticate, requireRole('admin'));
  a.get('/stats', (_req, res) => res.json(admin.stats()));
  a.get('/strikes', (req, res) => res.json(reliability.listStrikes({ userId: req.query.userId ? Number(req.query.userId) : undefined })));
  a.post('/strikes/:id/waive', (req, res) => res.json(reliability.waiveStrike(req.user, id(req), req.body?.note)));
  a.post('/users/:id/active', (req, res) => res.json(reliability.setUserActive(id(req), !!req.body?.active)));
  a.get('/areas', (_req, res) => res.json(admin.listAreas()));
  a.post('/areas', (req, res) => res.status(201).json(admin.createArea(req.body)));
  a.patch('/areas/:id', (req, res) => res.json(admin.updateArea(id(req), req.body)));
  a.post('/area-links', (req, res) => res.json(admin.linkAreas(req.body)));
  a.post('/area-links/remove', (req, res) => res.json(admin.unlinkAreas(req.body)));
  a.get('/checkpoints', (_req, res) => res.json(admin.listCheckpoints()));
  a.post('/areas/:id/import-checkpoints', async (req, res) => res.json(await admin.importCheckpoints(id(req))));
  a.post('/checkpoints/import-all', async (_req, res) => res.json(await admin.importAllCheckpoints()));
  a.post('/checkpoints/:id/reviewed', (req, res) => { reliabilityFreeReviewed(id(req)); res.json(admin.listCheckpoints().find((c) => c.id === id(req))); });
  a.post('/checkpoints/from-place', async (req, res) => res.status(201).json(await admin.addCheckpointFromPlace(req.body)));
  a.post('/destinations/from-place', async (req, res) => res.status(201).json(await admin.addDestinationFromPlace(req.body)));
  a.post('/checkpoints', (req, res) => res.status(201).json(admin.createCheckpoint(req.body)));
  a.patch('/checkpoints/:id', (req, res) => res.json(admin.updateCheckpoint(id(req), req.body)));
  a.post('/checkpoints/:id/photo', upload.single('file'), (req, res) => {
    if (!req.file) throw new AppError(400, 'FILE_REQUIRED', 'Choose a photo to upload.');
    res.json(admin.setCheckpointPhoto(id(req), req.file.filename, req.file.mimetype));
  });
  a.get('/sos', (req, res) => res.json(safety.listSos(req.query)));
  a.post('/sos/:id/resolve', (req, res) => res.json(safety.resolveSos(req.user, id(req))));
  a.get('/driver-balances', (_req, res) => res.json(wallet.driverBalances()));
  a.post('/drivers/:id/payout', (req, res) => res.json(wallet.payoutDriver(id(req))));
  a.post('/users/:id/settle-debt', (req, res) => res.json(wallet.settleDebtInCash(id(req))));
  a.get('/destinations', (_req, res) => res.json(admin.listDestinations()));
  a.post('/destinations', (req, res) => res.status(201).json(admin.createDestination(req.body)));
  a.post('/place-names', (req, res) => res.json(admin.setPlaceArabic(req.body)));
  a.patch('/destinations/:id', (req, res) => res.json(admin.updateDestination(id(req), req.body)));
  a.get('/users', (req, res) => res.json(admin.listUsers(req.query)));
  a.post('/users/:id/verification', (req, res) => res.json(admin.setVerification(id(req), req.body)));
  a.get('/users/:id/documents/:type', (req, res) => {
    const doc = admin.getDocument(id(req), req.params.type);
    res.set('Cache-Control', 'no-store').type(doc.mime_type).send(readDocumentFile(doc.file_name));
  });
  a.get('/rides', (req, res) => res.json(admin.listRides(req.query, req.user)));
  a.get('/fees', (req, res) => res.json(admin.listFees(req.query)));
  a.post('/drivers/:id/settle-fees', (req, res) => res.json(admin.settleDriverFees(id(req))));
  a.get('/support', (req, res) => res.json(support.listTickets(req.query)));
  a.post('/support/:id/reply', (req, res) => res.json(support.answerTicket(req.user, id(req), req.body)));
  a.get('/driver-changes', (_req, res) => res.json(driverChanges.listPendingChanges()));
  a.get('/driver-changes/:id/document', (req, res) => {
    const doc = driverChanges.changeDocument(id(req));
    res.set('Cache-Control', 'no-store').type(doc.mimeType).send(doc.content);
  });
  a.post('/driver-changes/:id/decide', (req, res) => res.json(driverChanges.decideChange(req.user, id(req), req.body)));
  a.get('/app-errors', (_req, res) => res.json(appErrors.recentAppErrors()));
  a.get('/tariff', (_req, res) => res.json(admin.getTariffView()));
  a.put('/tariff', (req, res) => res.json(admin.updateTariff(req.body)));
  app.use('/admin', a);

  // ---------- errors ----------
  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof ZodError) {
      const first = err.issues[0];
      return res.status(400).json({
        error: { code: 'VALIDATION_ERROR', message: first ? `${first.path.join('.') || 'input'}: ${first.message}` : 'Invalid input.', details: err.issues },
      });
    }
    if (err instanceof AppError) {
      return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    }
    if (err instanceof multer.MulterError) {
      return res.status(400).json({ error: { code: 'UPLOAD_ERROR', message: err.message } });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Malformed JSON body.' } });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'The request is too large.' } });
    }
    reportError(err, `${_req.method} ${_req.path}`);
    res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong. Please try again.' } });
  });
  return app;
}
