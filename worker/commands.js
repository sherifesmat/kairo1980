/* Commands from KBOSS: the owner's work on an order, done there instead of in /admin
   (KBOSS loop PRODUCT round 40, W3). One command exists: "delivered, or handed over".
   ---------------------------------------------------------------------------
   This site stays the authority. KBOSS names the order, the revision its owner was looking
   at and an id for the press; the database decides, under the triggers /admin answers to
   (migration 0009), and the answer is read back from it in the same transaction.

   Its key is its own. REPORT_TOKEN reads and can never write; COMMAND_TOKEN writes and
   opens no report. Without a proper key of its own this door is shut, so deploying it
   opens nothing. */

import { transitionStatement, DB_NOW, NEEDS } from './admin/fulfilment.js';

const MAX_BYTES = 1024;
const SHORTEST_KEY = 32;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const KEYS = ['commandId', 'expectedRevision', 'orderId', 'version'];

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
async function boundedText(request) {
  const reader = request.body?.getReader();
  if (!reader) return '';
  const bytes = new Uint8Array(MAX_BYTES);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (length + value.length > MAX_BYTES) {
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

async function commandIn(request) {
  const type = (request.headers.get('content-type') || '').toLowerCase().replace(/\s/g, '');
  if (type !== 'application/json' && type !== 'application/json;charset=utf-8') return null;
  const text = await boundedText(request);
  if (!text) return null;
  let body;
  try { body = JSON.parse(text); } catch { return null; }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  if (Object.keys(body).sort().join() !== KEYS.join()) return null;
  const { version, commandId, orderId, expectedRevision } = body;
  if (version !== 1) return null;
  if (typeof commandId !== 'string' || !UUID.test(commandId)) return null;
  if (typeof orderId !== 'string' || !/^[\w-]{1,64}$/.test(orderId)) return null;
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0 || expectedRevision > 999999999) return null;
  return { commandId, orderId, expectedRevision };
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

/** "Delivered", from KBOSS. The caller has checked the key. Returns `{status, body}`.
 *
 *  In this order: a command id that did something answers with exactly that, or is refused
 *  if it is now said about something else; then an order that moved; then one that was
 *  already confirmed by another press. */
export async function delivered(request, env) {
  const command = await commandIn(request);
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

  const order = row.id === null ? null : {
    id: row.id,
    cancelled: !!row.cancelled_at,
    fulfilled: !!row.fulfilment_source,
    fulfilmentSource: row.fulfilment_source || null,
    fulfilmentConfirmedAt: row.fulfilment_confirmed_at || null,
    fulfilmentActor: row.fulfilment_source ? (row.last_actor || null) : null,
    revision: row.revision
  };
  const facts = { commandId, order, receipt: null, readAt: row.read_at };

  if (row.c_order !== null) {
    if (row.c_order !== orderId || row.c_expected !== expectedRevision) {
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
