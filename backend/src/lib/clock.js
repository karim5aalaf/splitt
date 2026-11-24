import { config } from '../config.js';

/** Injectable clock so tests can simulate "today", "tomorrow" and departure times. */
let override = null;

export function now() {
  return override ? new Date(override.getTime()) : new Date();
}

export function setNow(date) {
  override = date ? new Date(date) : null;
}

const dateFmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: config.timezone,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const partsFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: config.timezone,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Calendar date (YYYY-MM-DD) in Cairo for the given instant. */
export function cairoDate(instant = now()) {
  return dateFmt.format(instant);
}

/** Adds whole days to a YYYY-MM-DD string. */
export function addDays(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

/** Whole calendar days between two YYYY-MM-DD strings (b - a). */
export function daysBetween(a, b) {
  const toUtc = (s) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((toUtc(b) - toUtc(a)) / 86_400_000);
}

function cairoOffsetMs(instant) {
  const p = Object.fromEntries(partsFmt.formatToParts(instant).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Converts a Cairo wall-clock date + HH:MM into a UTC Date (DST-aware). */
export function cairoLocalToUtc(isoDate, hhmm) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  let instant = new Date(guess - cairoOffsetMs(new Date(guess)));
  // Second pass handles the DST transition edge.
  instant = new Date(guess - cairoOffsetMs(instant));
  return instant;
}

export function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * 60_000);
}

export function minutesOfDay(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}
