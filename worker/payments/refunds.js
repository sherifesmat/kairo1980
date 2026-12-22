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
import { CAPTURED_FOR_REFUNDS, keepCandidate, candidateWorthy } from './late-refunds.js';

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
export async function recordRefund(env, provider, event) {
  const told = provider.refundIn(event);
  const key = `${provider.name}:${event.id}`;
  const { found, code: unsure } = await paymentNamed(env.DB, provider, provider.identifyEvent(event), told.captureId);
  const payment = found[0];
  const ids = provider.identifyEvent(event);
  // Its own figures, kept before the provider is answered, for a capture written later or
  // proven later to take (round 62 B.3). Never for a payment named two ways.
  const keep = async () => {
    if (candidateWorthy(told) && unsure !== 'conflict') {
      await keepCandidate(env.DB, { key, provider: provider.name, told, ids: found.length === 1
        ? { paymentId: found[0].id, providerOrderId: found[0].provider_order_id ?? ids.providerOrderId } : ids });
    }
  };
  const note = async (code) => {
    for (const p of found.length ? found : [null]) {
      await noteProblem(env.DB, { key, code, provider: provider.name, refundId: told.refundId, paymentId: p?.id ?? null });
    }
  };

  // Kept, and asked for again: the payment, or its capture, may still be on its way here.
  if (unsure === 'unknown_payment') { await keep(); await note(unsure); return false; }
  if (unsure === 'conflict') { await note(unsure); return true; }
  if (told.reversal) { await note('reversed'); return true; }
  if (!told.completed) { await note('not_completed'); return true; }
  if (!told.refundId || !told.captureId || !told.amount || told.currency !== 'EUR' || !told.at) {
    await note('bad_refund');
    return true;
  }

  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
       SELECT ?1, p.id, p.provider, ?3, ?4, 'EUR', ?5, ${DB_NOW}
         FROM payments p
        WHERE p.id = ?2 AND p.provider = ?6 AND p.currency = 'EUR' AND p.capture_id = ?7
          AND p.status IN ('captured', 'partially_refunded') AND p.refunded_amount + ?4 <= p.amount
          AND ?5 >= ${CAPTURED} AND ?5 <= ${DB_NOW}
          AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = ?6 AND r.provider_refund_id = ?3)`
    ).bind(crypto.randomUUID(), payment.id, told.refundId, told.amount, told.at, provider.name, told.captureId),
    // The ledger's own log line for the change of status, once per refund.
    env.DB.prepare(
      `INSERT INTO payment_events (payment_id, provider, event_key, event_type, source, status_to, amount, payload, created_at)
       SELECT p.id, p.provider, ?1, 'payment.' || p.status, 'webhook', p.status, r.amount, ?2, r.recorded_at
         FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.provider = ?3 AND r.provider_refund_id = ?4
          AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.event_key = ?1)`
    ).bind(`${provider.name}:refund:${told.refundId}`, JSON.stringify({ event: event.id }), provider.name, told.refundId),
    env.DB.prepare(
      `SELECT r.payment_id, r.amount, r.at, p.status, p.captured_at, p.capture_id, p.provider_captured_at,
              ?4 < ${CAPTURED} AS before_capture, ?4 > ${DB_NOW} AS ahead
         FROM payments p LEFT JOIN payment_refunds r ON r.provider = ?2 AND r.provider_refund_id = ?3
        WHERE p.id = ?1`
    ).bind(payment.id, provider.name, told.refundId, told.at)
  ]);
  const row = results[2].results[0];

  if (row.payment_id !== null) {
    const same = row.payment_id === payment.id && row.amount === told.amount && row.at === told.at;
    if (!same) await note('conflict');
    return true;
  }
  if (!row.captured_at || row.capture_id === null) {
    await keep();
    await note('not_captured');
    // The capture's own message may still be on its way: then this one is wanted again.
    return !['created', 'approved', 'pending', 'captured'].includes(row.status);
  }
  // Before the capture as this site wrote it, with no proof of the provider's own time: kept,
  // so a later proof of that capture can take it. Before a proven time it never can.
  if (row.before_capture) {
    if (row.provider_captured_at === null) await keep();
    await note('bad_refund');
    return true;
  }
  // Ahead of our clock: a moment from now it is not, and a year from now it never was.
  if (row.ahead) { await note('not_yet'); return false; }
  await note('too_much');
  return true;
}

async function noteProblem(db, { key, code, provider, refundId, paymentId }) {
  console.error('refund not taken', code, key);
  await db.prepare(
    `INSERT INTO payment_refund_problems (event_key, payment_id, provider, provider_refund_id, code, recorded_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ${DB_NOW}
      WHERE NOT EXISTS (SELECT 1 FROM payment_refund_problems
                         WHERE event_key = ?1 AND code = ?5 AND payment_id IS ?2)`
  ).bind(key, paymentId, provider, refundId ? String(refundId).slice(0, 64) : null, code).run();
}

/** What the books are told, per payment `p`: each refund, oldest first. */
export const REFUNDS_JSON = `(SELECT json_group_array(json_object('key', r.key, 'amount', r.amount, 'at', r.at))
  FROM (SELECT key, amount, at FROM payment_refunds WHERE payment_id = p.id ORDER BY at, key) r)`;

/* A message that came too early says nothing any more once its refund is written down. */
const EXPLAINED = `((x.code IN ('unknown_payment', 'not_captured', 'not_completed', 'not_yet') AND EXISTS (
      SELECT 1 FROM payment_refunds r WHERE r.provider = x.provider AND r.provider_refund_id = x.provider_refund_id))
  OR EXISTS (SELECT 1 FROM refund_problem_resolutions z
      WHERE z.event_key = x.event_key AND z.code = x.code AND z.payment_id = x.payment_id))`;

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
