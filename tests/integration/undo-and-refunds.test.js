/* The two ways back from KBOSS, and every refund on its own day (KBOSS loop PRODUCT round 48).

   A refund lost, counted twice or guessed at is a wrong figure in the books; an order put
   back while its money is unclear is another. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv, fakePayPal, refundEvent, webhookHeaders } from '../helpers/env.js';
import { transition } from '../../worker/admin/fulfilment.js';

const KEY = 'command-key-of-its-own-0123456789abcdef';
const REPORT = 'report-key-of-its-own-0123456789abcdefg';
let count = 0;
const uuid = () => `${String(count += 1).padStart(8, '0')}-2222-4222-8222-222222222222`;

function setUp(t, overrides = {}) {
  const env = workerEnv({ koshari: { price: 1450, name: 'Koshari' } },
    { REPORT_TOKEN: REPORT, COMMAND_TOKEN: KEY, COMMAND_CANCEL: 'on', COMMAND_UNDO: 'on', ...overrides });
  env.DB._raw.exec(`INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, customer_name, created_at)
    VALUES ('o-1', 'KAIRO1', 'pickup', 'online', '[]', 2200, 2200, 'Guest Secret', '2026-11-27 17:05:00'),
           ('o-2', 'KAIRO2', 'pickup', 'onsite', '[]', 1000, 1000, 'Guest Secret', datetime('now'))`);
  const paypal = fakePayPal({ '/v1/notifications/verify-webhook-signature': () => ({ verification_status: 'SUCCESS' }) });
  t.after(() => paypal.restore());
  return env;
}
function pay(env, { id = 'pay-1', link = 'payment_id', order = 'o-1', status = 'captured', refunded = 0, amount = 2200 } = {}) {
  const captured = !['created', 'approved', 'pending', 'failed'].includes(status);
  env.DB._raw.prepare(`INSERT INTO payments (id, reference, provider, status, amount, subtotal, refunded_amount, order_type,
      lines, provider_order_id, capture_id, created_at, updated_at, captured_at)
    VALUES (?, 'KAIRO1', 'paypal', ?, ?, ?, ?, 'pickup', '[]', 'PP-1', 'CAP-1', datetime('now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
      ${captured ? "'2026-11-27T17:05:00.000Z'" : 'NULL'})`).run(id, status, amount, amount, refunded);
  if (order) env.DB._raw.prepare(`UPDATE orders SET ${link} = ? WHERE id = ?`).run(id, order);
}
const call = async (env, path, init) => {
  const res = await worker.fetch(new Request(`https://kairo1980.de${path}`, init), env, { waitUntil() {} });
  return { status: res.status, json: await res.json() };
};
const post = (env, path, payload) => call(env, `/api/commands/orders/${path}`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
  body: JSON.stringify({ version: 1, ...payload })
});
const hook = (env, event) => call(env, '/api/webhooks/paypal', {
  method: 'POST', headers: webhookHeaders(), body: JSON.stringify(event)
});
const report = async (env, from = '2026-11-27', to = from) => (await call(env, `/api/reports/orders?from=${from}&to=${to}`,
  { headers: { Authorization: `Bearer ${REPORT}` } })).json;
const said = ({ status, json }) => [status, json.error?.code ?? json.outcome];
const all = (env, table) => env.DB._raw.prepare(`SELECT * FROM ${table}`).all();
const payment = (env, id = 'pay-1') => {
  const p = env.DB._raw.prepare('SELECT * FROM payments WHERE id = ?').get(id);
  return [p.status, p.refunded_amount];
};
const problems = (env) => all(env, 'payment_refund_problems').map((p) => p.code);
const cancel = (env, id = 'o-1') => transition(env, { id, revision: 0, action: 'cancel', source: 'owner_admin', reason: 'x' });

/* --- refunds -------------------------------------------------------------- */

