/* GET /api/reports/evidence (KBOSS loop PRODUCT, round 35, W2): what never became a
   settled order, sent as facts. Rows are written straight into the real schema, because
   the question is what the query says about every state the ledger can hold. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv } from '../helpers/env.js';
import { scrubExpiredIdentities } from '../../worker/retention.js';
import { EVIDENCE_CAP, evidenceWindow } from '../../worker/evidence.js';

const TOKEN = 'report-token-for-tests';
const DAY = 86400000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();
/** D1's own shape: no T, no zone, whole seconds. */
const sqlite = (iso) => iso.slice(0, 19).replace('T', ' ');
const day = (ms) => new Date(Date.now() - ms).toISOString().slice(0, 10);
const FROM = day(89 * DAY);
const TO = day(-DAY);

const world = () => workerEnv({ hummus: { price: 950, name: 'Hummus' } }, { REPORT_TOKEN: TOKEN });

async function read(env, { from = FROM, to = TO, token = TOKEN, method = 'GET' } = {}) {
  const res = await worker.fetch(new Request(
    `https://kairo1980.de/api/reports/evidence?from=${from}&to=${to}`,
    { method, headers: token ? { Authorization: `Bearer ${token}` } : {} }), env, { waitUntil() {} });
  return { res, body: await res.json() };
}

