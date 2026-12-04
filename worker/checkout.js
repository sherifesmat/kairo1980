/* One checkout, one outcome (KBOSS loop WEBSITE_AFTER_HOURS, Agreed 6).
   ---------------------------------------------------------------------------
   Since PO-21 the page opens WhatsApp only after the server has accepted the
   order, so the guest waits for this answer, and an answer can be lost on the
   way back after the order was written. The page therefore names each checkout
   (`checkoutId`) and asks again with the same id and the same payload. Every
   request for one id is answered from ONE outcome:

   1. CLAIM first, before any gate: the first request inserts a 'pending' row
      with a fresh claim token. Any other request answers from the row and
      decides nothing: accepted -> the original reference; refused -> the same
      refusal; pending -> 202, "not known yet". A different payload under the
      same id is a mismatch, never success.
   2. A 'pending' claim older than the LEASE may be taken over by one request,
      with a conditional update on the old token. The lease is a recovery rule,
      not proof the old holder stopped: what makes a takeover safe is 3.
   3. Only the current token may move the row out of 'pending', in the same
      transaction as the order it accepts. A holder fenced out writes nothing,
      notifies nobody, and answers 202.

   So for one id an accepted order and a definitive refusal cannot coexist. */

export const LEASE_SECONDS = 60;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

export function validCheckoutId(value) {
  return typeof value === 'string' && ID.test(value);
}

/** JSON with keys sorted at every level, so one order is one string. */
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort()
      .filter((k) => value[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value === undefined ? null : value);
}

/** SHA-256 of the order as the page sent it, without the checkout id. */
export async function payloadDigest(body) {
  const { checkoutId, ...order } = body || {};
  const bytes = new TextEncoder().encode(canonical(order));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const readAttempt = (env, id) =>
  env.DB.prepare('SELECT * FROM checkout_attempts WHERE checkout_id = ?1').bind(id).first();

/**
 * Claim the checkout, or find who holds it.
 * @returns {{ holder: true, token } | { holder: false, row }}
 */
export async function claim(env, id, digest) {
  const token = crypto.randomUUID();
  const made = await env.DB.prepare(
    `INSERT INTO checkout_attempts (checkout_id, digest, state, claim_token, claimed_at)
     VALUES (?1, ?2, 'pending', ?3, ${NOW})
     ON CONFLICT(checkout_id) DO NOTHING`
  ).bind(id, digest, token).run();
  if (Number(made?.meta?.changes || 0) === 1) return { holder: true, token };

  const row = await readAttempt(env, id);
  if (!row || row.digest !== digest || row.state !== 'pending') return { holder: false, row };

  // A stale claim: its holder may have died. One request takes it over.
  const taken = await env.DB.prepare(
    `UPDATE checkout_attempts SET claim_token = ?3, claimed_at = ${NOW}
      WHERE checkout_id = ?1 AND claim_token = ?2 AND state = 'pending'
        AND claimed_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-${LEASE_SECONDS} seconds')`
  ).bind(id, row.claim_token, token).run();
  if (Number(taken?.meta?.changes || 0) === 1) return { holder: true, token };
  return { holder: false, row: await readAttempt(env, id) };
}

/** Record a refusal, if this request still holds the claim. True when it did:
 *  only then may the refusal be told to the guest as definitive. */
export async function refuseFenced(env, id, token, code, next = null) {
  const done = await env.DB.prepare(
    `UPDATE checkout_attempts SET state = 'refused', outcome_code = ?3, outcome_next = ?4, decided_at = ${NOW}
      WHERE checkout_id = ?1 AND claim_token = ?2 AND state = 'pending'`
  ).bind(id, token, code, next ? JSON.stringify(next) : null).run();
  return Number(done?.meta?.changes || 0) === 1;
}

/** The statement that marks the checkout accepted, run in ONE batch after the
 *  order insert; it only matches if the order row was written and this request
 *  still holds the claim. */
export function acceptStatement(env, id, token, orderId) {
  return env.DB.prepare(
    `UPDATE checkout_attempts SET state = 'accepted', order_id = ?3, decided_at = ${NOW}
      WHERE checkout_id = ?1 AND claim_token = ?2 AND state = 'pending'
        AND EXISTS (SELECT 1 FROM orders WHERE id = ?3)`
  ).bind(id, token, orderId);
}

/** The SQL condition, for the order insert, that the claim is still held. */
export const HOLDS_CLAIM =
  `EXISTS (SELECT 1 FROM checkout_attempts
            WHERE checkout_id = ?24 AND claim_token = ?25 AND state = 'pending')`;

/** The answer for a request that does not hold the claim. */
export async function answerFromRow(env, row, digest) {
  if (!row) return { status: 202, body: { recorded: false, pending: true, reason: 'checkout_pending' } };
  if (row.digest !== digest) {
    const ref = row.state === 'accepted' ? await referenceOf(env, row.order_id) : null;
    return {
      status: 409,
      body: { recorded: false, reason: 'checkout_mismatch',
              error: { code: 'checkout_mismatch', message: 'This checkout was already sent with other details.' },
              ...(ref ? { original: { recorded: true, reference: ref } } : {}) }
    };
  }
  if (row.state === 'accepted') {
    return { status: 200, body: { recorded: true, reference: await referenceOf(env, row.order_id), replay: true } };
  }
  if (row.state === 'refused') {
    let next = null;
    try { next = row.outcome_next ? JSON.parse(row.outcome_next) : null; } catch { next = null; }
    return { status: null, refused: row.outcome_code, next };
  }
  return { status: 202, body: { recorded: false, pending: true, reason: 'checkout_pending' } };
}

async function referenceOf(env, orderId) {
  const order = await env.DB.prepare('SELECT reference FROM orders WHERE id = ?1').bind(orderId).first();
  return order ? order.reference : null;
}
