/* Delivered, or handed over: the owner's word about an order (PO-17; KBOSS loop
   DELIVERY_PRICING round 48, O1–O4).

   Each test names what would be wrong without it. They run against the real schema and
   the real statements, in a D1-shaped SQLite whose batch is one transaction, as D1's is. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv, fakePayPal } from '../helpers/env.js';
import { readFileSync } from 'node:fs';
import { transition, transitionStatement, fromOurOwnPage } from '../../worker/admin/fulfilment.js';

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
  // Nor is a trusted page posting to somewhere else, nor one name of the site to the other.
  assert.equal(fromOurOwnPage(req('https://kairo1980.de'), prod), false);
  const www = new URL('https://www.kairo1980.de/admin/orders/delivered');
  assert.equal(fromOurOwnPage(req('https://www.kairo1980.de'), www), true);
  assert.equal(fromOurOwnPage(req('https://kairo1980.de'), www), false);
});

test('a request that names no order, or no revision, changes nothing', async (t) => {
  const s = await setUp(t);
  assert.equal(noteOf(await press(s, 'delivered', {})), 'invalid');
  assert.equal(noteOf(await press(s, 'delivered', { revision: 'abc' })), 'invalid');
  assert.equal(noteOf(await press(s, 'delivered', { revision: '0', id: '' })), 'invalid');
  assert.equal(noteOf(await press(s, 'delivered', { revision: '0', id: 'no-such-order' })), 'changed');
  assert.equal((await row(s.env, s.reference)).revision, 0);
});

test('the database refuses an order that changes except through its event', async (t) => {
  const s = await setUp(t);
  const raw = s.env.DB._raw;
  const ev = (rev, action) => raw.prepare(
    "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, ?, ?, 'owner_admin', 'admin', '2026-08-14T18:30:00.000Z')"
  );
  for (const sql of [
    "UPDATE orders SET fulfilment_source = 'owner_admin', fulfilment_confirmed_at = 'x', revision = 1 WHERE id = ?",
    "UPDATE orders SET cancelled_at = datetime('now') WHERE id = ?",
    "UPDATE orders SET cancelled_reason = 'edited' WHERE id = ?",
    'UPDATE orders SET revision = 5 WHERE id = ?'
  ]) assert.throws(() => raw.prepare(sql).run(s.id), /only through its event/, sql);

  // An event names the next revision and a transition that holds -- or it is not written.
  assert.throws(() => ev().run(s.id, 2, 'confirm'), /cannot make that change/, 'a skipped revision');
  assert.throws(() => ev().run(s.id, 1, 'retract'), /cannot make that change/, 'retracting nothing');
  assert.throws(() => ev().run(s.id, 1, 'restore'), /cannot make that change/, 'restoring an order never cancelled');
  assert.equal((await events(s.env, s.id)).length, 0, 'no orphan event');

  // The event IS the change: written, it has been applied, exactly.
  ev().run(s.id, 1, 'confirm');
  const order = await row(s.env, s.reference);
  assert.deepEqual([order.revision, order.fulfilment_source, order.fulfilment_confirmed_at], [1, 'owner_admin', '2026-08-14T18:30:00.000Z']);
  // And an event already written cannot be reused to make some other change.
  assert.throws(() => raw.prepare(
    "UPDATE orders SET fulfilment_source = 'owner_bulk_po17' WHERE id = ?").run(s.id), /only through its event/);

  // Who and what are bounded: the account label, a known source, a known operation.
  for (const sql of [
    "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 2, 'retract', 'owner_admin', 'kitchen-login-7', '2026-08-14T18:30:00.000Z')",
    "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 2, 'retract', 'guest', 'admin', '2026-08-14T18:30:00.000Z')",
    "INSERT INTO order_events (order_id, revision, action, source, actor, operation, at) VALUES (?, 2, 'retract', 'owner_admin', 'admin', 'po17', '2026-08-14T18:30:00.000Z')",
    "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 2, 'retract', 'owner_bulk_po17', 'admin', '2026-08-14T18:30:00.000Z')",
    "INSERT INTO order_events (order_id, revision, action, source, actor, reason, at) VALUES (?, 2, 'retract', 'owner_admin', 'admin', 'why', '2026-08-14T18:30:00.000Z')"
  ]) assert.throws(() => raw.prepare(sql).run(s.id), /CHECK/, sql);

  // And what was said is never rewritten or removed.
  assert.throws(() => raw.prepare("UPDATE order_events SET actor = 'admin'").run(), /append-only/);
  assert.throws(() => raw.prepare('DELETE FROM order_events').run(), /append-only/);
});

test('a cancellation from before the button can still be put back', async (t) => {
  const s = await setUp(t);
  // A row as migration 0005 left one: cancelled, at revision 0, with no event. Written by
  // lifting the guard for a moment, as the migration found such rows already there.
  const raw = s.env.DB._raw;
  const sql = readFileSync(new URL('../../migrations/0009_an_order_was_delivered.sql', import.meta.url), 'utf8');
  const guard = sql.slice(
    sql.indexOf('CREATE TRIGGER IF NOT EXISTS an_order_changes_only_through_its_event'),
    sql.indexOf('CREATE TRIGGER IF NOT EXISTS order_events_never_change')
  );
  raw.exec('DROP TRIGGER an_order_changes_only_through_its_event');
  raw.prepare("UPDATE orders SET cancelled_at = '2026-08-14 19:00:00', cancelled_reason = 'closed' WHERE id = ?").run(s.id);
  raw.exec(guard);
  assert.equal(noteOf(await press(s, 'cancel', { revision: '0', restore: '1' })), 'restore');
  const order = await row(s.env, s.reference);
  assert.deepEqual([order.cancelled_at, order.cancelled_reason, order.revision], [null, null, 1]);
});

test('the retention sweep still empties an old order beside its events', async (t) => {
  const s = await setUp(t);
  await press(s, 'delivered', { revision: '0' });
  s.env.DB._raw.prepare("UPDATE orders SET created_at = '2010-01-01 00:00:00' WHERE id = ?").run(s.id);
  const { runRetention } = await import('../../worker/retention.js');
  await runRetention(s.env);
  const order = await row(s.env, s.reference);
  assert.ok(order.details_purged_at, "the guest's details were not emptied");
  assert.equal(order.customer_phone, null);
  assert.equal(order.fulfilment_source, 'owner_admin', 'what became of the order is kept');
  assert.equal((await events(s.env, s.id)).length, 1);
});

test('an event the database refuses leaves the order as it was', async (t) => {
  const s = await setUp(t);
  await assert.rejects(transition(s.env, {
    id: s.id, revision: 0, action: 'confirm', source: 'guest', now: new Date().toISOString()
  }));
  const order = await row(s.env, s.reference);
  assert.equal(order.revision, 0);
  assert.equal(order.fulfilment_source, null);
  assert.equal((await events(s.env, s.id)).length, 0);
  assert.throws(() => transitionStatement(s.env.DB, { id: s.id, revision: 0, action: 'delete' }));
});

test('a confirmation and a cancellation pressed together: one wins, the other changes nothing', async (t) => {
  const s = await setUp(t);
  const [a, b] = await Promise.all([
    press(s, 'delivered', { revision: '0' }),
    press(s, 'cancel', { revision: '0', reason: 'rang' })
  ]);
  const notes = [noteOf(a), noteOf(b)];
  assert.equal(notes.filter((n) => n === 'changed').length, 1, String(notes));
  assert.ok(notes.includes('confirm') || notes.includes('cancel'));
  assert.equal((await row(s.env, s.reference)).revision, 1);
  assert.equal((await events(s.env, s.id)).length, 1);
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
  // A valid confirmation first, then one the CHECK refuses: D1 runs a batch as one
  // transaction, so the first must not survive the second.
  await assert.rejects(s.env.DB.batch([
    transitionStatement(s.env.DB, { id: s.id, revision: 0, action: 'confirm', source: 'owner_admin', now }),
    transitionStatement(s.env.DB, { id: s.id, revision: 1, action: 'retract', source: 'guest', now })
  ]));
  assert.equal((await row(s.env, s.reference)).revision, 0);
  assert.equal((await events(s.env, s.id)).length, 0);
});

test('a report day loses no hour and gains none when the clocks go forward', async (t) => {
  const s = await setUp(t);
  // 29 March 2026 is 23 hours long in Berlin. 22:30 UTC that night is already 00:30 on the
  // Monday, which "midnight plus 24 hours" (23:00 UTC) used to count on the Sunday.
  s.env.DB._raw.prepare("UPDATE orders SET created_at = '2026-03-29 22:30:00' WHERE id = ?").run(s.id);
  const day = (d) => worker.fetch(new Request(`${SITE}/api/reports/orders?from=${d}&to=${d}`,
    { headers: { authorization: 'Bearer tok' } }), s.env, s.c).then((r) => r.json());
  assert.equal((await day('2026-03-29')).orders.length, 0);
  assert.equal((await day('2026-03-30')).orders.length, 1);
});

test('the report says when the database answered, from the same statement', async (t) => {
  const s = await setUp(t);
  const reported = await report(s);
  assert.match(reported.readAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

/* ---- KBOSS R48 (4) O1/O4: the database's clock, whole revisions, the reason erased ---- */

