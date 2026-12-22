/* A refund that went back before this site wrote its capture down (KBOSS PRODUCT round 62 B.3).

   Without this, a capture recorded late (a lost callback, the sweep, a webhook retried for
   days) made a real, earlier refund read "before its capture": kept out of the books as
   bad_refund, the order's refunds incomplete for ever. The fix must not take a refund that
   really came before its capture, guess a time, or explain anything it did not prove. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv, fakePayPal, refundEvent, webhookHeaders } from '../helpers/env.js';
import * as store from '../../worker/payments/store.js';
import { identifyEvent } from '../../worker/payments/paypal.js';
import { provenCaptureTime } from '../../worker/payments/late-refunds.js';

const REPORT = 'report-key-of-its-own-0123456789abcdefg';
const RECORDED = '2026-11-27T17:30:00.000Z';   // when this site wrote the capture down
const PROVEN = '2026-11-27T17:05:00.000Z';     // when PayPal completed it

function setUp(t, { telegram = false } = {}) {
  const env = workerEnv({}, { REPORT_TOKEN: REPORT,
    ...(telegram ? { TELEGRAM_BOT_TOKEN: 'bot', TELEGRAM_CHAT_ID: 'chat' } : {}) });
  env.DB._raw.exec(`INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, customer_name, created_at)
    VALUES ('o-1', 'KAIRO1', 'pickup', 'online', '[]', 2200, 2200, 'Guest', '2026-11-27 17:00:00')`);
  const paypal = fakePayPal({ '/v1/notifications/verify-webhook-signature': () => ({ verification_status: 'SUCCESS' }) });
  t.after(() => paypal.restore());
  return { env, paypal };
}
/** A payment approved and not yet captured, or captured at RECORDED with no provider proof. */
function pay(env, { status = 'approved', id = 'pay-1', capture = null, amount = 2200 } = {}) {
  env.DB._raw.prepare(`INSERT INTO payments (id, reference, provider, status, amount, subtotal, refunded_amount, order_type,
      lines, provider_order_id, capture_id, created_at, updated_at, captured_at)
    VALUES (?, 'KAIRO1', 'paypal', ?, ?, ?, 0, 'pickup', '[]', 'PP-1', ?, datetime('now'), ?, ?)`)
    .run(id, status, amount, amount, capture, RECORDED, status === 'captured' ? RECORDED : null);
  env.DB._raw.prepare('UPDATE orders SET payment_id = ? WHERE id = ?').run(id, 'o-1');
}
const call = async (env, path, init) => {
  const later = [];
  const res = await worker.fetch(new Request(`https://kairo1980.de${path}`, init), env, { waitUntil: (p) => later.push(p) });
  await Promise.all(later);
  return { status: res.status, json: await res.json() };
};
const hook = (env, event) => call(env, '/api/webhooks/paypal', { method: 'POST', headers: webhookHeaders(), body: JSON.stringify(event) });
const captureEvent = ({ id = 'WH-C', at = PROVEN, status = 'COMPLETED', amount = 2200 } = {}) => ({
  id, event_type: 'PAYMENT.CAPTURE.COMPLETED',
  resource: { id: 'CAP-1', status, custom_id: 'pay-1', amount: { value: (amount / 100).toFixed(2), currency_code: 'EUR' },
    create_time: at, update_time: at, supplementary_data: { related_ids: { order_id: 'PP-1' } } }
});
const all = (env, table) => env.DB._raw.prepare(`SELECT * FROM ${table}`).all();
const payment = (env) => { const p = env.DB._raw.prepare("SELECT * FROM payments WHERE id = 'pay-1'").get(); return [p.status, p.refunded_amount]; };
const report = async (env) => (await call(env, '/api/reports/orders?from=2026-11-27&to=2026-11-27',
  { headers: { Authorization: `Bearer ${REPORT}` } })).json.orders[0];
const soup = (more = {}) => refundEvent({ id: 'WH-R1', paymentId: 'pay-1', refundId: 'REF-1', amount: 650,
  at: '2026-11-27T17:20:00Z', ...more });

