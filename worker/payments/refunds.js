/* Money that went back to a guest, as the provider says it did (KBOSS loop PRODUCT round 48).
   ---------------------------------------------------------------------------
   Until now a refund only raised a total: from a figure read before, with "all of it" put in
   where the provider named no amount, and after the event had already been acknowledged. So a
   crash could lose one, two at once could lose one, and the same refund told twice under two
   event ids counted twice. The books need each refund by itself, on its own day.

   So: one row per refund of the PROVIDER (its own id, not the message's), an amount and a time
   that are really there, and the payment follows from the row (migration 0013). Anything that
   is not plainly a completed refund of a known payment is written down as a problem instead.
   Nothing here asks the provider to do anything. */

import { DB_NOW } from '../admin/fulfilment.js';
import { get, getByCapture, getByProviderOrder } from './store.js';
import { CAPTURED_FOR_REFUNDS, keepStatement, candidateWorthy, resolveStatement } from './late-refunds.js';

/* When the payment was captured, as far as a refund is concerned: the provider's proof where
   there is one, else when this site wrote it down (round 62 B.3; trigger of migration 0015). */
const CAPTURED = CAPTURED_FOR_REFUNDS;
const DB_DAYS_AGO = (days) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${days} days')`;

/** The payment a message is about: every name it gives must mean the same one. One name alone
 *  is not enough to take money off a payment another name of the same message contradicts.
 *  Every payment that was named comes back, so that each of them says it is unexplained. */
async function paymentNamed(db, provider, ids, captureId) {
  const named = [
    [ids.paymentId, 'id', () => get(db, ids.paymentId)],
    [captureId, 'capture_id', () => getByCapture(db, provider.name, captureId)],
    [ids.providerOrderId, 'provider_order_id', () => getByProviderOrder(db, provider.name, ids.providerOrderId)]
  ].filter(([said]) => said);
  const found = new Map();
  for (const [, , find] of named) {
    const p = await find();
    if (p) found.set(p.id, p);
  }
  const all = [...found.values()];
  if (!all.length) return { found: all, code: 'unknown_payment' };
  // Two payments cannot both be what every name says, so comparing with the first is enough.
  const [p] = all;
  if (p.provider !== provider.name
    || named.some(([said, column]) => p[column] !== null && p[column] !== said)) {
    return { found: all, code: 'conflict' };
  }
  return { found: all, code: p.capture_id === null ? 'not_captured' : null };
}

