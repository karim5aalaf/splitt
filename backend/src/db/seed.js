import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';
import { bookableDates } from '../domain/bookingRules.js';
import { now } from '../lib/clock.js';
import { encrypt } from '../lib/fileCrypto.js';
import { REQUIRED_DOCS } from '../services/authService.js';
import { postRequest } from '../services/passengerService.js';
import { recordAcceptance, requiredDocs } from '../services/legalService.js';
import { all, one, openDb, run, tx } from './index.js';

export const SEED_PASSWORD = 'Passw0rd!';

// Approximate coordinates — operations should verify every checkpoint on the ground.
const AREAS = [
  { key: 'hosary', name: 'Al Hosary', gov: 'Giza', lat: 29.9758, lng: 30.944 },
  { key: 'october', name: '6th of October – Districts', gov: 'Giza', lat: 29.945, lng: 30.912 },
  { key: 'zayed', name: 'Sheikh Zayed', gov: 'Giza', lat: 30.044, lng: 30.979 },
  { key: 'newcairo', name: 'New Cairo', gov: 'Cairo', lat: 30.028, lng: 31.47 },
  { key: 'fifth', name: 'Fifth Settlement', gov: 'Cairo', lat: 30.008, lng: 31.428 },
  { key: 'nasr', name: 'Nasr City', gov: 'Cairo', lat: 30.056, lng: 31.33 },
  { key: 'helio', name: 'Heliopolis', gov: 'Cairo', lat: 30.091, lng: 31.322 },
  { key: 'maadi', name: 'Maadi', gov: 'Cairo', lat: 29.96, lng: 31.257 },
  { key: 'dokki', name: 'Dokki & Mohandessin', gov: 'Giza', lat: 30.045, lng: 31.205 },
];

// Compatible neighbouring areas. 6th of October and New Cairo are deliberately NOT linked.
const LINKS = [['hosary', 'october'], ['hosary', 'zayed'], ['newcairo', 'fifth'], ['nasr', 'helio'], ['dokki', 'maadi']];

const CHECKPOINTS = [
  ['hosary', 'Al Hosary Mosque – Main Gate', 'In front of the mosque main entrance', 29.9763, 30.9447],
  ['hosary', 'Al Hosary Bus Bay', 'Microbus bay, north side of the square', 29.9781, 30.9419],
  ['october', 'Juhayna Square', 'Next to the pharmacy on the square', 29.954, 30.923],
  ['october', 'Dream Park Entrance', 'Main parking entrance', 29.9372, 30.9035],
  ['zayed', 'Arkan Plaza – Gate 2', 'Gate 2 drop-off lane', 30.0216, 30.9846],
  ['zayed', 'Hyper One Sheikh Zayed', 'Main customer parking', 30.059, 30.962],
  ['newcairo', 'Point 90 Mall', 'South gate taxi stand', 30.019, 31.493],
  ['newcairo', 'Cairo Festival City – Main Gate', 'Main gate service road', 30.029, 31.408],
  ['fifth', 'Waterway – North Entrance', 'North entrance roundabout', 30.036, 31.444],
  ['fifth', 'Air Force Hospital Square', 'Bus stop facing the hospital', 30.028, 31.457],
  ['nasr', 'City Stars – Gate 5', 'Gate 5 pick-up lane', 30.073, 31.346],
  ['nasr', 'Makram Ebeid / Abbas El Akkad', 'Corner petrol station', 30.06, 31.339],
  ['helio', 'Korba Square', 'Baron Palace side of the square', 30.089, 31.322],
  ['maadi', 'Maadi Metro Station', 'Exit facing Road 9', 29.96, 31.258],
  ['dokki', 'Dokki Metro Station', 'Exit 1, Tahrir Street', 30.038, 31.212],
];

