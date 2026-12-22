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

/** Keep a verified completed refund that cannot be taken yet. Its own figures only. */
export function keepCandidate(db, { key, provider, told, ids }) {
  return db.prepare(
    `INSERT OR IGNORE INTO refund_candidates (event_key, provider, provider_refund_id, capture_id, payment_id,
       provider_order_id, amount, currency, at, recorded_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'EUR', ?8, ${DB_NOW})`
  ).bind(key, provider, told.refundId, told.captureId, ids.paymentId ?? null, ids.providerOrderId ?? null,
    told.amount, told.at).run();
}

/** Whether a refund `told` has everything a candidate needs. */
export const candidateWorthy = (told) => !told.reversal && told.completed && !!told.refundId
  && !!told.captureId && Number.isInteger(told.amount) && told.amount > 0 && told.currency === 'EUR' && !!told.at;

/**
 * The statements that take a payment's waiting refunds, oldest first, and explain the problems
 * they were. To be run in one batch after the statement that writes or proves its capture.
 * `keys` are fresh refund keys, one per candidate that may be taken (read just before).
 */
export function takeStatements(db, paymentId, candidates) {
  const out = [];
  for (const c of candidates) {
    out.push(db.prepare(
      `INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
       SELECT ?1, p.id, p.provider, c.provider_refund_id, c.amount, 'EUR', c.at, ${DB_NOW}
         FROM refund_candidates c JOIN payments p ON p.id = ?2
        WHERE c.event_key = ?3 AND c.provider_refund_id = ?4
          AND c.provider = p.provider AND c.capture_id = p.capture_id AND p.currency = 'EUR'
          AND (c.payment_id IS NULL OR c.payment_id = p.id)
          AND (c.provider_order_id IS NULL OR c.provider_order_id = p.provider_order_id)
          AND p.status IN ('captured', 'partially_refunded') AND p.refunded_amount + c.amount <= p.amount
          AND c.at >= ${CAPTURED_FOR_REFUNDS} AND c.at <= ${DB_NOW}
          AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = c.provider AND r.provider_refund_id = c.provider_refund_id)`
    ).bind(c.newKey, paymentId, c.event_key, c.provider_refund_id));
    out.push(db.prepare(
      `INSERT INTO payment_events (payment_id, provider, event_key, event_type, source, status_to, amount, payload, created_at)
       SELECT p.id, p.provider, ?1, 'payment.' || p.status, 'webhook', p.status, r.amount, ?2, r.recorded_at
         FROM payment_refunds r JOIN payments p ON p.id = r.payment_id
        WHERE r.key = ?3 AND NOT EXISTS (SELECT 1 FROM payment_events e WHERE e.event_key = ?1)`
    ).bind(`${c.provider}:refund:${c.provider_refund_id}`, JSON.stringify({ event: c.event_key, late: true }), c.newKey));
  }
  // Exactly the problem each taken candidate was: the same message, the same payment, the same
  // refund, amount and time. Nothing else on the payment is explained by it.
  out.push(db.prepare(
    `INSERT OR IGNORE INTO refund_problem_resolutions (event_key, code, payment_id, refund_key, resolved_at)
     SELECT x.event_key, x.code, x.payment_id, r.key, ${DB_NOW}
       FROM payment_refund_problems x
       JOIN refund_candidates c ON c.event_key = x.event_key AND c.provider = x.provider
                               AND c.provider_refund_id = x.provider_refund_id
       JOIN payment_refunds r ON r.provider = c.provider AND r.provider_refund_id = c.provider_refund_id
                             AND r.payment_id = x.payment_id AND r.amount = c.amount AND r.at = c.at
      WHERE x.payment_id = ?1 AND x.code = 'bad_refund'`
  ).bind(paymentId));
  return out;
}

/** The candidates that could belong to a payment whose capture is `captureId`, oldest first. */
export async function candidatesFor(db, provider, captureId) {
  if (!captureId) return [];
  const { results } = await db.prepare(
    `SELECT event_key, provider, provider_refund_id FROM refund_candidates
      WHERE provider = ?1 AND capture_id = ?2
        AND NOT EXISTS (SELECT 1 FROM payment_refunds r WHERE r.provider = refund_candidates.provider
                          AND r.provider_refund_id = refund_candidates.provider_refund_id)
      ORDER BY at, event_key`
  ).bind(provider, captureId).all();
  return results.map((c) => ({ ...c, newKey: crypto.randomUUID() }));
}
