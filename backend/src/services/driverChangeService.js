import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { addDays, cairoDate, now } from '../lib/clock.js';
import { readDocumentFile, removeDocumentFile, writeDocumentFile } from '../lib/documentFiles.js';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors.js';
import { notify, notifyAdmins } from './notificationService.js';

/**
 * A driver renews their licence or changes car. The new details and a photo of the new licence
 * (or vehicle licence) wait for an admin; the driver keeps driving with the current details until
 * then. Rides can only be accepted on days the licence is still valid.
 */
const ts = () => now().toISOString();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use the format YYYY-MM-DD.');

const SCHEMAS = {
  license: z.object({
    licenseNumber: z.string().trim().min(5).max(30),
    licenseExpiry: isoDate,
  }),
  vehicle: z.object({
    vehicleMake: z.string().trim().min(2).max(40),
    vehicleModel: z.string().trim().min(1).max(40),
    vehicleYear: z.coerce.number().int().min(2000).max(2100),
    vehicleColor: z.string().trim().min(2).max(30),
    plateNumber: z.string().trim().min(3).max(20).transform((s) => s.toUpperCase()),
  }),
};
const DOC_FOR = { license: 'driver_license', vehicle: 'vehicle_license' };

/** True when the driver's licence is valid on that date (YYYY-MM-DD). */
export const licenseValidOn = (profile, date) => !!profile && profile.license_expiry >= date;

function plateTaken(plate, driverId) {
  return !!one('SELECT 1 FROM driver_profiles WHERE plate_number = ? AND user_id <> ?', plate, driverId);
}

function changeView(c) {
  return { id: c.id, kind: c.kind, details: JSON.parse(c.details), status: c.status, note: c.note, createdAt: c.created_at, decidedAt: c.decided_at };
}

/** The driver's latest request of each kind (pending, or the last decision). */
export function myChanges(user) {
  const rows = all('SELECT * FROM driver_changes WHERE driver_id = ? AND status <> \'cancelled\' ORDER BY id DESC', user.id);
  const latest = {};
  for (const r of rows) latest[r.kind] ??= changeView(r);
  return { license: latest.license ?? null, vehicle: latest.vehicle ?? null };
}

