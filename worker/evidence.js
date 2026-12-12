/* What the website knows that never became a settled order.
   ---------------------------------------------------------------------------
   `GET /api/reports/evidence?from=YYYY-MM-DD&to=YYYY-MM-DD`, for the restaurant's own
   system (KBOSS loop PRODUCT, round 35, W2). Read only: it changes nothing and no other
   report changes because of it.

   /api/reports/orders says what was ordered. This says what /admin/orders otherwise
   shows alone: payments with no order, payments never captured, handovers that did not
   match their payment, money still held for a cancelled order -- and the checkouts this
   server turned away, which no page shows.

   FACTS, NOT VERDICTS. Each payment is sent once, with its status, its capture, what was
   given back, every order that names it and whether a conflict was recorded. The reader
   classifies. `verified` and `claimed` links are never merged: a claim is only what a
   browser said. A conflict is something that happened, never proof it is still open, and
   `alerted` means an alert was sent, not that anybody dealt with it.

   AGE. Ordinary evidence is bounded by the window. Money that may still be owed to a
   guest is not: it is sent whatever its age, until the ledger itself changes. Both are
   chosen in ONE query and capped after the choice, so nothing is dropped silently;
   a list over the cap says `complete: false`.

   PRIVACY. No name, phone, address, postcode, e-mail, payer id, provider id, provider
   payload, failure message, checkout id, digest or token. Codes outside the known lists
   travel as 'other'. tests/integration/evidence.test.js holds the exact set of keys. */

import { instantOf } from './berlin.js';
import { moneyState, NO_CHARGE_CODES, NO_CHARGE_SQL } from './payments/store.js';
import { LEASE_SECONDS } from './checkout.js';

export const EVIDENCE_VERSION = 1;
export const EVIDENCE_CAP = 500;
/** The longest window one request may name. */
export const EVIDENCE_MAX_DAYS = 120;
/** worker/retention.js deletes refused and unresolved checkouts after this long. Applied
 *  here too, so a late sweep cannot make the report keep them longer. */
export const ATTEMPT_DAYS = 30;
const MOST_LINKS = 5;
const MOST_ITEMS = 60;

/** Both stored timestamp shapes as one: an exact UTC instant with milliseconds. */
const at = (column) => `strftime('%Y-%m-%dT%H:%M:%fZ', ${column})`;
const NOW = at("'now'");

const VERIFIED = 'EXISTS (SELECT 1 FROM orders v WHERE v.payment_id = p.id)';
/* A browser said an order was paid by this payment and the server could not confirm it.
   That may stand BESIDE a verified order (migration 0006), so it is asked on its own. */
const CLAIMED = 'EXISTS (SELECT 1 FROM orders u WHERE u.claimed_payment_id = p.id)';
const CONFLICTED = `EXISTS (SELECT 1 FROM payment_events e
  WHERE e.payment_id = p.id AND e.event_type = 'order_conflict')`;
/* moneyHeld() in worker/admin/orders.js, for an order the payment is verified to be for. */
const HELD_NET = "p.captured_at IS NOT NULL AND p.status <> 'refunded' AND p.refunded_amount < p.amount";
const HELD_AFTER_CANCEL = `(${HELD_NET} AND EXISTS (
  SELECT 1 FROM orders c WHERE c.payment_id = p.id AND c.cancelled_at IS NOT NULL))`;

/* Sent whatever its age: captured money no verified order accounts for, captured money an
   unverified order also names (not money owed twice: a claim nobody has settled), money held
   after a cancellation, money the provider is still reviewing, and an ending that does not
   establish that nothing was taken (moneyState 'manual'). */
const OUTSTANDING = `(
  (${HELD_NET} AND (NOT ${VERIFIED} OR ${CLAIMED}))
  OR ${HELD_AFTER_CANCEL}
  OR p.status = 'pending'
  OR (p.status IN ('failed', 'cancelled') AND NOT ${NO_CHARGE_SQL}))`;

/* Sent when something about it happened inside the window. */
const NOTABLE = `(p.captured_at IS NULL OR NOT ${VERIFIED} OR ${CLAIMED} OR ${CONFLICTED} OR ${HELD_AFTER_CANCEL})`;
const inWindow = (column) => `(${at(column)} >= ?1 AND ${at(column)} < ?2)`;
const RECENT = `(${inWindow('p.created_at')} OR ${inWindow('p.captured_at')} OR ${inWindow('p.updated_at')}
  OR EXISTS (SELECT 1 FROM payment_events r
              WHERE r.payment_id = p.id AND r.event_type = 'order_conflict' AND ${inWindow('r.created_at')})
  OR EXISTS (SELECT 1 FROM orders x
              WHERE (x.payment_id = p.id OR x.claimed_payment_id = p.id) AND ${inWindow('x.cancelled_at')}))`;

