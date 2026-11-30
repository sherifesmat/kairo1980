/* The owner's buttons on D1's real engine (KBOSS loop DELIVERY_PRICING round 48 (4), O3).

   The other suites run the real schema in node:sqlite. This one runs it in workerd, the
   runtime that serves the site, through wrangler's local platform proxy on a throwaway
   state directory -- never the remote database. It answers the one question node:sqlite
   cannot: does D1's own `meta.changes` count the event the INSERT wrote, and not the
   order row its trigger changed? If it counted both, every press would read as "changed
   meanwhile"; if it counted none, every stale press would read as done.

   Slow (it starts workerd), so it is its own command: `npm run test:workerd`. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { delivered, cancel } from '../../worker/admin/orders.js';
import { apply as applyPo17 } from '../../worker/admin/po17.js';
import { ORDERS, EXCLUDED_ORDERS } from '../../worker/admin/po17-manifest.js';

const SITE = 'https://kairo1980.de';
const state = mkdtempSync(join(tmpdir(), 'kairo-workerd-'));
let proxy;
let env;

before(async () => {
  // The migrations exactly as wrangler applies them, into the throwaway state only.
  execFileSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'kairo1980-payments',
    '--local', '--persist-to', state
  ], { stdio: 'pipe', env: { ...process.env, CI: '1' } });
  proxy = await getPlatformProxy({ persist: { path: join(state, 'v3') } });
  env = proxy.env;
});

after(async () => {
  await proxy?.dispose();
  rmSync(state, { recursive: true, force: true });
});

async function anOrder(id) {
  await env.DB.prepare(
    `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at)
     VALUES (?1, ?1, 'delivery', 'onsite', '[]', 1000, 1000, datetime('now'))`
  ).bind(id).run();
}

const press = (handler, id, fields) => handler(new Request(`${SITE}/admin/orders/x`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: SITE },
  body: new URLSearchParams({ id, day: '2026-11-29', ...fields })
}), env, new URL(`${SITE}/admin/orders/x`));
const noteOf = (res) => new URL(res.headers.get('location')).searchParams.get('note');
const order = (id) => env.DB.prepare('SELECT * FROM orders WHERE id = ?1').bind(id).first();
const eventsOf = async (id) => (await env.DB.prepare(
  'SELECT * FROM order_events WHERE order_id = ?1 ORDER BY revision').bind(id).all()).results;

test('a press on workerd says done exactly when its event was written', async () => {
  await anOrder('wd-1');
  const res = await press(delivered, 'wd-1', { revision: '0' });
  assert.equal(res.status, 303);
  assert.equal(noteOf(res), 'confirm', 'D1 did not count the event as the one change');
  const o = await order('wd-1');
  const [event] = await eventsOf('wd-1');
  assert.deepEqual([o.revision, o.fulfilment_source, o.fulfilment_confirmed_at], [1, 'owner_admin', event.at]);
  assert.match(event.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('a stale press on workerd says changed, and writes nothing', async () => {
  await anOrder('wd-2');
  assert.equal(noteOf(await press(delivered, 'wd-2', { revision: '0' })), 'confirm');
  const res = await press(cancel, 'wd-2', { revision: '0', reason: 'too late' });
  assert.equal(noteOf(res), 'changed', 'a stale press read as done');
  assert.equal((await eventsOf('wd-2')).length, 1);
  assert.equal((await order('wd-2')).cancelled_at, null);
});

test('on workerd, a direct change without its event and an impossible event are refused', async () => {
  await anOrder('wd-3');
  await assert.rejects(
    env.DB.prepare("UPDATE orders SET cancelled_at = datetime('now') WHERE id = 'wd-3'").run(),
    /only through its event/
  );
  await assert.rejects(env.DB.prepare(
    "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES ('wd-3', 1, 'retract', 'owner_admin', 'admin', '2026-11-29T18:00:00.000Z')"
  ).run(), /cannot make that change/);
  await assert.rejects(env.DB.prepare(
    "INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES ('wd-3', 1, 'confirm', 'owner_admin', 'admin', '2026-02-30T18:00:00.000Z')"
  ).run(), /CHECK/);
  assert.equal((await eventsOf('wd-3')).length, 0);
});

test('on workerd, a cancellation after the sweep is kept and its reason is not', async () => {
  await anOrder('wd-4');
  await env.DB.prepare("UPDATE orders SET details_purged_at = '2026-11-01T00:00:00.000Z' WHERE id = 'wd-4'").run();
  const res = await press(cancel, 'wd-4', { revision: '0', reason: 'guest Anna rang' });
  assert.equal(noteOf(res), 'cancel', 'D1 refused the cancellation of a swept order');
  const o = await order('wd-4');
  const [event] = await eventsOf('wd-4');
  assert.ok(o.cancelled_at);
  assert.deepEqual([o.cancelled_reason, event.reason], [null, null]);
  await anOrder('wd-5');
  await env.DB.prepare("UPDATE orders SET details_purged_at = '2026-11-01T00:00:00.000Z' WHERE id = 'wd-5'").run();
  await assert.rejects(env.DB.prepare(
    "INSERT INTO order_events (order_id, revision, action, source, actor, reason, at) VALUES ('wd-5', 1, 'cancel', 'owner_admin', 'admin', 'x', '2026-11-29T18:00:00.000Z')"
  ).run(), /guest details were erased/);
});

/* PO-17 on workerd: the one batch, its receipt, and all-or-none, on D1's own engine. */