const DESTINATIONS = [
  ['MSA University', '26th of July Corridor, 6th of October City', 29.997, 30.96],
  ['Cairo University', 'Giza', 30.026, 31.21],
  ['American University in Cairo (AUC)', 'New Cairo', 30.019, 31.499],
  ['German University in Cairo (GUC)', 'New Cairo', 29.987, 31.441],
  ['Smart Village', 'Cairo–Alexandria Desert Road', 30.071, 31.017],
  ['Ain Shams University', 'Abbassia', 30.077, 31.285],
  ['British University in Egypt (BUE)', 'El Shorouk City', 30.119, 31.605],
  ['Downtown – Tahrir Square', 'Downtown Cairo', 30.0444, 31.2357],
];

// National IDs encode the DOB and gender (13th digit odd = male).
const PASSENGERS = [
  { name: 'Ahmed Hassan', phone: '01011111111', gender: 'male', dob: '2003-05-14', nid: '30305140123456', area: 'hosary', status: 'approved' },
  { name: 'Mariam Adel', phone: '01022222222', gender: 'female', dob: '2004-02-20', nid: '30402202134521', area: 'hosary', status: 'approved' },
  { name: 'Omar Khaled', phone: '01033333333', gender: 'male', dob: '2002-11-03', nid: '30211032187639', area: 'october', status: 'approved' },
  { name: 'Nour Samir', phone: '01044444444', gender: 'female', dob: '2001-07-09', nid: '30107090111247', area: 'newcairo', status: 'approved' },
  { name: 'Youssef Ali', phone: '01055555555', gender: 'male', dob: '1999-12-25', nid: '29912250155673', area: 'fifth', status: 'approved' },
  { name: 'Salma Fathy', phone: '01066666666', gender: 'female', dob: '2003-09-01', nid: '30309012177882', area: 'hosary', status: 'pending' },
];

const DRIVERS = [
  { name: 'Mahmoud Ibrahim', phone: '01111111111', gender: 'male', dob: '1985-04-10', nid: '28504100133415', status: 'approved',
    license: 'DL-4471902', car: ['Toyota', 'Corolla', 2020, 'Silver', 'س م ر 4821'], areas: ['hosary', 'october', 'zayed'] },
  { name: 'Hany Mostafa', phone: '01122222222', gender: 'male', dob: '1990-08-22', nid: '29008220122138', status: 'approved',
    license: 'DL-5520317', car: ['Hyundai', 'Elantra', 2019, 'White', 'ن ب ع 7392'], areas: ['newcairo', 'fifth', 'nasr'] },
  { name: 'Tarek Nabil', phone: '01133333333', gender: 'male', dob: '1988-01-15', nid: '28801150144750', status: 'pending',
    license: 'DL-6618254', car: ['Kia', 'Cerato', 2021, 'Black', 'ط ل ج 5106'], areas: ['maadi', 'dokki'] },
];

