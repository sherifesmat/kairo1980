/* Commands from KBOSS: the owner's work on an order, done there instead of in /admin
   (KBOSS loop PRODUCT rounds 40, 45 and 48). Four commands exist: "delivered, or handed
   over", "not taken", which cancels the order, and the way back from each of them. The
   settings are changed next door, in worker/setting-commands.js.
   ---------------------------------------------------------------------------
   This site stays the authority. KBOSS names the order, the revision its owner was looking
   at and an id for the press; the database decides, under the triggers /admin answers to
   (migration 0009), and the answer is read back from it in the same transaction.

   Its key is its own. REPORT_TOKEN reads and can never write; COMMAND_TOKEN writes and
   opens no report. Without a proper key of its own this door is shut, so deploying it
   opens nothing.

   Cancelling takes an order out of the sales, so the key alone does not allow it: the owner
   switches it on as well (COMMAND_CANCEL = 'on'). It moves no money and tells nobody, not
   the guest, not the kitchen and not the payment provider.

   The two ways back need a switch of their own (COMMAND_UNDO = 'on'); putting a cancelled
   order back brings its sale back, so it needs the cancelling switch too. */

import { transitionStatement, DB_NOW, NEEDS } from './admin/fulfilment.js';
import { moneyState, NO_CHARGE_SQL } from './payments/store.js';
import { REFUNDS_JSON, REFUNDS_COMPLETE } from './payments/refunds.js';

const MAX_BYTES = 1024;
const SHORTEST_KEY = 32;
/** Why an order was not taken: the only reasons KBOSS can send, and the words the order keeps.
 *  Fixed, because a sentence somebody typed could name the guest. The database knows the same
 *  words (migration 0012) and refuses any other beside a receipt. */
export const REASONS = {
  guest_cancelled: 'The guest cancelled.',
  closed: 'We were closed.',
  unreachable: 'The guest could not be reached.',
  duplicate: 'It was ordered twice.',
  other: 'Another reason.'
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The key this door answers to, or null while it has none worth having. A key that is
 *  also the report's would turn a reader into a writer by a slip of the configuration. */
export function commandKey(env) {
  const key = env.COMMAND_TOKEN;
  if (typeof key !== 'string' || key.length < SHORTEST_KEY || key === env.REPORT_TOKEN) return null;
  return key;
}

/** Every answer of this door says which door it is: a refusal from something in between
 *  (a proxy, an error page) carries a status too, and must not be taken for ours. */
export function refusal(status, code, message, facts = {}) {
  return { status, body: { version: 1, outcome: 'refused', error: { code, message }, ...facts } };
}

/** The body, read no further than it may be long. Null when it is too long or not UTF-8. */
async function boundedText(request, most) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const bytes = new Uint8Array(most);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > most) {
      await reader.cancel().catch(() => {});
      return null;
    }
    bytes.set(value, length);
    length += value.length;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length));
  } catch {
    return null;
  }
}

export const isUuid = (v) => typeof v === 'string' && UUID.test(v);
const isOrderId = (v) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);
const isRevision = (v) => Number.isInteger(v) && v >= 0 && v <= 999999999;

const PREVIEW = { orderId: isOrderId };
const WITH_REFUNDS = { refunds: (v) => v === true };
const CONFIRM = { ...PREVIEW, commandId: isUuid, expectedRevision: isRevision };
const RESTORE = {
  ...CONFIRM,
  expectedPayment: (v) => typeof v === 'string' && /^[a-z0-9:|_-]{1,160}$/.test(v)
};
const CANCEL = { ...RESTORE, reason: (v) => typeof v === 'string' && Object.hasOwn(REASONS, v) };

/** The body when it has exactly these fields, each as it must be; otherwise null. `may` are
 *  fields that can be left out. */