const sqliteUTC = (iso) => new Date(iso).toISOString().slice(0, 19).replace('T', ' ');

async function thePo17Site() {
  const add = env.DB.prepare(
    `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at)
     VALUES (?1, ?1, ?2, 'onsite', '[]', 1000, 1000, ?3)`
  );
  await env.DB.batch([...ORDERS, ...EXCLUDED_ORDERS].map(([id, type, placed]) => add.bind(id, type, sqliteUTC(placed))));
  const [id] = EXCLUDED_ORDERS[0];
  await press(cancel, id, { revision: '0', reason: 'cancelled' });
}
const count = async (sql) => (await env.DB.prepare(sql).first()).n;

test('on workerd, PO-17 rolls back all 30 when the excluded order changes inside the write', async () => {
  await thePo17Site();
  const batch = env.DB.batch.bind(env.DB);
  const changed = { ...env, DB: Object.create(env.DB, {
    batch: { value: async (statements) => {
      await env.DB.prepare("UPDATE orders SET order_type = 'delivery' WHERE id = ?1").bind(EXCLUDED_ORDERS[0][0]).run();
      return batch(statements);
    } },
    prepare: { value: (sql) => env.DB.prepare(sql) }
  }) };
  const found = await applyPo17(changed);
  assert.notEqual(found.written, true);
  assert.equal(await count("SELECT count(*) AS n FROM order_events WHERE operation = 'po17'"), 0);
  assert.equal(await count('SELECT count(*) AS n FROM operation_receipts'), 0);
  // Put back exactly as it was, for the next test.
  await env.DB.prepare("UPDATE orders SET order_type = 'pickup' WHERE id = ?1").bind(EXCLUDED_ORDERS[0][0]).run();
});

test('on workerd, PO-17 writes all 30 once, with a receipt on the database clock', async () => {
  const found = await applyPo17(env);
  assert.deepEqual([found.state, found.written, found.marked], ['applied', true, 30], JSON.stringify(found.problems));
  assert.equal(await count("SELECT count(*) AS n FROM order_events WHERE operation = 'po17'"), 30);
  const receipt = await env.DB.prepare('SELECT * FROM operation_receipts').first();
  assert.equal(receipt.applied, 30);
  assert.match(receipt.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const again = await applyPo17(env);
  assert.deepEqual([again.state, again.written], ['applied', false]);
  assert.equal(await count("SELECT count(*) AS n FROM order_events WHERE operation = 'po17'"), 30);
});