test('a refund keeps its amount and its own day, whoever told it and however often', async (t) => {
  const env = setUp(t);
  pay(env);
  const soup = { paymentId: 'pay-1', refundId: 'REF-1', amount: 650, at: '2026-11-28T11:00:00Z' };
  assert.equal((await hook(env, refundEvent({ id: 'WH-1', ...soup }))).status, 200);
  assert.equal((await hook(env, refundEvent({ id: 'WH-1', ...soup }))).json.duplicate, true);
  // The same refund under another message, found by the capture alone.
  assert.equal((await hook(env, refundEvent({ id: 'WH-2', ...soup, paymentId: null }))).status, 200);
  assert.deepEqual([payment(env), problems(env)], [['partially_refunded', 650], []]);

  const body = await report(env);
  const [order] = body.orders;
  assert.deepEqual([order.money.refunded, order.refunds.complete], [650, true]);
  assert.deepEqual(order.refunds.items.map(({ key, ...x }) => [key.length, x]), [[36, { amount: 650, at: '2026-11-28T11:00:00.000Z' }]]);
  assert.doesNotMatch(JSON.stringify(body.orders[0].refunds), /REF-1|CAP-1|WH-/);

  await hook(env, refundEvent({ id: 'WH-3', paymentId: 'pay-1', refundId: 'REF-2', amount: 1550, at: '2026-12-02T11:00:00+01:00' }));
  assert.deepEqual(payment(env), ['refunded', 2200]);
  assert.deepEqual((await report(env)).orders[0].refunds.items.map((r) => r.at), ['2026-11-28T11:00:00.000Z', '2026-12-02T10:00:00.000Z']);
});

test('two refunds at once are two refunds', async (t) => {
  const env = setUp(t);
  pay(env);
  await Promise.all(['A', 'B', 'C'].map((x, i) => hook(env,
    refundEvent({ id: `WH-${x}`, refundId: `REF-${x}`, paymentId: 'pay-1', amount: 100 * (i + 1) }))));
  assert.deepEqual([payment(env), all(env, 'payment_refunds').length], [['partially_refunded', 600], 3]);
});

test('what is not plainly a refund is written down, never guessed at', async (t) => {
  const cases = [
    [{ amount: null }, 'bad_refund'], [{ amount: 0 }, 'bad_refund'], [{ currency: 'USD' }, 'bad_refund'],
    [{ at: 'yesterday' }, 'bad_refund'], [{ at: '2026-12-01T10:00:00' }, 'bad_refund'], [{ at: '2099-01-01T00:00:00Z' }, 'bad_refund'],
    [{ amount: 2201 }, 'too_much'], [{ status: 'PENDING' }, 'not_completed'],
    [{ type: 'PAYMENT.CAPTURE.REVERSED' }, 'reversed']
  ];
  for (const [over, code] of cases) {
    const env = setUp(t);
    pay(env);
    assert.equal((await hook(env, refundEvent({ paymentId: 'pay-1', ...over }))).status, 200, code);
    assert.deepEqual([payment(env), problems(env)], [['captured', 0], [code]], JSON.stringify(over));
    assert.deepEqual((await report(env)).orders[0].refunds, { complete: false, items: [] }, code);
  }
  const env = setUp(t);
  await hook(env, refundEvent({ paymentId: 'nobody', captureId: 'CAP-9' }));
  const body = await report(env, '2020-01-01');
  assert.deepEqual([problems(env), body.refundNews], [['unknown_payment'], { complete: true, orders: [], unmatched: 1 }]);
});

test('the same refund told with another amount is a contradiction, and the first stays', async (t) => {
  const env = setUp(t);
  pay(env);
  await hook(env, refundEvent({ id: 'WH-1', paymentId: 'pay-1', amount: 650 }));
  await hook(env, refundEvent({ id: 'WH-2', paymentId: 'pay-1', amount: 700 }));
  assert.deepEqual([payment(env), problems(env)], [['partially_refunded', 650], ['conflict']]);
  assert.equal((await report(env)).orders[0].refunds.complete, false);
});

test('a crash before it is written down: the provider is not told "received", and the next try counts', async (t) => {
  const env = setUp(t);
  pay(env);
  const batch = env.DB.batch;
  env.DB.batch = async () => { throw new Error('D1 went away'); };
  const event = refundEvent({ paymentId: 'pay-1', amount: 650 });
  assert.equal((await hook(env, event)).status, 500);
  assert.equal(all(env, 'payment_events').length, 0, 'acknowledged although nothing was kept');
  env.DB.batch = batch;
  assert.equal((await hook(env, event)).status, 200);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
});

