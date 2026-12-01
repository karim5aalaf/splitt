// Lists every English UI string passed to t() (plus label tables rendered through t())
// and fails if any is missing from src/lib/ar.ts. Run: npm run i18n:check
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'src');
const files = [];
(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.(tsx?|js)$/.test(f) && !p.endsWith(`lib${path.sep}ar.ts`)) files.push(p);
  }
})(root);

const unescape = (s) => s.replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\"/g, '"');
const keys = new Set();
const callRe = /\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g;
// Label tables whose values are rendered with t(label).
const tableRe = /(?:label|title):\s*(['"])((?:\\.|(?!\1).)*)\1/g;
const listRe = /(?:WEEKDAYS|STEPS)\s*=\s*\[([^\]]*)\]/g;
// Only the declarations (`const DOC_LABELS … = { … };`), not later uses of the table.
const mapRe = /\bconst\s+(?:DOC_LABELS|EVENT_LABELS)[^=]*=\s*\{([\s\S]*?)\};/g;

for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  for (const m of src.matchAll(callRe)) keys.add(unescape(m[2]));
  if (/format\.ts$|RoleTabs|_layout\.tsx$|admin[\\/]index\.tsx$/.test(f)) for (const m of src.matchAll(tableRe)) keys.add(unescape(m[2]));
  for (const m of src.matchAll(listRe)) for (const s of m[1].matchAll(/'([^']*)'/g)) keys.add(s[1]);
  for (const m of src.matchAll(mapRe)) for (const s of m[1].matchAll(/:\s*'([^']*)'/g)) keys.add(s[1]);
}
// Strings produced by the server and translated on the client.
for (const k of ['Top-up', 'Ride share reserved', 'Reservation released', 'Ride paid', 'No-show charge', 'Ride earnings',
  'Splitt fee', 'Payout', 'Adjustment', 'Reservation updated', 'Late fee', 'Driver lateness pay', 'Late arrival paid to passenger', 'Strike fine', 'Driver no-show compensation', 'Fine refunded', 'no driver', 'no match', 'partner cancelled', 'cancelled by you',
  'Passenger cancelled', 'Passenger cancelled their booking', 'Base', 'Per km', 'Minimum', 'Round up to',
  'partner no show', 'all no show', 'driver no show', 'Terms of Use', 'Privacy Policy', 'Driver Partner Agreement',
  'Rides are booked 12 hours to 7 days ahead. You meet at a public meeting point, or are picked up at home for a small extra charge.',
  'The shared fare is split 50/50 with no passenger service fee; you only add your own extras (home pickup, a farther drop-off). Drivers pay Splitt a fixed EGP 5 per completed ride.',
  'If your partner does not come, you choose: travel alone and pay the full shared fare, or cancel at no cost.',
  'Be on time: 5 minutes of waiting are free, then EGP 2.50 per minute. A first no-show is a warning; from the second you pay your share, and a third suspends the account.',
  'Your ID is verified, and phone numbers are shared only inside a confirmed ride.']) keys.add(k);

const { AR } = loadAr();
function loadAr() {
  const src = fs.readFileSync(path.join(root, 'lib', 'ar.ts'), 'utf8')
    .replace(/^export const AR: Record<string, string> =/m, 'module.exports.AR =');
  const m = { exports: {} };
  new Function('module', src)(m);
  return m.exports;
}

const missing = [...keys].filter((k) => k && !(k in AR));
if (process.argv.includes('--list')) console.log(JSON.stringify([...keys].sort(), null, 1));
if (missing.length) {
  console.error(`Missing Arabic for ${missing.length} of ${keys.size} strings:`);
  for (const k of missing) console.error(' -', JSON.stringify(k));
  process.exit(1);
}
const errorCodes = Object.keys(AR).filter((k) => k.startsWith('error.')).length;
console.log(`All ${keys.size} UI strings have Arabic translations (+${errorCodes} error messages).`);
