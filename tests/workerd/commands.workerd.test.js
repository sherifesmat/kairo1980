/* The command from KBOSS on D1's real engine (KBOSS loop PRODUCT round 40, W3): that its
   batch commits receipt and event together or not at all, with the deferred key judged at
   the end. node's SQLite says so; this asks the engine that serves the site. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { delivered } from '../../worker/commands.js';
import { transition } from '../../worker/admin/fulfilment.js';

const state = mkdtempSync(join(tmpdir(), 'kairo-workerd-cmd-'));
let proxy;
let env;

before(async () => {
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

const anOrder = (id) => env.DB.prepare(
  `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at)
   VALUES (?1, ?1, 'delivery', 'onsite', '[]', 1000, 1000, datetime('now'))`).bind(id).run();
const uuid = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const send = (orderId, commandId, expectedRevision = 0) => delivered(new Request('https://x/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ version: 1, commandId, orderId, expectedRevision })
}), env);
const count = async (table, id) => (await env.DB.prepare(
  `SELECT count(*) AS n FROM ${table} WHERE order_id = ?1`).bind(id).first()).n;

test('applied once, answered twice, and history survives a retraction', async () => {
  await anOrder('c-1');
  const first = await send('c-1', uuid(1));
  assert.deepEqual([first.status, first.body.outcome, first.body.order.revision], [200, 'applied', 1]);
  assert.ok(await transition(env, { id: 'c-1', revision: 1, action: 'retract', source: 'owner_admin' }));
  const again = await send('c-1', uuid(1));
  assert.deepEqual(again.body.receipt, first.body.receipt);
  assert.equal(again.body.order.fulfilled, false);
  assert.equal(await count('order_events', 'c-1'), 2);
});

test('two commands and a press at once: exactly one of them made the change', async () => {
  await anOrder('c-2');
  const [a, b, pressed] = await Promise.all([
    send('c-2', uuid(2)), send('c-2', uuid(3)),
    transition(env, { id: 'c-2', revision: 0, action: 'confirm', source: 'owner_admin' })
  ]);
  const applied = [a, b].filter((x) => x.body.outcome === 'applied').length;
  assert.equal(applied + (pressed ? 1 : 0), 1);
  assert.equal(await count('order_events', 'c-2'), 1);
  assert.equal(await count('order_commands', 'c-2'), applied);
});

test('a receipt without its event is refused at commit, and nothing of it stays', async () => {
  await anOrder('c-3');
  await assert.rejects(env.DB.batch([env.DB.prepare(
    `INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at)
     VALUES (?1, 'c-3', 'confirm', 0, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).bind(uuid(4))]), /FOREIGN KEY/);
  assert.equal(await count('order_commands', 'c-3'), 0);
});
