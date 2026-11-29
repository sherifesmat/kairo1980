/* What became of an order, said by the owner: delivered or handed over, taken back,
   not taken, put back (PO-17; KBOSS loop DELIVERY_PRICING round 48, O1–O3).
   ---------------------------------------------------------------------------
   Each is one transition of one order from the revision the owner was looking at. It
   is written as two statements in one D1 batch -- one transaction -- and both carry the
   same condition, so the event is recorded exactly when the order changes:

     1. INSERT the event, SELECTed from the order only if it is still at the expected
        revision and in the state the action needs;
     2. UPDATE the order under the very same condition, moving its revision by one.

   And the database refuses an order whose revision moves without its event
   (migration 0009, trigger `an_order_changes_only_with_its_event`), so no path -- this
   one or a future one -- can change an order silently. A stale form, a second tab or a
   replayed request names a revision that is no longer current: zero rows, no event,
   and the owner is told the order changed meanwhile rather than shown a false success. */

/** The admin account. One shared login proves the account, not the person -- and the
 *  account's real username is half of its credential, so it is never written down. */
export const ACTOR = 'admin';

const PRODUCTION = new Set(['https://kairo1980.de', 'https://www.kairo1980.de']);
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Did this POST come from one of the site's own pages?
 *
 *  The session cookie is SameSite=Strict; this is the second wall. The browser's
 *  `Origin` must be exactly a trusted origin -- the production site, or the local dev
 *  server it is running on -- never merely whatever Host the request claims. An absent
 *  or `null` Origin is refused. `Sec-Fetch-Site`, where the browser sends it, must say
 *  `same-origin`; where it is absent the exact Origin alone decides, so an older phone
 *  browser that sends Origin but not fetch metadata still works. */
export function fromOurOwnPage(request, url) {
  const origin = request.headers.get('Origin');
  if (!origin || origin === 'null') return false;
  const trusted = PRODUCTION.has(origin) || (LOCAL.has(url.hostname) && origin === url.origin);
  if (!trusted) return false;
  const site = request.headers.get('Sec-Fetch-Site');
  return site === null || site === 'same-origin';
}

/* The state each action needs, and what it writes. Every condition is on the order as
   it stands, never on what the form remembers, except the revision -- which is the
   form's memory, and the reason a stale one changes nothing. */
const ACTIONS = {
  confirm: {
    needs: 'cancelled_at IS NULL AND fulfilment_source IS NULL',
    sets: 'fulfilment_source = ?4, fulfilment_confirmed_at = ?5'
  },
  retract: {
    needs: 'fulfilment_source IS NOT NULL',
    sets: 'fulfilment_source = NULL, fulfilment_confirmed_at = NULL'
  },
  cancel: {
    needs: 'cancelled_at IS NULL AND fulfilment_source IS NULL',
    sets: "cancelled_at = datetime('now'), cancelled_reason = ?6"
  },
  restore: {
    needs: 'cancelled_at IS NOT NULL AND fulfilment_source IS NULL',
    sets: 'cancelled_at = NULL, cancelled_reason = NULL'
  }
};

/* SQLite counts a statement's parameters by the highest `?N` it names, and refuses a
   binding with more values than that, so each statement is bound exactly that many. */
function bound(db, sql, values) {
  const highest = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
  return db.prepare(sql).bind(...values.slice(0, highest));
}

/** The two statements of one transition, for a batch of one or of many. */
export function transitionStatements(db, { id, revision, action, source, now, reason = null, operation = null }) {
  const rule = ACTIONS[action];
  if (!rule) throw new Error(`unknown order action: ${action}`);
  const values = [id, revision, action, source, now, reason, ACTOR, operation];
  const event = bound(db,
    `INSERT INTO order_events (order_id, revision, action, source, actor, operation, at)
     SELECT id, revision + 1, ?3, ?4, ?7, ?8, ?5
       FROM orders
      WHERE id = ?1 AND revision = ?2 AND ${rule.needs}`, values);
  const change = bound(db,
    `UPDATE orders SET ${rule.sets}, revision = revision + 1
      WHERE id = ?1 AND revision = ?2 AND ${rule.needs}`, values);
  return [event, change];
}

/** One owner action on one order. Returns whether it happened. */
export async function transition(env, request) {
  const results = await env.DB.batch(transitionStatements(env.DB, request));
  return (results[1]?.meta?.changes || 0) === 1;
}

/** A revision as the form sent it: a whole number, or nothing at all. */
export function revisionOf(value) {
  const text = String(value ?? '');
  return /^\d{1,9}$/.test(text) ? Number(text) : null;
}