const PAYMENTS = `
  SELECT p.id, p.reference, p.status, p.amount, p.refunded_amount, p.order_type, p.failure_code, p.lines,
         ${at('p.created_at')} AS created_at, ${at('p.captured_at')} AS captured_at,
         (SELECT COUNT(*) FROM orders n
           WHERE n.payment_id = p.id OR n.claimed_payment_id = p.id) AS order_count,
         (SELECT json_group_array(json_object('reference', l.reference, 'verified', l.verified, 'cancelled', l.cancelled))
            FROM (SELECT o.reference, COALESCE(o.payment_id = p.id, 0) AS verified,
                         o.cancelled_at IS NOT NULL AS cancelled
                    FROM orders o WHERE o.payment_id = p.id OR o.claimed_payment_id = p.id
                   ORDER BY verified DESC, o.created_at DESC, o.id LIMIT ${MOST_LINKS}) l) AS orders_json,
         (SELECT COUNT(*) FROM payment_events k
           WHERE k.payment_id = p.id AND k.event_type = 'order_conflict') AS conflict_count,
         (SELECT json_object('at', ${at('e.created_at')}, 'alerted', EXISTS (
                   SELECT 1 FROM payment_events a
                    WHERE a.event_key = 'order-conflict-alerted:' || substr(e.event_key, 16)))
            FROM payment_events e
           WHERE e.payment_id = p.id AND e.event_type = 'order_conflict'
           ORDER BY ${at('e.created_at')} DESC, e.id DESC LIMIT 1) AS conflict_json
    FROM payments p
   WHERE ${OUTSTANDING} OR (${NOTABLE} AND ${RECENT})
   ORDER BY ${at('p.created_at')} DESC, p.id
   LIMIT ${EVIDENCE_CAP + 1}`;

/* A conflict whose payment is unknown or gone. The reference is the one THIS server wrote
   beside the event; nothing else of the payload is read. */
const LOOSE_CONFLICTS = `
  SELECT e.id, ${at('e.created_at')} AS at,
         CASE WHEN json_valid(e.payload) THEN json_extract(e.payload, '$.reference') END AS reference,
         EXISTS (SELECT 1 FROM payment_events a
                  WHERE a.event_key = 'order-conflict-alerted:' || substr(e.event_key, 16)) AS alerted
    FROM payment_events e
   WHERE e.event_type = 'order_conflict'
     AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.id = e.payment_id)
     AND ${inWindow('e.created_at')}
   ORDER BY ${at('e.created_at')} DESC, e.id DESC
   LIMIT ${EVIDENCE_CAP + 1}`;

/* A refusal happened when it was decided. A claim still pending past its lease has no
   known outcome: that is not a refusal, and not proof its holder stopped. How long either
   is KEPT runs from the claim, as retention.js deletes it, so a decision made late does not
   outlive its own checkout here: these are the attempts still retained, not every refusal.
   `expires_at` is that end, so a reader who keeps the answer forgets each one when this
   site does; the claim's own time and the checkout's id are not sent. */
const ATTEMPTS = `
  SELECT t.at, t.state, t.code, t.expires_at FROM (
    SELECT CASE state WHEN 'refused' THEN ${at('decided_at')} ELSE ${at('claimed_at')} END AS at,
           state, outcome_code AS code, checkout_id,
           ${at(`claimed_at, '+${ATTEMPT_DAYS} days'`)} AS expires_at
      FROM checkout_attempts
     WHERE ${at('claimed_at')} >= ${at(`'now', '-${ATTEMPT_DAYS} days'`)}
       AND (state = 'refused'
        OR (state = 'pending' AND ${at('claimed_at')} < ${at(`'now', '-${LEASE_SECONDS} seconds'`)}))) t
   WHERE t.at >= ?1 AND t.at < ?2
   ORDER BY t.at DESC, t.checkout_id
   LIMIT ${EVIDENCE_CAP + 1}`;