test('a refund that overtakes its own capture is asked for again, and explains itself', async (t) => {
  const env = setUp(t);
  pay(env, { status: 'approved' });
  const event = refundEvent({ paymentId: 'pay-1', amount: 650 });
  assert.equal((await hook(env, event)).status, 503);
  env.DB._raw.exec("UPDATE payments SET status = 'captured', captured_at = '2026-11-27T17:05:00.000Z'");
  assert.equal((await hook(env, event)).status, 200);
  assert.deepEqual([payment(env), problems(env)], [['partially_refunded', 650], ['not_captured']]);
  assert.equal((await report(env)).orders[0].refunds.complete, true);
});

test('a total from before refunds had days is incomplete, not given a day', async (t) => {
  const env = setUp(t);
  pay(env, { status: 'partially_refunded', refunded: 500 });
  assert.deepEqual((await report(env)).orders[0].refunds, { complete: false, items: [] });
  await hook(env, refundEvent({ paymentId: 'pay-1', amount: 300 }));
  const [{ money, refunds }] = (await report(env)).orders;
  assert.deepEqual([money.refunded, refunds.complete, refunds.items.length], [800, false, 1]);
});

test('an old order paid back today is named, whatever days were asked for', async (t) => {
  const env = setUp(t);
  pay(env);
  await hook(env, refundEvent({ paymentId: 'pay-1', amount: 650 }));
  const body = await report(env, '2026-12-13');
  assert.deepEqual([body.orders.length, body.refundNews],
    [0, { complete: true, orders: [{ id: 'o-1', tradingDay: '2026-11-27', refunds: 1, complete: true }], unmatched: 0 }]);
});

test('a refund is never edited, deleted or written past its payment', (t) => {
  const env = setUp(t);
  pay(env);
  const put = env.DB._raw.prepare(`INSERT INTO payment_refunds VALUES (?, 'pay-1', 'paypal', ?, ?, 'EUR', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`);
  put.run(uuid(), 'R-1', 2000);
  assert.throws(() => put.run(uuid(), 'R-2', 201), /cannot have given that back/);
  assert.throws(() => put.run(uuid(), 'R-1', 100), /UNIQUE/);
  assert.throws(() => env.DB._raw.exec('UPDATE payment_refunds SET amount = 1'), /append-only/);
  assert.throws(() => env.DB._raw.exec('DELETE FROM payment_refunds'), /append-only/);
});

/* --- the two ways back ---------------------------------------------------- */

test('a cancelled order is put back once, as it was shown, and nobody is told', async (t) => {
  const env = setUp(t);
  pay(env);
  await cancel(env);
  const seen = (await post(env, 'restored/preview', { orderId: 'o-1' })).json;
  assert.deepEqual([seen.outcome, seen.unclear, seen.order.cancelled, seen.payment.state, seen.refunds],
    ['preview', null, true, 'captured:1:2200:0:eur:0|none|2200|r1', { complete: true, items: [] }]);
  assert.equal(all(env, 'order_commands').length, 0);
  t.mock.method(globalThis, 'fetch', () => { throw new Error('somebody was told'); });
  const command = { commandId: uuid(), orderId: 'o-1', expectedRevision: 1, expectedPayment: seen.payment.state };
  const done = await post(env, 'restored', command);
  assert.deepEqual([...said(done), done.json.order.cancelled, done.json.receipt.revision], [200, 'applied', false, 2]);
  assert.deepEqual(Object.keys(done.json.receipt), ['orderId', 'action', 'expectedRevision', 'revision', 'at']);

  // Cancelled again since: the old command still only gets its receipt.
  await transition(env, { id: 'o-1', revision: 2, action: 'cancel', source: 'owner_admin', reason: 'x' });
  const again = await post(env, 'restored', command);
  assert.deepEqual([again.json.receipt, again.json.order.cancelled, again.json.order.revision], [done.json.receipt, true, 3]);
  assert.equal(all(env, 'order_events').length, 3);
  assert.deepEqual(said(await post(env, 'restored', { ...command, expectedRevision: 3 })), [409, 'command_reused']);
  assert.deepEqual(said(await post(env, 'retracted', { commandId: command.commandId, orderId: 'o-1', expectedRevision: 1 })), [409, 'command_reused']);
});

