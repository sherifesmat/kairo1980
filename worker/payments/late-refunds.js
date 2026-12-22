/* A refund that went back before this site wrote its capture down (KBOSS PRODUCT round 62 B.3).
   ---------------------------------------------------------------------------
   Kept as a candidate when it arrives (refunds.js), taken when the capture is written or proven
   (store.js), in the same D1 batch: so no moment exists where the capture is there and its
   refund is not, and a crash between the two loses nothing. Each candidate is taken only by
   every identifier it carries, against the capture as written here, within what the payment
   still has to give back, and never ahead of the database's own clock. What cannot be taken
   stays a candidate and its problem stays a problem. */

import { DB_NOW } from '../admin/fulfilment.js';

/** When the capture happened as far as a refund is concerned: the provider's proof, else the
 *  moment this site wrote it down. The trigger of migration 0015 says the same. */
export const CAPTURED_FOR_REFUNDS = "strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(p.provider_captured_at, p.captured_at))";

/** The provider's completion time of a capture, read strictly: a COMPLETED capture's last
 *  change, with its zone, as the database writes instants. Anything else is no proof. */
export function provenCaptureTime(capture) {
  if (!capture || capture.status !== 'COMPLETED') return null;
  const t = capture.update_time;
  if (typeof t !== 'string' || !/(Z|[+-]\d{2}:\d{2})$/.test(t)) return null;
  const ms = Date.parse(t);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Whether a refund `told` has everything a candidate needs. */
export const candidateWorthy = (told) => !told.reversal && told.completed && !!told.refundId
  && !!told.captureId && Number.isInteger(told.amount) && told.amount > 0 && told.currency === 'EUR' && !!told.at;

/** Keep a verified completed refund that cannot be taken yet, its own figures only: for the
 *  payment `paymentId` only while that refund is not in the ledger and the payment cannot
 *  take it now. A statement, so it runs in the same batch as the attempt to take it
 *  (round 63, P4-63-01): a capture committed after that batch sees it, one committed before
 *  it was seen by the attempt. With no payment (`unknown_payment`), kept unconditionally. */
export function keepStatement(db, { key, provider, told, ids }, paymentId = null) {
  const columns = `(event_key, provider, provider_refund_id, capture_id, payment_id, provider_order_id, amount, currency, at, recorded_at)`;
  const values = `?1, ?2, ?3, ?4, ?5, ?6, ?7, 'EUR', ?8, ${DB_NOW}`;
  const binds = [key, provider, told.refundId, told.captureId, ids.paymentId ?? null, ids.providerOrderId ?? null,
    told.amount, told.at];
  if (paymentId === null) {
    return db.prepare(`INSERT OR IGNORE INTO refund_candidates ${columns} VALUES (${values})`).bind(...binds);
  }
  return db.prepare(
    `INSERT OR IGNORE INTO refund_candidates ${columns}
     SELECT ${values} FROM payments p
      WHERE p.id = ?9
        AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = ?2 AND r.provider_refund_id = ?3)
        AND (p.captured_at IS NULL OR p.capture_id IS NULL
             OR (?8 < ${CAPTURED_FOR_REFUNDS} AND p.provider_captured_at IS NULL)
             -- Completed but dated ahead of the clock: its own figures are kept, so a later
             -- telling explains it only by agreeing with them (round 64, P4-64-02).
             OR ?8 > ${DB_NOW})`
  ).bind(...binds, paymentId);
}

/** How many statement groups one batch carries to take waiting refunds. Each group takes the
 *  oldest candidate that fits at that moment; `takeWaiting` runs again while any is left. */
export const SLOTS = 8;

/**
 * The statements that take a payment's waiting refunds, oldest first, and resolve exactly the
 * problems each of them was. Run in the same batch after the statement that writes or proves
 * the capture. They read the candidates inside the batch, never a list read before it, so a
 * candidate committed just before the batch is taken by it (round 63, P4-63-01).
 */
export function takeStatements(db, paymentId, slots = SLOTS) {
  const out = [];
  for (let i = 0; i < slots; i++) {
    const key = crypto.randomUUID();
    out.push(db.prepare(
      `INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
       SELECT ?1, p.id, p.provider, c.provider_refund_id, c.amount, 'EUR', c.at, ${DB_NOW}
         FROM payments p JOIN refund_candidates c ON c.provider = p.provider AND c.capture_id = p.capture_id
        WHERE p.id = ?2 AND p.currency = 'EUR'
          AND (c.payment_id IS NULL OR c.payment_id = p.id)
          AND (c.provider_order_id IS NULL OR c.provider_order_id = p.provider_order_id)
          AND p.status IN ('captured', 'partially_refunded') AND p.refunded_amount + c.amount <= p.amount
          AND c.at >= ${CAPTURED_FOR_REFUNDS} AND c.at <= ${DB_NOW}
          AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = c.provider AND r.provider_refund_id = c.provider_refund_id)
        ORDER BY c.at, c.event_key LIMIT 1`
    ).bind(key, paymentId));
    out.push(db.prepare(
      `INSERT INTO payment_events (payment_id, provider, event_key, event_type, source, status_to, amount, payload, created_at)
       SELECT p.id, p.provider, r.provider || ':refund:' || r.provider_refund_id, 'payment.' || p.status, 'webhook',
              p.status, r.amount, json_object('late', 1), r.recorded_at
         FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.key = ?1
          AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.event_key = r.provider || ':refund:' || r.provider_refund_id)`
    ).bind(key));
    out.push(resolveStatement(db, key));
  }
  return out;
}

/** Exactly the problems the refund just written as `refundKey` was: the same message, the same
 *  refund, and a candidate whose every figure and identity agrees with the ledger row and the
 *  payment it went to. A problem of another payment, or one whose candidate disagrees, stays. */
export function resolveStatement(db, refundKey) {
  return db.prepare(
    `INSERT OR IGNORE INTO refund_problem_resolutions (event_key, code, payment_id, refund_key, resolved_at)
     SELECT x.event_key, x.code, p.id, r.key, ${DB_NOW}
       FROM payment_refunds r
       JOIN payments p ON p.id = r.payment_id
       JOIN refund_candidates c ON c.provider = r.provider AND c.provider_refund_id = r.provider_refund_id
                               AND c.amount = r.amount AND c.at = r.at AND c.capture_id = p.capture_id
                               AND (c.payment_id IS NULL OR c.payment_id = p.id)
                               AND (c.provider_order_id IS NULL OR c.provider_order_id = p.provider_order_id)
       JOIN payment_refund_problems x ON x.event_key = c.event_key AND x.provider = c.provider
                                     AND x.provider_refund_id = c.provider_refund_id
                                     AND (x.payment_id IS NULL OR x.payment_id = p.id)
      WHERE r.key = ?1 AND x.code IN ('unknown_payment', 'not_captured', 'bad_refund', 'not_yet')`
  ).bind(refundKey);
}

/** Whether any candidate of this payment's capture could still be taken now. */
export async function anyWaiting(db, paymentId) {
  const row = await db.prepare(
    `SELECT EXISTS (SELECT 1 FROM payments p JOIN refund_candidates c ON c.provider = p.provider AND c.capture_id = p.capture_id
       WHERE p.id = ?1 AND (c.payment_id IS NULL OR c.payment_id = p.id)
         AND (c.provider_order_id IS NULL OR c.provider_order_id = p.provider_order_id)
         AND p.status IN ('captured', 'partially_refunded') AND p.refunded_amount + c.amount <= p.amount
         AND c.at >= ${CAPTURED_FOR_REFUNDS} AND c.at <= ${DB_NOW}
         AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = c.provider AND r.provider_refund_id = c.provider_refund_id)) AS n`
  ).bind(paymentId).first();
  return !!row?.n;
}

/** Take what is still waiting after a batch that wrote or proved a capture, before anybody is
 *  told the payment is paid. Bounded; each pass takes at least one or stops. */
export async function takeWaiting(db, paymentId) {
  for (let pass = 0; pass < 20 && await anyWaiting(db, paymentId); pass++) {
    await db.batch(takeStatements(db, paymentId));
  }
}
