/* An order after closing is refused, and a checkout has one outcome.
   KBOSS loop WEBSITE_AFTER_HOURS (Agreed 2, 6, 7; Round 9 barrier tests).

   The real Worker and the real schema, in a D1-shaped SQLite whose batch is one
   transaction. The settings are the live ones of 03.12.2026 (Tuesday to Sunday
   16:00-21:00, delivery mode), and the clock is the Worker's `CLOCK` binding,
   which only the tests set. Every unpaid refusal is held to three facts: no
   order row, no provider call, no notification. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv, fakePayPal } from '../helpers/env.js';
import { render } from '../../worker/admin/orders.js';

const MENU = { koshari: { price: 1450, name: 'Koshari' } };
const TELEGRAM = { TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '4242' };
const SEND = '/botbot-token/sendMessage';
const ADMIN = { ADMIN_USER: 'kitchen-login-7', ADMIN_PASSWORD: 'correct-horse-battery-staple' };
const SITE = 'https://kairo1980.de';
const ORDER = {
  items: { koshari: 2 }, type: 'delivery', business: false,
  postcode: '68766', town: 'Hockenheim',
  time: 'So schnell wie möglich', when: null,
  name: 'Test Gast', phone: '+49 000 0000000', address: 'Teststrasse 1'
};
const DAYS = { mon: { closed: true, lunch: null, evening: null } };
for (const k of ['tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
  DAYS[k] = { closed: false, lunch: ['16:00', '21:00'], evening: null };
}
const at = (time) => Date.parse(`2026-12-03T${time}+01:00`);   // Thursday, winter time

function ctx() {
  const promises = [];
  return { waitUntil: (p) => promises.push(p), settled: () => Promise.all(promises) };
}

function world(t, time) {
  const env = workerEnv(MENU, { ...TELEGRAM, ...ADMIN }, { alwaysOpen: false });
  const put = env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  put.run('hours', JSON.stringify({ days: DAYS, deliveryFrom: '' }));
  put.run('service_mode', JSON.stringify('delivery'));
  const clock = { now: at(time) };
  env.CLOCK = () => clock.now;
  const paypal = fakePayPal({
    [SEND]: () => ({ ok: true }),
    '/v2/checkout/orders': () => ({ id: 'PP-1', status: 'CREATED', links: [] })
  });
  t.after(() => paypal.restore());
  return { env, clock, paypal, c: ctx() };
}

async function announce(w, body) {
  const res = await worker.fetch(new Request(`${SITE}/api/orders/announce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }), w.env, w.c);
  return { status: res.status, body: await res.json().catch(() => null) };
}

const orders = (w) => w.env.DB._raw.prepare('SELECT * FROM orders').all();
const attempt = (w, id) => w.env.DB._raw.prepare('SELECT * FROM checkout_attempts WHERE checkout_id = ?').get(id);
const notified = (w) => w.paypal.calls.filter((k) => k.path.includes('sendMessage')).length;
const providerCalls = (w) => w.paypal.calls.filter((k) => k.path.includes('/v2/checkout')).length;
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/* A promise the test opens when it chooses, and one that says the request has
   reached the point it is held at. */
function barrier() {
  let open; let reached;
  const gate = new Promise((r) => { open = r; });
  const there = new Promise((r) => { reached = r; });
  return { gate, there, open: () => open(), reached: () => reached() };
}

/* --- tonight ------------------------------------------------------------------ */

