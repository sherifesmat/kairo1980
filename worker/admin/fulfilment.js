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
export const NEEDS = {
  confirm: 'cancelled_at IS NULL AND fulfilment_source IS NULL',
  retract: 'fulfilment_source IS NOT NULL',
  cancel: 'cancelled_at IS NULL AND fulfilment_source IS NULL',
  restore: 'cancelled_at IS NOT NULL AND fulfilment_source IS NULL'
};

/** The database's own clock as an exact UTC instant: the one every event and receipt is
 *  written with, and the one the books' report says it answered at. */
export const DB_NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** The one statement of one transition. `also` adds conditions on the order as it stands
 *  (PO-17 asks for its exact type and placing time), each with its own bound value. The
 *  event's time is the database's, never the Worker's (KBOSS R48 (4) O1/O4). A reason is
 *  kept only while the guest's details are: on an order whose details were swept, the
 *  cancellation is recorded and its free text is not (KBOSS R48 (5) O1).
 *  `command` names a command from KBOSS: then the event is written only with that command's
 *  own receipt for this very order and revision beside it (PRODUCT round 40, B). */
export function transitionStatement(db, {
  id, revision, action, source, reason = null, operation = null, command = null, also = []
}) {
  const needs = NEEDS[action];
  if (!needs) throw new Error(`unknown order action: ${action}`);
  const extra = also.map(([column], i) => {
    if (!/^[a-z_]+$/.test(column)) throw new Error(`not a column: ${column}`);
    return ` AND ${column} = ?${7 + i}`;
  }).join('');
  const receipt = command === null ? '' : ` AND EXISTS (SELECT 1 FROM order_commands c
        WHERE c.command_id = ?${7 + also.length} AND c.order_id = orders.id
          AND c.expected_revision = orders.revision AND c.action = ?3)`;
  return db.prepare(
    `INSERT INTO order_events (order_id, revision, action, source, actor, operation, reason, at)
     SELECT id, revision + 1, ?3, ?4, '${ACTOR}', ?5,
            CASE WHEN details_purged_at IS NULL THEN ?6 END, ${DB_NOW}
       FROM orders
      WHERE id = ?1 AND revision = ?2 AND ${needs}${extra}${receipt}
     RETURNING id`
  ).bind(id, revision, action, source, operation, action === 'cancel' ? reason : null,
    ...also.map(([, value]) => value), ...(command === null ? [] : [command]));
}

/** One owner action on one order. Returns whether it happened.
 *
 *  Judged by the event row the INSERT returns, never by `meta.changes`: D1 counts the
 *  order row the trigger changed as well (2 for one press, measured on workerd), where
 *  node's SQLite counts only the INSERT's own row -- so a count would have said "changed
 *  meanwhile" on the real site for every press that worked. Exactly one returned row is
 *  exactly "the event was written", and with it the change (KBOSS R48 (4) O3,
 *  tests/workerd). */
export async function transition(env, request) {
  const { results } = await transitionStatement(env.DB, request).all();
  return (results?.length || 0) === 1;
}

/** A revision as the form sent it: a whole number, or nothing at all. */
export function revisionOf(value) {
  const text = String(value ?? '');
  return /^\d{1,9}$/.test(text) ? Number(text) : null;
}
