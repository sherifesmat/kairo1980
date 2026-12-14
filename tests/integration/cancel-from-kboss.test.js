/* "Not taken", said in KBOSS (KBOSS loop PRODUCT round 45, W4).

   It takes an order out of the sales, so most of this is about what it must not do: move
   money, tell anybody, or act on a payment that is no longer as the owner was shown it. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../helpers/page-worker.js';
import { workerEnv } from '../helpers/env.js';
import { transition, transitionStatement } from '../../worker/admin/fulfilment.js';
import { REASONS } from '../../worker/commands.js';

const DOOR = 'https://kairo1980.de/api/commands/orders/cancelled';
const KEY = 'command-key-of-its-own-0123456789abcdef';
const REPORT = 'report-key-of-its-own-0123456789abcdefg';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function setUp(overrides = {}) {
  const env = workerEnv({ koshari: { price: 1450, name: 'Koshari' } },
    { REPORT_TOKEN: REPORT, COMMAND_TOKEN: KEY, COMMAND_CANCEL: 'on', ...overrides });
  env.DB._raw.exec(`INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total,
      customer_name, customer_phone, customer_address, created_at)
    VALUES ('o-1', 'KAIRO1', 'delivery', 'onsite', '[]', 2000, 2250, 'Guest Secret', '0170 5550000', 'Geheimweg 9', datetime('now')),
           ('o-2', 'KAIRO2', 'pickup', 'onsite', '[]', 1000, 1000, 'Guest Secret', NULL, NULL, datetime('now'))`);
  return env;
}
function pay(env, { id = 'pay-1', link = 'payment_id', order = 'o-1', status = 'captured', captured = true,
  amount = 2250, refunded = 0, failure = null } = {}) {
  env.DB._raw.prepare(`INSERT INTO payments (id, reference, provider, status, amount, subtotal, refunded_amount,
      order_type, lines, failure_code, payer_email, provider_order_id, created_at, updated_at, captured_at)
    VALUES (?, 'KAIRO1', 'paypal', ?, ?, ?, ?, 'delivery', '[]', ?, 'payer@secret.example', 'PP-SECRET',
            datetime('now'), datetime('now'), ${captured ? "datetime('now')" : 'NULL'})`)
    .run(id, status, amount, amount, refunded, failure);
  env.DB._raw.prepare(`UPDATE orders SET ${link} = ?, pay_method = 'online' WHERE id = ?`).run(id, order);
}
async function post(env, path, payload, key = KEY) {
  const headers = { 'Content-Type': 'application/json', ...(key === null ? {} : { Authorization: `Bearer ${key}` }) };
  const res = await worker.fetch(new Request(DOOR + path, { method: 'POST', headers, body: JSON.stringify(payload) }),
    env, { waitUntil() {} });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
}
const look = (env, orderId = 'o-1', key = KEY) => post(env, '/preview', { version: 1, orderId }, key);
const body = (over = {}) => ({ version: 1, commandId: A, orderId: 'o-1', expectedRevision: 0,
  reason: 'guest_cancelled', expectedPayment: 'none|none|2250', ...over });
const send = (env, over, key) => post(env, '', body(over), key);
const order = (env, id = 'o-1') => env.DB._raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const all = (env, table) => env.DB._raw.prepare(`SELECT * FROM ${table}`).all();
const untouched = (env) => {
  assert.equal(all(env, 'order_events').length, 0, 'an event was written');
  assert.equal(all(env, 'order_commands').length, 0, 'a receipt was written');
};
const said = ({ status, json }) => [status, json.error?.code ?? json.outcome];

test('what is looked at is what can be decided on, and the order is cancelled once', async () => {
  const env = setUp();
  pay(env);
  const seen = (await look(env)).json;
  assert.deepEqual([seen.outcome, seen.order.revision, seen.order.total], ['preview', 0, 2250]);
  assert.deepEqual(seen.payment, {
    verified: { status: 'captured', captured: true, amount: 2250, refunded: 0, currency: 'EUR', money: 'money' },
    claimed: null, state: 'captured:1:2250:0:eur:0|none|2250'
  });
  untouched(env);

  const done = await send(env, { expectedPayment: seen.payment.state });
  assert.deepEqual(said(done), [200, 'applied']);
  const [event] = all(env, 'order_events');
  assert.deepEqual([event.action, event.source, event.reason], ['cancel', 'owner_admin', REASONS.guest_cancelled]);
  assert.deepEqual(done.json.receipt, { orderId: 'o-1', action: 'cancel', reason: 'guest_cancelled',
    expectedRevision: 0, revision: 1, cancelledAt: all(env, 'order_commands')[0].at });
  // Two statements of one transaction: each reads the clock, so they may be a moment apart.
  assert.ok(Math.abs(Date.parse(event.at) - Date.parse(done.json.receipt.cancelledAt)) < 1000);
  assert.deepEqual([done.json.order.cancelled, done.json.order.revision], [true, 1]);
  assert.equal(done.json.payment.verified.refunded, 0, 'the money still held was not told');
  for (const { text } of [done, await look(env)]) {
    assert.doesNotMatch(text, /Guest Secret|0170|Geheimweg|secret|pay-1|PP-/i, 'a detail left the site');
  }

  const again = await send(env, { expectedPayment: seen.payment.state });
  assert.deepEqual(again.json.receipt, done.json.receipt);
  assert.equal(all(env, 'order_events').length, 1);
  assert.equal(order(env, 'o-2').revision, 0);
});

test('nothing but the order moves: no payment, no refund, no message, no provider asked', async (t) => {
  const env = setUp();
  pay(env);
  t.mock.method(globalThis, 'fetch', () => { throw new Error('somebody was told'); });
  const tables = env.DB._raw.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((x) => x.name);
  const snap = () => Object.fromEntries(tables.map((x) => [x, JSON.stringify(all(env, x))]));
  const [was, before] = [order(env), snap()];
  assert.equal((await send(env, { expectedPayment: 'captured:1:2250:0:eur:0|none|2250' })).json.outcome, 'applied');
  const after = snap();
  assert.deepEqual(tables.filter((x) => before[x] !== after[x]).sort(), ['order_commands', 'order_events', 'orders']);
  const is = order(env);
  assert.deepEqual(Object.keys(was).filter((k) => was[k] !== is[k]).sort(), ['cancelled_at', 'cancelled_reason', 'revision']);
});

test('a payment that changed after the owner looked stops it, though the order did not move', async () => {
  const changes = {
    'part of it went back': "UPDATE payments SET refunded_amount = 500, status = 'partially_refunded'",
    'it became another state': "UPDATE payments SET status = 'pending', captured_at = NULL",
    'it left the order': 'UPDATE orders SET payment_id = NULL',
    'another claims it': "UPDATE orders SET claimed_payment_id = 'nobody'"
  };
  for (const [what, sql] of Object.entries(changes)) {
    const env = setUp();
    pay(env);
    const { state } = (await look(env)).json.payment;
    env.DB._raw.exec(`${sql} WHERE id IN ('pay-1', 'o-1')`);
    const answer = await send(env, { expectedPayment: state });
    assert.deepEqual(said(answer), [409, 'payment_changed'], what);
    assert.notEqual(answer.json.payment.state, state);
    untouched(env);
  }
});

test('after it was cancelled, the same command still says so, with the money as it is now', async () => {
  const env = setUp();
  pay(env);
  const expectedPayment = (await look(env)).json.payment.state;
  const first = await send(env, { expectedPayment });
  env.DB._raw.exec("UPDATE payments SET refunded_amount = 2250, status = 'refunded'");
  const later = await send(env, { expectedPayment });
  assert.deepEqual(later.json.receipt, first.json.receipt);
  assert.equal(later.json.payment.verified.refunded, 2250);
  assert.ok(await transition(env, { id: 'o-1', revision: 1, action: 'restore', source: 'owner_admin' }));
  const restored = await send(env, { expectedPayment });
  assert.deepEqual([restored.json.outcome, restored.json.order.cancelled], ['applied', false]);
  assert.equal(order(env).cancelled_at, null, 'a replay cancelled it again');
});

test('an order paid back in full is not cancelled as well', async () => {
  const env = setUp();
  pay(env, { status: 'refunded', refunded: 2250 });
  const { state } = (await look(env)).json.payment;
  assert.deepEqual(said(await send(env, { expectedPayment: state })), [409, 'refunded']);
  untouched(env);
});

test('a payment known, only claimed, both, or missing is each told as what it is', async () => {
  const seen = async (...payments) => {
    const env = setUp();
    payments.forEach((p) => pay(env, p));
    return (await look(env)).json.payment;
  };
  assert.deepEqual(await seen(), { verified: null, claimed: null, state: 'none|none|2250' });
  const claim = { id: 'pay-2', link: 'claimed_payment_id' };
  const claimed = await seen(claim);
  assert.equal(claimed.verified, null, 'a claim was taken for the order\'s own payment');
  assert.equal(claimed.claimed.captured, true);
  const both = await seen({}, claim);
  assert.ok(both.verified && both.claimed);
  assert.equal((await seen({ status: 'pending', captured: false })).verified.captured, false);
  assert.equal((await seen({ status: 'failed', captured: false, failure: 'DECLINED' })).verified.money, 'none');
  assert.equal((await seen({ status: 'failed', captured: false })).verified.money, 'manual');

  const env = setUp();
  env.DB._raw.exec("UPDATE orders SET payment_id = 'gone' WHERE id = 'o-1'");
  const gone = (await look(env)).json.payment;
  assert.deepEqual([gone.verified.status, gone.verified.captured, gone.verified.money], ['missing', null, 'manual']);
  assert.equal((await send(env, { expectedPayment: gone.state })).json.outcome, 'applied');
});

test('an order that moved, was cancelled or was delivered is answered as exactly that', async () => {
  const env = setUp();
  await transition(env, { id: 'o-1', revision: 0, action: 'confirm', source: 'owner_admin' });
  assert.deepEqual(said(await send(env)), [409, 'changed']);
  assert.deepEqual(said(await send(env, { expectedRevision: 1 })), [409, 'delivered']);
  await transition(env, { id: 'o-2', revision: 0, action: 'cancel', source: 'owner_admin' });
  const two = { orderId: 'o-2', expectedPayment: 'none|none|1000' };
  assert.deepEqual(said(await send(env, two)), [409, 'changed']);
  const already = await send(env, { ...two, expectedRevision: 1 });
  assert.deepEqual([...said(already), already.json.receipt], [200, 'already', null]);
  assert.deepEqual(said(await send(env, { orderId: 'nobody' })), [404, 'unknown_order']);
  assert.deepEqual(said(await look(env, 'nobody')), [404, 'unknown_order']);
  assert.equal(all(env, 'order_commands').length, 0);
});

test('one command id means one thing, across both commands', async () => {
  const env = setUp();
  await send(env);
  for (const other of [{ orderId: 'o-2' }, { expectedRevision: 1 }, { reason: 'closed' }, { expectedPayment: 'none|none|1' }]) {
    const answer = await send(env, other);
    assert.deepEqual(said(answer), [409, 'command_reused'], JSON.stringify(other));
    assert.deepEqual([answer.json.order, answer.json.payment], [null, null]);
  }
  const deliver = (payload) => worker.fetch(new Request('https://kairo1980.de/api/commands/orders/delivered', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ version: 1, expectedRevision: 0, ...payload })
  }), env, { waitUntil() {} }).then(async (r) => ({ status: r.status, json: await r.json() }));
  assert.deepEqual(said(await deliver({ commandId: A, orderId: 'o-1' })), [409, 'command_reused']);
  assert.deepEqual(said(await deliver({ commandId: B, orderId: 'o-2' })), [200, 'applied']);
  assert.deepEqual(said(await send(env, { commandId: B, orderId: 'o-2', expectedPayment: 'none|none|1000' })), [409, 'command_reused']);
});

test('the key alone does not allow cancelling, and Delivered does not depend on the switch', async () => {
  for (const COMMAND_CANCEL of [undefined, '', 'off', 'true', 'ON']) {
    const env = setUp({ COMMAND_CANCEL });
    for (const answer of [await send(env), await look(env)]) assert.deepEqual(said(answer), [503, 'cancel_off']);
    for (const key of ['wrong', REPORT, null]) assert.deepEqual(said(await send(env, {}, key)), [401, 'unauthorised']);
    untouched(env);
  }
  const keyless = setUp({ COMMAND_TOKEN: undefined });
  assert.deepEqual(said(await send(keyless)), [503, 'commands_off']);
  const env = setUp();
  for (const key of ['wrong', REPORT, null]) assert.deepEqual(said(await look(env, 'o-1', key)), [401, 'unauthorised']);
});

test('anything but the agreed form is refused before the database is asked', async () => {
  const env = setUp();
  env.DB.batch = env.DB.prepare = () => { throw new Error('the database was asked'); };
  const { reason, ...without } = body();
  for (const payload of [without, body({ reason: 'Frau Muster rief an' }), body({ reason: 'toString' }), body({ reason: null }),
    body({ expectedPayment: '' }), body({ expectedPayment: "x' OR 1" }), body({ expectedPayment: 'a'.repeat(161) }),
    body({ note: 'x' }), body({ version: 2 }), body({ expectedRevision: '0' }), [], null]) {
    assert.deepEqual(said(await post(env, '', payload)), [400, 'bad_command'], JSON.stringify(payload));
  }
  for (const payload of [{ version: 1 }, { version: 1, orderId: 'a b' }, body()]) {
    assert.deepEqual(said(await post(env, '/preview', payload)), [400, 'bad_command']);
  }
});

test('an order whose guest was erased keeps no reason; the receipt keeps the code', async () => {
  const env = setUp();
  env.DB._raw.exec("UPDATE orders SET details_purged_at = datetime('now') WHERE id = 'o-1'");
  assert.equal((await send(env)).json.outcome, 'applied');
  assert.equal(all(env, 'order_events')[0].reason, null);
  assert.equal(all(env, 'order_commands')[0].reason_code, 'guest_cancelled');
});

test('every reason is known to the database in the same words, and no other is let past', async () => {
  for (const reason of Object.keys(REASONS)) {
    const env = setUp();
    assert.equal((await send(env, { reason })).json.outcome, 'applied', reason);
    assert.equal(order(env).cancelled_reason, REASONS[reason]);
  }
  const env = setUp();
  const receipt = env.DB.prepare(`INSERT INTO order_commands
      (command_id, order_id, action, expected_revision, revision, at, reason_code, expected_payment)
    VALUES (?1, 'o-1', 'cancel', 0, 1, ${NOW}, 'closed', 'none|none|2250')`).bind(A);
  for (const reason of ['Frau Muster rief an', null, REASONS.other]) {
    await assert.rejects(env.DB.batch([receipt, transitionStatement(env.DB,
      { id: 'o-1', revision: 0, action: 'cancel', source: 'owner_admin', reason })]), /something else/);
  }
  untouched(env);
});

test('a cancel receipt without its reason or what was shown is refused, as is a confirm with one', () => {
  const env = setUp();
  for (const [action, reason, shown] of [['cancel', null, 'x'], ['cancel', 'closed', null], ['cancel', 'why', 'x'],
    ['confirm', 'closed', null], ['confirm', null, 'x'], ['retract', null, 'x'], ['restore', null, null],
    ['restore', 'closed', 'x'], ['undo', null, null]]) {
    assert.throws(() => env.DB._raw.prepare(`INSERT INTO order_commands
        (command_id, order_id, action, expected_revision, revision, at, reason_code, expected_payment)
      VALUES (?, 'o-1', ?, 0, 1, ${NOW}, ?, ?)`).run(A, action, reason, shown), /CHECK/, `${action} ${reason} ${shown}`);
  }
});

test('Delivered and Not taken at once: exactly one of them is applied', async () => {
  const env = setUp();
  const deliver = worker.fetch(new Request('https://kairo1980.de/api/commands/orders/delivered', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ version: 1, commandId: B, orderId: 'o-1', expectedRevision: 0 })
  }), env, { waitUntil() {} }).then((r) => r.json());
  const answers = [(await send(env)).json, await deliver];
  assert.deepEqual(answers.map((a) => a.outcome).sort(), ['applied', 'refused']);
  assert.equal(all(env, 'order_events').length, 1);
});

test('migration 0012 names no table but its own', () => {
  const sql = readFileSync(new URL('../../migrations/0012_cancelling_from_kboss.sql', import.meta.url), 'utf8').replace(/--.*/g, '');
  assert.doesNotMatch(sql, /(UPDATE|DELETE FROM|ALTER TABLE|INSERT INTO|DROP TABLE)\s+(orders|order_events|payments|payment_events)\b/i);
});