test('03.12.2026 21:01:23: an "as soon as possible" order is refused — no row, no alert, no charge', async (t) => {
  const w = world(t, '21:01:23');
  const legacy = await announce(w, ORDER);
  assert.equal(legacy.status, 409);
  assert.equal(legacy.body.error.code, 'ordering_closed_now');
  assert.equal(legacy.body.definitive, true);
  assert.deepEqual(legacy.body.next, { date: '2026-12-04', time: '16:00' });

  const checkout = await announce(w, { ...ORDER, checkoutId: ID(1) });
  assert.equal(checkout.status, 409);
  assert.equal(attempt(w, ID(1)).state, 'refused', 'the refusal is the checkout\'s one outcome');

  const pay = await worker.fetch(new Request(`${SITE}/api/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...ORDER, method: 'paypal', expectedTotal: 2610 })
  }), w.env, w.c);
  assert.equal(pay.status, 409);
  await w.c.settled();
  assert.equal(orders(w).length, 0);
  assert.equal(notified(w), 0);
  assert.equal(providerCalls(w), 0, 'no payment is started for an order the kitchen is closed to');
});

test('the same evening at 20:59:59 the order is taken, and admitted_at says when', async (t) => {
  const w = world(t, '20:59:59');
  const res = await announce(w, { ...ORDER, checkoutId: ID(2) });
  assert.equal(res.status, 200);
  assert.equal(res.body.recorded, true);
  await w.c.settled();
  const [row] = orders(w);
  assert.equal(row.admitted_at, new Date(at('20:59:59')).toISOString());
  assert.equal(row.late_handover, 0);
  assert.equal(notified(w), 1);
});

/* --- one checkout, one outcome (Agreed 6) --------------------------------------- */

test('a lost answer asked again after closing gets the original order — never 409, never a second row', async (t) => {
  const w = world(t, '20:59:59');
  const first = await announce(w, { ...ORDER, checkoutId: ID(3) });
  assert.equal(first.status, 200);
  // The answer never reached the guest. They ask again at 21:01:23.
  w.clock.now = at('21:01:23');
  const again = await announce(w, { ...ORDER, checkoutId: ID(3) });
  assert.equal(again.status, 200);
  assert.equal(again.body.reference, first.body.reference);
  await w.c.settled();
  assert.equal(orders(w).length, 1);
  assert.equal(notified(w), 1, 'the replay notifies nobody');
});

test('the same checkout with other details is a mismatch: never success, nothing written', async (t) => {
  const w = world(t, '18:00:00');
  const first = await announce(w, { ...ORDER, checkoutId: ID(4) });
  const other = await announce(w, { ...ORDER, address: 'Andere Strasse 2', checkoutId: ID(4) });
  assert.equal(other.status, 409);
  assert.equal(other.body.error.code, 'checkout_mismatch');
  assert.equal(other.body.recorded, false);
  assert.equal(other.body.definitive, undefined, 'a mismatch is not a refusal the page may unlock on');
  assert.equal(other.body.original.reference, first.body.reference);
  assert.equal(orders(w).length, 1);
  // A new checkout is a new, genuine order.
  const second = await announce(w, { ...ORDER, checkoutId: ID(5) });
  assert.equal(second.status, 200);
  assert.notEqual(second.body.reference, first.body.reference);
  assert.equal(orders(w).length, 2);
});

test('a failure after the order was written answers 500, and the retry finds the order', async (t) => {
  const w = world(t, '18:00:00');
  let fail = true;
  w.env.TEST_HOOKS = { afterOutcome: async () => { if (fail) { fail = false; throw new Error('lost after write'); } } };
  const first = await announce(w, { ...ORDER, checkoutId: ID(6) });
  assert.equal(first.status, 500);
  assert.equal(first.body.error.code, 'internal_error');
  assert.equal(first.body.definitive, undefined, 'a coded 500 is not "not placed"');
  const again = await announce(w, { ...ORDER, checkoutId: ID(6) });
  assert.equal(again.status, 200);
  assert.equal(orders(w).length, 1);
  assert.equal(again.body.reference, orders(w)[0].reference);
});

/* --- Round 8's interleaving, with a barrier (Agreed 6, WA8-01) ------------------ */

test('A admitted at 20:59:59.900 and held; B at 21:00:00.100 is told "pending", never refused', async (t) => {
  const w = world(t, '20:59:59.900');
  const hold = barrier();
  let calls = 0;
  w.env.TEST_HOOKS = { beforeOutcome: async () => { calls += 1; if (calls === 1) { hold.reached(); await hold.gate; } } };

  const a = announce(w, { ...ORDER, checkoutId: ID(7) });
  await hold.there;
  w.clock.now = at('21:00:00.100');
  const b = await announce(w, { ...ORDER, checkoutId: ID(7) });
  assert.equal(b.status, 202, 'B must not decide while A can still commit');
  assert.equal(b.body.reason, 'checkout_pending');
  assert.equal(b.body.definitive, undefined);

  hold.open();
  const done = await a;
  assert.equal(done.status, 200);
  const retry = await announce(w, { ...ORDER, checkoutId: ID(7) });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.reference, done.body.reference);
  await w.c.settled();
  assert.equal(orders(w).length, 1);
  assert.equal(notified(w), 1);
  assert.equal(attempt(w, ID(7)).state, 'accepted');
});

test('a holder stalled past the lease is taken over; its late write is fenced out', async (t) => {
  const w = world(t, '20:59:59.900');
  const hold = barrier();
  let calls = 0;
  w.env.TEST_HOOKS = { beforeOutcome: async () => { calls += 1; if (calls === 1) { hold.reached(); await hold.gate; } } };

  const a = announce(w, { ...ORDER, checkoutId: ID(8) });
  await hold.there;
  // A's claim is older than the lease.
  w.env.DB._raw.prepare(
    "UPDATE checkout_attempts SET claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-120 seconds') WHERE checkout_id = ?"
  ).run(ID(8));
  w.clock.now = at('21:01:00');
  const c = await announce(w, { ...ORDER, checkoutId: ID(8) });
  assert.equal(c.status, 409, 'the taker decides at its own t0, after closing');
  assert.equal(c.body.definitive, true);

  hold.open();
  const late = await a;
  assert.equal(late.status, 202, 'a fenced-out holder never says recorded');
  await w.c.settled();
  assert.equal(orders(w).length, 0, 'and writes nothing');
  assert.equal(notified(w), 0);
  assert.equal(attempt(w, ID(8)).state, 'refused');
});

/* --- the decision instant (Agreed 7) -------------------------------------------- */

test('t0 decides: 21:00:00.000 is refused; a closure set after t0 does not undo an admitted order', async (t) => {
  const w = world(t, '21:00:00.000');
  assert.equal((await announce(w, { ...ORDER, checkoutId: ID(9) })).status, 409);

  const v = world(t, '20:59:59.900');
  v.env.TEST_HOOKS = { beforeOutcome: async () => {
    // The owner presses "stop taking orders" while this request is in flight.
    v.env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run('ordering', JSON.stringify({ open: false, resumesAt: '2099-01-01T00:00:00.000Z' }));
  } };
  const res = await announce(v, { ...ORDER, checkoutId: ID(10) });
  assert.equal(res.status, 200, 'admitted at t0 — the stated contract');
  assert.equal(orders(v)[0].admitted_at, new Date(at('20:59:59.900')).toISOString());
});

/* --- the admin (Agreed 4) ------------------------------------------------------- */

test('/admin/orders prints Berlin time and leaves a not-taken order out of the cards', async (t) => {
  const w = world(t, '18:00:00');
  const kept = await announce(w, { ...ORDER, checkoutId: ID(11) });
  const refused = await announce(w, { ...ORDER, checkoutId: ID(12) });
  await w.c.settled();
  w.env.DB._raw.prepare("UPDATE orders SET created_at = '2026-12-03 20:01:23'").run();
  const signIn = await worker.fetch(new Request(`${SITE}/admin/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: ADMIN.ADMIN_USER, password: ADMIN.ADMIN_PASSWORD })
  }), w.env, w.c);
  const cookie = (signIn.headers.get('set-cookie') || '').split(';')[0];
  const id = orders(w).find((o) => o.reference === refused.body.reference).id;
  const press = await worker.fetch(new Request(`${SITE}/admin/orders/cancel`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie, Origin: SITE },
    body: new URLSearchParams({ id, day: '2026-12-03', revision: '0', reason: 'we were closed' })
  }), w.env, w.c);
  assert.equal(press.status, 303);

  const page = await (await worker.fetch(new Request(`${SITE}/admin/orders?day=2026-12-03`,
    { headers: { cookie } }), w.env, w.c)).text();
  assert.match(page, /<span class="when">21:01<\/span>/);
  assert.doesNotMatch(page, /<span class="when">20:01<\/span>/);
  const euro = (cents) => (cents / 100).toFixed(2).replace('.', ',') + ' €';
  const total = euro(orders(w)[0].total);
  const card = (label) => page.match(new RegExp(`<span>${label}</span><b>([^<]*)</b>`))[1];
  assert.equal(card('Orders'), '1');
  assert.equal(card('Ordered value'), total, 'the value of one order, not two');
  assert.equal(card('Pay on arrival'), '1');
  assert.ok(page.includes(`Not taken: 1 · ${total} ordered`));
  assert.ok(page.includes(kept.body.reference));

  const sales = await (await worker.fetch(new Request(`${SITE}/admin/sales?month=2026-12`,
    { headers: { cookie } }), w.env, w.c)).text();
  assert.ok(sales.includes(`Taken this month</span><b>${total}`));
  assert.ok(sales.replace(/\s+/g, ' ').includes(`Not taken: 1 order(s), ${total} ordered`));
});