test('a refund told before the capture was written is taken with the capture, on its own day', async (t) => {
  const { env } = setUp(t);
  pay(env);
  assert.equal((await hook(env, soup())).status, 503);           // asked for again, kept meanwhile
  assert.equal(all(env, 'refund_candidates').length, 1);
  assert.deepEqual(payment(env), ['approved', 0]);
  assert.equal((await report(env)).refunds.complete, false);

  assert.equal((await hook(env, captureEvent())).status, 200);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  const p = env.DB._raw.prepare("SELECT captured_at, provider_captured_at FROM payments").get();
  assert.equal(p.provider_captured_at, PROVEN);
  assert.notEqual(p.captured_at, PROVEN);                         // the recorded time stays recorded
  const order = await report(env);
  assert.deepEqual([order.refunds.complete, order.refunds.items.map((r) => [r.amount, r.at])],
    [true, [[650, '2026-11-27T17:20:00.000Z']]]);
  // PayPal sends the refund again: nothing twice.
  assert.equal((await hook(env, soup({ id: 'WH-R1b' }))).status, 200);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
});

test('a refund before the capture as recorded waits for proof, and is taken only by it', async (t) => {
  const { env } = setUp(t);
  pay(env, { status: 'captured', capture: 'CAP-1' });
  assert.equal((await hook(env, soup())).status, 200);           // acknowledged, kept, a problem
  assert.deepEqual(all(env, 'payment_refund_problems').map((x) => x.code), ['bad_refund']);
  assert.equal((await report(env)).refunds.complete, false);

  // A read of ANOTHER capture proves nothing.
  assert.equal(await store.proveCapture(env.DB, 'pay-1', 'CAP-OTHER', PROVEN), false);
  assert.deepEqual(payment(env), ['captured', 0]);
  // The same capture, proven earlier than the refund: taken, and only that problem explained.
  assert.equal(await store.proveCapture(env.DB, 'pay-1', 'CAP-1', PROVEN), true);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.equal(all(env, 'refund_problem_resolutions').length, 1);
  assert.equal((await report(env)).refunds.complete, true);
  // Proof is written once.
  assert.throws(() => env.DB._raw.exec("UPDATE payments SET provider_captured_at = '2026-11-27T17:01:00.000Z'"), /written once/);
});

test('a refund before the proven capture is never taken', async (t) => {
  const { env } = setUp(t);
  pay(env, { status: 'captured', capture: 'CAP-1' });
  await store.proveCapture(env.DB, 'pay-1', 'CAP-1', PROVEN);
  assert.equal((await hook(env, soup({ at: '2026-11-27T17:00:00Z' }))).status, 200);
  assert.deepEqual([payment(env), all(env, 'refund_candidates').length], [['captured', 0], 0]);
  assert.equal((await report(env)).refunds.complete, false);
  // And the database says the same, whoever writes.
  assert.throws(() => env.DB._raw.exec(`INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount,
      currency, at, recorded_at) VALUES ('${'k'.repeat(36)}', 'pay-1', 'paypal', 'REF-9', 100, 'EUR',
      '2026-11-27T17:00:00.000Z', '2026-11-27T18:00:00.000Z')`), /cannot have given that back/);
});

test('no proof, no time invented: a legacy capture keeps its problem', async (t) => {
  const { env } = setUp(t);
  pay(env, { status: 'captured', capture: 'CAP-1' });
  await hook(env, soup());
  // A capture read that carries no completion time proves nothing.
  assert.equal(provenCaptureTime({ status: 'COMPLETED' }), null);
  assert.equal(provenCaptureTime({ status: 'PENDING', update_time: PROVEN }), null);
  assert.equal(provenCaptureTime({ status: 'COMPLETED', update_time: '2026-11-27T17:05:00' }), null);
  assert.deepEqual([payment(env), (await report(env)).refunds.complete], [['captured', 0], false]);
});

test('two partial refunds and then the rest, waiting together, are taken in order within the budget', async (t) => {
  const { env } = setUp(t);
  pay(env);
  await hook(env, soup());
  await hook(env, refundEvent({ id: 'WH-R2', paymentId: 'pay-1', refundId: 'REF-2', amount: 1550, at: '2026-11-27T17:25:00Z' }));
  // A third that would be more than was paid stays a candidate, never forced in.
  await hook(env, refundEvent({ id: 'WH-R3', paymentId: 'pay-1', refundId: 'REF-3', amount: 100, at: '2026-11-27T17:26:00Z' }));
  await hook(env, captureEvent());
  assert.deepEqual(payment(env), ['refunded', 2200]);
  assert.deepEqual(all(env, 'payment_refunds').map((r) => r.provider_refund_id).sort(), ['REF-1', 'REF-2']);
  assert.equal((await report(env)).refunds.complete, false);   // REF-3 is still unexplained
});

