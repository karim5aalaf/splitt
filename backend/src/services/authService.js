import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { cairoDate, now } from '../lib/clock.js';
import { AppError, badRequest, conflict, unauthorized } from '../lib/errors.js';

/** A suspended account (e.g. three strikes in 90 days) can't sign in until an admin reactivates it. */
const suspended = () => new AppError(403, 'ACCOUNT_SUSPENDED',
  'Your account is suspended until Splitt reviews it. This happens after three strikes, such as missed rides, within 90 days. You will be notified when it is active again.');
import { assertPhoneVerified, consumeCode, sendCode } from './phoneCodeService.js';
import { ageOn, parseNationalId } from '../lib/nationalId.js';
import { toEgp } from '../domain/fare.js';
import { reputation } from './safetyService.js';
import { balanceOf, setPaymentMethod } from './walletService.js';
import { acceptedBy, pendingFor, recordAcceptance, requiredDocs } from './legalService.js';

const phone = z.string().trim().regex(/^01[0125]\d{8}$/, 'Enter an Egyptian mobile number like 01012345678.');
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD.');

const common = {
  fullName: z.string().trim().min(5, 'Enter your full name as on your ID.').max(100)
    .refine((s) => s.split(/\s+/).length >= 2, 'Enter at least first and last name.'),
  phone,
  email: z.string().trim().email().optional().or(z.literal('').transform(() => undefined)),
  password: z.string().min(8, 'Password must be at least 8 characters.').max(128),
  gender: z.enum(['male', 'female']),
  dateOfBirth: isoDate,
  nationalId: z.string().trim(),
  acceptTerms: z.literal(true, { error: 'You must accept the Terms and Conditions.' }),
  language: z.enum(['en', 'ar']).default('en'),
};

export const passengerSchema = z.object({
  role: z.literal('passenger'),
  ...common,
  homeAreaId: z.coerce.number().int().positive(),
});

export const driverSchema = z.object({
  role: z.literal('driver'),
  ...common,
  licenseNumber: z.string().trim().min(5).max(30),
  licenseExpiry: isoDate,
  vehicleMake: z.string().trim().min(2).max(40),
  vehicleModel: z.string().trim().min(1).max(40),
  vehicleYear: z.coerce.number().int().min(2000).max(2100),
  vehicleColor: z.string().trim().min(2).max(30),
  plateNumber: z.string().trim().min(3).max(20),
  frontPassengerSeats: z.coerce.number().int().min(0).max(2).default(1),
  rearSeats: z.coerce.number().int().min(0).max(4).default(3),
  serviceAreaIds: z.array(z.coerce.number().int().positive()).min(1, 'Select at least one service area.'),
  acceptDriverAgreement: z.literal(true, { error: 'You must accept the Driver Partner Agreement.' }),
});

export const registerSchema = z.discriminatedUnion('role', [passengerSchema, driverSchema]);