test('a late handover says only what the payment proves, with its real times', () => {
  const base = { id: 'o', reference: 'R1', order_type: 'pickup', total: 2610, lines: '[]', revision: 0,
                 created_at: '2026-12-03 20:05:00', late_handover: 1, pay_method: 'online' };
  const page = (o) => render({ day: '2026-12-03', orders: [o], orphans: [], unfinished: [],
    totals: { orders: 1, net: 0, cash: 0, notTaken: 0, notTakenValue: 0, held: 0 }, nonce: 'n' });
  return Promise.all([
    page({ ...base, payment_captured_at: '2026-12-03T20:04:10.000Z', payment_status: 'captured' }),
    page({ ...base, payment_captured_at: null, payment_status: 'pending' }),
    page({ ...base, late_handover: 0, pay_method: 'onsite', admitted_at: '2026-12-03T19:59:59.900Z' })
  ]).then(([captured, pending, admitted]) => {
    assert.match(captured, /Paid online · captured 21:04 · handed over 21:05, after closing/);
    assert.doesNotMatch(captured, /before closing/);
    assert.match(pending, /Payment NOT confirmed · handed over 21:05, after closing · do not cook until confirmed/);
    assert.doesNotMatch(pending, /PAID ONLINE/);
    assert.match(admitted, /Accepted at 20:59, written at 21:05/);
  });
});

