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

const DB_DAYS_AGO = (days) => `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${days} days')`;

/** The answer the provider should get: `false` asks it to send the message again later. */
export async function recordRefund(env, provider, event, payment) {
  const told = provider.refundIn(event);
  const key = `${provider.name}:${event.id}`;
  const note = (code) => noteProblem(env.DB, {
    key, code, provider: provider.name, refundId: told.refundId, paymentId: payment?.id ?? null
  });

  if (!payment) { await note('unknown_payment'); return true; }
  if (told.reversal) { await note('reversed'); return true; }
  if (!told.completed) { await note('not_completed'); return true; }
  if (!told.refundId || !told.amount || told.currency !== 'EUR' || !told.at) {
    await note('bad_refund');
    return true;
  }

  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
       SELECT ?1, p.id, p.provider, ?3, ?4, 'EUR', ?5, ${DB_NOW}
         FROM payments p
        WHERE p.id = ?2 AND p.provider = ?6 AND p.currency = 'EUR' AND p.captured_at IS NOT NULL
          AND p.status IN ('captured', 'partially_refunded') AND p.refunded_amount + ?4 <= p.amount
          AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = ?6 AND r.provider_refund_id = ?3)`
    ).bind(crypto.randomUUID(), payment.id, told.refundId, told.amount, told.at, provider.name),
    // The ledger's own log line for the change of status, once per refund.
    env.DB.prepare(
      `INSERT INTO payment_events (payment_id, provider, event_key, event_type, source, status_to, amount, payload, created_at)
       SELECT p.id, p.provider, ?1, 'payment.' || p.status, 'webhook', p.status, r.amount, ?2, r.recorded_at
         FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.provider = ?3 AND r.provider_refund_id = ?4
          AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.event_key = ?1)`
    ).bind(`${provider.name}:refund:${told.refundId}`, JSON.stringify({ event: event.id }), provider.name, told.refundId),
    env.DB.prepare(
      `SELECT r.payment_id, r.amount, r.at, p.status, p.captured_at
         FROM payments p LEFT JOIN payment_refunds r ON r.provider = ?2 AND r.provider_refund_id = ?3
        WHERE p.id = ?1`
    ).bind(payment.id, provider.name, told.refundId)
  ]);
  const row = results[2].results[0];

  if (row.payment_id !== null) {
    const same = row.payment_id === payment.id && row.amount === told.amount && row.at === told.at;
    if (!same) await note('conflict');
    return true;
  }
  if (!row.captured_at) {
    await note('not_captured');
    // The capture's own message may still be on its way: then this one is wanted again.
    return !['created', 'approved', 'pending'].includes(row.status);
  }
  await note('too_much');
  return true;
}

async function noteProblem(db, { key, code, provider, refundId, paymentId }) {
  console.error('refund not taken', code, key);
  await db.prepare(
    `INSERT INTO payment_refund_problems (event_key, payment_id, provider, provider_refund_id, code, recorded_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ${DB_NOW}
      WHERE NOT EXISTS (SELECT 1 FROM payment_refund_problems WHERE event_key = ?1)`
  ).bind(key, paymentId, provider, refundId ? String(refundId).slice(0, 64) : null, code).run();
}

/** What the books are told, per payment `p`: each refund, oldest first. */
export const REFUNDS_JSON = `(SELECT json_group_array(json_object('key', r.key, 'amount', r.amount, 'at', r.at))
  FROM (SELECT key, amount, at FROM payment_refunds WHERE payment_id = p.id ORDER BY at, key) r)`;

/** Whether those are all of it: they add up to what the payment says went back, and nothing the
 *  provider said about this payment is still unexplained. A refund that was first told too early
 *  and then recorded explains itself; a contradiction never does. */
export const REFUNDS_COMPLETE = `(p.refunded_amount =
    (SELECT COALESCE(SUM(amount), 0) FROM payment_refunds WHERE payment_id = p.id)
  AND NOT EXISTS (SELECT 1 FROM payment_refund_problems x WHERE x.payment_id = p.id
    AND NOT (x.code IN ('not_captured', 'not_completed') AND EXISTS (
      SELECT 1 FROM payment_refunds r WHERE r.provider = x.provider AND r.provider_refund_id = x.provider_refund_id))))`;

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
    WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.payment_id = x.payment_id)`);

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