// `tv` (token version) lets a password reset sign the user out of every other device.
export function signToken(user) {
  return jwt.sign({ sub: user.id, role: user.role, tv: user.token_version ?? 0 }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

export function verifyToken(token) {
  try {
    return jwt.verify(token, config.jwtSecret);
  } catch {
    throw unauthorized('Your session has expired. Please sign in again.');
  }
}

/** Validates identity details: national ID format, and that DOB/gender match what the ID encodes. */
function checkIdentity(input) {
  const parsed = parseNationalId(input.nationalId);
  if (!parsed.valid) throw badRequest('INVALID_NATIONAL_ID', parsed.reason);
  if (parsed.dateOfBirth !== input.dateOfBirth) {
    throw badRequest('NATIONAL_ID_MISMATCH', 'Date of birth does not match your national ID.');
  }
  if (parsed.gender !== input.gender) {
    throw badRequest('NATIONAL_ID_MISMATCH', 'Gender does not match your national ID.');
  }
  if (ageOn(input.dateOfBirth, cairoDate()) < config.minimumAge) {
    throw badRequest('UNDERAGE', `You must be at least ${config.minimumAge} years old to use Splitt.`);
  }
}

export function register(raw, meta = {}) {
  const input = registerSchema.parse(raw);
  const phoneVerified = assertPhoneVerified(input.phone, raw?.phoneVerificationToken);
  checkIdentity(input);
  if (input.role === 'driver' && input.licenseExpiry <= cairoDate()) {
    throw badRequest('LICENSE_EXPIRED', 'Your driving license has expired.');
  }

  const areaIds = input.role === 'passenger' ? [input.homeAreaId] : input.serviceAreaIds;
  for (const id of areaIds) {
    if (!one('SELECT 1 FROM areas WHERE id = ? AND is_active = 1', id)) throw badRequest('INVALID_AREA', 'Unknown area selected.');
  }

  const hash = bcrypt.hashSync(input.password, 10);
  const userId = tx(() => {
    if (one('SELECT 1 FROM users WHERE phone = ?', input.phone)) throw conflict('PHONE_TAKEN', 'This phone number is already registered.');
    if (one('SELECT 1 FROM users WHERE national_id = ?', input.nationalId)) throw conflict('NATIONAL_ID_TAKEN', 'An account with this national ID already exists.');
    if (input.email && one('SELECT 1 FROM users WHERE email = ?', input.email)) throw conflict('EMAIL_TAKEN', 'This email is already registered.');

    const info = run(
      `INSERT INTO users (role, full_name, phone, email, password_hash, gender, date_of_birth, national_id,
                          terms_version, terms_accepted_at, created_at, language)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.role, input.fullName, input.phone, input.email ?? null, hash, input.gender, input.dateOfBirth,
      input.nationalId, config.termsVersion, now().toISOString(), now().toISOString(), input.language,
    );
    const id = Number(info.lastInsertRowid);
    if (phoneVerified) run('UPDATE users SET phone_verified_at = ? WHERE id = ?', now().toISOString(), id);
    if (input.role === 'passenger') {
      run('INSERT INTO passenger_profiles (user_id, home_area_id) VALUES (?, ?)', id, input.homeAreaId);
    } else {
      if (one('SELECT 1 FROM driver_profiles WHERE plate_number = ?', input.plateNumber)) throw conflict('PLATE_TAKEN', 'This vehicle is already registered.');
      if (one('SELECT 1 FROM driver_profiles WHERE license_number = ?', input.licenseNumber)) throw conflict('LICENSE_TAKEN', 'This license is already registered.');
      run(
        `INSERT INTO driver_profiles (user_id, license_number, license_expiry, vehicle_make, vehicle_model, vehicle_year,
                                      vehicle_color, plate_number, front_passenger_seats, rear_seats)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, input.licenseNumber, input.licenseExpiry, input.vehicleMake, input.vehicleModel, input.vehicleYear,
        input.vehicleColor, input.plateNumber.toUpperCase(), input.frontPassengerSeats, input.rearSeats,
      );
      for (const a of new Set(input.serviceAreaIds)) run('INSERT INTO driver_service_areas (driver_id, area_id) VALUES (?, ?)', id, a);
    }
    // Evidence of consent: Terms + Privacy (acceptTerms) and, for drivers, the Driver Agreement.
    recordAcceptance(id, requiredDocs(input.role), meta);
    return id;
  });
  const user = one('SELECT * FROM users WHERE id = ?', userId);
  return { token: signToken(user), user: profileView(user) };
}

// Same work whether or not the phone exists, so response time doesn't reveal registered numbers.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

/**
 * Sign-in with protection against password guessing: after `login.maxFailures` wrong passwords
 * in a row the account is locked for `login.lockMinutes` (a password reset unlocks it).
 * Admins (with ADMIN_2FA) then confirm with an SMS code: the first call answers
 * { twoFactorRequired: true }, the second call repeats phone + password with `code`.
 */
export async function login(raw, meta = {}) {
  const { phone: p, password, code } = z.object({ phone, password: z.string().min(1).max(128), code: z.string().optional() }).parse(raw);
  const user = one('SELECT * FROM users WHERE phone = ?', p);
  const t = now();
  if (user?.locked_until && user.locked_until > t.toISOString()) {
    const minutes = Math.max(1, Math.ceil((new Date(user.locked_until) - t) / 60_000));
    throw new AppError(429, 'ACCOUNT_LOCKED', `Too many wrong passwords. Try again in ${minutes} minutes, or reset your password.`, { retryAfterMinutes: minutes });
  }
  const ok = bcrypt.compareSync(password, user?.password_hash ?? DUMMY_HASH);
  if (!user || !ok) {
    if (user) {
      const failures = user.failed_logins + 1;
      if (failures >= config.login.maxFailures) {
        run('UPDATE users SET failed_logins = 0, locked_until = ? WHERE id = ?', new Date(t.getTime() + config.login.lockMinutes * 60_000).toISOString(), user.id);
      } else {
        run('UPDATE users SET failed_logins = ? WHERE id = ?', failures, user.id);
      }
    }
    throw unauthorized('Incorrect phone number or password.');
  }
  if (!user.is_active) throw suspended();
  if (user.failed_logins || user.locked_until) run('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?', user.id);

  if (user.role === 'admin' && config.adminTwoFactor) {
    if (!code) {
      const sent = await sendCode(user.phone, 'login', { ip: meta.ip, lang: user.language });
      return { twoFactorRequired: true, phoneHint: `•••• ${user.phone.slice(-3)}`, ...sent };
    }
    consumeCode(user.phone, 'login', code);
  }
  return { token: signToken(user), user: profileView(user) };
}

/** "Forgot password": SMS code + new password. Unlocks the account and signs out every other device. */
export function resetPassword(raw) {
  const input = z.object({
    phone,
    code: z.string().trim().min(4).max(8),
    newPassword: common.password,
  }).parse(raw);
  const user = one('SELECT * FROM users WHERE phone = ?', input.phone);
  if (!user) throw badRequest('CODE_INVALID', 'This code is not correct. Check the SMS and try again.');
  consumeCode(input.phone, 'reset', input.code);
  run(
    'UPDATE users SET password_hash = ?, token_version = token_version + 1, failed_logins = 0, locked_until = NULL, phone_verified_at = COALESCE(phone_verified_at, ?) WHERE id = ?',
    bcrypt.hashSync(input.newPassword, 10), now().toISOString(), user.id,
  );
  if (!user.is_active) throw suspended();
  const fresh = one('SELECT * FROM users WHERE id = ?', user.id);
  return { token: signToken(fresh), user: profileView(fresh) };
}

export const REQUIRED_DOCS = {
  passenger: ['national_id_front', 'national_id_back'],
  driver: ['national_id_front', 'national_id_back', 'driver_license', 'vehicle_license'],
  admin: [],
};

export function profileView(user) {
  const docs = all('SELECT doc_type, uploaded_at FROM user_documents WHERE user_id = ?', user.id);
  const uploaded = new Set(docs.map((d) => d.doc_type));
  const view = {
    id: user.id,
    role: user.role,
    fullName: user.full_name,
    phone: user.phone,
    email: user.email,
    gender: user.gender,
    dateOfBirth: user.date_of_birth,
    nationalIdMasked: `${user.national_id.slice(0, 3)}*******${user.national_id.slice(-4)}`,
    phoneVerified: !!user.phone_verified_at,
    verificationStatus: user.verification_status,
    verificationNote: user.verification_note,
    termsVersion: user.terms_version,
    language: user.language ?? 'en',
    paymentMethod: user.payment_method ?? 'cash',
    walletBalance: toEgp(balanceOf(user.id)),
    reputation: user.role === 'admin' ? null : reputation(user.id),
    pendingLegal: pendingFor(user),
    acceptedLegal: acceptedBy(user.id),
    documents: docs.map((d) => ({ type: d.doc_type, uploadedAt: d.uploaded_at })),
    missingDocuments: REQUIRED_DOCS[user.role].filter((t) => !uploaded.has(t)),
    createdAt: user.created_at,
  };
  if (user.role === 'passenger') {
    const p = one(
      `SELECT p.home_area_id, a.name, p.saved_home_lat, p.saved_home_lng, p.saved_home_address
       FROM passenger_profiles p LEFT JOIN areas a ON a.id = p.home_area_id WHERE p.user_id = ?`,
      user.id);
    view.homeArea = p?.home_area_id ? { id: p.home_area_id, name: p.name } : null;
    // Home for home pickups, remembered from the last booking (private to this passenger).
    view.savedHome = p?.saved_home_lat != null ? { lat: p.saved_home_lat, lng: p.saved_home_lng, address: p.saved_home_address } : null;
  }
  if (user.role === 'driver') {
    const d = one('SELECT * FROM driver_profiles WHERE user_id = ?', user.id);
    view.driver = {
      licenseNumber: d.license_number,
      licenseExpiry: d.license_expiry,
      vehicle: {
        make: d.vehicle_make, model: d.vehicle_model, year: d.vehicle_year, color: d.vehicle_color,
        plateNumber: d.plate_number, frontPassengerSeats: d.front_passenger_seats, rearSeats: d.rear_seats,
      },
      serviceAreas: all(
        'SELECT a.id, a.name FROM driver_service_areas s JOIN areas a ON a.id = s.area_id WHERE s.driver_id = ? ORDER BY a.name',
        user.id),
      // A renewed licence or new car waiting for an admin.
      pendingChanges: all("SELECT kind FROM driver_changes WHERE driver_id = ? AND status = 'pending'", user.id).map((c) => c.kind),
    };
  }
  return view;
}

const updateSchema = z.object({
  email: z.string().trim().email().optional(),
  homeAreaId: z.coerce.number().int().positive().optional(),
  serviceAreaIds: z.array(z.coerce.number().int().positive()).min(1).optional(),
  language: z.enum(['en', 'ar']).optional(),
  paymentMethod: z.enum(['cash', 'wallet']).optional(),
});

export function updateProfile(user, raw) {
  const input = updateSchema.parse(raw);
  tx(() => {
    if (input.language) run('UPDATE users SET language = ? WHERE id = ?', input.language, user.id);
    if (input.paymentMethod) setPaymentMethod(user, input.paymentMethod);
    if (input.email) {
      const other = one('SELECT id FROM users WHERE email = ? AND id <> ?', input.email, user.id);
      if (other) throw conflict('EMAIL_TAKEN', 'This email is already registered.');
      run('UPDATE users SET email = ? WHERE id = ?', input.email, user.id);
    }
    if (input.homeAreaId && user.role === 'passenger') {
      if (!one('SELECT 1 FROM areas WHERE id = ? AND is_active = 1', input.homeAreaId)) throw badRequest('INVALID_AREA', 'Unknown area.');
      run('UPDATE passenger_profiles SET home_area_id = ? WHERE user_id = ?', input.homeAreaId, user.id);
    }
    if (input.serviceAreaIds && user.role === 'driver') {
      run('DELETE FROM driver_service_areas WHERE driver_id = ?', user.id);
      for (const a of new Set(input.serviceAreaIds)) {
        if (!one('SELECT 1 FROM areas WHERE id = ? AND is_active = 1', a)) throw badRequest('INVALID_AREA', 'Unknown area.');
        run('INSERT INTO driver_service_areas (driver_id, area_id) VALUES (?, ?)', user.id, a);
      }
    }
  });
  return profileView(one('SELECT * FROM users WHERE id = ?', user.id));
}

/** Stores/replaces an uploaded identity or vehicle document. A rejected account goes back to review. */
export function saveDocument(user, docType, fileName, mimeType) {
  const allowed = ['national_id_front', 'national_id_back', 'driver_license', 'vehicle_license', 'selfie'];
  if (!allowed.includes(docType)) throw badRequest('INVALID_DOC_TYPE', 'Unknown document type.');
  if (user.role === 'passenger' && ['driver_license', 'vehicle_license'].includes(docType)) {
    throw badRequest('INVALID_DOC_TYPE', 'Passengers do not upload vehicle documents.');
  }
  tx(() => {
    run(
      `INSERT INTO user_documents (user_id, doc_type, file_name, mime_type, uploaded_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(user_id, doc_type) DO UPDATE SET file_name = excluded.file_name, mime_type = excluded.mime_type,
       uploaded_at = excluded.uploaded_at`,
      user.id, docType, fileName, mimeType, now().toISOString(),
    );
    if (user.verification_status === 'rejected') {
      run("UPDATE users SET verification_status = 'pending', verification_note = NULL WHERE id = ?", user.id);
    }
  });
  return profileView(one('SELECT * FROM users WHERE id = ?', user.id));
}