export function submitChange(user, kind, raw, fileBuffer) {
  if (user.role !== 'driver') throw forbidden('DRIVERS_ONLY', 'Only drivers can do this.');
  if (!SCHEMAS[kind]) throw badRequest('INVALID_KIND', 'Choose licence or car.');
  const details = SCHEMAS[kind].parse(raw);
  if (kind === 'license' && details.licenseExpiry <= cairoDate()) {
    throw badRequest('LICENSE_EXPIRED', 'The new licence must still be valid.');
  }
  if (kind === 'vehicle' && plateTaken(details.plateNumber, user.id)) throw conflict('PLATE_TAKEN', 'This vehicle is already registered.');
  if (!fileBuffer) throw badRequest('FILE_REQUIRED', kind === 'license' ? 'Add a photo of your new driving licence.' : 'Add a photo of the vehicle licence.');
  const { fileName, mimeType } = writeDocumentFile(user.id, `${kind}-change`, fileBuffer);
  let replaced = [];
  try {
    tx(() => {
      // A newer request of the same kind replaces one still waiting.
      replaced = all("SELECT id, file_name FROM driver_changes WHERE driver_id = ? AND kind = ? AND status = 'pending'", user.id, kind);
      run("UPDATE driver_changes SET status = 'cancelled' WHERE driver_id = ? AND kind = ? AND status = 'pending'", user.id, kind);
      run('INSERT INTO driver_changes (driver_id, kind, details, file_name, mime_type, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        user.id, kind, JSON.stringify(details), fileName, mimeType, ts());
      notifyAdmins('driver_change_new', { name: user.full_name, kind }, {});
    });
  } catch (e) {
    removeDocumentFile(fileName);
    throw e;
  }
  for (const r of replaced) removeDocumentFile(r.file_name);
  return myChanges(user);
}

export function cancelChange(user, id) {
  const c = one('SELECT * FROM driver_changes WHERE id = ? AND driver_id = ?', id, user.id);
  if (!c) throw notFound('Request');
  if (c.status !== 'pending') throw conflict('NOT_PENDING', 'This request was already reviewed.');
  run("UPDATE driver_changes SET status = 'cancelled' WHERE id = ?", c.id);
  removeDocumentFile(c.file_name);
  return myChanges(user);
}

// ---------- admin ----------
export function listPendingChanges() {
  return all(`SELECT c.*, u.full_name, u.phone, p.license_number, p.license_expiry, p.vehicle_make, p.vehicle_model,
                     p.vehicle_year, p.vehicle_color, p.plate_number
              FROM driver_changes c JOIN users u ON u.id = c.driver_id JOIN driver_profiles p ON p.user_id = c.driver_id
              WHERE c.status = 'pending' ORDER BY c.id`)
    .map((c) => ({
      ...changeView(c),
      driver: { id: c.driver_id, name: c.full_name, phone: c.phone },
      current: c.kind === 'license'
        ? { licenseNumber: c.license_number, licenseExpiry: c.license_expiry }
        : { vehicleMake: c.vehicle_make, vehicleModel: c.vehicle_model, vehicleYear: c.vehicle_year, vehicleColor: c.vehicle_color, plateNumber: c.plate_number },
    }));
}

export function changeDocument(id) {
  const c = one('SELECT * FROM driver_changes WHERE id = ?', id);
  if (!c) throw notFound('Request');
  return { mimeType: c.mime_type, content: readDocumentFile(c.file_name) };
}

export function decideChange(admin, id, raw) {
  const { approve, note } = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() }).parse(raw);
  const c = one('SELECT * FROM driver_changes WHERE id = ?', id);
  if (!c) throw notFound('Request');
  if (c.status !== 'pending') throw conflict('NOT_PENDING', 'This request was already reviewed.');
  if (!approve && !note) throw badRequest('NOTE_REQUIRED', 'Write a note so the driver knows what to fix.');
  const d = JSON.parse(c.details);
  let oldFile = null;
  tx(() => {
    if (approve) {
      if (c.kind === 'license') {
        run('UPDATE driver_profiles SET license_number = ?, license_expiry = ?, license_reminded = NULL WHERE user_id = ?', d.licenseNumber, d.licenseExpiry, c.driver_id);
      } else {
        if (plateTaken(d.plateNumber, c.driver_id)) throw conflict('PLATE_TAKEN', 'This vehicle is already registered.');
        run('UPDATE driver_profiles SET vehicle_make = ?, vehicle_model = ?, vehicle_year = ?, vehicle_color = ?, plate_number = ? WHERE user_id = ?',
          d.vehicleMake, d.vehicleModel, d.vehicleYear, d.vehicleColor, d.plateNumber, c.driver_id);
      }
      // The checked photo becomes the driver's licence / vehicle licence document.
      const docType = DOC_FOR[c.kind];
      oldFile = one('SELECT file_name FROM user_documents WHERE user_id = ? AND doc_type = ?', c.driver_id, docType)?.file_name ?? null;
      run(`INSERT INTO user_documents (user_id, doc_type, file_name, mime_type, uploaded_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, doc_type) DO UPDATE SET file_name = excluded.file_name, mime_type = excluded.mime_type, uploaded_at = excluded.uploaded_at`,
        c.driver_id, docType, c.file_name, c.mime_type, ts());
    }
    run('UPDATE driver_changes SET status = ?, note = ?, decided_at = ?, decided_by = ? WHERE id = ?',
      approve ? 'approved' : 'rejected', note ?? null, ts(), admin.id, c.id);
    notify(c.driver_id, approve ? 'driver_change_approved' : 'driver_change_rejected', { kind: c.kind, note: note ?? '' }, {});
  });
  if (approve && oldFile && oldFile !== c.file_name) removeDocumentFile(oldFile);
  if (!approve) removeDocumentFile(c.file_name);
  return { ok: true };
}

/**
 * Daily-ish reminder (runs with the minute job, sends each message once per licence):
 * a licence expiring within licenseReminderDays, and an expired one.
 */
export function remindExpiringLicenses() {
  const today = cairoDate();
  const soon = addDays(today, config.licenseReminderDays);
  const rows = all(`SELECT p.user_id, p.license_expiry, p.license_reminded FROM driver_profiles p JOIN users u ON u.id = p.user_id
                    WHERE u.is_active = 1 AND u.deleted_at IS NULL AND u.verification_status = 'approved' AND p.license_expiry <= ?`, soon);
  for (const r of rows) {
    const stage = r.license_expiry < today ? 'expired' : 'soon';
    const mark = `${r.license_expiry}:${stage}`;
    if (r.license_reminded === mark) continue;
    run('UPDATE driver_profiles SET license_reminded = ? WHERE user_id = ?', mark, r.user_id);
    notify(r.user_id, stage === 'expired' ? 'license_expired' : 'license_expiring', { date: r.license_expiry }, {});
  }
}
