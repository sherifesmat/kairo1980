/* What became of an order, said by the owner: delivered or handed over, taken back,
   not taken, put back (PO-17; KBOSS loop DELIVERY_PRICING round 48, O1–O3).
   ---------------------------------------------------------------------------
   Each is one row in `order_events`, and the row IS the change: the database applies it
   to the order from the revision the event names (migration 0009, `an_event_is_the_change`)
   and refuses every other way of changing these columns. So there is nothing here to keep
   in step -- no second statement that could be forgotten, run alone or run differently.

   The event is SELECTed from the order only while the order is still at the revision the
   owner was looking at and in the state the action needs. A stale form, a second tab or a
   replayed request inserts nothing, and the owner is told the order changed meanwhile
   rather than shown a false success. */

/** The admin account. One shared login proves the account, not the person -- and the
 *  account's real username is half of its credential, so it is never written down. */
export const ACTOR = 'admin';

const PRODUCTION = new Set(['https://kairo1980.de', 'https://www.kairo1980.de']);
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Did this POST come from one of the site's own pages, to the site itself?
 *
 *  The session cookie is SameSite=Strict; this is the second wall. Both the page that sent
 *  the form (`Origin`) and the address it was sent to must be the same trusted origin: the
 *  production site under either of its names, or the local dev server as itself. The Host
 *  a request claims is never trusted on its own. An absent or `null` Origin is refused.
 *  `Sec-Fetch-Site`, where the browser sends it, must say `same-origin`; where it is absent
 *  the exact Origin alone decides, so an older phone browser still works. */
export function fromOurOwnPage(request, url) {
  const origin = request.headers.get('Origin');
  if (!origin || origin === 'null' || origin !== url.origin) return false;
  const trusted = PRODUCTION.has(url.origin) || LOCAL.has(url.hostname);
  if (!trusted) return false;
  const site = request.headers.get('Sec-Fetch-Site');
  return site === null || site === 'same-origin';
}

/* The state each action needs. The same conditions are enforced again by the database
   (`an_event_names_a_transition_that_holds`); asking them here as well is what turns a
   stale request into "nothing inserted" instead of an error. */
const NEEDS = {
  confirm: 'cancelled_at IS NULL AND fulfilment_source IS NULL',
  retract: 'fulfilment_source IS NOT NULL',
  cancel: 'cancelled_at IS NULL AND fulfilment_source IS NULL',
  restore: 'cancelled_at IS NOT NULL AND fulfilment_source IS NULL'
};

/** The one statement of one transition. `also` adds conditions on the order as it stands
 *  (PO-17 asks for its exact type and placing time), each with its own bound value. */
export function transitionStatement(db, {
  id, revision, action, source, now, reason = null, operation = null, also = []
}) {
  const needs = NEEDS[action];
  if (!needs) throw new Error(`unknown order action: ${action}`);
  const extra = also.map(([column], i) => {
    if (!/^[a-z_]+$/.test(column)) throw new Error(`not a column: ${column}`);
    return ` AND ${column} = ?${8 + i}`;
  }).join('');
  return db.prepare(
    `INSERT INTO order_events (order_id, revision, action, source, actor, operation, reason, at)
     SELECT id, revision + 1, ?3, ?4, '${ACTOR}', ?5, ?6, ?7
       FROM orders
      WHERE id = ?1 AND revision = ?2 AND ${needs}${extra}`
  ).bind(id, revision, action, source, operation, action === 'cancel' ? reason : null, now,
    ...also.map(([, value]) => value));
}

/** One owner action on one order. Returns whether it happened. */
export async function transition(env, request) {
  const result = await transitionStatement(env.DB, request).run();
  return (result?.meta?.changes || 0) === 1;
}

/** A revision as the form sent it: a whole number, or nothing at all. */
export function revisionOf(value) {
  const text = String(value ?? '');
  return /^\d{1,9}$/.test(text) ? Number(text) : null;
}