export async function commandIn(request, fields, most = MAX_BYTES, may = {}) {
  const type = (request.headers.get('content-type') || '').toLowerCase().replace(/\s/g, '');
  if (type !== 'application/json' && type !== 'application/json;charset=utf-8') return null;
  const text = await boundedText(request, most);
  if (!text) return null;
  let body;
  try { body = JSON.parse(text); } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const given = Object.entries(may).filter(([name]) => Object.hasOwn(body, name));
  const all = { ...fields, ...Object.fromEntries(given) };
  if (Object.keys(body).sort().join() !== [...Object.keys(all), 'version'].sort().join()) return null;
  if (body.version !== 1) return null;
  return Object.entries(all).every(([name, fits]) => fits(body[name])) ? body : null;
}

/* The receipt, only while the order stands where the owner saw it and can be confirmed.
   An order's revision only ever grows, so an old receipt can never make the second
   statement run again: the revision it names has passed, also after a later retraction. */
const receiptStatement = (db, { commandId, orderId, expectedRevision }) => db.prepare(
  `INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at)
   SELECT ?1, id, 'confirm', revision, revision + 1, ${DB_NOW}
     FROM orders
    WHERE id = ?2 AND revision = ?3 AND ${NEEDS.confirm}
      AND NOT EXISTS (SELECT 1 FROM order_commands WHERE command_id = ?1)`
).bind(commandId, orderId, expectedRevision);

/* One row whatever is there: the command's receipt with its event, and the order as it
   stands now, on the database's clock. No guest detail is read. */
const readBack = (db, { commandId, orderId }) => db.prepare(
  `SELECT c.order_id AS c_order, c.action AS c_action, c.expected_revision AS c_expected,
          c.revision AS c_revision, e.at AS c_at,
          o.id, o.revision, o.cancelled_at, o.fulfilment_source, o.fulfilment_confirmed_at,
          (SELECT x.actor FROM order_events x
            WHERE x.order_id = o.id AND x.revision = o.revision) AS last_actor,
          ${DB_NOW} AS read_at
     FROM (SELECT 1) AS one
     LEFT JOIN order_commands c ON c.command_id = ?1
     LEFT JOIN order_events e ON e.order_id = c.order_id AND e.revision = c.revision
     LEFT JOIN orders o ON o.id = ?2`
).bind(commandId, orderId);

const orderAsItStands = (row) => (row.id === null ? null : {
  id: row.id,
  cancelled: !!row.cancelled_at,
  fulfilled: !!row.fulfilment_source,
  fulfilmentSource: row.fulfilment_source || null,
  fulfilmentConfirmedAt: row.fulfilment_confirmed_at || null,
  fulfilmentActor: row.fulfilment_source ? (row.last_actor || null) : null,
  revision: row.revision
});

/** "Delivered", from KBOSS. The caller has checked the key. Returns `{status, body}`.
 *
 *  In this order: a command id that did something answers with exactly that, or is refused
 *  if it is now said about something else; then an order that moved; then one that was
 *  already confirmed by another press. */
export async function delivered(request, env) {
  const command = await commandIn(request, CONFIRM);
  if (!command) return refusal(400, 'bad_command', 'The command is not in the agreed form.');
  const { commandId, orderId, expectedRevision } = command;

  const results = await env.DB.batch([
    receiptStatement(env.DB, command),
    transitionStatement(env.DB, {
      id: orderId, revision: expectedRevision, action: 'confirm', source: 'owner_admin', command: commandId
    }),
    readBack(env.DB, command)
  ]);
  const row = results[2].results[0];

  const order = orderAsItStands(row);
  const facts = { commandId, order, receipt: null, readAt: row.read_at };

  if (row.c_order !== null) {
    if (row.c_order !== orderId || row.c_action !== 'confirm' || row.c_expected !== expectedRevision) {
      return refusal(409, 'command_reused', 'This command was already used for something else.',
        { ...facts, order: null });
    }
    return { status: 200, body: { version: 1, outcome: 'applied', ...facts, receipt: {
      orderId: row.c_order, action: row.c_action, expectedRevision: row.c_expected,
      revision: row.c_revision, confirmedAt: row.c_at
    } } };
  }
  if (!order) return refusal(404, 'unknown_order', 'There is no such order.', facts);
  if (order.revision !== expectedRevision || order.cancelled) {
    return refusal(409, 'changed', 'The order changed meanwhile. Nothing was written.', facts);
  }
  if (order.fulfilled) return { status: 200, body: { version: 1, outcome: 'already', ...facts } };
  throw new Error('a command that could be applied was not');
}

