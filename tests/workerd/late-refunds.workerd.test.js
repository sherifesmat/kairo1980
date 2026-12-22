/* Migration 0015 on D1's real engine (KBOSS PRODUCT round 62 B.3): a database at 0014 with a
   refund, a refund problem and a receipt keeps every one of them, then a refund told before
   its capture was written is taken with the capture in one batch, and a crash takes nothing. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import '../helpers/page-worker.js';
import * as store from '../../worker/payments/store.js';
import * as paypal from '../../worker/payments/paypal.js';
import { recordRefund } from '../../worker/payments/refunds.js';
import { refundEvent } from '../helpers/env.js';

const LAST = '0015_a_refund_before_its_capture_was_written.sql';
const root = mkdtempSync(join(tmpdir(), 'kairo-workerd-late-'));
const state = join(root, 'state');
const config = join(root, 'wrangler.json');
const migrate = () => execFileSync(process.execPath, [resolve('node_modules/wrangler/bin/wrangler.js'),
  'd1', 'migrations', 'apply', 'test-db', '--local', '--persist-to', state, '--config', config],
{ stdio: 'pipe', env: { ...process.env, CI: '1' } });
let proxy;
let env;
let was;
const open = async () => {
  proxy = await getPlatformProxy({ configPath: config, persist: { path: join(state, 'v3') } });
  env = { DB: proxy.env.DB };
};
const rows = async (sql) => (await env.DB.prepare(sql).all()).results;
const OLD = ['SELECT * FROM payment_refunds ORDER BY key', 'SELECT * FROM payment_refund_problems ORDER BY event_key',
  'SELECT id, status, refunded_amount, captured_at FROM payments ORDER BY id'];
const pay = (id, status, capture) => env.DB.prepare(`INSERT INTO payments (id, reference, provider, status, amount, subtotal,
    order_type, lines, provider_order_id, capture_id, created_at, updated_at, captured_at)
  VALUES (?1, ?1, 'paypal', ?2, 2200, 2200, 'pickup', '[]', ?1, ?3, datetime('now'), datetime('now'), ?4)`)
  .bind(id, status, capture, capture ? '2026-11-27T17:30:00.000Z' : null).run();

before(async () => {
  mkdirSync(join(root, 'migrations'));
  for (const file of readdirSync('migrations').filter((f) => f < LAST)) copyFileSync(join('migrations', file), join(root, 'migrations', file));
  writeFileSync(config, JSON.stringify({ name: 'test', compatibility_date: '2026-07-26', d1_databases: [
    { binding: 'DB', database_name: 'test-db', database_id: '00000000-0000-4000-8000-000000000000', migrations_dir: 'migrations' }] }));
  migrate();
  await open();
  await pay('old-1', 'captured', 'CAP-OLD');
  // As 0014's code wrote them: one refund taken, one before its capture as recorded, a problem.
  await env.DB.prepare(`INSERT INTO payment_refunds (key, payment_id, provider, provider_refund_id, amount, currency, at, recorded_at)
    VALUES ('${'a'.repeat(36)}', 'old-1', 'paypal', 'REF-OLD', 500, 'EUR', '2026-11-27T18:00:00.000Z', '2026-11-27T18:00:01.000Z')`).run();
  await env.DB.prepare(`INSERT INTO payment_refund_problems (event_key, payment_id, provider, provider_refund_id, code, recorded_at)
    VALUES ('paypal:WH-EARLY', 'old-1', 'paypal', 'REF-EARLY', 'bad_refund', '2026-11-27T18:00:02.000Z')`).run();
  was = await Promise.all(OLD.map(rows));
  await proxy.dispose();
  copyFileSync(join('migrations', LAST), join(root, 'migrations', LAST));
  migrate();
  await open();
});

after(async () => {
  await proxy?.dispose();
  rmSync(root, { recursive: true, force: true });
});

test('0015 keeps every refund, problem and payment as it was, and a second run does nothing', async () => {
  assert.deepEqual(await Promise.all(OLD.map(rows)), was);
  assert.deepEqual(was[1].map((x) => x.code), ['bad_refund']);
  assert.equal((await rows("SELECT provider_captured_at FROM payments WHERE id = 'old-1'"))[0].provider_captured_at, null);
  migrate();
  assert.deepEqual(await Promise.all(OLD.map(rows)), was);
});

test('a refund told before the capture is taken with it, in one batch, once', async () => {
  await pay('new-1', 'approved', null);
  assert.equal(await recordRefund(env, paypal, refundEvent({ id: 'WH-N', paymentId: 'new-1', refundId: 'REF-N',
    captureId: 'CAP-N', amount: 650, at: '2026-11-27T17:20:00Z' })), false);
  const settled = await store.settle(env.DB, 'new-1', 'captured', { captureId: 'CAP-N', providerCapturedAt: '2026-11-27T17:05:00.000Z' });
  assert.equal(settled.changed, true);
  assert.deepEqual([settled.payment.status, settled.payment.refunded_amount], ['partially_refunded', 650]);
  // The same capture told again changes nothing.
  assert.equal((await store.settle(env.DB, 'new-1', 'captured', { captureId: 'CAP-N' })).changed, false);
  assert.equal((await rows("SELECT COUNT(*) n FROM payment_refunds WHERE payment_id = 'new-1'"))[0].n, 1);
});

test('a batch that fails takes neither the capture nor the refund', async () => {
  await pay('new-2', 'approved', null);
  await recordRefund(env, paypal, refundEvent({ id: 'WH-M', paymentId: 'new-2', refundId: 'REF-M', captureId: 'CAP-M',
    amount: 650, at: '2026-11-27T17:20:00Z' }));
  // A capture whose proof is not an instant: the database refuses the whole batch.
  await assert.rejects(store.settle(env.DB, 'new-2', 'captured', { captureId: 'CAP-M', providerCapturedAt: 'yesterday' }));
  assert.deepEqual((await rows("SELECT status, refunded_amount, capture_id FROM payments WHERE id = 'new-2'"))[0],
    { status: 'approved', refunded_amount: 0, capture_id: null });
  assert.equal((await rows("SELECT COUNT(*) n FROM payment_refunds WHERE payment_id = 'new-2'"))[0].n, 0);
});
