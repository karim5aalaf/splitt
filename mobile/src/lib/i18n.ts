import { I18nManager, Platform } from 'react-native';
import { AR } from './ar';

/**
 * Lightweight i18n. English text is the key; Arabic lives in ./ar.ts. When the language changes,
 * the root layout remounts (key={lang}), so plain t() calls everywhere pick up the new language.
 */
export type Lang = 'en' | 'ar';

let current: Lang = 'en';

export const getLang = () => current;
export const isRTL = () => current === 'ar';
export const locale = () => (current === 'ar' ? 'ar-EG' : 'en-GB');

export function t(text: string, params?: Record<string, string | number>): string {
  let out = current === 'ar' ? AR[text] ?? text : text;
  // Numbers (ride numbers, counts) are written with Arabic digits in Arabic.
  const show = (v: string | number) => (typeof v === 'number' && current === 'ar'
    ? v.toLocaleString('ar-EG', { useGrouping: false, maximumFractionDigits: 2 }) : String(v));
  if (params) for (const [k, v] of Object.entries(params)) out = out.split(`{${k}}`).join(show(v));
  return params && current === 'ar' ? arabicCounts(out) : out;
}

/** Arabic counted words: 1 → "دقيقة واحدة", 2 → "دقيقتان", 3–10 → "دقائق" (11 and up keep the singular). */
const AR_COUNTED: Record<string, [string, string, string]> = {
  'دقيقة': ['دقيقة واحدة', 'دقيقتان', 'دقائق'],
  'ساعة': ['ساعة واحدة', 'ساعتان', 'ساعات'],
  'رحلة': ['رحلة واحدة', 'رحلتان', 'رحلات'],
  'يوم': ['يوم واحد', 'يومان', 'أيام'],
};
export function arabicCounts(s: string): string {
  return s.replace(/(^|[^٠-٩٫])([٠-٩]+) (دقيقة|ساعة|رحلة|يوم)(?![ء-ي])/g, (all, pre: string, digits: string, word: string) => {
    const n = Number(digits.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660)));
    const [one, two, few] = AR_COUNTED[word];
    if (n === 1) return pre + one;
    if (n === 2) return pre + two;
    if (n >= 3 && n <= 10) return `${pre}${digits} ${few}`;
    return all;
  });
}

/** Translation for an API error code, if we have one. */
export const errorText = (code: string): string | null => (current === 'ar' ? AR[`error.${code}`] ?? null : null);

/** List separator: ", " in English, "، " in Arabic. */
export const listSep = () => (current === 'ar' ? '، ' : ', ');

/** Keeps codes like "2026-11-v2" or plate numbers in left-to-right order inside Arabic text. */
export const ltr = (s: string) => `⁦${s}⁩`;

/** "A → B" reads right-to-left in Arabic. */
export const arrow = () => (current === 'ar' ? '←' : '→');

/**
 * The root layout registers a transition here: it fades the app out, calls `apply` (language and
 * direction change while nothing is visible), then fades back in, so switching never "jumps".
 */
type Animator = (apply: () => void) => void;
let animator: Animator | null = null;
export const setLanguageAnimator = (fn: Animator | null) => { animator = fn; };
export const withLanguageTransition = (apply: () => void) => (animator ? animator(apply) : apply());

/**
 * Applies a language. Returns true when a native app must restart to flip the layout direction
 * (React Native only applies I18nManager.forceRTL after a reload; the web flips immediately).
 */
export function applyLanguage(lang: Lang): boolean {
  current = lang;
  const rtl = lang === 'ar';
  if (Platform.OS === 'web') {
    if (typeof document !== 'undefined') {
      document.documentElement.dir = rtl ? 'rtl' : 'ltr';
      document.documentElement.lang = lang;
      // The header's back arrow is an image; point it the other way in right-to-left pages
      // (phones flip it themselves).
      if (!document.getElementById('splitt-rtl')) {
        const style = document.createElement('style');
        style.id = 'splitt-rtl';
        style.textContent = 'html[dir="rtl"] div:has(> img[src*="back-icon"]) { transform: scaleX(-1); }';
        document.head.appendChild(style);
      }
    }
    return false;
  }
  if (I18nManager.isRTL !== rtl) {
    I18nManager.allowRTL(rtl);
    I18nManager.forceRTL(rtl);
    return true;
  }
  return false;
}
