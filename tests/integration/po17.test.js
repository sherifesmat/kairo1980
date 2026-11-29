/* PO-17, once: the 30 orders before the Delivered button (KBOSS loop DELIVERY_PRICING
   round 48, O5–O6). The write must be all 30 or none, exactly once, and only from the
   exact state the owner approved. Each test names what would be wrong without it. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { freshDatabase } from '../helpers/d1.js';
import { preflight, apply } from '../../worker/admin/po17.js';
import { OPERATION, DIGEST, EXCLUDED, ORDERS } from '../../worker/admin/po17-manifest.js';
import { transition } from '../../worker/admin/fulfilment.js';

const sqliteUTC = (iso) => new Date(iso).toISOString().slice(0, 19).replace('T', ' ');

/** The site as it stands: the 30, the excluded cancelled one, and an order after them. */
function site() {
  const DB = freshDatabase();
  const add = DB._raw.prepare(
    `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at)
     VALUES (?, ?, ?, 'onsite', '[]', 1000, 1000, ?)`
  );
  ORDERS.forEach(([id, type, placed], i) => add.run(id, `K-${i}`, type, sqliteUTC(placed)));
  add.run(EXCLUDED[0], 'K-X', 'pickup', '2026-08-14 18:10:04');
  add.run('after-the-button', 'K-N', 'delivery', '2026-11-29 18:00:00');
  // The excluded order was cancelled the only way an order changes: through its event.
  DB._raw.prepare("INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 1, 'cancel', 'owner_admin', 'admin', 'x')").run(EXCLUDED[0]);
  return { DB };
}

const marked = (env) => env.DB._raw.prepare(
  "SELECT count(*) AS n FROM orders WHERE fulfilment_source = 'owner_bulk_po17'").get().n;
const eventsOf = (env) => env.DB._raw.prepare(
  'SELECT count(*) AS n FROM order_events WHERE operation = ?').get(OPERATION).n;

test('the website copy of the manifest is the file the owner approves', (t) => {
  // The approved file lives in the KBOSS repository, checked out beside this one on the
  // machine that releases; a CI run of this repository alone checks the digest below.
  const beside = new URL('../../../Repository/docs/development/po17_frozen_website_orders.json', import.meta.url);
  if (!existsSync(beside)) {
    // At release it is mandatory: the run that approves the write must have compared them.
    assert.notEqual(process.env.PO17_RELEASE, '1', 'PO17_RELEASE=1 needs the KBOSS repository beside this one');
    return t.skip('the KBOSS repository is not checked out beside this one');
  }
  const approved = JSON.parse(readFileSync(beside, 'utf8'));
  assert.deepEqual(
    ORDERS,
    approved.orders.map((o) => [o.website_order_id, o.type, o.placed_at]),
    'the site would mark a different set than the one approved'
  );
  assert.deepEqual(EXCLUDED, approved.excluded_order_ids);
  const ids = ORDERS.map(([id]) => id).sort();
  assert.equal(createHash('sha256').update(ids.join('\n')).digest('hex'), DIGEST);
  assert.equal(DIGEST, approved.digest_sha256_of_sorted_ids_newline_joined);
  assert.deepEqual(
    [ORDERS.length, ORDERS.filter(([, t]) => t === 'delivery').length, ORDERS.filter(([, t]) => t === 'pickup').length],
    [30, 20, 10]
  );
});

test('the manifest holds 30 distinct orders under its digest', () => {
  const ids = ORDERS.map(([id]) => id);
  assert.equal(new Set(ids).size, 30);
  assert.equal(createHash('sha256').update([...ids].sort().join('\n')).digest('hex'), DIGEST);
});

test('from the approved state it marks exactly the 30, once', async () => {
  const env = site();
  assert.equal((await preflight(env)).state, 'initial');
  const done = await apply(env, '2026-11-30T10:00:00.000Z');
  assert.equal(done.written, true);
  assert.equal(marked(env), 30);
  assert.equal(eventsOf(env), 30);
  const receipt = env.DB._raw.prepare('SELECT * FROM operation_receipts').get();
  assert.deepEqual([receipt.expected, receipt.applied, receipt.digest, receipt.actor], [30, 30, DIGEST, 'admin']);
  // Nothing else: not the order after the button, not the cancelled one.
  const others = env.DB._raw.prepare(
    "SELECT id FROM orders WHERE fulfilment_source IS NOT NULL AND id IN (?, 'after-the-button')").all(EXCLUDED[0]);
  assert.deepEqual(others, []);

  const again = await apply(env);
  assert.deepEqual([again.state, again.written], ['applied', false]);
  assert.equal(eventsOf(env), 30, 'a second run marked orders again');
});

test('an order taken back by hand afterwards is never marked again', async () => {
  const env = site();
  await apply(env);
  const [id] = ORDERS[0];
  const { revision } = env.DB._raw.prepare('SELECT revision FROM orders WHERE id = ?').get(id);
  assert.equal(await transition(env, { id, revision, action: 'retract', source: 'owner_admin', now: 'x' }), true);
  assert.equal((await apply(env)).written, false);
  assert.equal(marked(env), 29, "the owner's later word must win");
});

