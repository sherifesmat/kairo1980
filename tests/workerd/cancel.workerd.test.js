/* Cancelling from KBOSS on D1's real engine (KBOSS loop PRODUCT round 45, W4): the receipt
   table is rebuilt under receipts that exist, by the same tool that does it on the live
   site, and one press at a time wins. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { cancelled, cancelPreview, delivered } from '../../worker/commands.js';
import { transition } from '../../worker/admin/fulfilment.js';

const LAST = '0012_cancelling_from_kboss.sql';
const root = mkdtempSync(join(tmpdir(), 'kairo-workerd-cancel-'));
const state = join(root, 'state');
const config = join(root, 'wrangler.json');
let proxy;
let env;

const migrate = () => execFileSync(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'),
  'd1', 'migrations', 'apply', 'test-db', '--local', '--persist-to', state, '--config', config],
{ stdio: 'pipe', env: { ...process.env, CI: '1' } });
const open = async () => {
  proxy = await getPlatformProxy({ configPath: config, persist: { path: join(state, 'v3') } });
  env = proxy.env;
};
const rows = async (sql) => (await env.DB.prepare(sql).all()).results;
const uuid = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const anOrder = (id) => env.DB.prepare(
  `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at)
   VALUES (?1, ?1, 'delivery', 'onsite', '[]', 1000, 1000, datetime('now'))`).bind(id).run();
const ask = (door, payload) => door(new Request('https://x/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 1, ...payload })
}), env);
const cancel = (orderId, commandId) => ask(cancelled,
  { orderId, commandId, expectedRevision: 0, reason: 'closed', expectedPayment: 'none|none|1000' });

let was;
const OLD = 'SELECT command_id, order_id, action, expected_revision, revision, at FROM order_commands ORDER BY command_id';

before(async () => {
  mkdirSync(join(root, 'migrations'));
  for (const file of readdirSync('migrations').filter((f) => f < LAST)) {
    copyFileSync(join('migrations', file), join(root, 'migrations', file));
  }
  writeFileSync(config, JSON.stringify({ name: 'test', compatibility_date: '2026-07-26', d1_databases: [
    { binding: 'DB', database_name: 'test-db', database_id: '00000000-0000-4000-8000-000000000000', migrations_dir: 'migrations' }] }));
  migrate();
  await open();
  for (const [i, id] of ['w-1', 'w-2'].entries()) {
    await anOrder(id);
    // As Delivered wrote them before this migration existed.
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at)
        VALUES (?1, ?2, 'confirm', 0, 1, '2026-12-12T20:00:00.000Z')`).bind(uuid(i + 1), id),
      env.DB.prepare(`INSERT INTO order_events (order_id, revision, action, source, actor, at)
        VALUES (?1, 1, 'confirm', 'owner_admin', 'admin', '2026-12-12T20:00:00.000Z')`).bind(id)
    ]);
  }
  was = { receipts: await rows(OLD), events: await rows('SELECT * FROM order_events'), orders: await rows('SELECT * FROM orders') };
  await proxy.dispose();
  // And everything after it, as the live site gets it: the code here needs the newest schema.
  for (const file of readdirSync('migrations').filter((f) => f >= LAST)) {
    copyFileSync(join('migrations', file), join(root, 'migrations', file));
  }
  migrate();
  await open();
}, { timeout: 120000 });
after(async () => {
  await proxy?.dispose();
  rmSync(root, { recursive: true, force: true });
});

test('every earlier receipt is kept as it was, and still answers for its command', async () => {
  assert.equal(was.receipts.length, 2);
  assert.deepEqual(await rows(OLD), was.receipts);
  assert.deepEqual(await rows('SELECT * FROM order_events'), was.events);
  // 0014 gave an order one more field: which menu it was made from, unknown for these.
  assert.deepEqual(await rows('SELECT * FROM orders'), was.orders.map((o) => ({ ...o, menu_revision: null })));
  assert.deepEqual(await rows("SELECT name FROM sqlite_master WHERE name LIKE '%0012%'"), []);
  const again = await ask(delivered, { commandId: uuid(1), orderId: 'w-1', expectedRevision: 0 });
  assert.deepEqual([again.body.outcome, again.body.receipt.confirmedAt], ['applied', '2026-12-12T20:00:00.000Z']);
  assert.equal((await cancel('w-1', uuid(1))).body.error.code, 'command_reused');
});

test('the guards of the rebuilt table hold', async () => {
  await anOrder('g-1');
  await assert.rejects(env.DB.exec('UPDATE order_commands SET revision = 9'), /append-only/);
  await assert.rejects(env.DB.exec('DELETE FROM order_commands'), /append-only/);
  const receipt = (order, revision) => env.DB.prepare(
    `INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at, reason_code, expected_payment)
     VALUES (?1, ?2, 'cancel', ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'closed', 'x')`)
    .bind(uuid(8), order, revision - 1, revision);
  await assert.rejects(env.DB.batch([receipt('g-1', 1)]), /FOREIGN KEY/);
  assert.ok(await transition(env, { id: 'g-1', revision: 0, action: 'confirm', source: 'owner_admin' }));
  await assert.rejects(env.DB.batch([receipt('g-1', 1)]), /another press/);
});

test('a cancellation is looked at, applied once and answered twice', async () => {
  await anOrder('c-1');
  const seen = await ask(cancelPreview, { orderId: 'c-1' });
  assert.equal(seen.body.payment.state, 'none|none|1000');
  const first = await cancel('c-1', uuid(3));
  assert.deepEqual([first.body.outcome, first.body.order.cancelled], ['applied', true]);
  assert.deepEqual((await cancel('c-1', uuid(3))).body.receipt, first.body.receipt);
});

test('both commands and a press at once: exactly one of them made the change', async () => {
  await anOrder('c-2');
  const [a, b, pressed] = await Promise.all([
    cancel('c-2', uuid(4)), ask(delivered, { orderId: 'c-2', commandId: uuid(5), expectedRevision: 0 }),
    transition(env, { id: 'c-2', revision: 0, action: 'cancel', source: 'owner_admin' })
  ]);
  assert.equal([a, b].filter((x) => x.body.outcome === 'applied').length + (pressed ? 1 : 0), 1);
  assert.equal((await rows("SELECT * FROM order_events WHERE order_id = 'c-2'")).length, 1);
});