test('the retention sweep drops a checkout\'s outcome with the guest\'s details, and an old refusal', async (t) => {
  const { scrubExpiredIdentities } = await import('../../worker/retention.js');
  const w = world(t, '18:00:00');
  await announce(w, { ...ORDER, checkoutId: ID(13) });
  w.clock.now = at('21:30:00');
  await announce(w, { ...ORDER, checkoutId: ID(14) });
  await scrubExpiredIdentities(w.env);
  assert.ok(attempt(w, ID(13)) && attempt(w, ID(14)), 'recent outcomes are kept: a page may still ask');
  w.env.DB._raw.prepare("UPDATE orders SET created_at = datetime('now', '-4 years')").run();
  w.env.DB._raw.prepare(
    "UPDATE checkout_attempts SET claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-31 days') WHERE checkout_id = ?"
  ).run(ID(14));
  await scrubExpiredIdentities(w.env);
  assert.equal(attempt(w, ID(13)), undefined);
  assert.equal(attempt(w, ID(14)), undefined);
});

/* --- WA11-02: a decision row of the wrong shape refuses, it does not reopen ------ */

const FUTURE = '2099-01-01T00:00:00.000Z';
const BAD_ROWS = {
  ordering: { open: false, resumesAt: 'invalid' },
  service_mode: 'takeaway',
  shift: { from: '9pm', until: FUTURE },
  extension: { until: 'soon' },
  holiday: { from: 'tomorrow', until: '2099-01-02' }
};