const FAILURES = new Set([...NO_CHARGE_CODES, 'amount_mismatch', 'PENDING_REVIEW']);
const REFERENCE = /^[0-9A-Z]{4,12}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const realDay = (text) => DATE.test(text) && Number.isFinite(Date.parse(text + 'T00:00:00Z'))
  && new Date(text + 'T00:00:00Z').toISOString().slice(0, 10) === text;
const dayAfter = (day) => new Date(Date.parse(day + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);

/** The asked-for Berlin days as exact instants, or null when they are not a real,
 *  ordered window of at most EVIDENCE_MAX_DAYS. */
export function evidenceWindow(from, to) {
  if (!realDay(from || '') || !realDay(to || '') || from > to) return null;
  if ((Date.parse(to) - Date.parse(from)) / 86400000 + 1 > EVIDENCE_MAX_DAYS) return null;
  return {
    startsAt: new Date(instantOf(from, '00:00')).toISOString(),
    endsAt: new Date(instantOf(dayAfter(to), '00:00')).toISOString()
  };
}

/** What was priced, as dish and quantity only; null when it cannot be read. */
function itemsOf(lines) {
  let parsed;
  try { parsed = JSON.parse(lines); } catch { return null; }
  if (!Array.isArray(parsed) || parsed.length > MOST_ITEMS) return null;
  const items = parsed.map((l) => ({ name: String((l && l.name) || '').slice(0, 120), qty: l && l.qty }));
  return items.every((i) => i.name && Number.isInteger(i.qty) && i.qty > 0) ? items : null;
}

const reference = (value) => (REFERENCE.test(String(value ?? '')) ? String(value) : null);

function paymentOf(row) {
  const conflict = row.conflict_json ? JSON.parse(row.conflict_json) : null;
  return {
    id: row.id,
    reference: reference(row.reference),
    createdAt: row.created_at,
    capturedAt: row.captured_at,
    status: row.status,
    money: moneyState(row),
    amount: row.amount,
    refunded: row.refunded_amount,
    orderType: row.order_type,
    failureCode: row.failure_code == null ? null : (FAILURES.has(row.failure_code) ? row.failure_code : 'other'),
    items: itemsOf(row.lines),
    // Every order that names this payment, verified first. More than one is an
    // ambiguity the reader is told about, never resolved here.
    orderCount: row.order_count,
    orders: JSON.parse(row.orders_json).map((o) => ({
      reference: reference(o.reference),
      link: o.verified ? 'verified' : 'claimed',
      cancelled: !!o.cancelled
    })),
    conflict: conflict
      ? { count: row.conflict_count, detectedAt: conflict.at, alerted: !!conflict.alerted }
      : null
  };
}

/** The report's body, from one transaction. `refusals` are the codes this site uses. */
export async function readEvidence(db, { from, to, startsAt, endsAt }, refusals) {
  const known = new Set(refusals);
  const [clock, payments, loose, attempts] = (await db.batch([
    db.prepare(`SELECT ${NOW} AS t`),
    db.prepare(PAYMENTS).bind(startsAt, endsAt),
    db.prepare(LOOSE_CONFLICTS).bind(startsAt, endsAt),
    db.prepare(ATTEMPTS).bind(startsAt, endsAt)
  ])).map((answer) => answer.results);

  const readAt = clock[0].t;
  const lists = [payments, loose, attempts];
  return {
    version: EVIDENCE_VERSION,
    from,
    to,
    currency: 'EUR',
    timezone: 'Europe/Berlin',
    readAt,
    complete: lists.every((list) => list.length <= EVIDENCE_CAP),
    coverage: {
      outstandingMoney: 'all_ages',
      attemptDays: ATTEMPT_DAYS,
      // Only pay-on-arrival checkouts that named themselves are recorded. An online
      // payment refused before it started is written nowhere.
      attempts: 'recorded_pay_on_arrival_checkouts'
    },
    payments: payments.slice(0, EVIDENCE_CAP).map(paymentOf),
    conflictsWithoutPayment: loose.slice(0, EVIDENCE_CAP).map((c) => ({
      id: c.id, reference: reference(c.reference), detectedAt: c.at, alerted: !!c.alerted
    })),
    attempts: attempts.slice(0, EVIDENCE_CAP).map((a) => ({
      at: a.at,
      outcome: a.state === 'refused' ? 'refused' : 'unresolved',
      code: a.state === 'refused' ? (known.has(a.code) ? a.code : 'other') : null,
      expiresAt: a.expires_at
    }))
  };
}
