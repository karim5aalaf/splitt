import { all, run } from '../db/index.js';

/**
 * Arabic for place texts (area, meeting point and destination names, landmarks, addresses,
 * governorates). Stored in place_names (English text → Arabic text) so admins can add more;
 * these defaults are inserted when missing. Applied to API answers and notifications for
 * people who use the app in Arabic. Admin screens always see the English originals.
 */
export const DEFAULT_PLACE_NAMES = {
  // Governorates and areas
  Giza: 'الجيزة',
  Cairo: 'القاهرة',
  'Al Hosary': 'الحصري',
  '6th of October – Districts': '٦ أكتوبر – الأحياء',
  'Sheikh Zayed': 'الشيخ زايد',
  'New Cairo': 'القاهرة الجديدة',
  'Fifth Settlement': 'التجمع الخامس',
  'Nasr City': 'مدينة نصر',
  Heliopolis: 'مصر الجديدة',
  Maadi: 'المعادي',
  'Dokki & Mohandessin': 'الدقي والمهندسين',
  // Meeting points and their landmarks
  'Al Hosary Mosque – Main Gate': 'مسجد الحصري – البوابة الرئيسية',
  'In front of the mosque main entrance': 'أمام المدخل الرئيسي للمسجد',
  'Al Hosary Bus Bay': 'موقف ميكروباص الحصري',
  'Microbus bay, north side of the square': 'موقف الميكروباص، الجهة الشمالية من الميدان',
  'Juhayna Square': 'ميدان جهينة',
  'Next to the pharmacy on the square': 'بجوار الصيدلية في الميدان',
  'Dream Park Entrance': 'مدخل دريم بارك',
  'Main parking entrance': 'مدخل الجراج الرئيسي',
  'Arkan Plaza – Gate 2': 'أركان بلازا – بوابة ٢',
  'Gate 2 drop-off lane': 'حارة النزول عند بوابة ٢',
  'Hyper One Sheikh Zayed': 'هايبر وان الشيخ زايد',
  'Main customer parking': 'جراج العملاء الرئيسي',
  'Point 90 Mall': 'بوينت ٩٠ مول',
  'South gate taxi stand': 'موقف التاكسي عند البوابة الجنوبية',
  'Cairo Festival City – Main Gate': 'كايرو فستيفال سيتي – البوابة الرئيسية',
  'Main gate service road': 'الطريق الخدمي عند البوابة الرئيسية',
  'Waterway – North Entrance': 'ووتر واي – المدخل الشمالي',
  'North entrance roundabout': 'دوران المدخل الشمالي',
  'Air Force Hospital Square': 'ميدان مستشفى القوات الجوية',
  'Bus stop facing the hospital': 'محطة الأتوبيس أمام المستشفى',
  'City Stars – Gate 5': 'سيتي ستارز – بوابة ٥',
  'Gate 5 pick-up lane': 'حارة الركوب عند بوابة ٥',
  'Makram Ebeid / Abbas El Akkad': 'مكرم عبيد / عباس العقاد',
  'Corner petrol station': 'محطة البنزين على الناصية',
  'Korba Square': 'ميدان الكوربة',
  'Baron Palace side of the square': 'جهة قصر البارون من الميدان',
  'Maadi Metro Station': 'محطة مترو المعادي',
  'Exit facing Road 9': 'المخرج المواجه لشارع ٩',
  'Dokki Metro Station': 'محطة مترو الدقي',
  'Exit 1, Tahrir Street': 'مخرج ١، شارع التحرير',
  // Destinations and their addresses
  'MSA University': 'جامعة MSA',
  '26th of July Corridor, 6th of October City': 'محور ٢٦ يوليو، مدينة ٦ أكتوبر',
  'Cairo University': 'جامعة القاهرة',
  'American University in Cairo (AUC)': 'الجامعة الأمريكية بالقاهرة (AUC)',
  'German University in Cairo (GUC)': 'الجامعة الألمانية بالقاهرة (GUC)',
  'Smart Village': 'القرية الذكية',
  'Cairo–Alexandria Desert Road': 'طريق القاهرة–الإسكندرية الصحراوي',
  'Ain Shams University': 'جامعة عين شمس',
  Abbassia: 'العباسية',
  'British University in Egypt (BUE)': 'الجامعة البريطانية في مصر (BUE)',
  'El Shorouk City': 'مدينة الشروق',
  'Downtown – Tahrir Square': 'وسط البلد – ميدان التحرير',
  'Downtown Cairo': 'وسط القاهرة',
  'Mall of Arabia': 'مول العرب',
};

/** Adds the default translations that are missing (never overwrites an admin's text). */
export function seedPlaceNames() {
  for (const [en, ar] of Object.entries(DEFAULT_PLACE_NAMES)) run('INSERT OR IGNORE INTO place_names (en, ar) VALUES (?, ?)', en, ar);
}

const arabicMap = () => new Map(all('SELECT en, ar FROM place_names').map((r) => [r.en, r.ar]));

/** Arabic for one place text, or the text itself. */
export function placeText(text, lang, map = null) {
  if (lang !== 'ar' || typeof text !== 'string') return text;
  return (map ?? arabicMap()).get(text) ?? text;
}

const PLACE_KEYS = new Set(['name', 'landmark', 'address', 'governorate', 'title', 'subtitle']);

/** Returns a copy of an API answer with place texts in Arabic (only exact, known place texts change). */
export function localizePlaces(body, lang) {
  if (lang !== 'ar' || body == null || typeof body !== 'object') return body;
  const map = arabicMap();
  if (map.size === 0) return body;
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = typeof x === 'string' && PLACE_KEYS.has(k) ? map.get(x) ?? x : walk(x);
      return out;
    }
    return v;
  };
  return walk(body);
}

/** Notification texts: place names passed as parameters, in Arabic. */
export function localizeParams(params, lang) {
  if (lang !== 'ar' || !params) return params;
  const map = arabicMap();
  return Object.fromEntries(Object.entries(params).map(([k, v]) => [k, typeof v === 'string' ? map.get(v) ?? v : v]));
}

/** Search helper: place names whose Arabic contains the text typed (for Arabic search). */
export function englishNamesMatching(needle) {
  return all('SELECT en FROM place_names WHERE ar LIKE ?', `%${needle}%`).map((r) => r.en);
}

/** Admin: sets (or with an empty text, removes) the Arabic for an English place text. */
export function setArabic(en, ar) {
  if (!en) return;
  const text = (ar ?? '').trim();
  if (!text) run('DELETE FROM place_names WHERE en = ?', en);
  else run('INSERT INTO place_names (en, ar) VALUES (?, ?) ON CONFLICT(en) DO UPDATE SET ar = excluded.ar', en, text);
}

/** Admin lists: the Arabic of each name, if any. */
export function arabicLookup() {
  const map = arabicMap();
  return (en) => (en ? map.get(en) ?? null : null);
}