test("an event's time is the database's own instant, never the Worker's", async (t) => {
  const s = await setUp(t);
  // A Worker clock an hour fast must not move the event: the time is not the Worker's.
  const realNow = Date.now;
  Date.now = () => realNow() + 3600_000;
  try {
    assert.equal(noteOf(await press(s, 'delivered', { revision: '0' })), 'confirm');
  } finally {
    Date.now = realNow;
  }
  const [event] = await events(s.env, s.id);
  const order = await row(s.env, s.reference);
  assert.match(event.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(order.fulfilment_confirmed_at, event.at);
  const reported = await report(s);
  assert.ok(Date.parse(event.at) <= Date.parse(reported.readAt),
    'the event postdates the read that saw it');
  assert.ok(Math.abs(Date.parse(event.at) - realNow()) < 60_000, 'not the database clock');
});

test('an event time that is not a real UTC instant is refused', async (t) => {
  const s = await setUp(t);
  const raw = s.env.DB._raw;
  for (const at of ['x', '2026-02-30T12:00:00.000Z', '2026-08-14 18:30:00', '2026-08-14T18:30:00Z',
    '2026-08-14T18:30:00.000+02:00']) {
    assert.throws(() => raw.prepare(
      "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 1, 'confirm', 'owner_admin', 'admin', ?)"
    ).run(s.id, at), /CHECK/, at);
  }
  assert.equal((await events(s.env, s.id)).length, 0);
});

test('a revision that is not a whole number is refused', async (t) => {
  const s = await setUp(t);
  const raw = s.env.DB._raw;
  // '1' is stored as the integer 1 by the column's affinity; these stay what they are.
  for (const revision of [1.5, 'one', '1x']) {
    assert.throws(() => raw.prepare(
      "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, ?, 'confirm', 'owner_admin', 'admin', '2026-08-14T18:30:00.000Z')"
    ).run(s.id, revision), /CHECK|cannot make that change/, String(revision));
  }
  assert.equal((await events(s.env, s.id)).length, 0);
  assert.throws(() => raw.prepare(
    "INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at, revision) VALUES ('r-text', 'K-T', 'pickup', 'onsite', '[]', 1, 1, datetime('now'), 0.5)"
  ).run(), /CHECK/);
});

test("a cancellation's reason goes with the guest's details, on the order and its event", async (t) => {
  const s = await setUp(t);
  assert.equal(noteOf(await press(s, 'cancel', { revision: '0', reason: 'Frau Muster rief an' })), 'cancel');
  const raw = s.env.DB._raw;
  // Before the sweep, nobody may empty or edit it.
  assert.throws(() => raw.prepare('UPDATE order_events SET reason = NULL').run(), /append-only/);
  assert.throws(() => raw.prepare('UPDATE orders SET cancelled_reason = NULL WHERE id = ?').run(s.id), /only through its event/);

  raw.prepare("UPDATE orders SET created_at = '2010-01-01 00:00:00' WHERE id = ?").run(s.id);
  const before = (await events(s.env, s.id))[0];
  assert.equal(before.reason, 'Frau Muster rief an');
  const { runRetention } = await import('../../worker/retention.js');
  await runRetention(s.env);
  const order = await row(s.env, s.reference);
  const [after] = await events(s.env, s.id);
  assert.equal(order.cancelled_reason, null, 'the reason outlived the guest on the order');
  assert.equal(after.reason, null, 'the reason outlived the guest on its event');
  assert.ok(order.cancelled_at, 'what became of the order is kept');
  assert.deepEqual({ ...after, reason: before.reason }, { ...before }, 'only the words were emptied');
  // Even after the sweep, an event changes in no other way, and is never removed.
  assert.throws(() => raw.prepare("UPDATE order_events SET at = '2026-01-01T00:00:00.000Z'").run(), /append-only/);
  assert.throws(() => raw.prepare("UPDATE orders SET cancelled_reason = 'new words' WHERE id = ?").run(s.id), /only through its event/);
  assert.throws(() => raw.prepare('DELETE FROM order_events').run(), /append-only/);
  // And a second run changes nothing.
  await runRetention(s.env);
  assert.deepEqual((await events(s.env, s.id))[0], after);
});

test('a report of no orders still answers on the database clock', async (t) => {
  const s = await setUp(t);
  const empty = await worker.fetch(new Request(`${SITE}/api/reports/orders?from=2001-01-01&to=2001-01-02`,
    { headers: { authorization: 'Bearer tok' } }), s.env, s.c).then((r) => r.json());
  assert.equal(empty.orders.length, 0);
  assert.match(empty.readAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.ok(Math.abs(Date.parse(empty.readAt) - Date.now()) < 60_000);
});


/* ---- KBOSS R48 (5) O1: a cancellation after the sweep keeps no reason ---- */

test('an order cancelled after its guest details were swept is cancelled, and keeps no reason', async () => {
  const { freshDatabase } = await import('../helpers/d1.js');
  const { transition } = await import('../../worker/admin/fulfilment.js');
  const DB = freshDatabase();
  DB._raw.prepare(
    `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at)
     VALUES ('swept', 'K-S', 'delivery', 'onsite', '[]', 1000, 1000, '2026-08-01 18:00:00')`
  ).run();
  DB._raw.prepare("UPDATE orders SET details_purged_at = '2026-11-01T00:00:00.000Z' WHERE id = 'swept'").run();
  const ok = await transition({ DB }, {
    id: 'swept', revision: 0, action: 'cancel', source: 'owner_admin', reason: 'guest Anna rang'
  });
  assert.equal(ok, true, 'the cancellation itself was refused');
  const order = DB._raw.prepare("SELECT cancelled_at, cancelled_reason FROM orders WHERE id = 'swept'").get();
  const event = DB._raw.prepare("SELECT action, reason FROM order_events WHERE order_id = 'swept'").get();
  assert.ok(order.cancelled_at);
  assert.equal(order.cancelled_reason, null, 'personal text came back onto a swept order');
  assert.deepEqual([event.action, event.reason], ['cancel', null]);
  // Nor by a hand-written cancellation on another swept order.
  DB._raw.prepare(
    `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at)
     VALUES ('swept-2', 'K-T', 'delivery', 'onsite', '[]', 1000, 1000, '2026-08-01 18:00:00')`
  ).run();
  DB._raw.prepare("UPDATE orders SET details_purged_at = '2026-11-01T00:00:00.000Z' WHERE id = 'swept-2'").run();
  assert.throws(() => DB._raw.prepare(
    "INSERT INTO order_events (order_id, revision, action, source, actor, reason, at) VALUES ('swept-2', 1, 'cancel', 'owner_admin', 'admin', 'guest Anna rang', '2026-11-30T00:00:00.000Z')"
  ).run(), /guest details were erased/);
  assert.equal(DB._raw.prepare("SELECT count(*) AS n FROM order_events WHERE order_id = 'swept-2'").get().n, 0);
});

/* A real browser computes the Origin it sends with a form from the page's Referrer-Policy
   (Fetch, "append a request Origin header"): under `no-referrer` it is `null` for every
   POST, and the check above then refuses the site's own buttons. That reached production
   on 01.12.2026 because every test here set the Origin header itself. */
const ORIGIN_SENT_FOR_SAME_ORIGIN_POST = {
  'no-referrer': 'null',
  'same-origin': SITE,
  'strict-origin': SITE,
  'strict-origin-when-cross-origin': SITE,
  'no-referrer-when-downgrade': SITE,
  origin: SITE,
  'origin-when-cross-origin': SITE
};

test('every admin page lets the browser send the Origin its own buttons are checked for', async (t) => {
  const s = await setUp(t);
  for (const path of ['/admin', '/admin/orders?day=2026-11-29', '/admin/po17']) {
    const page = await worker.fetch(new Request(`${SITE}${path}`, { headers: { cookie: s.cookie } }), s.env, s.c);
    assert.equal(page.status, 200, path);
    const policy = page.headers.get('referrer-policy');
    assert.ok(policy in ORIGIN_SENT_FOR_SAME_ORIGIN_POST, `${path}: unknown policy ${policy}`);
    const origin = ORIGIN_SENT_FOR_SAME_ORIGIN_POST[policy];
    assert.equal(origin, SITE, `${path}: under ${policy} a browser posts Origin ${origin}`);
    // And the button pressed from that page, with what the browser would send, is taken.
    if (path.startsWith('/admin/orders')) {
      const res = await press(s, 'delivered', { revision: '0' }, { Origin: origin, 'Sec-Fetch-Site': 'same-origin' });
      assert.equal(noteOf(res), 'confirm', path);
    }
  }
  const login = await worker.fetch(new Request(`${SITE}/admin/login`), s.env, s.c);
  assert.equal(ORIGIN_SENT_FOR_SAME_ORIGIN_POST[login.headers.get('referrer-policy')], SITE, 'login page');
});
