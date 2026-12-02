import { z } from 'zod';
import { config } from '../config.js';
import { all, one, run, tx } from '../db/index.js';
import { now } from '../lib/clock.js';
import { conflict, forbidden, notFound } from '../lib/errors.js';
import { notify, notifyAdmins } from './notificationService.js';

/**
 * Help & support: a person writes to the Splitt team (optionally about one of their rides, for
 * example a lost item) and the team answers in the app. Phone, WhatsApp and email contacts are
 * shown too when the company sets them (SUPPORT_PHONE, SUPPORT_WHATSAPP, SUPPORT_EMAIL).
 */
export const CATEGORIES = ['ride', 'lost_item', 'payment', 'safety', 'account', 'other'];
const MAX_OPEN = 5;
const ts = () => now().toISOString();
const message = z.string().trim().min(5, 'Please describe the problem in a few words.').max(1500);

/** Contacts the company configured (empty ones are left out). */
export function supportContacts() {
  const { phone, whatsapp, email } = config.support;
  return { phone: phone || null, whatsapp: whatsapp || null, email: email || null };
}

function ticketView(t, { forAdmin = false } = {}) {
  const messages = all('SELECT * FROM support_messages WHERE ticket_id = ? ORDER BY id', t.id)
    .map((m) => ({ id: m.id, fromTeam: !!m.from_team, body: m.body, createdAt: m.created_at }));
  const view = { id: t.id, category: t.category, rideId: t.ride_id, status: t.status, createdAt: t.created_at, updatedAt: t.updated_at, messages };
  if (forAdmin) {
    const u = one('SELECT id, full_name, phone, role FROM users WHERE id = ?', t.user_id);
    view.user = { id: u.id, name: u.full_name, phone: u.phone, role: u.role };
  }
  return view;
}

/** Rides the person can ask about: their own, most recent first. */
function rideBelongsTo(user, rideId) {
  return !!one(
    `SELECT 1 FROM shared_rides WHERE id = ? AND (driver_id = ? OR passenger_a_id = ? OR passenger_b_id = ?)`,
    rideId, user.id, user.id, user.id,
  );
}

export function myTickets(user) {
  return {
    contacts: supportContacts(),
    tickets: all('SELECT * FROM support_tickets WHERE user_id = ? ORDER BY updated_at DESC LIMIT 50', user.id).map((t) => ticketView(t)),
  };
}

export function openTicket(user, raw) {
  const input = z.object({
    category: z.enum(CATEGORIES),
    rideId: z.coerce.number().int().positive().optional().nullable(),
    message,
  }).parse(raw);
  if (input.rideId && !rideBelongsTo(user, input.rideId)) throw forbidden('NOT_YOUR_RIDE', 'You can only ask about your own rides.');
  const open = one("SELECT COUNT(*) AS n FROM support_tickets WHERE user_id = ? AND status <> 'closed'", user.id).n;
  if (open >= MAX_OPEN) throw conflict('TOO_MANY_OPEN', 'You already have 5 open messages. Please wait for an answer, or add to one of them.');
  const id = tx(() => {
    const at = ts();
    const info = run('INSERT INTO support_tickets (user_id, ride_id, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      user.id, input.rideId ?? null, input.category, at, at);
    const ticketId = Number(info.lastInsertRowid);
    run('INSERT INTO support_messages (ticket_id, author_id, from_team, body, created_at) VALUES (?, ?, 0, ?, ?)', ticketId, user.id, input.message, at);
    notifyAdmins('support_new', { name: user.full_name, category: input.category, ticketId }, { ticketId });
    return ticketId;
  });
  return ticketView(one('SELECT * FROM support_tickets WHERE id = ?', id));
}

function ownTicket(user, id) {
  const t = one('SELECT * FROM support_tickets WHERE id = ?', id);
  if (!t || t.user_id !== user.id) throw notFound('Message');
  return t;
}

export function addMessage(user, id, raw) {
  const { message: body } = z.object({ message }).parse(raw);
  const t = ownTicket(user, id);
  tx(() => {
    const at = ts();
    run('INSERT INTO support_messages (ticket_id, author_id, from_team, body, created_at) VALUES (?, ?, 0, ?, ?)', t.id, user.id, body, at);
    run("UPDATE support_tickets SET status = 'open', updated_at = ? WHERE id = ?", at, t.id);
    if (t.status !== 'open') notifyAdmins('support_new', { name: user.full_name, category: t.category, ticketId: t.id }, { ticketId: t.id });
  });
  return ticketView(one('SELECT * FROM support_tickets WHERE id = ?', t.id));
}

export function closeMyTicket(user, id) {
  const t = ownTicket(user, id);
  run("UPDATE support_tickets SET status = 'closed', updated_at = ? WHERE id = ?", ts(), t.id);
  return ticketView(one('SELECT * FROM support_tickets WHERE id = ?', t.id));
}

// ---------- admin ----------
export function listTickets({ status } = {}) {
  const where = status === 'all' ? '' : status === 'closed' ? "WHERE status = 'closed'" : "WHERE status <> 'closed'";
  return all(`SELECT * FROM support_tickets ${where}
              ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, updated_at DESC LIMIT 100`)
    .map((t) => ticketView(t, { forAdmin: true }));
}

export function answerTicket(admin, id, raw) {
  const input = z.object({ message: message.optional(), close: z.boolean().optional() }).parse(raw);
  const t = one('SELECT * FROM support_tickets WHERE id = ?', id);
  if (!t) throw notFound('Message');
  tx(() => {
    const at = ts();
    if (input.message) {
      run('INSERT INTO support_messages (ticket_id, author_id, from_team, body, created_at) VALUES (?, ?, 1, ?, ?)', t.id, admin.id, input.message, at);
      notify(t.user_id, 'support_reply', { ticketId: t.id }, { ticketId: t.id });
    }
    const status = input.close ? 'closed' : input.message ? 'answered' : t.status;
    run('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?', status, at, t.id);
  });
  return ticketView(one('SELECT * FROM support_tickets WHERE id = ?', t.id), { forAdmin: true });
}