/** Cancelling is allowed only where the owner switched it on. */
export const cancelIsOn = (env) => env.COMMAND_CANCEL === 'on';
/** And so are the two ways back. */
export const undoIsOn = (env) => env.COMMAND_UNDO === 'on';

/* The payment as the owner is shown it, in one line the database can compare: for the
   payment verified to be for this order, then for one a browser only claimed, then the
   order's own total. A payment can change without the order's revision moving, so the
   revision alone does not say that what the owner saw still holds. No provider's id. */
const paymentLine = (column) => `CASE WHEN o.${column} IS NULL THEN 'none' ELSE COALESCE((
  SELECT status || ':' || (captured_at IS NOT NULL) || ':' || amount || ':' || refunded_amount
         || ':' || lower(currency) || ':' || ${NO_CHARGE_SQL}
    FROM payments WHERE id = o.${column}), 'missing') END`;
const PAYMENT_STATE = `(${paymentLine('payment_id')} || '|' || ${paymentLine('claimed_payment_id')} || '|' || o.total)`;

/* All of it went back already: that order is not a sale, and there is nothing to cancel. */
const ALL_RETURNED = `EXISTS (SELECT 1 FROM payments r WHERE r.id = o.payment_id
  AND (r.status = 'refunded' OR (r.captured_at IS NOT NULL AND r.refunded_amount >= r.amount)))`;

const paymentJson = (column) => `CASE WHEN o.${column} IS NULL THEN NULL ELSE COALESCE((
  SELECT json_object('status', status, 'captured_at', captured_at, 'amount', amount,
                     'refunded', refunded_amount, 'currency', currency, 'failure_code', failure_code)
    FROM payments WHERE id = o.${column}), '{}') END`;

/* Whether every refund of the order's payment is known with its day. Taking the sale out, or
   bringing it back, moves each refund's own day too, so both need all of them. */
const REFUNDS_TOLD = `COALESCE((SELECT ${REFUNDS_COMPLETE} FROM payments p WHERE p.id = o.payment_id), 1)`;
/* The payment and its refunds in one line: whether all are known, and how many there are. A
   refund is never changed or deleted (migration 0013), so as many are the very same ones. */
const MONEY_STATE = `(${PAYMENT_STATE} || '|r' || ${REFUNDS_TOLD} || ':' || (
  SELECT COUNT(*) FROM payment_refunds WHERE payment_id = o.payment_id))`;
const saysRefunds = (state) => /\|r[01]:\d+$/.test(state);

/* The order and its money as they stand, in one row, on the database's clock. */
const cancelReadBack = (db, orderId, commandId) => db.prepare(
  `SELECT c.order_id AS c_order, c.action AS c_action, c.expected_revision AS c_expected,
          c.revision AS c_revision, c.reason_code AS c_reason, c.expected_payment AS c_payment,
          c.at AS c_at,
          o.id, o.revision, o.cancelled_at, o.fulfilment_source, o.created_at, o.total, o.pay_method,
          ${paymentJson('payment_id')} AS verified, ${paymentJson('claimed_payment_id')} AS claimed,
          CASE WHEN o.id IS NOT NULL THEN ${PAYMENT_STATE} END AS payment_state,
          CASE WHEN o.id IS NOT NULL THEN ${MONEY_STATE} END AS money_state,
          ${ALL_RETURNED} AS all_returned, ${DB_NOW} AS read_at,
          (SELECT ${REFUNDS_JSON} FROM payments p WHERE p.id = o.payment_id) AS refunds,
          ${REFUNDS_TOLD} AS refunds_complete,
          strftime('%Y-%m-%dT%H:%M:%fZ', o.created_at) AS placed_at
     FROM (SELECT 1) AS one
     LEFT JOIN order_commands c ON c.command_id = ?2
     LEFT JOIN orders o ON o.id = ?1`
).bind(orderId, commandId);

