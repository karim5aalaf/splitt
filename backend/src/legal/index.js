import * as driver from './driverAgreement.js';
import * as privacy from './privacy.js';
import * as terms from './terms.js';
import { notFound } from '../lib/errors.js';

/**
 * Legal documents. Bump a document's `version` when its text changes materially;
 * users must then accept it again (acceptance gate: not yet wired — see docs).
 */
export const LEGAL_DOCS = {
  terms: { version: '2026-12-v3', roles: ['passenger', 'driver'], title: { en: 'Terms of Use', ar: 'شروط الاستخدام' }, text: terms },
  privacy: { version: '2026-12-v2', roles: ['passenger', 'driver'], title: { en: 'Privacy Policy', ar: 'سياسة الخصوصية' }, text: privacy },
  driver: { version: '2026-12-v2', roles: ['driver'], title: { en: 'Driver Partner Agreement', ar: 'اتفاقية الشريك السائق' }, text: driver },
};

export function legalDoc(doc, lang) {
  const d = LEGAL_DOCS[doc];
  if (!d) throw notFound('Document');
  const l = lang === 'ar' ? 'ar' : 'en';
  return { doc, version: d.version, language: l, title: d.title[l], roles: d.roles, sections: d.text[l] };
}

export const listLegalDocs = (lang) => Object.keys(LEGAL_DOCS).map((k) => {
  const { sections, ...rest } = legalDoc(k, lang);
  return { ...rest, sectionCount: sections.length };
});