/** The answer the provider should get: `false` asks it to send the message again later. */
export async function recordRefund(env, provider, event, again = false) {
  const told = provider.refundIn(event);
  const key = `${provider.name}:${event.id}`;
  const ids = provider.identifyEvent(event);
  const { found, code: unsure } = await paymentNamed(env.DB, provider, ids, told.captureId);
  const payment = found[0];
  const worthy = candidateWorthy(told) && unsure !== 'conflict';
  const said = { key, provider: provider.name, refundId: told.refundId };
  const note = async (code) => {
    console.error('refund not taken', code, key);
    await env.DB.batch((found.length ? found : [null]).map((p) => problem(env.DB, { ...said, code, paymentId: p?.id ?? null })));
  };

  // Kept, and asked for again: the payment, or its capture, may still be on its way here. The
  // candidate and its problem are written together, so a capture never sees one without the other.
  if (unsure === 'unknown_payment') return unknownPayment(env, provider, event, { told, ids, key, said, worthy, again });
  if (unsure === 'conflict') { await note(unsure); return true; }
  if (told.reversal) { await note('reversed'); return true; }
  if (!told.completed) { await note('not_completed'); return true; }
  if (!told.refundId || !told.captureId || !told.amount || told.currency !== 'EUR' || !told.at) {
    await note('bad_refund');
    return true;
  }

  /* One batch, one transaction (round 63, P4-63-01): the attempt to take the refund, and, only
     where it was not taken, the candidate and the one problem that says why, each decided from
     the payment as it stands inside this batch. A capture or proof committed before it is seen
     by the attempt; one committed after it finds the candidate and resolves its problem. */
  const id = { paymentId: payment.id, providerOrderId: payment.provider_order_id ?? ids.providerOrderId };
  const refundKey = crypto.randomUUID();
  const at = told.at;
  const TAKEN = `EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = ?3 AND r.provider_refund_id = ?8)`;
  const CAPTURED_HERE = `p.captured_at IS NOT NULL AND p.capture_id IS NOT NULL`;
  const why = [
    ['not_captured', `NOT ${TAKEN} AND NOT (${CAPTURED_HERE})`],
    ['bad_refund', `NOT ${TAKEN} AND ${CAPTURED_HERE} AND ?7 < ${CAPTURED}`],
    ['not_yet', `NOT ${TAKEN} AND ${CAPTURED_HERE} AND ?7 >= ${CAPTURED} AND ?7 > ${DB_NOW}`],
    ['too_much', `NOT ${TAKEN} AND ${CAPTURED_HERE} AND ?7 >= ${CAPTURED} AND ?7 <= ${DB_NOW}`],
    // Written down already, but not as this message says it: another payment, amount or time.
    ['conflict', `EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = ?3 AND r.provider_refund_id = ?8
                    AND (r.payment_id <> p.id OR r.amount <> ?6 OR r.at <> ?7))`]
  ];
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
       SELECT ?1, p.id, p.provider, ?3, ?4, 'EUR', ?5, ${DB_NOW}
         FROM payments p
        WHERE p.id = ?2 AND p.provider = ?6 AND p.currency = 'EUR' AND p.capture_id = ?7
          AND p.status IN ('captured', 'partially_refunded') AND p.refunded_amount + ?4 <= p.amount
          AND ?5 >= ${CAPTURED} AND ?5 <= ${DB_NOW}
          AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = ?6 AND r.provider_refund_id = ?3)`
    ).bind(refundKey, payment.id, told.refundId, told.amount, at, provider.name, told.captureId),
    // The ledger's own log line for the change of status, once per refund.
    env.DB.prepare(
      `INSERT INTO payment_events (payment_id, provider, event_key, event_type, source, status_to, amount, payload, created_at)
       SELECT p.id, p.provider, ?1, 'payment.' || p.status, 'webhook', p.status, r.amount, ?2, r.recorded_at
         FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.provider = ?3 AND r.provider_refund_id = ?4
          AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.event_key = ?1)`
    ).bind(`${provider.name}:refund:${told.refundId}`, JSON.stringify({ event: event.id }), provider.name, told.refundId),
    // Taken now: the problems an earlier telling of this same refund left, where its candidate
    // agrees in every figure and identity (a message asked for again after a 503).
    resolveStatement(env.DB, refundKey),
    ...(worthy ? [keepStatement(env.DB, { key, provider: provider.name, told, ids: id }, payment.id)] : []),
    ...why.map(([code, when]) => env.DB.prepare(
      `INSERT INTO payment_refund_problems (event_key, payment_id, provider, provider_refund_id, code, recorded_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ${DB_NOW} FROM payments p
        WHERE p.id = ?2 AND (${when})
          AND NOT EXISTS (SELECT 1 FROM payment_refund_problems WHERE event_key = ?1 AND code = ?5 AND payment_id IS ?2)`
    ).bind(key, payment.id, provider.name, String(told.refundId).slice(0, 64), code, told.amount, at, told.refundId)),
    env.DB.prepare(
      `SELECT r.payment_id, r.amount, r.at, p.status, p.captured_at, p.capture_id, p.provider_captured_at,
              ?4 < ${CAPTURED} AS before_capture, ?4 > ${DB_NOW} AS ahead
         FROM payments p LEFT JOIN payment_refunds r ON r.provider = ?2 AND r.provider_refund_id = ?3
        WHERE p.id = ?1`
    ).bind(payment.id, provider.name, told.refundId, at)
  ]);
  const row = results[results.length - 1].results[0];

  if (row.payment_id !== null) {
    const same = row.payment_id === payment.id && row.amount === told.amount && row.at === told.at;
    if (!same) console.error('refund not taken', 'conflict', key);
    return true;
  }
  console.error('refund not taken', key);
  // The capture's own message may still be on its way: then this one is wanted again.
  if (!row.captured_at || row.capture_id === null) {
    return !['created', 'approved', 'pending', 'captured'].includes(row.status);
  }
  // Before the capture: kept if no proof yet, so a later proof of that capture can take it.
  if (row.before_capture) return true;
  // Ahead of our clock: a moment from now it is not, and a year from now it never was.
  if (row.ahead) return false;
  return true;
}

/* No payment was found by its names when the message was read. Inside one batch, by the same
   names (and the capture alone, if that is all PayPal gave): a payment that has the capture by
   now takes the refund; one that exists but cannot take it yet is decided on the ordinary path;
   only if none exists are the candidate and its problem kept, together, for its capture to take
   (round 64, P4-64-01). */
async function unknownPayment(env, provider, event, { told, ids, key, said, worthy, again }) {
  const db = env.DB;
  const refundKey = crypto.randomUUID();
  const NAMED = `p.provider = ?2 AND p.capture_id = ?3
    AND (?4 IS NULL OR p.id = ?4) AND (?5 IS NULL OR p.provider_order_id = ?5)`;
  const NONE_NAMED = `NOT EXISTS (SELECT 1 FROM payments p WHERE p.provider = ?2
    AND (p.capture_id = ?3 OR p.id = ?4 OR p.provider_order_id = ?5))`;
  const takeable = worthy && !told.reversal && told.completed;
  const binds = [refundKey, provider.name, told.captureId ?? null, ids.paymentId ?? null, ids.providerOrderId ?? null];
  const statements = [];
  if (takeable) {
    statements.push(db.prepare(
      `INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
       SELECT ?1, p.id, p.provider, ?6, ?7, 'EUR', ?8, ${DB_NOW} FROM payments p
        WHERE ${NAMED} AND p.currency = 'EUR' AND p.status IN ('captured', 'partially_refunded')
          AND p.refunded_amount + ?7 <= p.amount AND ?8 >= ${CAPTURED} AND ?8 <= ${DB_NOW}
          AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = ?2 AND r.provider_refund_id = ?6)
        LIMIT 1`
    ).bind(...binds, told.refundId, told.amount, told.at));
    statements.push(db.prepare(
      `INSERT INTO payment_events (payment_id, provider, event_key, event_type, source, status_to, amount, payload, created_at)
       SELECT p.id, p.provider, ?2, 'payment.' || p.status, 'webhook', p.status, r.amount, ?3, r.recorded_at
         FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.key = ?1 AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.event_key = ?2)`
    ).bind(refundKey, `${provider.name}:refund:${told.refundId}`, JSON.stringify({ event: event.id })));
    statements.push(resolveStatement(db, refundKey));
    // Kept with its problem only while no payment by these names exists at all.
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO refund_candidates (event_key, provider, provider_refund_id, capture_id, payment_id,
         provider_order_id, amount, currency, at, recorded_at)
       SELECT ?9, ?2, ?6, ?3, ?4, ?5, ?7, 'EUR', ?8, ${DB_NOW}
        WHERE ${NONE_NAMED}`
    ).bind(...binds, told.refundId, told.amount, told.at, key));
  }
  statements.push(db.prepare(
    `INSERT INTO payment_refund_problems (event_key, payment_id, provider, provider_refund_id, code, recorded_at)
     SELECT ?6, NULL, ?2, ?7, 'unknown_payment', ${DB_NOW}
      WHERE ${NONE_NAMED}
        AND NOT EXISTS (SELECT 1 FROM payment_refund_problems WHERE event_key = ?6 AND code = 'unknown_payment' AND payment_id IS NULL)`
  ).bind(...binds, key, told.refundId ? String(told.refundId).slice(0, 64) : null));
  statements.push(db.prepare(
    `SELECT EXISTS (SELECT 1 FROM payment_refunds WHERE key = ?1) AS taken,
            NOT ${NONE_NAMED} AS named`
  ).bind(...binds));
  const results = await db.batch(statements);
  const row = results[results.length - 1].results[0];
  if (row.taken) return true;
  // A payment by these names arrived meanwhile: decide on the ordinary, serialized path.
  if (row.named && !again) return recordRefund(env, provider, event, true);
  console.error('refund not taken', 'unknown_payment', key, said.refundId ? 'kept' : '');
  return false;
}

