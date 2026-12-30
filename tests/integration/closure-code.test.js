/* The discount code for ordering during the holiday closure for after it (owner, 24.12.2026, New Year 30.12.2026):
   20 % INSTEAD of the usual 10 %, only for an order placed while the holiday runs and only for
   a time on or after the day we are back. The moment we are open again it is over, and the
   usual 10 % was never touched. */

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv, fakePayPal, orderResponse } from '../helpers/env.js';

const MENU = { koshari: { price: 1450, name: 'Koshari' } };
const BACK = { date: '2027-01-04', time: '18:00' };
const ORDER = { items: { koshari: 2 }, type: 'pickup', business: false, time: '04.01.2027, 18:00', when: BACK,
                name: 'Test Gast', phone: '+49 000 0000000' };
const CODE = 'NEWYEAR20';
const DURING = '2027-01-02T12:00:00+01:00';

function world(t, now, holiday = { from: '2026-12-30', until: '2027-01-04', theme: 'newyear' }) {
  mock.timers.enable({ apis: ['Date'], now: Date.parse(now) });
  const env = workerEnv(MENU, {});
  if (holiday) {
    env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('holiday', JSON.stringify(holiday));
  }
  const paypal = fakePayPal({ '/v2/checkout/orders': () => orderResponse({ id: 'PP-1' }) });
  t.after(() => { paypal.restore(); mock.timers.reset(); });
  const send = async (path, body) => {
    const waits = [];
    const res = await worker.fetch(new Request('https://kairo1980.de' + path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }), env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    return { status: res.status, body: await res.json() };
  };
  const rows = () => env.DB._raw.prepare('SELECT * FROM orders').all();
  return { env, send, rows };
}
const id = () => crypto.randomUUID();

test('during the closure, for after it: 20 % in all, never 30, however it is typed', async (t) => {
  const w = world(t, DURING);
  for (const code of [CODE, ' newyear20 ']) {
    const r = await w.send('/api/orders/announce', { ...ORDER, code, checkoutId: id() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  for (const row of w.rows()) {
    assert.deepEqual([row.subtotal, row.discount, row.total], [2900, 580, 2320]);
  }
});

test('without the code the same order keeps the usual 10 %', async (t) => {
  const w = world(t, DURING);
  await w.send('/api/orders/announce', { ...ORDER, checkoutId: id() });
  assert.equal(w.rows()[0].discount, 290);
});

test('paid online: charged with the 20 %, and handed over at that price after we are open again', async (t) => {
  const w = world(t, DURING);
  const paying = { ...ORDER, method: 'paypal', code: CODE };
  assert.equal((await w.send('/api/payments', { ...paying, expectedTotal: 2610 })).body.error.code, 'total_changed');
  const paid = await w.send('/api/payments', { ...paying, expectedTotal: 2320 });
  assert.equal(paid.status, 201, JSON.stringify(paid.body));
  assert.equal(paid.body.amount, 2320);
  w.env.DB._raw.prepare("UPDATE payments SET status = 'captured', captured_at = ? WHERE id = ?")
    .run(new Date().toISOString(), paid.body.id);

  mock.timers.setTime(Date.parse('2027-01-04T00:05:00+01:00'));
  const r = await w.send('/api/orders/announce', { ...ORDER, code: CODE, paymentId: paid.body.id });
  assert.equal(r.body.recorded, true, JSON.stringify(r.body));
  assert.deepEqual([w.rows()[0].total, w.rows()[0].pay_method], [2320, 'online']);
});

const refusedCases = [
  ['a wrong code', DURING, undefined, { code: 'KAIRO50' }],
  ['the first minute we are open again', '2027-01-04T00:00:00+01:00', undefined, {}],
  ['a holiday ended early at /admin', DURING, null, {}],
  ['before the closure begins', '2026-12-23T12:00:00+01:00', undefined, {}],
  ['another closure later on', '2027-06-02T12:00:00+02:00', { from: '2027-06-01', until: '2027-06-10' },
    { when: { date: '2027-06-12', time: '18:00' } }]
];
for (const [name, now, holiday, extra] of refusedCases) {
  test('refused, and nothing is stored: ' + name, async (t) => {
    const w = world(t, now, holiday);
    const order = { ...ORDER, code: CODE, ...extra };
    const r = await w.send('/api/orders/announce', { ...order, checkoutId: id() });
    assert.equal(r.body.error?.code, 'code_invalid', JSON.stringify(r.body));
    assert.equal(r.body.definitive, true);
    assert.equal((await w.send('/api/payments', { ...order, method: 'paypal', expectedTotal: 2320 })).body.error.code, 'code_invalid');
    assert.equal(w.rows().length, 0);

    // The same order without it goes through at the usual 10 %.
    const plain = await w.send('/api/orders/announce', { ...order, code: undefined, checkoutId: id() });
    assert.equal(plain.body.recorded, true, JSON.stringify(plain.body));
    assert.equal(w.rows()[0].discount, 290);
  });
}