test('a pending, reversed or conflicting refund is never a candidate', async (t) => {
  const { env } = setUp(t);
  pay(env);
  await hook(env, soup({ id: 'WH-P', status: 'PENDING' }));
  await hook(env, soup({ id: 'WH-V', refundId: 'REF-V', type: 'PAYMENT.CAPTURE.REVERSED' }));
  await hook(env, soup({ id: 'WH-X', refundId: 'REF-X', currency: 'USD' }));
  assert.equal(all(env, 'refund_candidates').length, 0);
});

test('a capture that took money already given back is not announced as paid', async (t) => {
  const { env, paypal } = setUp(t, { telegram: true });
  pay(env);
  await hook(env, refundEvent({ id: 'WH-R', paymentId: 'pay-1', refundId: 'REF-ALL', amount: 2200, at: '2026-11-27T17:20:00Z' }));
  await hook(env, captureEvent());
  assert.deepEqual(payment(env), ['refunded', 2200]);
  assert.equal(paypal.calls.filter((c) => c.path.includes('sendMessage')).length, 0);
});

test('an ordinary capture is still announced, with its proof kept', async (t) => {
  const { env, paypal } = setUp(t, { telegram: true });
  pay(env);
  await hook(env, captureEvent());
  assert.deepEqual(payment(env), ['captured', 0]);
  assert.equal(paypal.calls.filter((c) => c.path.includes('sendMessage')).length, 1);
  assert.equal(identifyEvent(captureEvent()).providerCapturedAt, PROVEN);
});

test('a candidate, a resolution and the proof are kept for ever', async (t) => {
  const { env } = setUp(t);
  pay(env);
  await hook(env, soup());
  await hook(env, captureEvent());
  for (const sql of ['UPDATE refund_candidates SET amount = 1', 'DELETE FROM refund_candidates']) {
    assert.throws(() => env.DB._raw.exec(sql), /append-only/);
  }
});

/* --- interleavings (KBOSS PRODUCT round 63, P4-63-01) -----------------------------------
   D1 runs one batch at a time. A barrier runs one request's batch at the exact point another
   request reaches its own: before it, or right after it and before anything else it does. */
const isCaptureBatch = (statements) => statements.some((s) => /UPDATE payments SET/.test(s.sql)
  && (/captured_at = \?/.test(s.sql) || /provider_captured_at = \?3/.test(s.sql)));
const isRefundBatch = (statements) => statements.some((s) => /INSERT INTO payment_refunds/.test(s.sql)
  && /p\.capture_id = \?7/.test(s.sql));
function barrier(env, when, which, run) {
  const real = env.DB.batch;
  let armed = true;
  env.DB.batch = async (statements) => {
    if (!armed || !which(statements)) return real(statements);
    armed = false;
    if (when === 'before') { await run(); return real(statements); }
    const out = await real(statements);
    await run();
    return out;
  };
}
const unexplained = (env) => env.DB._raw.prepare(`SELECT code FROM payment_refund_problems x
  WHERE NOT EXISTS (SELECT 1 FROM refund_problem_resolutions z WHERE z.event_key = x.event_key AND z.code = x.code)`).all();

for (const [name, amount, status] of [['part of it', 650, 'partially_refunded'], ['all of it', 2200, 'refunded']]) {
  test(`a refund (${name}) kept just before the capture's batch is taken by that batch`, async (t) => {
    const { env, paypal } = setUp(t, { telegram: true });
    pay(env);
    // The capture has read what it needs and is about to write; the refund arrives first.
    barrier(env, 'before', isCaptureBatch, async () => {
      assert.equal((await hook(env, soup({ amount }))).status, 503);
      assert.equal(all(env, 'refund_candidates').length, 1);
    });
    assert.equal((await hook(env, captureEvent())).status, 200);
    assert.deepEqual(payment(env), [status, amount]);
    assert.deepEqual(unexplained(env), []);
    assert.equal((await report(env)).refunds.complete, true);
    // Money already given back is never announced as paid, in part or in full.
    assert.equal(paypal.calls.filter((c) => c.path.includes('sendMessage')).length, 0);
    // PayPal sends the refund again after the restart it was asked for: nothing twice.
    assert.equal((await hook(env, soup({ amount }))).status, 200);
    assert.deepEqual(payment(env), [status, amount]);
    assert.equal(all(env, 'payment_refunds').length, 1);
  });
}

