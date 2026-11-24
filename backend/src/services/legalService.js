import { z } from 'zod';
import { all, one, run, tx } from '../db/index.js';
import { LEGAL_DOCS } from '../legal/index.js';
import { now } from '../lib/clock.js';
import { badRequest, forbidden } from '../lib/errors.js';

/**
 * Legal acceptance: every user must accept the current version of each document that applies
 * to their role (Terms + Privacy for everyone, Driver Agreement for drivers). Each acceptance is
 * stored with version, time, IP and device as evidence. When a document's version changes, users
 * are blocked from booking/driving until they accept the new version.
 */

export const requiredDocs = (role) => Object.entries(LEGAL_DOCS).filter(([, d]) => d.roles.includes(role)).map(([k]) => k);

export function recordAcceptance(userId, docs, meta = {}) {
  for (const doc of docs) {
    run(`INSERT OR IGNORE INTO legal_acceptances (user_id, document, version, accepted_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?)`,
      userId, doc, LEGAL_DOCS[doc].version, now().toISOString(), meta.ip ?? null, meta.userAgent?.slice(0, 300) ?? null);
  }
  if (docs.includes('terms')) run('UPDATE users SET terms_version = ?, terms_accepted_at = ? WHERE id = ?', LEGAL_DOCS.terms.version, now().toISOString(), userId);
}

/** Documents the user still has to accept (current versions only). */
export function pendingFor(user) {
  if (user.role === 'admin') return [];
  return requiredDocs(user.role)
    .filter((doc) => !one('SELECT 1 FROM legal_acceptances WHERE user_id = ? AND document = ? AND version = ?', user.id, doc, LEGAL_DOCS[doc].version))
    .map((doc) => ({ doc, version: LEGAL_DOCS[doc].version, title: LEGAL_DOCS[doc].title }));
}

export const acceptedBy = (userId) =>
  all('SELECT document, version, accepted_at FROM legal_acceptances WHERE user_id = ? ORDER BY id', userId)
    .map((a) => ({ doc: a.document, version: a.version, acceptedAt: a.accepted_at }));

const acceptSchema = z.object({ documents: z.array(z.string()).min(1) });

/** The user accepts the current versions of the listed documents (all pending ones must be listed). */
export function acceptDocuments(user, raw, meta) {
  const { documents } = acceptSchema.parse(raw);
  const allowed = requiredDocs(user.role);
  for (const d of documents) if (!allowed.includes(d)) throw badRequest('UNKNOWN_DOCUMENT', `Unknown document: ${d}.`);
  const missing = pendingFor(user).filter((p) => !documents.includes(p.doc));
  if (missing.length) throw badRequest('ACCEPT_ALL_REQUIRED', 'Please accept all updated documents to continue.');
  tx(() => recordAcceptance(user.id, documents, meta));
  return { pending: pendingFor(user) };
}

/** Express middleware: blocks passenger/driver features until current documents are accepted. */
export function requireCurrentLegal(req, _res, next) {
  if (pendingFor(req.user).length) {
    return next(forbidden('LEGAL_ACCEPTANCE_REQUIRED', 'Our Terms have been updated. Please review and accept them to continue.'));
  }
  next();
}

export const requestMeta = (req) => ({ ip: req.ip, userAgent: req.headers['user-agent'] });