test('it is not put back while its money moved, is unclear, or is not as shown', async (t) => {
  const state = async (env) => (await post(env, 'restored/preview', { orderId: 'o-1' })).json;
  const restore = (env, expectedPayment, over = {}) => post(env, 'restored',
    { commandId: uuid(), orderId: 'o-1', expectedRevision: 1, expectedPayment, ...over });

  let env = setUp(t);
  pay(env);
  await cancel(env);
  const before = (await state(env)).payment.state;
  await hook(env, refundEvent({ paymentId: 'pay-1', amount: 2200 }));
  assert.deepEqual(said(await restore(env, before)), [409, 'payment_changed']);
  // All of it went back, on a known day: it may be put back, and the refund stays where it is.
  const now = await state(env);
  assert.deepEqual([now.unclear, now.refunds.items.length], [null, 1]);
  assert.deepEqual(said(await restore(env, now.payment.state)), [200, 'applied']);

  for (const [make, why] of [
    [(e) => pay(e, { status: 'partially_refunded', refunded: 500 }), 'refunds_unresolved'],
    [(e) => pay(e, { link: 'claimed_payment_id' }), 'payment_unclear'],
    [(e) => pay(e, { status: 'failed' }), 'payment_unclear']
  ]) {
    env = setUp(t);
    make(env);
    await cancel(env);
    const seen = await state(env);
    assert.equal(seen.unclear, why);
    assert.deepEqual(said(await restore(env, seen.payment.state)), [409, why]);
    assert.equal(all(env, 'order_commands').length, 0);
  }

  env = setUp(t);
  assert.deepEqual(said(await restore(env, (await state(env)).payment.state, { expectedRevision: 0 })), [200, 'already']);
  await cancel(env);
  const shown = (await state(env)).payment.state;
  assert.deepEqual(said(await restore(env, shown, { expectedRevision: 0 })), [409, 'changed']);
  assert.deepEqual(said(await restore(env, shown, { orderId: 'o-9' })), [404, 'unknown_order']);
});

test('money moving between the last look and the write stops it', async (t) => {
  const env = setUp(t);
  pay(env);
  await cancel(env);
  const { payment: { state } } = (await post(env, 'restored/preview', { orderId: 'o-1' })).json;
  const batch = env.DB.batch;
  env.DB.batch = async (statements) => {
    env.DB._raw.prepare(`INSERT INTO payment_refunds VALUES (?, 'pay-1', 'paypal', 'R-9', 100, 'EUR', '2026-12-01T10:00:00.000Z', '2026-12-01T10:00:00.000Z')`).run(uuid());
    return batch(statements);
  };
  assert.deepEqual(said(await post(env, 'restored', { commandId: uuid(), orderId: 'o-1', expectedRevision: 1, expectedPayment: state })),
    [409, 'payment_changed']);
  assert.equal(all(env, 'order_commands').length, 0);
});

test('"delivered" is taken back once, only where it stands', async (t) => {
  const env = setUp(t);
  const command = { commandId: uuid(), orderId: 'o-2', expectedRevision: 1 };
  assert.deepEqual(said(await post(env, 'retracted', { ...command, expectedRevision: 0 })), [200, 'already']);
  await transition(env, { id: 'o-2', revision: 0, action: 'confirm', source: 'owner_admin' });
  const done = await post(env, 'retracted', command);
  assert.deepEqual([...said(done), done.json.order.fulfilled, done.json.order.revision], [200, 'applied', false, 2]);
  await transition(env, { id: 'o-2', revision: 2, action: 'confirm', source: 'owner_admin' });
  const again = await post(env, 'retracted', command);
  assert.deepEqual([again.json.receipt, again.json.order.fulfilled], [done.json.receipt, true]);
  assert.deepEqual(said(await post(env, 'retracted', { ...command, commandId: uuid() })), [409, 'changed']);
});

test('each way back has its switch, and the old doors answer as before', async (t) => {
  const off = setUp(t, { COMMAND_UNDO: undefined });
  for (const path of ['restored', 'restored/preview', 'retracted']) {
    assert.deepEqual(said(await post(off, path, { orderId: 'o-1' })), [503, 'undo_off'], path);
  }
  const half = setUp(t, { COMMAND_CANCEL: undefined });
  assert.deepEqual(said(await post(half, 'restored/preview', { orderId: 'o-1' })), [503, 'cancel_off']);
  assert.deepEqual(said(await post(half, 'retracted', {})), [400, 'bad_command']);
  assert.deepEqual(Object.keys((await post(setUp(t), 'cancelled/preview', { orderId: 'o-1' })).json),
    ['version', 'outcome', 'order', 'payment', 'readAt']);
});