test('a capture committed right after the refund found it uncaptured takes it, and its problem with it', async (t) => {
  const { env } = setUp(t);
  pay(env);
  barrier(env, 'after', isRefundBatch, async () => {
    assert.equal((await hook(env, captureEvent())).status, 200);
  });
  assert.equal((await hook(env, soup())).status, 503);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.deepEqual(unexplained(env), []);
  assert.equal((await report(env)).refunds.complete, true);
});

test('a proof committed right after the refund was kept takes it and resolves that problem', async (t) => {
  const { env } = setUp(t);
  pay(env, { status: 'captured', capture: 'CAP-1' });
  barrier(env, 'after', isRefundBatch, async () => {
    assert.equal(await store.proveCapture(env.DB, 'pay-1', 'CAP-1', PROVEN), true);
  });
  assert.equal((await hook(env, soup())).status, 200);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.deepEqual(all(env, 'refund_problem_resolutions').map((z) => z.code), ['bad_refund']);
  assert.equal((await report(env)).refunds.complete, true);
});

test('a proof committed just before the refund arrives: the refund is taken directly, no problem', async (t) => {
  const { env } = setUp(t);
  pay(env, { status: 'captured', capture: 'CAP-1' });
  barrier(env, 'before', isRefundBatch, async () => {
    assert.equal(await store.proveCapture(env.DB, 'pay-1', 'CAP-1', PROVEN), true);
  });
  assert.equal((await hook(env, soup())).status, 200);
  assert.deepEqual([payment(env), all(env, 'payment_refund_problems').length], [['partially_refunded', 650], 0]);
});

/* --- exact evidence (KBOSS PRODUCT round 63, P4-63-02) ---------------------------------- */

test("another payment's refund with the same id explains nothing here", async (t) => {
  const { env } = setUp(t);
  pay(env);                                                       // pay-1, never captured
  env.DB._raw.prepare(`INSERT INTO payments (id, reference, provider, status, amount, subtotal, refunded_amount, order_type,
      lines, provider_order_id, capture_id, created_at, updated_at, captured_at)
    VALUES ('pay-2', 'KAIRO2', 'paypal', 'captured', 2200, 2200, 0, 'pickup', '[]', 'PP-2', 'CAP-2', datetime('now'), ?, ?)`)
    .run(RECORDED, RECORDED);
  await hook(env, soup());                                       // not_captured for pay-1, REF-1
  env.DB._raw.exec(`INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
    VALUES ('${'b'.repeat(36)}', 'pay-2', 'paypal', 'REF-1', 650, 'EUR', '2026-11-27T17:40:00.000Z', '2026-11-27T17:41:00.000Z')`);
  assert.equal((await report(env)).refunds.complete, false);
});

test('two messages of one refund that disagree: one is taken, the other stays a problem', async (t) => {
  const { env } = setUp(t);
  pay(env);
  await hook(env, soup());                                       // 650
  await hook(env, soup({ id: 'WH-R1x', amount: 700 }));          // the same refund, another amount
  await hook(env, captureEvent());
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.deepEqual(unexplained(env).map((x) => x.code), ['not_captured']);
  assert.equal((await report(env)).refunds.complete, false);
});

test('the same refund told twice, the same in every figure, is taken once and explains both', async (t) => {
  const { env } = setUp(t);
  pay(env);
  await hook(env, soup());
  await hook(env, soup({ id: 'WH-R1b' }));
  await hook(env, captureEvent());
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.deepEqual(unexplained(env), []);
  assert.equal((await report(env)).refunds.complete, true);
});

