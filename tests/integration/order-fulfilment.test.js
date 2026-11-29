/* Delivered, or handed over: the owner's word about an order (PO-17; KBOSS loop
   DELIVERY_PRICING round 48, O1–O4).

   Each test names what would be wrong without it. They run against the real schema and
   the real statements, in a D1-shaped SQLite whose batch is one transaction, as D1's is. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv, fakePayPal } from '../helpers/env.js';
import { transition, transitionStatements, fromOurOwnPage } from '../../worker/admin/fulfilment.js';

const MENU = { koshari: { price: 1450, name: 'Koshari' } };
const ADMIN = { ADMIN_USER: 'kitchen-login-7', ADMIN_PASSWORD: 'correct-horse-battery-staple' };
const SITE = 'https://kairo1980.de';
const ORDER = {
  items: { koshari: 2 },
  type: 'delivery',
  business: false,
  postcode: '68766', town: 'Hockenheim',
  time: 'Heute 19:30',
  name: 'Test Guest',
  phone: '+49 000 0000000',
  address: 'Teststrasse 1'
};

function ctx() {
  const promises = [];
  return { waitUntil: (p) => promises.push(p), settled: () => Promise.all(promises) };
}

async function setUp(t) {
  const env = workerEnv(MENU, { ...ADMIN, REPORT_TOKEN: 'tok' });
  const c = ctx();
  const paypal = fakePayPal({});
  t.after(() => paypal.restore());
  const signIn = await worker.fetch(new Request(`${SITE}/admin/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username: ADMIN.ADMIN_USER, password: ADMIN.ADMIN_PASSWORD })
  }), env, c);
  const cookie = (signIn.headers.get('set-cookie') || '').split(';')[0];
  const placed = await worker.fetch(new Request(`${SITE}/api/orders/announce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ORDER)
  }), env, c);
  const { reference } = await placed.json();
  await c.settled();
  const order = await row(env, reference);
  return { env, c, cookie, reference, id: order.id };
}

const row = (env, reference) =>
  env.DB.prepare('SELECT * FROM orders WHERE reference = ?1').bind(reference).first();
const events = async (env, id) =>
  (await env.DB.prepare('SELECT * FROM order_events WHERE order_id = ?1 ORDER BY revision')
    .bind(id).all()).results;

function press(s, path, fields, headers = { Origin: SITE }) {
  return worker.fetch(new Request(`${SITE}/admin/orders/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', cookie: s.cookie, ...headers },
    body: new URLSearchParams({ id: s.id, day: '2026-11-29', ...fields })
  }), s.env, s.c);
}
const noteOf = (res) => new URL(res.headers.get('location')).searchParams.get('note');

const report = (s) => worker
  .fetch(new Request(`${SITE}/api/reports/orders`, { headers: { authorization: 'Bearer tok' } }), s.env, s.c)
  .then((r) => r.json());

test('the Delivered button records the owner\'s word, and the books are told', async (t) => {
  const s = await setUp(t);
  const res = await press(s, 'delivered', { revision: '0' });
  assert.equal(res.status, 303, 'a refresh must not repeat it');
  assert.equal(noteOf(res), 'confirm');

  const order = await row(s.env, s.reference);
  assert.equal(order.fulfilment_source, 'owner_admin');
  assert.ok(order.fulfilment_confirmed_at);
  assert.equal(order.revision, 1);
  const [event] = await events(s.env, s.id);
  assert.deepEqual([event.action, event.source, event.actor, event.revision], ['confirm', 'owner_admin', 'admin', 1]);

  const reported = (await report(s)).orders.find((o) => o.reference === s.reference);
  assert.equal(reported.fulfilled, true);
  assert.equal(reported.fulfilmentSource, 'owner_admin');
  assert.equal(reported.fulfilmentActor, 'admin');
  assert.match(reported.fulfilmentConfirmedAt, /Z$/);
  assert.equal(reported.revision, 1);
  assert.equal('deliveredAt' in reported, false, 'a confirmation is not an arrival time');
  // The account, never its username: that is half of the credential.
  assert.equal(JSON.stringify(reported).includes(ADMIN.ADMIN_USER), false);
});

test('an unconfirmed order reports the whole group as not delivered', async (t) => {
  const s = await setUp(t);
  const reported = (await report(s)).orders.find((o) => o.reference === s.reference);
  assert.deepEqual(
    [reported.fulfilled, reported.fulfilmentSource, reported.fulfilmentConfirmedAt, reported.fulfilmentActor],
    [false, null, null, null]
  );
});

test('a replayed press changes nothing and says so', async (t) => {
  const s = await setUp(t);
  await press(s, 'delivered', { revision: '0' });
  const first = await row(s.env, s.reference);
  const again = await press(s, 'delivered', { revision: '0' });
  assert.equal(noteOf(again), 'changed', 'a false success would hide that nothing happened');
  assert.equal((await events(s.env, s.id)).length, 1);
  assert.equal((await row(s.env, s.reference)).fulfilment_confirmed_at, first.fulfilment_confirmed_at);
});

test('a stale page cannot take back a later confirmation', async (t) => {
  const s = await setUp(t);
  await press(s, 'delivered', { revision: '0' });            // r1 confirmed
  await press(s, 'delivered', { revision: '1', retract: '1' }); // r2 taken back
  await press(s, 'delivered', { revision: '2' });            // r3 confirmed again
  const stale = await press(s, 'delivered', { revision: '1', retract: '1' });
  assert.equal(noteOf(stale), 'changed');
  const order = await row(s.env, s.reference);
  assert.equal(order.fulfilment_source, 'owner_admin');
  assert.equal(order.revision, 3);
  assert.deepEqual((await events(s.env, s.id)).map((e) => e.action), ['confirm', 'retract', 'confirm']);
});

test('a delivered order cannot be marked not taken, nor a cancelled one delivered', async (t) => {
  const s = await setUp(t);
  await press(s, 'delivered', { revision: '0' });
  assert.equal(noteOf(await press(s, 'cancel', { revision: '1', reason: 'x' })), 'changed');
  await press(s, 'delivered', { revision: '1', retract: '1' });
  assert.equal(noteOf(await press(s, 'cancel', { revision: '2', reason: 'closed' })), 'cancel');
  assert.equal(noteOf(await press(s, 'delivered', { revision: '3' })), 'changed');
  assert.equal(noteOf(await press(s, 'cancel', { revision: '3', restore: '1' })), 'restore');
  assert.equal(noteOf(await press(s, 'cancel', { revision: '4', restore: '1' })), 'changed',
    'putting back an order that is not cancelled');
});

test('a form from anywhere but the site\'s own pages is refused', async (t) => {
  const s = await setUp(t);
  for (const headers of [
    {},
    { Origin: 'null' },
    { Origin: 'https://evil.example' },
    { Origin: 'https://kairo1980.de.evil.example' },
    { Origin: SITE, 'Sec-Fetch-Site': 'cross-site' },
    { Origin: SITE, 'Sec-Fetch-Site': 'same-site' },
    { Origin: SITE, 'Sec-Fetch-Site': 'none' }
  ]) {
    const res = await press(s, 'delivered', { revision: '0' }, headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
  }
  assert.equal((await row(s.env, s.reference)).revision, 0);
  // An older phone browser sends Origin but no fetch metadata: the exact Origin decides.
  assert.equal((await press(s, 'delivered', { revision: '0' }, { Origin: SITE })).status, 303);
});

test('the local dev server is trusted only as itself', () => {
  const local = new URL('http://127.0.0.1:8787/admin/orders/delivered');
  const req = (origin) => new Request(local, { method: 'POST', headers: { Origin: origin } });
  assert.equal(fromOurOwnPage(req('http://127.0.0.1:8787'), local), true);
  assert.equal(fromOurOwnPage(req('http://127.0.0.1:9999'), local), false);
  // On production, the Host a request claims is never trusted by itself.
  const prod = new URL('https://attacker.example/admin/orders/delivered');
  assert.equal(fromOurOwnPage(req('https://attacker.example'), prod), false);
});

test('a request that names no order, or no revision, changes nothing', async (t) => {
  const s = await setUp(t);
  assert.equal(noteOf(await press(s, 'delivered', {})), 'invalid');
  assert.equal(noteOf(await press(s, 'delivered', { revision: 'abc' })), 'invalid');
  assert.equal(noteOf(await press(s, 'delivered', { revision: '0', id: '' })), 'invalid');
  assert.equal(noteOf(await press(s, 'delivered', { revision: '0', id: 'no-such-order' })), 'changed');
  assert.equal((await row(s.env, s.reference)).revision, 0);
});

test('the database refuses an order that changes without its event', async (t) => {
  const s = await setUp(t);
  const raw = s.env.DB._raw;
  assert.throws(() => raw.prepare(
    "UPDATE orders SET fulfilment_source = 'owner_admin', fulfilment_confirmed_at = 'x', revision = 1 WHERE id = ?"
  ).run(s.id), /changes only with its event/);
  assert.throws(() => raw.prepare(
    "UPDATE orders SET cancelled_at = datetime('now') WHERE id = ?"
  ).run(s.id), /changes only with its event/);
  // Even with its event, a half-stated or contradictory mark is refused by the CHECKs.
  raw.prepare("INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 1, 'confirm', 'owner_admin', 'admin', 'x')").run(s.id);
  assert.throws(() => raw.prepare(
    "UPDATE orders SET fulfilment_source = 'owner_admin', revision = 1 WHERE id = ?"
  ).run(s.id), /CHECK/);
  assert.throws(() => raw.prepare(
    "UPDATE orders SET fulfilment_source = 'owner_admin', fulfilment_confirmed_at = 'x', cancelled_at = 'y', revision = 1 WHERE id = ?"
  ).run(s.id), /CHECK/);
  assert.throws(() => raw.prepare(
    "UPDATE orders SET fulfilment_source = 'guest', fulfilment_confirmed_at = 'x', revision = 1 WHERE id = ?"
  ).run(s.id), /CHECK/);
  // And what was said is never rewritten.
  assert.throws(() => raw.prepare("UPDATE order_events SET actor = 'someone'").run(), /append-only/);
  assert.throws(() => raw.prepare('DELETE FROM order_events').run(), /append-only/);
});

test('an event that cannot be written rolls the order back with it', async (t) => {
  const s = await setUp(t);
  // An unknown source fails the event's CHECK; the order's UPDATE in the same batch
  // must not survive it.
  await assert.rejects(transition(s.env, {
    id: s.id, revision: 0, action: 'confirm', source: 'guest', now: new Date().toISOString()
  }));
  const order = await row(s.env, s.reference);
  assert.equal(order.revision, 0);
  assert.equal(order.fulfilment_source, null);
  assert.equal((await events(s.env, s.id)).length, 0);
  assert.throws(() => transitionStatements(s.env.DB, { id: s.id, revision: 0, action: 'delete' }));
});

test('the orders page offers the right button for each state', async (t) => {
  const s = await setUp(t);
  const day = (await row(s.env, s.reference)).created_at.slice(0, 10);
  const page = (note = '') => worker.fetch(new Request(`${SITE}/admin/orders?day=${day}${note}`,
    { headers: { cookie: s.cookie } }), s.env, s.c).then((r) => r.text());
  let html = await page();
  assert.match(html, /action="\/admin\/orders\/delivered"[\s\S]*?name="revision" value="0"[\s\S]*?>Delivered</);
  await press(s, 'delivered', { revision: '0' });
  html = await page('&note=confirm');
  assert.match(html, /Not delivered after all/);
  assert.match(html, /tag done">DELIVERED/);
  assert.match(html, /Marked as delivered\./);
  assert.match(await page('&note=changed'), /this order changed meanwhile/);
});

test('a report day keeps its last hour when the clocks go back', async (t) => {
  const s = await setUp(t);
  // 25 October 2026 is 25 hours long in Berlin. 23:30 that evening is 22:30 UTC, which
  // "midnight plus 24 hours" (22:00 UTC) used to cut off.
  s.env.DB._raw.prepare("UPDATE orders SET created_at = '2026-10-25 22:30:00' WHERE id = ?").run(s.id);
  const res = await worker.fetch(new Request(`${SITE}/api/reports/orders?from=2026-10-25&to=2026-10-25`,
    { headers: { authorization: 'Bearer tok' } }), s.env, s.c).then((r) => r.json());
  assert.equal(res.orders.length, 1);
  const next = await worker.fetch(new Request(`${SITE}/api/reports/orders?from=2026-10-26&to=2026-10-26`,
    { headers: { authorization: 'Bearer tok' } }), s.env, s.c).then((r) => r.json());
  assert.equal(next.orders.length, 0, 'and it is not reported on the Monday too');
});

test('a batch that fails part-way leaves every earlier order as it was', async (t) => {
  const s = await setUp(t);
  const now = new Date().toISOString();
  // A valid confirmation first, then one whose event the CHECK refuses: D1 runs a batch as
  // one transaction, so the first must not survive the second. This is what makes a
  // one-off write over many orders all or nothing.
  await assert.rejects(s.env.DB.batch([
    ...transitionStatements(s.env.DB, { id: s.id, revision: 0, action: 'confirm', source: 'owner_admin', now }),
    ...transitionStatements(s.env.DB, { id: s.id, revision: 1, action: 'retract', source: 'guest', now })
  ]));
  assert.equal((await row(s.env, s.reference)).revision, 0);
  assert.equal((await events(s.env, s.id)).length, 0);
});
