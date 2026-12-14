/* Package 1 on D1's real engine (KBOSS loop PRODUCT round 48): 0013 applied over real receipts by
   the tool that does it on the live site, then one change, one undo and one refund each. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import '../helpers/page-worker.js';
import { menuStub } from '../helpers/env.js';
import { restored, restorePreview, retracted } from '../../worker/commands.js';
import { changeSetting, settingsLook } from '../../worker/setting-commands.js';
import { recordRefund } from '../../worker/payments/refunds.js';
import { writeServiceMode, openOrdering } from '../../worker/settings.js';
import * as paypal from '../../worker/payments/paypal.js';
import { refundEvent } from '../helpers/env.js';

const LAST = '0013_the_rest_of_the_admin_from_kboss.sql';
const root = mkdtempSync(join(tmpdir(), 'kairo-workerd-p1-'));
const state = join(root, 'state');
const config = join(root, 'wrangler.json');
let proxy;
let env;

const migrate = () => execFileSync(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'),
  'd1', 'migrations', 'apply', 'test-db', '--local', '--persist-to', state, '--config', config],
{ stdio: 'pipe', env: { ...process.env, CI: '1' } });
const open = async () => {
  proxy = await getPlatformProxy({ configPath: config, persist: { path: join(state, 'v3') } });
  env = { ...menuStub({ koshari: { price: 1450, name: 'Koshari' }, hummus: { price: 650, name: 'Hummus' } }), DB: proxy.env.DB };
};
const rows = async (sql) => (await env.DB.prepare(sql).all()).results;
const uuid = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const ask = (door, payload) => door(new Request('https://x/', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version: 1, ...payload })
}), env);
const RECEIPTS = 'SELECT * FROM order_commands ORDER BY command_id';
const SETTINGS = 'SELECT * FROM settings ORDER BY key';
let was;

before(async () => {
  mkdirSync(join(root, 'migrations'));
  for (const file of readdirSync('migrations').filter((f) => f < LAST)) {
    copyFileSync(join('migrations', file), join(root, 'migrations', file));
  }
  writeFileSync(config, JSON.stringify({ name: 'test', compatibility_date: '2026-07-26', d1_databases: [
    { binding: 'DB', database_name: 'test-db', database_id: '00000000-0000-4000-8000-000000000000', migrations_dir: 'migrations' }] }));
  migrate();
  await open();
  await env.DB.prepare(`INSERT INTO payments (id, reference, provider, status, amount, subtotal, order_type, lines, capture_id,
      created_at, updated_at, captured_at)
    VALUES ('pay-1', 'W1', 'paypal', 'captured', 2200, 2200, 'pickup', '[]', 'CAP-1', datetime('now'), datetime('now'), '2026-11-27T17:05:00.000Z')`).run();
  for (const id of ['w-1', 'w-2']) {
    await env.DB.prepare(`INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, created_at, payment_id)
      VALUES (?1, ?1, 'pickup', 'online', '[]', 2200, 2200, datetime('now'), ?2)`).bind(id, id === 'w-1' ? 'pay-1' : null).run();
  }
  // One receipt of each kind, as W3 and W4 write them.
  for (const [n, id, action, reason, words, shown] of [
    [1, 'w-1', 'cancel', 'closed', 'We were closed.', 'captured:1:2200:0:eur:0|none|2200'], [2, 'w-2', 'confirm', null, null, null]]) {
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at, reason_code, expected_payment)
        VALUES (?1, ?2, ?3, 0, 1, '2026-12-14T11:00:00.000Z', ?4, ?5)`).bind(uuid(n), id, action, reason, shown),
      env.DB.prepare(`INSERT INTO order_events (order_id, revision, action, source, actor, reason, at)
        VALUES (?1, 1, ?2, 'owner_admin', 'admin', ?3, '2026-12-14T11:00:00.000Z')`).bind(id, action, words)
    ]);
  }
  await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('service_mode', '"delivery"'), ('hours', '{"days":{}}')`).run();
  await env.DB.prepare("DELETE FROM settings WHERE key = 'hours'").run();
  was = [await rows(RECEIPTS), await rows(SETTINGS)];
  await proxy.dispose();
  for (const file of readdirSync('migrations').filter((f) => f >= LAST)) {
    copyFileSync(join('migrations', file), join(root, 'migrations', file));
  }
  migrate();
  await open();
});

after(async () => {
  await proxy?.dispose();
  rmSync(root, { recursive: true, force: true });
});

test('0013 keeps every receipt and every setting, and a second run does nothing', async () => {
  assert.deepEqual([await rows(RECEIPTS), await rows(SETTINGS)], was);
  assert.equal(was[0].length, 2);
  migrate();
  assert.deepEqual(await rows(RECEIPTS), was[0]);
  for (const sql of ['UPDATE order_commands SET at = at', 'DELETE FROM order_commands']) {
    await assert.rejects(env.DB.prepare(sql).run(), /append-only/);
  }
});

test('a setting: applied once, replayed, and not over a press at /admin', async () => {
  const seen = async () => (await ask(settingsLook, { commandId: null })).body.look;
  const value = { open: false, reason: 'demand', until: new Date(Date.now() + 3600000).toISOString(), named: true };
  const command = { commandId: uuid(10), topic: 'ordering', value, expectedState: (await seen()).topics.ordering.state };
  const twice = await Promise.all([ask(changeSetting, command), ask(changeSetting, command)]);
  assert.deepEqual(twice.map((a) => a.body.outcome), ['applied', 'applied']);
  assert.deepEqual(twice[0].body.receipt, twice[1].body.receipt);
  assert.deepEqual(await rows("SELECT generation FROM setting_generations WHERE key = 'ordering'"), [{ generation: 1 }]);
  const stale = (await seen()).topics.ordering.state;
  await openOrdering(env);
  const refused = await ask(changeSetting, { ...command, commandId: uuid(11), expectedState: stale });
  assert.equal(refused.body.error.code, 'changed');
  assert.deepEqual((await ask(changeSetting, command)).body.receipt, twice[0].body.receipt);
  assert.deepEqual((await seen()).topics.ordering.value, { open: true });

  // Two at once on one state, and a row taken away.
  const state1 = (await seen()).topics.sold_out.state;
  const race = await Promise.all([['koshari', 12], ['hummus', 13]].map(([id, n]) => ask(changeSetting,
    { commandId: uuid(n), topic: 'sold_out', expectedState: state1, value: { items: { [id]: true } } })));
  assert.deepEqual(race.map((r) => r.body.error?.code ?? r.body.outcome).sort(), ['applied', 'changed']);
  await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ('holiday', '{"from":"2027-01-01","until":"2027-01-05"}')`).run();
  const gone = await ask(changeSetting, { commandId: uuid(14), topic: 'holiday', value: null,
    expectedState: (await seen()).topics.holiday.state });
  assert.deepEqual([gone.body.outcome, await rows("SELECT * FROM settings WHERE key = 'holiday'")], ['applied', []]);
  await writeServiceMode(env, 'delivery');
  assert.deepEqual(await rows("SELECT generation FROM setting_generations WHERE key = 'service_mode'"), [{ generation: 1 }]);
});

test('a refund counts once, then the order is put back and "delivered" is taken back', async () => {
  const pay = (await rows("SELECT * FROM payments WHERE id = 'pay-1'"))[0];
  const refund = (id, refundId, amount) => recordRefund(env, paypal, refundEvent({ id, refundId, amount, paymentId: pay.id }));
  assert.deepEqual(await Promise.all([refund('WH-1', 'R-1', 650), refund('WH-2', 'R-1', 650), refund('WH-3', 'R-2', 100)]), [true, true, true]);
  assert.deepEqual(await rows("SELECT status, refunded_amount FROM payments"), [{ status: 'partially_refunded', refunded_amount: 750 }]);
  assert.equal((await rows("SELECT * FROM payment_events WHERE event_type LIKE 'payment.%refunded'")).length, 2);
  assert.deepEqual(await rows('SELECT * FROM payment_refund_problems'), []);

  const preview = (await ask(restorePreview, { orderId: 'w-1' })).body;
  assert.deepEqual([preview.unclear, preview.payment.state, preview.refunds.items.length],
    [null, 'partially_refunded:1:2200:750:eur:0|none|2200|r1:2', 2]);
  const back = await ask(restored, { commandId: uuid(20), orderId: 'w-1', expectedRevision: 1, expectedPayment: preview.payment.state });
  assert.deepEqual([back.body.outcome, back.body.order.cancelled], ['applied', false]);
  const open2 = await ask(retracted, { commandId: uuid(21), orderId: 'w-2', expectedRevision: 1 });
  assert.deepEqual([open2.body.outcome, open2.body.order.fulfilled], ['applied', false]);
  assert.equal((await rows(RECEIPTS)).length, 4);
});