let n = 0;
function payment(env, over = {}) {
  n += 1;
  const row = {
    id: `pay-${n}`, reference: `REF${String(n).padStart(3, '0')}`, provider: 'paypal', status: 'captured',
    provider_order_id: 'PP-SECRET-ORDER', capture_id: 'PP-SECRET-CAPTURE',
    amount: 2000, subtotal: 2000, refunded_amount: 0, order_type: 'delivery', postcode: '68766',
    lines: JSON.stringify([{ id: 'hummus', name: 'Hummus', qty: 2, unit: 1000, amount: 2000 }]),
    payer_email: 'secret@example.com', payer_id: 'SECRETPAYER', failure_code: null,
    failure_message: 'secret provider words', created_at: ago(2 * DAY), updated_at: ago(2 * DAY), ...over
  };
  if (!('captured_at' in over)) {
    row.captured_at = ['captured', 'refunded', 'partially_refunded'].includes(row.status) ? row.created_at : null;
  }
  const keys = Object.keys(row);
  env.DB._raw.prepare(`INSERT INTO payments (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...keys.map((k) => row[k]));
  return row;
}
function order(env, over = {}) {
  n += 1;
  const row = {
    id: `ord-${n}`, reference: `ORD${String(n).padStart(3, '0')}`, order_type: 'delivery', pay_method: 'online',
    lines: '[]', subtotal: 2000, total: 2000, customer_name: 'Secret Guest', customer_phone: '+49 secret',
    customer_address: 'Secret Street 1', notes: 'secret allergy', created_at: sqlite(ago(2 * DAY)), ...over
  };
  const keys = Object.keys(row);
  env.DB._raw.prepare(`INSERT INTO orders (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`)
    .run(...keys.map((k) => row[k]));
  return row;
}
function conflict(env, paymentId, { key = paymentId, at = sqlite(ago(DAY)), alerted = false, payload } = {}) {
  const put = env.DB._raw.prepare(`INSERT INTO payment_events
    (payment_id, provider, event_key, event_type, source, payload, created_at) VALUES (?,?,?,?,?,?,?)`);
  const body = payload === undefined ? JSON.stringify({ reference: 'GUEST1' }) : payload;
  put.run(paymentId, 'paypal', 'order-conflict:' + key, 'order_conflict', 'client', body, at);
  if (alerted) put.run(paymentId, 'paypal', 'order-conflict-alerted:' + key, 'order_conflict_alerted', 'client', body, at);
}
function attempt(env, state, claimed, { decided = claimed, code = null } = {}) {
  n += 1;
  env.DB._raw.prepare(`INSERT INTO checkout_attempts
    (checkout_id, digest, state, claim_token, claimed_at, decided_at, outcome_code, order_id)
    VALUES (?,?,?,?,?,?,?,?)`).run(`checkout-secret-${n}`, 'digest-secret', state, 'token-secret',
    claimed, state === 'pending' ? null : decided, code, state === 'accepted' ? 'some-order' : null);
}
const ids = (body) => body.payments.map((p) => p.id).sort();

test('only the report token reads it, only by GET, and nothing may cache it', async () => {
  const env = world();
  assert.equal((await read(env, { token: null })).res.status, 401);
  assert.equal((await read(env, { token: 'wrong' })).res.status, 401);
  assert.equal((await read(env, { method: 'POST' })).res.status, 404);
  const { res } = await read(env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const off = workerEnv({}, {});
  assert.equal((await read(off)).res.status, 503);
});

test('a window is two real, ordered, bounded days', async () => {
  const env = world();
  for (const [from, to] of [['', TO], [FROM, ''], ['2026-02-30', '2026-03-01'], ['2026-11-02', '2026-11-01'],
    ['2026-01-01', '2026-12-01'], ['2026-1-1', '2026-01-02'], ["2026-01-01'", '2026-01-02']]) {
    const { res, body } = await read(env, { from, to });
    assert.equal(res.status, 400, `${from}..${to}`);
    assert.equal(body.error.code, 'invalid_window');
  }
});

test('the days are Hockenheim days, 25 and 23 hours long when the clocks change', () => {
  assert.deepEqual(evidenceWindow('2026-10-25', '2026-10-25'),
    { startsAt: '2026-10-24T22:00:00.000Z', endsAt: '2026-10-25T23:00:00.000Z' });
  assert.deepEqual(evidenceWindow('2026-03-29', '2026-03-29'),
    { startsAt: '2026-03-28T23:00:00.000Z', endsAt: '2026-03-29T22:00:00.000Z' });
});

test('an empty ledger answers with the database clock and its coverage', async () => {
  const { body } = await read(world());
  assert.match(body.readAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(body.complete, true);
  assert.deepEqual([body.payments, body.conflictsWithoutPayment, body.attempts], [[], [], []]);
  assert.equal(body.coverage.outstandingMoney, 'all_ages');
});

test('an ordinary paid order is not evidence; a payment without one is', async () => {
  const env = world();
  const fine = payment(env);
  order(env, { payment_id: fine.id });
  const orphan = payment(env);
  const declined = payment(env, { status: 'failed', failure_code: 'INSTRUMENT_DECLINED' });
  const open = payment(env, { status: 'created' });
  const { body } = await read(env);
  assert.deepEqual(ids(body), [orphan.id, declined.id, open.id].sort());
  const of = (p) => body.payments.find((x) => x.id === p.id);
  assert.deepEqual([of(orphan).money, of(declined).money, of(open).money], ['money', 'none', 'open']);
  assert.deepEqual(of(orphan).orders, []);
  assert.deepEqual(of(orphan).items, [{ name: 'Hummus', qty: 2 }]);
});

test('pending is sent as pending, never as captured', async () => {
  const env = world();
  const p = payment(env, { status: 'pending', failure_code: 'PENDING_REVIEW' });
  order(env, { payment_id: p.id });
  const [row] = (await read(env)).body.payments;
  assert.deepEqual([row.status, row.capturedAt, row.failureCode], ['pending', null, 'PENDING_REVIEW']);
});

test('a claim is never a verified link, and two links are both told', async () => {
  const env = world();
  const p = payment(env);
  order(env, { claimed_payment_id: p.id, payment_check: 'unverified', order_identity: 'a', pay_method: 'onsite' });
  order(env, { claimed_payment_id: p.id, payment_check: 'unverified', order_identity: 'b', pay_method: 'onsite' });
  const { body } = await read(env);
  assert.equal(body.payments.length, 1, 'one payment is one row however many orders name it');
  assert.equal(body.payments[0].orderCount, 2);
  assert.deepEqual(body.payments[0].orders.map((o) => o.link), ['claimed', 'claimed']);
});

test('a claim beside the verified order is told, at any age while money is held', async () => {
  const env = world();
  const both = (over) => {
    const p = payment(env, over);
    order(env, { payment_id: p.id });
    order(env, { claimed_payment_id: p.id, payment_check: 'unverified', order_identity: p.id, pay_method: 'onsite' });
    return p;
  };
  const old = { created_at: ago(300 * DAY), updated_at: ago(300 * DAY) };
  const recent = both({});
  const unsettled = both(old);
  const returned = both({ status: 'refunded', refunded_amount: 2000 });
  both({ ...old, status: 'refunded', refunded_amount: 2000 });
  order(env, { payment_id: payment(env).id });
  const { body } = await read(env);
  assert.deepEqual(ids(body), [recent.id, unsettled.id, returned.id].sort());
  for (const p of body.payments) {
    assert.deepEqual([p.orderCount, p.orders.map((o) => o.link)], [2, ['verified', 'claimed']]);
  }
});

test('money held for a cancelled order is sent until it has all gone back', async () => {
  const env = world();
  const cancelled_at = sqlite(ago(DAY));
  const held = payment(env);
  const part = payment(env, { status: 'partially_refunded', refunded_amount: 500 });
  const back = payment(env, { status: 'refunded', refunded_amount: 2000 });
  // Given back in parts until nothing is left, whatever its status still says.
  const parts = payment(env, { status: 'partially_refunded', refunded_amount: 2000 });
  for (const p of [held, part, back, parts]) order(env, { payment_id: p.id, cancelled_at });
  const { body } = await read(env);
  assert.deepEqual(ids(body), [held.id, part.id].sort());
  assert.equal(body.payments[0].orders[0].cancelled, true);
});

test('money that may be owed is sent whatever its age; settled history is not', async () => {
  const env = world();
  const old = { created_at: ago(300 * DAY), updated_at: ago(300 * DAY) };
  const orphan = payment(env, old);
  const claimed = payment(env, old);
  order(env, { claimed_payment_id: claimed.id, payment_check: 'unverified', created_at: sqlite(old.created_at) });
  const heldOld = payment(env, old);
  order(env, { payment_id: heldOld.id, cancelled_at: sqlite(old.created_at), created_at: sqlite(old.created_at) });
  const mismatch = payment(env, { ...old, status: 'failed', failure_code: 'amount_mismatch' });
  const nameless = payment(env, { ...old, status: 'failed', failure_code: null });
  const reviewing = payment(env, { ...old, status: 'pending' });
  // Over and done with, long ago: none of these.
  payment(env, { ...old, status: 'refunded', refunded_amount: 2000 });
  payment(env, { ...old, status: 'failed', failure_code: 'INSTRUMENT_DECLINED' });
  payment(env, { ...old, status: 'created' });
  const { body } = await read(env);
  assert.deepEqual(ids(body), [orphan, claimed, heldOld, mismatch, nameless, reviewing].map((p) => p.id).sort());
});

test('a later change brings an old payment back into the window', async () => {
  const env = world();
  const old = { created_at: ago(300 * DAY) };
  const refunded = payment(env, { ...old, status: 'refunded', refunded_amount: 2000, updated_at: ago(DAY) });
  const argued = payment(env, { ...old, updated_at: old.created_at });
  order(env, { payment_id: argued.id, created_at: sqlite(old.created_at) });
  conflict(env, argued.id);
  const { body } = await read(env);
  assert.deepEqual(ids(body), [refunded.id, argued.id].sort());
});

test('both stored timestamp shapes are cut at the same Berlin midnight', async () => {
  const env = world();
  const edge = (iso) => payment(env, { status: 'created', created_at: iso, updated_at: iso });
  const before = edge('2026-10-24T21:59:59.999Z');
  const first = edge('2026-10-24T22:00:00.000Z');
  const last = edge('2026-10-25T22:59:59.999Z');
  const after = edge('2026-10-25T23:00:00.000Z');
  const bare = edge('2026-10-25 22:59:59');
  const { body } = await read(env, { from: '2026-10-25', to: '2026-10-25' });
  assert.deepEqual(ids(body), [first.id, last.id, bare.id].sort());
  assert.ok(!ids(body).includes(before.id) && !ids(body).includes(after.id));
  assert.equal(body.payments.find((p) => p.id === bare.id).createdAt, '2026-10-25T22:59:59.000Z');
});

test('the latest conflict speaks for itself, with its own alert, and they are counted', async () => {
  const env = world();
  const p = payment(env);
  order(env, { payment_id: p.id });
  conflict(env, p.id, { key: p.id, at: sqlite(ago(3 * DAY)), alerted: true });
  conflict(env, p.id, { key: p.id + ':2', at: ago(DAY) });
  const { body } = await read(env);
  assert.equal(body.payments.length, 1);
  assert.equal(body.payments[0].conflict.count, 2);
  assert.equal(body.payments[0].conflict.alerted, false, "the older event's alert is not this one's");
  assert.equal(body.payments[0].orders[0].link, 'verified');
});

test('a conflict with no surviving payment is told with the reference this server wrote, or none', async () => {
  const env = world();
  conflict(env, null, { key: 'ref:GUEST1', alerted: true });
  conflict(env, 'gone', { payload: null });
  conflict(env, 'gone2', { payload: '{"reference":"secret@example.com"}' });
  conflict(env, 'gone3', { payload: '{"reference":"CUT' });
  const { body } = await read(env);
  assert.deepEqual(body.conflictsWithoutPayment.map((c) => c.reference).sort(), ['GUEST1', null, null, null].sort());
  assert.equal(body.conflictsWithoutPayment.find((c) => c.reference).alerted, true);
});

/** Counts by outcome and code. */
function tally(body) {
  const counts = {};
  for (const a of body.attempts) counts[`${a.outcome}:${a.code}`] = (counts[`${a.outcome}:${a.code}`] || 0) + 1;
  return counts;
}

test('a refusal is dated by its decision, a live claim is nothing yet, an expired one is unresolved', async () => {
  const env = world();
  const decided = ago(DAY - 1500);
  attempt(env, 'refused', ago(DAY), { decided, code: 'ordering_closed_now' });
  attempt(env, 'refused', ago(DAY), { code: 'something_new' });
  attempt(env, 'pending', ago(57000));
  attempt(env, 'pending', ago(63000));
  attempt(env, 'accepted', ago(DAY));
  const { body } = await read(env);
  assert.deepEqual(tally(body), { 'unresolved:null': 1, 'refused:ordering_closed_now': 1, 'refused:other': 1 });
  assert.equal(body.attempts.find((a) => a.code === 'ordering_closed_now').at, decided);
});

test('an attempt is kept from its claim, exactly as the nightly sweep deletes it', async () => {
  const env = world();
  attempt(env, 'refused', ago(31 * DAY), { decided: ago(DAY), code: 'sold_out' });
  attempt(env, 'refused', ago(30 * DAY + 3000), { decided: ago(DAY), code: 'sold_out' });
  attempt(env, 'pending', ago(31 * DAY));
  attempt(env, 'refused', ago(30 * DAY - 60000), { code: 'throttled' });
  assert.deepEqual(tally((await read(env)).body), { 'refused:throttled': 1 });
  // The sweep itself agrees: what it leaves is what was told.
  await scrubExpiredIdentities(env);
  assert.equal(env.DB._raw.prepare('SELECT COUNT(*) AS n FROM checkout_attempts').get().n, 1);
});

test('each attempt says when this site forgets it: thirty days after its claim, not its decision', async () => {
  const env = world();
  const claimed = ago(29 * DAY);
  attempt(env, 'refused', claimed, { decided: ago(DAY), code: 'sold_out' });
  const open = ago(2 * DAY);
  attempt(env, 'pending', open);
  const { body } = await read(env);
  const ends = (iso) => new Date(Date.parse(iso) + 30 * DAY).toISOString();
  assert.deepEqual(Object.fromEntries(body.attempts.map((a) => [a.outcome, a.expiresAt])),
    { refused: ends(claimed), unresolved: ends(open) });
});

test('the cap is taken after choosing: ordinary orders never push evidence out', async () => {
  const env = world();
  const orphan = payment(env, { created_at: ago(80 * DAY), updated_at: ago(80 * DAY) });
  for (let i = 0; i < EVIDENCE_CAP + 5; i += 1) order(env, { payment_id: payment(env).id });
  let { body } = await read(env);
  assert.deepEqual([ids(body), body.complete], [[orphan.id], true]);
  for (let i = 0; i < EVIDENCE_CAP; i += 1) payment(env, { status: 'created' });
  ({ body } = await read(env));
  assert.deepEqual([body.payments.length, body.complete], [EVIDENCE_CAP, false]);
});

test('exactly these keys, and nothing that names a guest or a provider', async () => {
  const env = world();
  const p = payment(env, { status: 'failed', failure_code: 'SOME_PROVIDER_CODE' });
  order(env, { claimed_payment_id: p.id, payment_check: 'unverified', cancelled_at: sqlite(ago(DAY)), cancelled_reason: 'secret' });
  conflict(env, p.id);
  conflict(env, null, { key: 'ref:GUEST1' });
  attempt(env, 'refused', ago(DAY), { code: 'sold_out' });
  const { body } = await read(env);
  const keys = (o) => Object.keys(o).sort();
  assert.deepEqual(keys(body), ['attempts', 'complete', 'conflictsWithoutPayment', 'coverage', 'currency', 'from',
    'payments', 'readAt', 'timezone', 'to', 'version']);
  assert.deepEqual(keys(body.coverage), ['attemptDays', 'attempts', 'outstandingMoney']);
  const [row] = body.payments;
  assert.deepEqual(keys(row), ['amount', 'capturedAt', 'conflict', 'createdAt', 'failureCode', 'id', 'items', 'money',
    'orderCount', 'orderType', 'orders', 'reference', 'refunded', 'status']);
  assert.deepEqual(keys(row.items[0]), ['name', 'qty']);
  assert.deepEqual(keys(row.orders[0]), ['cancelled', 'link', 'reference']);
  assert.deepEqual(keys(row.conflict), ['alerted', 'count', 'detectedAt']);
  assert.deepEqual(keys(body.conflictsWithoutPayment[0]), ['alerted', 'detectedAt', 'id', 'reference']);
  assert.deepEqual(keys(body.attempts[0]), ['at', 'code', 'expiresAt', 'outcome']);
  assert.equal(row.failureCode, 'other');
  assert.doesNotMatch(JSON.stringify(body), /secret|68766|SOME_PROVIDER_CODE|paypal/i);
});

test('reading changes no row', async () => {
  const env = world();
  const p = payment(env);
  conflict(env, p.id);
  attempt(env, 'pending', ago(120000));
  const dump = () => JSON.stringify(['payments', 'payment_events', 'orders', 'checkout_attempts']
    .map((t) => env.DB._raw.prepare(`SELECT * FROM ${t}`).all()));
  const before = dump();
  await read(env);
  assert.equal(dump(), before);
});