test('a refund told for a payment nobody knows is not taken by another payment of the capture', async (t) => {
  const { env } = setUp(t);
  pay(env);
  assert.equal((await hook(env, soup({ paymentId: 'pay-unknown' }))).status, 503);
  await hook(env, captureEvent());
  assert.deepEqual(payment(env), ['captured', 0]);
  assert.deepEqual(unexplained(env).map((x) => x.code), ['unknown_payment']);
});

/* --- round 64 (P4-64-01, P4-64-02) ---------------------------------------------------- */

const isUnknownBatch = (statements) => statements.some((s) => /WHERE NOT EXISTS \(SELECT 1 FROM payments p WHERE p\.provider = \?2/.test(s.sql));
// PayPal's refund names the capture only, through its "up" link.
const captureOnly = (more = {}) => refundEvent({ id: 'WH-C1', paymentId: null, orderId: null, refundId: 'REF-C',
  amount: 2200, at: '2026-11-27T17:20:00Z', ...more });

for (const [name, amount, status] of [['all of it', 2200, 'refunded'], ['part of it', 650, 'partially_refunded']]) {
  test(`a refund naming only the capture (${name}), the capture done just before its batch`, async (t) => {
    const { env, paypal } = setUp(t, { telegram: true });
    pay(env);
    // The refund read no payment with CAP-1; the capture then runs to the end before its batch.
    barrier(env, 'before', isUnknownBatch, async () => {
      assert.equal((await hook(env, captureEvent())).status, 200);
      assert.deepEqual(payment(env), ['captured', 0]);
    });
    assert.equal((await hook(env, captureOnly({ amount }))).status, 200);
    // No replay: taken now, on that payment.
    assert.deepEqual(payment(env), [status, amount]);
    assert.deepEqual(unexplained(env), []);
    assert.equal((await report(env)).refunds.complete, true);
    // The capture's announcement went out before the refund existed; none after it.
    const sent = paypal.calls.filter((c) => c.path.includes('sendMessage')).length;
    assert.equal((await hook(env, captureOnly({ amount, id: 'WH-C1b' }))).status, 200);
    assert.equal(paypal.calls.filter((c) => c.path.includes('sendMessage')).length, sent);
    assert.equal(all(env, 'payment_refunds').length, 1);
  });
}

test('a refund naming only the capture, before any capture: kept with its problem, taken by the capture', async (t) => {
  const { env } = setUp(t);
  pay(env);
  assert.equal((await hook(env, captureOnly({ amount: 650 }))).status, 503);
  assert.deepEqual([all(env, 'refund_candidates').length, unexplained(env).map((x) => x.code)], [1, ['unknown_payment']]);
  await hook(env, captureEvent());
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.deepEqual(unexplained(env), []);
  assert.equal((await report(env)).refunds.complete, true);
});

test('a completed refund dated ahead, then told again with another amount: stays incomplete', async (t) => {
  const { env } = setUp(t);
  pay(env, { status: 'captured', capture: 'CAP-1' });
  await store.proveCapture(env.DB, 'pay-1', 'CAP-1', PROVEN);
  const ahead = new Date(Date.now() + 3600e3).toISOString();
  assert.equal((await hook(env, soup({ id: 'WH-F', amount: 2200, at: ahead }))).status, 503);   // not_yet
  assert.equal((await hook(env, soup({ id: 'WH-G', amount: 650 }))).status, 200);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.deepEqual(unexplained(env).map((x) => x.code), ['not_yet']);
  assert.equal((await report(env)).refunds.complete, false);
});

test('a completed refund dated ahead, retried the same once its time has come: one row, complete', async (t) => {
  const { env } = setUp(t);
  pay(env, { status: 'captured', capture: 'CAP-1' });
  await store.proveCapture(env.DB, 'pay-1', 'CAP-1', PROVEN);
  const soon = new Date(Date.now() + 1500).toISOString();
  assert.equal((await hook(env, soup({ id: 'WH-F', amount: 650, at: soon }))).status, 503);
  await new Promise((r) => setTimeout(r, 1700));
  assert.equal((await hook(env, soup({ id: 'WH-F', amount: 650, at: soon }))).status, 200);
  assert.deepEqual(payment(env), ['partially_refunded', 650]);
  assert.equal(all(env, 'payment_refunds').length, 1);
  assert.deepEqual(unexplained(env), []);
  assert.equal((await report(env)).refunds.complete, true);
});