for (const [name, drift] of [
  ['one order is missing', (raw) => raw.prepare('DELETE FROM orders WHERE id = ?').run(ORDERS[3][0])],
  ['one order has another type', (raw) => raw.prepare("UPDATE orders SET order_type = 'pickup' WHERE id = ?").run(ORDERS[0][0])],
  ['one order has another time', (raw) => raw.prepare("UPDATE orders SET created_at = '2026-01-01 00:00:00' WHERE id = ?").run(ORDERS[1][0])],
  ['one order was cancelled', (raw) => {
    raw.prepare("INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 1, 'cancel', 'owner_admin', 'admin', 'x')").run(ORDERS[2][0]);
  }],
  ['one order is already marked', (raw) => {
    raw.prepare("INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 1, 'confirm', 'owner_admin', 'admin', 'x')").run(ORDERS[4][0]);
  }],
  ['the excluded order was put back', (raw) => {
    raw.prepare("INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 2, 'restore', 'owner_admin', 'admin', 'x')").run(EXCLUDED[0]);
  }]
]) {
  test(`a drifted site is refused, untouched: ${name}`, async () => {
    const env = site();
    drift(env.DB._raw);
    const found = await apply(env);
    assert.deepEqual([found.state, found.written], ['drifted', false]);
    assert.ok(found.problems.length >= 1);
    assert.equal(eventsOf(env), 0);
    assert.equal(env.DB._raw.prepare('SELECT count(*) AS n FROM operation_receipts').get().n, 0);
  });
}

test('an order that changes between the read and the write rolls back all 30', async () => {
  const env = site();
  // The owner presses "Did not take it" on one of the 30 in the instant between the
  // preflight and the batch: its guarded statements match nothing, only 29 events would
  // be recorded, and the receipt's CHECK must take the other 29 back with it.
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = async (statements) => {
    const [id] = ORDERS[7];
    await transition({ DB: { batch, prepare: env.DB.prepare } },
      { id, revision: 0, action: 'cancel', source: 'owner_admin', now: 'x', reason: 'rang' });
    return batch(statements);
  };
  const found = await apply(env);
  assert.equal(found.written, false);
  assert.match(found.error, /Nothing was written/);
  assert.equal(marked(env), 0, 'never 29');
  assert.equal(eventsOf(env), 0);
  assert.equal(env.DB._raw.prepare('SELECT count(*) AS n FROM operation_receipts').get().n, 0);
});

test('the excluded order put back inside the write rolls back all 30', async () => {
  const env = site();
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = async (statements) => {
    // Restored in the instant after the preflight read it as cancelled.
    env.DB._raw.prepare("INSERT INTO order_events (order_id, revision, action, source, actor, at) VALUES (?, 2, 'restore', 'owner_admin', 'admin', 'x')").run(EXCLUDED[0]);
    return batch(statements);
  };
  const found = await apply(env);
  assert.equal(found.written, false);
  assert.equal(marked(env), 0);
  assert.equal(env.DB._raw.prepare('SELECT count(*) AS n FROM operation_receipts').get().n, 0);
});

test('two presses at once write it once', async () => {
  const env = site();
  const results = await Promise.all([apply(env), apply(env)]);
  assert.equal(results.filter((r) => r.state === 'applied').length, 2);
  assert.equal(eventsOf(env), 30);
  assert.equal(env.DB._raw.prepare('SELECT count(*) AS n FROM operation_receipts').get().n, 1);
});

test('a receipt that does not check out is drift, never "already done"', async () => {
  const env = site();
  await apply(env);
  // An event under the operation for an order outside the set (possible only by a hand
  // insert, which the CHECKs otherwise allow for an ordinary confirm).
  env.DB._raw.prepare(
    "INSERT INTO order_events (order_id, revision, action, source, actor, operation, at) VALUES ('after-the-button', 1, 'confirm', 'owner_bulk_po17', 'admin', 'po17', 'x')"
  ).run();
  const found = await preflight(env);
  assert.equal(found.state, 'drifted');
  assert.match(found.problems.join(' '), /not exactly the 30/);
});

test('the receipt and its events can never be deleted or changed', async () => {
  const env = site();
  await apply(env);
  const raw = env.DB._raw;
  assert.throws(() => raw.prepare('DELETE FROM operation_receipts').run(), /append-only/);
  assert.throws(() => raw.prepare("UPDATE operation_receipts SET applied = 1, expected = 1").run(), /append-only/);
  assert.throws(() => raw.prepare("DELETE FROM order_events WHERE operation = 'po17'").run(), /append-only/);
});

test('a write that fails for another reason is reread, reported and never retried', async () => {
  const env = site();
  let calls = 0;
  env.DB.batch = async () => { calls += 1; throw new Error('network went away'); };
  const found = await apply(env);
  assert.equal(calls, 1);
  assert.equal(found.written, false);
  assert.match(found.error, /did not complete.*not retried/);
  assert.equal(found.state, 'initial');
});

test('a write that committed but whose answer was lost is reported as done, once', async () => {
  const env = site();
  const batch = env.DB.batch.bind(env.DB);
  env.DB.batch = async (statements) => { await batch(statements); throw new Error('connection reset'); };
  const found = await apply(env);
  assert.deepEqual([found.state, found.written, found.marked], ['applied', true, 30]);
  assert.equal(eventsOf(env), 30);
});
