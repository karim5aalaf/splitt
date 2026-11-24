/**
 * Egyptian national ID (14 digits):
 *   [0]     century: 2 = 1900s, 3 = 2000s
 *   [1-6]   birth date YYMMDD
 *   [7-8]   governorate code
 *   [9-12]  sequence; digit [12] is odd for male, even for female
 *   [13]    check digit
 */
const GOVERNORATES = new Set([
  '01', '02', '03', '04', '11', '12', '13', '14', '15', '16', '17', '18', '19', '21', '22', '23',
  '24', '25', '26', '27', '28', '29', '31', '32', '33', '34', '35', '88',
]);

export function parseNationalId(id) {
  if (typeof id !== 'string' || !/^\d{14}$/.test(id)) {
    return { valid: false, reason: 'National ID must be exactly 14 digits.' };
  }
  const century = id[0] === '2' ? 1900 : id[0] === '3' ? 2000 : null;
  if (!century) return { valid: false, reason: 'National ID has an invalid century digit.' };
  const year = century + Number(id.slice(1, 3));
  const month = Number(id.slice(3, 5));
  const day = Number(id.slice(5, 7));
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return { valid: false, reason: 'National ID contains an invalid birth date.' };
  }
  if (!GOVERNORATES.has(id.slice(7, 9))) {
    return { valid: false, reason: 'National ID contains an unknown governorate code.' };
  }
  const gender = Number(id[12]) % 2 === 1 ? 'male' : 'female';
  return { valid: true, dateOfBirth: dt.toISOString().slice(0, 10), gender, governorate: id.slice(7, 9) };
}

/** Age in whole years on a given YYYY-MM-DD date. */
export function ageOn(dateOfBirth, onDate) {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number);
  const [y, m, d] = onDate.split('-').map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}
