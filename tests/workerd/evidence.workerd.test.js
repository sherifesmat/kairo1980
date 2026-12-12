/* The evidence report on D1's real engine (KBOSS loop PRODUCT, round 35, W2).
   node:sqlite runs the same SQL in tests/integration/evidence.test.js; this asks what only
   workerd can: does D1's own batch accept these statements, bind them, and answer reads
   with rows. A throwaway local state only. `npm run test:workerd`. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { readEvidence, evidenceWindow } from '../../worker/evidence.js';

const state = mkdtempSync(join(tmpdir(), 'kairo-evidence-'));
let proxy;
let db;

before(async () => {
  execFileSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'kairo1980-payments',
    '--local', '--persist-to', state
  ], { stdio: 'pipe', env: { ...process.env, CI: '1' } });
  proxy = await getPlatformProxy({ persist: { path: join(state, 'v3') } });
  db = proxy.env.DB;
});

after(async () => {
  await proxy?.dispose();
  rmSync(state, { recursive: true, force: true });
});

test('one batch on D1 answers the clock and every list', async () => {
  const now = Date.now();
  const iso = new Date(now - 3600000).toISOString();
  const day = (ms) => new Date(ms).toISOString().slice(0, 10);
  await db.batch([
    db.prepare(`INSERT INTO payments (id, reference, provider, status, amount, subtotal, order_type, lines,
                  created_at, updated_at, captured_at)
                VALUES ('p1', 'PAY001', 'paypal', 'captured', 2000, 2000, 'pickup',
                        '[{"name":"Hummus","qty":2}]', ?1, ?1, ?1)`).bind(iso),
    db.prepare(`INSERT INTO orders (id, reference, claimed_payment_id, payment_check, order_type, pay_method,
                  lines, subtotal, total, created_at)
                VALUES ('o1', 'ORD001', 'p1', 'unverified', 'pickup', 'onsite', '[]', 2000, 2000, datetime('now'))`),
    db.prepare(`INSERT INTO payment_events (payment_id, provider, event_key, event_type, source, payload, created_at)
                VALUES ('p1', 'paypal', 'order-conflict:p1', 'order_conflict', 'client', '{}', datetime('now')),
                       (NULL, 'site', 'order-conflict:ref:GUEST1', 'order_conflict', 'client',
                        '{"reference":"GUEST1"}', datetime('now'))`),
    db.prepare(`INSERT INTO checkout_attempts (checkout_id, digest, state, claim_token, claimed_at, decided_at, outcome_code)
                VALUES ('c1', 'd', 'refused', 't', ?1, ?1, 'sold_out')`).bind(iso)
  ]);
  const from = day(now - 2 * 86400000);
  const to = day(now + 86400000);
  const body = await readEvidence(db, { from, to, ...evidenceWindow(from, to) }, ['sold_out']);
  assert.match(body.readAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.equal(body.complete, true);
  assert.deepEqual(body.payments.map((p) => [p.id, p.orders, p.conflict.count]),
    [['p1', [{ reference: 'ORD001', link: 'claimed', cancelled: false }], 1]]);
  assert.deepEqual(body.conflictsWithoutPayment.map((c) => c.reference), ['GUEST1']);
  assert.deepEqual(body.attempts, [{ at: iso, outcome: 'refused', code: 'sold_out',
    expiresAt: new Date(Date.parse(iso) + 30 * 86400000).toISOString() }]);
});