/** A one-page PDF clearly marked as a sample, so the admin can practise reviewing documents. */
function samplePdf(label) {
  const text = `BT /F1 20 Tf 24 160 Td (SPLITT DEMO) Tj /F1 13 Tf 0 -34 Td (Sample: ${label}) Tj 0 -22 Td (Not a real document) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 340 215] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objs.map((o, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const DOC_NAMES = { national_id_front: 'National ID - front', national_id_back: 'National ID - back', driver_license: 'Driving license', vehicle_license: 'Vehicle license' };

/** Gives the accounts waiting for approval sample documents (encrypted like real uploads). */
function seedSampleDocuments(stamp) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
  for (const u of all("SELECT id, role FROM users WHERE verification_status = 'pending'")) {
    for (const type of REQUIRED_DOCS[u.role]) {
      const fileName = `demo-${u.id}-${type}.pdf.enc`;
      fs.writeFileSync(path.join(config.uploadDir, fileName), encrypt(samplePdf(DOC_NAMES[type])), { mode: 0o600 });
      run('INSERT INTO user_documents (user_id, doc_type, file_name, mime_type, uploaded_at) VALUES (?, ?, ?, ?, ?)', u.id, type, fileName, 'application/pdf', stamp);
    }
  }
}

export function seed({ demoRequests = true, demoDocuments = demoRequests } = {}) {
  const hash = bcrypt.hashSync(SEED_PASSWORD, 10);
  const stamp = now().toISOString();
  const areaId = {};
  const userIds = {};

  tx(() => {
    for (const a of AREAS) {
      areaId[a.key] = Number(run('INSERT INTO areas (name, governorate, center_lat, center_lng) VALUES (?, ?, ?, ?)', a.name, a.gov, a.lat, a.lng).lastInsertRowid);
    }
    for (const [x, y] of LINKS) {
      run('INSERT INTO area_links (area_id, linked_area_id) VALUES (?, ?)', Math.min(areaId[x], areaId[y]), Math.max(areaId[x], areaId[y]));
    }
    for (const [area, name, landmark, lat, lng] of CHECKPOINTS) {
      run('INSERT INTO checkpoints (area_id, name, landmark, lat, lng) VALUES (?, ?, ?, ?, ?)', areaId[area], name, landmark, lat, lng);
    }
    for (const [name, address, lat, lng] of DESTINATIONS) {
      run('INSERT INTO destinations (name, address, lat, lng) VALUES (?, ?, ?, ?)', name, address, lat, lng);
    }
    const insertUser = (role, u) =>
      Number(run(
        `INSERT INTO users (role, full_name, phone, password_hash, gender, date_of_birth, national_id, verification_status,
                            terms_version, terms_accepted_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        role, u.name, u.phone, hash, u.gender, u.dob, u.nid, u.status, config.termsVersion, stamp, stamp).lastInsertRowid);

    insertUser('admin', { name: 'Splitt Admin', phone: '01000000000', gender: 'male', dob: '1990-01-01', nid: '29001010100015', status: 'approved' });
    for (const p of PASSENGERS) {
      userIds[p.phone] = insertUser('passenger', p);
      run('INSERT INTO passenger_profiles (user_id, home_area_id) VALUES (?, ?)', userIds[p.phone], areaId[p.area]);
    }
    for (const d of DRIVERS) {
      const id = insertUser('driver', d);
      const [make, model, year, color, plate] = d.car;
      run(`INSERT INTO driver_profiles (user_id, license_number, license_expiry, vehicle_make, vehicle_model, vehicle_year, vehicle_color, plate_number)
           VALUES (?, ?, '2029-12-31', ?, ?, ?, ?, ?)`, id, d.license, make, model, year, color, plate);
      for (const a of d.areas) run('INSERT INTO driver_service_areas (driver_id, area_id) VALUES (?, ?)', id, areaId[a]);
    }
    // Demo users have accepted the current legal documents.
    for (const u of all("SELECT id, role FROM users WHERE role <> 'admin'")) recordAcceptance(u.id, requiredDocs(u.role), { userAgent: 'seed' });
  });

  if (demoDocuments) seedSampleDocuments(stamp);

  if (demoRequests) {
    // Mariam pays from her wallet (EGP 300 sandbox top-up) to demo in-app payments.
    const mariam = one('SELECT id FROM users WHERE phone = ?', '01022222222').id;
    run("UPDATE users SET payment_method = 'wallet' WHERE id = ?", mariam);
    run("INSERT INTO wallet_transactions (user_id, kind, amount, reference, created_at) VALUES (?, 'topup', 30000, 'seed', ?)", mariam, stamp);

    const tomorrow = bookableDates()[0];
    const dest = (name) => one('SELECT id FROM destinations WHERE name = ?', name).id;
    const user = (phone) => one('SELECT * FROM users WHERE phone = ?', phone);
    postRequest(user('01011111111'), { travelDate: tomorrow, departureTime: '09:00', destinationId: dest('MSA University') });
    postRequest(user('01044444444'), { travelDate: tomorrow, departureTime: '08:30', destinationId: dest('American University in Cairo (AUC)') });
  }
}

// CLI: `npm run seed` wipes the database and loads demo data.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--reset')) {
    for (const f of [config.dbFile, `${config.dbFile}-wal`, `${config.dbFile}-shm`]) fs.rmSync(f, { force: true });
  }
  openDb();
  seed();
  console.log(`Seeded ${config.dbFile}. All demo accounts use the password "${SEED_PASSWORD}".`);
}