for (const [key, value] of Object.entries(BAD_ROWS)) {
  test(`valid JSON of the wrong shape in "${key}" refuses both routes, while open`, async (t) => {
    const w = world(t, '18:00:00');
    w.env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));
    const unpaid = await announce(w, { ...ORDER, checkoutId: ID(20) });
    assert.equal(unpaid.status, 503);
    assert.equal(unpaid.body.error.code, 'ordering_unavailable');
    assert.equal(unpaid.body.definitive, true);
    const pay = await worker.fetch(new Request(`${SITE}/api/payments`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...ORDER, method: 'paypal', expectedTotal: 2610 })
    }), w.env, w.c);
    assert.ok(pay.status >= 400, `payment creation refused (got ${pay.status})`);
    await w.c.settled();
    assert.equal(orders(w).length, 0);
    assert.equal(providerCalls(w), 0);
    assert.equal(notified(w), 0);
  });
}

test('a well-formed closure that is simply over is not corrupt: the order is taken', async (t) => {
  const w = world(t, '18:00:00');
  w.env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
    .run('ordering', JSON.stringify({ open: false, reason: null, resumesAt: '2020-01-01T00:00:00.000Z', namedEnd: false }));
  const res = await announce(w, { ...ORDER, checkoutId: ID(21) });
  assert.equal(res.status, 200);
});

/* --- WA11-03: the claim comes before the decision; a refusal replays its next --- */

test('a request held between its claim and its decision decides at a t0 taken after the claim', async (t) => {
  const w = world(t, '20:59:59.900');
  const hold = barrier();
  w.env.TEST_HOOKS = { afterClaim: async () => { hold.reached(); await hold.gate; } };
  const a = announce(w, { ...ORDER, checkoutId: ID(22) });
  await hold.there;
  assert.equal(attempt(w, ID(22)).state, 'pending', 'claimed before anything was decided');
  w.clock.now = at('21:00:00.100');
  hold.open();
  const res = await a;
  assert.equal(res.status, 409, 'decided after it owned the claim, at 21:00:00.100');
  assert.equal(res.body.error.code, 'ordering_closed_now');
  assert.equal(orders(w).length, 0);
});

test('a refusal whose answer was lost is told again with the same next time', async (t) => {
  const w = world(t, '21:01:23');
  const first = await announce(w, { ...ORDER, checkoutId: ID(23) });
  assert.equal(first.status, 409);
  assert.deepEqual(first.body.next, { date: '2026-12-04', time: '16:00' });
  w.clock.now = at('21:30:00');
  const again = await announce(w, { ...ORDER, checkoutId: ID(23) });
  assert.equal(again.status, 409);
  assert.equal(again.body.definitive, true);
  assert.equal(again.body.error.code, 'ordering_closed_now');
  assert.deepEqual(again.body.next, first.body.next);
});

/* Ruling (3) of Round 11: in pickup-only mode a delivery is refused by pricing
   (invalid_type), and neither route writes an order or starts a payment. */
test('pickup-only mode: a delivery is refused on both routes, with no order and no payment', async (t) => {
  const w = world(t, '18:00:00');
  const put = w.env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
  put.run('service_mode', JSON.stringify('pickup'));
  put.run('pickup_hours', JSON.stringify({ days: DAYS, deliveryFrom: '' }));
  const res = await announce(w, { ...ORDER, checkoutId: ID(30) });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, 'pickup_only');
  assert.equal(res.body.definitive, true);
  assert.equal(attempt(w, ID(30)).state, 'refused');
  const pay = await worker.fetch(new Request(`${SITE}/api/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...ORDER, method: 'paypal', expectedTotal: 2610 })
  }), w.env, w.c);
  assert.ok(pay.status >= 400, `refused (got ${pay.status})`);
  await w.c.settled();
  assert.equal(orders(w).length, 0);
  assert.equal(providerCalls(w), 0);
  assert.equal(notified(w), 0);
  // And the same basket for collection is taken.
  const pickup = await announce(w, { ...ORDER, type: 'pickup', checkoutId: ID(31) });
  assert.equal(pickup.status, 200);
});