/* What this site knows of one payment. `missing` is an order that names a payment which is
   not there: unknown, never "nothing was paid". */
function paymentFacts(text) {
  if (text === null) return null;
  const p = JSON.parse(text);
  if (!p.status) {
    return { status: 'missing', captured: null, amount: null, refunded: null, currency: null, money: 'manual' };
  }
  return { status: p.status, captured: p.captured_at !== null, amount: p.amount, refunded: p.refunded,
    currency: p.currency, money: moneyState(p) };
}

function cancelFacts(row) {
  if (row.id === null) return { order: null, payment: null, readAt: row.read_at };
  return {
    order: {
      id: row.id,
      revision: row.revision,
      cancelled: !!row.cancelled_at,
      fulfilled: !!row.fulfilment_source,
      placedAt: row.placed_at,
      total: row.total,
      payMethod: row.pay_method
    },
    // Apart, because only the first is known to be for this order.
    payment: { verified: paymentFacts(row.verified), claimed: paymentFacts(row.claimed), state: row.payment_state },
    readAt: row.read_at
  };
}

/* The same with each refund and its day, and `payment.state` saying them too. */
function moneyFacts(row) {
  const facts = cancelFacts(row);
  if (!facts.order) return { ...facts, refunds: null };
  facts.payment.state = row.money_state;
  return { ...facts, refunds: { complete: !!row.refunds_complete, items: JSON.parse(row.refunds || '[]') } };
}

/** How an order and its payment stand, for the owner to look at before deciding. Writes
 *  nothing. `payment.state` comes back with the decision. Asked with `refunds: true`, it shows
 *  every refund as well and binds the decision to them; asked without, as KBOSS did before, it
 *  answers in the words of then. */
export async function cancelPreview(request, env) {
  const asked = await commandIn(request, PREVIEW, MAX_BYTES, WITH_REFUNDS);
  if (!asked) return refusal(400, 'bad_command', 'The question is not in the agreed form.');
  const { results } = await cancelReadBack(env.DB, asked.orderId, '').all();
  const facts = (asked.refunds ? moneyFacts : cancelFacts)(results[0]);
  if (!facts.order) return refusal(404, 'unknown_order', 'There is no such order.', facts);
  const unclear = asked.refunds ? { unclear: facts.refunds.complete ? null : 'refunds_unresolved' } : {};
  return { status: 200, body: { version: 1, outcome: 'preview', ...facts, ...unclear } };
}

const cancelReceipt = (db, { commandId, orderId, expectedRevision, reason, expectedPayment }) => db.prepare(
  `INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at,
                               reason_code, expected_payment)
   SELECT ?1, o.id, 'cancel', o.revision, o.revision + 1, ${DB_NOW}, ?4, ?5
     FROM orders o
    WHERE o.id = ?2 AND o.revision = ?3 AND o.cancelled_at IS NULL AND o.fulfilment_source IS NULL
      AND NOT ${ALL_RETURNED} AND ${REFUNDS_TOLD}
      AND ${saysRefunds(expectedPayment) ? MONEY_STATE : PAYMENT_STATE} = ?5
      AND NOT EXISTS (SELECT 1 FROM order_commands WHERE command_id = ?1)`
).bind(commandId, orderId, expectedRevision, reason, expectedPayment);

/** "Not taken", from KBOSS. The caller has checked the key and the switch.
 *
 *  Precedence as for `delivered`: what this very command did, or that its id was used for
 *  something else; then an order that moved; then one that is already cancelled, was
 *  delivered, or was paid back; last, a payment that is no longer as the owner was shown. */