/** One problem with a refund message, for one named payment (or none), written once. */
function problem(db, { key, code, provider, refundId, paymentId }) {
  return db.prepare(
    `INSERT INTO payment_refund_problems (event_key, payment_id, provider, provider_refund_id, code, recorded_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ${DB_NOW}
      WHERE NOT EXISTS (SELECT 1 FROM payment_refund_problems
                         WHERE event_key = ?1 AND code = ?5 AND payment_id IS ?2)`
  ).bind(key, paymentId, provider, refundId ? String(refundId).slice(0, 64) : null, code);
}

/** What the books are told, per payment `p`: each refund, oldest first. */
export const REFUNDS_JSON = `(SELECT json_group_array(json_object('key', r.key, 'amount', r.amount, 'at', r.at))
  FROM (SELECT key, amount, at FROM payment_refunds WHERE payment_id = p.id ORDER BY at, key) r)`;

/* A message that came too early says nothing any more once that same refund is written down
   for that same payment: a pending or future-dated observation of a refund later proven on the
   payment it named. A refund id alone explains nothing, above all not another payment's
   problem (round 63, P4-63-02). Everything else needs its own exact resolution: a candidate
   that agreed with the ledger row in every figure and identity (late-refunds.js). */
const EXPLAINED = `((x.code = 'not_completed' AND x.payment_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM payment_refunds r WHERE r.provider = x.provider AND r.provider_refund_id = x.provider_refund_id
        AND r.payment_id = x.payment_id))
  OR EXISTS (SELECT 1 FROM refund_problem_resolutions z
      WHERE z.event_key = x.event_key AND z.code = x.code AND z.payment_id = COALESCE(x.payment_id, z.payment_id)))`;

/** Whether those are all of it: they add up to what the payment says went back, and nothing the
 *  provider said about this payment is still unexplained. A refund that was first told too early
 *  and then recorded explains itself; a contradiction never does. */
export const REFUNDS_COMPLETE = `(p.refunded_amount =
    (SELECT COALESCE(SUM(amount), 0) FROM payment_refunds WHERE payment_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM payment_refund_problems x WHERE x.payment_id = p.id
    AND NOT ${EXPLAINED}))`;

/* Refunds of the last year, by the order they belong to, whatever day that order was placed:
   a reader that only asks for recent orders would never see an old one being paid back. */
const NEWS_DAYS = 400;
const NEWS_CAP = 500;
const newsOf = (db) => db.prepare(
  `SELECT o.id, strftime('%Y-%m-%dT%H:%M:%fZ', o.created_at) AS placed_at,
          (SELECT COUNT(*) FROM payment_refunds r WHERE r.payment_id = p.id) AS refunds,
          ${REFUNDS_COMPLETE} AS complete
     FROM payments p JOIN orders o ON o.payment_id = p.id
    WHERE p.refunded_amount > 0 AND p.updated_at >= ${DB_DAYS_AGO(NEWS_DAYS)}
       OR EXISTS (SELECT 1 FROM payment_refund_problems x WHERE x.payment_id = p.id)
    ORDER BY p.updated_at DESC, o.id LIMIT ${NEWS_CAP + 1}`);
/* What was said about money going back for something no order here accounts for. */
const looseOf = (db) => db.prepare(
  `SELECT COUNT(*) AS n FROM payment_refund_problems x
    WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.payment_id = x.payment_id) AND NOT ${EXPLAINED}`);

export const refundNewsStatements = (db) => [newsOf(db), looseOf(db)];
export function refundNews([news, loose], dayOf) {
  return {
    complete: news.results.length <= NEWS_CAP,
    orders: news.results.slice(0, NEWS_CAP).map((r) => ({
      id: r.id, tradingDay: dayOf(Date.parse(r.placed_at)), refunds: r.refunds, complete: !!r.complete
    })),
    unmatched: loose.results[0].n
  };
}