export async function cancelled(request, env) {
  const command = await commandIn(request, CANCEL);
  if (!command) return refusal(400, 'bad_command', 'The command is not in the agreed form.');
  const { commandId, orderId, expectedRevision, reason, expectedPayment } = command;
  const withRefunds = saysRefunds(expectedPayment);

  const results = await env.DB.batch([
    cancelReceipt(env.DB, command),
    transitionStatement(env.DB, {
      id: orderId, revision: expectedRevision, action: 'cancel', source: 'owner_admin',
      reason: REASONS[reason], command: commandId
    }),
    cancelReadBack(env.DB, orderId, commandId)
  ]);
  const row = results[2].results[0];
  const facts = { commandId, ...(withRefunds ? moneyFacts : cancelFacts)(row), receipt: null };
  const no = (code, message) => refusal(409, code, message, facts);

  if (row.c_order !== null) {
    const same = row.c_order === orderId && row.c_action === 'cancel' && row.c_expected === expectedRevision
      && row.c_reason === reason && row.c_payment === expectedPayment;
    if (!same) {
      return refusal(409, 'command_reused', 'This command was already used for something else.',
        { ...facts, order: null, payment: null, ...(withRefunds ? { refunds: null } : {}) });
    }
    return { status: 200, body: { version: 1, outcome: 'applied', ...facts, receipt: {
      orderId: row.c_order, action: 'cancel', reason: row.c_reason, expectedRevision: row.c_expected,
      revision: row.c_revision, cancelledAt: row.c_at
    } } };
  }
  if (!facts.order) return refusal(404, 'unknown_order', 'There is no such order.', facts);
  if (facts.order.revision !== expectedRevision) return no('changed', 'The order changed meanwhile. Nothing was written.');
  if (facts.order.cancelled) return { status: 200, body: { version: 1, outcome: 'already', ...facts } };
  if (facts.order.fulfilled) return no('delivered', 'The order was delivered. Nothing was written.');
  if (row.all_returned) return no('refunded', 'The whole payment was returned. Nothing was written.');
  const moved = facts.payment.state !== expectedPayment;
  // A KBOSS from before refunds had days knows only "changed", so it hears that where it is true.
  if (!row.refunds_complete && (withRefunds || !moved)) return no('refunds_unresolved', UNCLEAR.refunds_unresolved);
  if (moved) {
    return no('payment_changed', 'The payment changed meanwhile. Nothing was written.');
  }
  throw new Error('a command that could be applied was not');
}

/* --- the two ways back --------------------------------------------------- */

const backReceipt = (db, { commandId, orderId, expectedRevision, expectedPayment = null }, action, also = '') => db.prepare(
  `INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at,
                               reason_code, expected_payment)
   SELECT ?1, o.id, '${action}', o.revision, o.revision + 1, ${DB_NOW}, NULL, ?4
     FROM orders o
    WHERE o.id = ?2 AND o.revision = ?3 AND ${NEEDS[action]} ${also}
      AND NOT EXISTS (SELECT 1 FROM order_commands WHERE command_id = ?1)`
).bind(commandId, orderId, expectedRevision, expectedPayment);

/** Why this order's money is too unclear to say what putting it back would do; null if it is
 *  clear. Money that went back with its days known is clear: it stays gone. */
function unclear({ payment: { verified, claimed }, refunds }) {
  if (!refunds.complete) return 'refunds_unresolved';
  if (claimed && claimed.money !== 'none') return 'payment_unclear';
  if (verified && verified.money === 'manual' && !['refunded', 'partially_refunded'].includes(verified.status)) {
    return 'payment_unclear';
  }
  return null;
}
const UNCLEAR = {
  refunds_unresolved: 'Not every refund of this payment is known. Nothing was written.',
  payment_unclear: 'What was paid for this order is not certain. Nothing was written.'
};

/** A cancelled order and its money, for the owner to look at before putting it back. */
export async function restorePreview(request, env) {
  const asked = await commandIn(request, PREVIEW);
  if (!asked) return refusal(400, 'bad_command', 'The question is not in the agreed form.');
  const { results } = await cancelReadBack(env.DB, asked.orderId, '').all();
  const facts = moneyFacts(results[0]);
  if (!facts.order) return refusal(404, 'unknown_order', 'There is no such order.', facts);
  return { status: 200, body: { version: 1, outcome: 'preview', ...facts, unclear: unclear(facts) } };
}

/** "Put it back", from KBOSS: the order counts again. Nobody is told, no money moves, and what
 *  was paid back stays paid back. Precedence as for `cancelled`. */
export async function restored(request, env) {
  const command = await commandIn(request, RESTORE);
  if (!command) return refusal(400, 'bad_command', 'The command is not in the agreed form.');
  const { commandId, orderId, expectedRevision, expectedPayment } = command;

  // Asked first, because whether the money is clear is judged here and not in SQL. The database
  // compares the very line that was judged again, so nothing can have moved in between.
  const seen = moneyFacts((await cancelReadBack(env.DB, orderId, commandId).all()).results[0]);
  const clear = !!seen.order && !unclear(seen) && seen.payment.state === expectedPayment;
  const results = await env.DB.batch([
    backReceipt(env.DB, command, 'restore',
      `AND ${clear ? '1' : '0'} = 1 AND ${MONEY_STATE} = ?4`),
    transitionStatement(env.DB, {
      id: orderId, revision: expectedRevision, action: 'restore', source: 'owner_admin', command: commandId
    }),
    cancelReadBack(env.DB, orderId, commandId)
  ]);
  const row = results[2].results[0];
  const facts = { commandId, ...moneyFacts(row), receipt: null };
  const no = (code, message) => refusal(409, code, message, facts);

  if (row.c_order !== null) {
    const same = row.c_order === orderId && row.c_action === 'restore' && row.c_expected === expectedRevision
      && row.c_payment === expectedPayment;
    if (!same) {
      return refusal(409, 'command_reused', 'This command was already used for something else.',
        { ...facts, order: null, payment: null, refunds: null });
    }
    return { status: 200, body: { version: 1, outcome: 'applied', ...facts, receipt: {
      orderId: row.c_order, action: 'restore', expectedRevision: row.c_expected, revision: row.c_revision, at: row.c_at
    } } };
  }
  if (!facts.order) return refusal(404, 'unknown_order', 'There is no such order.', facts);
  if (facts.order.revision !== expectedRevision) return no('changed', 'The order changed meanwhile. Nothing was written.');
  if (!facts.order.cancelled) return { status: 200, body: { version: 1, outcome: 'already', ...facts } };
  const why = unclear(facts);
  if (why) return no(why, UNCLEAR[why]);
  return no('payment_changed', 'The payment changed meanwhile. Nothing was written.');
}

/** "Not delivered after all", from KBOSS: the confirmation is taken back and the order is open
 *  again, whoever confirmed it. No figure moves. */
export async function retracted(request, env) {
  const command = await commandIn(request, CONFIRM);
  if (!command) return refusal(400, 'bad_command', 'The command is not in the agreed form.');
  const { commandId, orderId, expectedRevision } = command;

  const results = await env.DB.batch([
    backReceipt(env.DB, command, 'retract'),
    transitionStatement(env.DB, {
      id: orderId, revision: expectedRevision, action: 'retract', source: 'owner_admin', command: commandId
    }),
    readBack(env.DB, command)
  ]);
  const row = results[2].results[0];
  const order = orderAsItStands(row);
  const facts = { commandId, order, receipt: null, readAt: row.read_at };

  if (row.c_order !== null) {
    if (row.c_order !== orderId || row.c_action !== 'retract' || row.c_expected !== expectedRevision) {
      return refusal(409, 'command_reused', 'This command was already used for something else.',
        { ...facts, order: null });
    }
    return { status: 200, body: { version: 1, outcome: 'applied', ...facts, receipt: {
      orderId: row.c_order, action: 'retract', expectedRevision: row.c_expected, revision: row.c_revision, at: row.c_at
    } } };
  }
  if (!order) return refusal(404, 'unknown_order', 'There is no such order.', facts);
  if (order.revision !== expectedRevision || order.cancelled) {
    return refusal(409, 'changed', 'The order changed meanwhile. Nothing was written.', facts);
  }
  if (!order.fulfilled) return { status: 200, body: { version: 1, outcome: 'already', ...facts } };
  throw new Error('a command that could be applied was not');
}
