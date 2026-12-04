/* After hours, on D1's real engine (KBOSS loop WEBSITE_AFTER_HOURS, Round 11 evidence gate).

   tests/integration/after-hours.test.js runs the Worker on node:sqlite shaped like D1. This
   runs the same Worker against D1 itself, through wrangler's local platform proxy on a
   throwaway state directory (never the remote database), so that what the fence rests on is
   D1's behaviour and not the stand-in's: `ON CONFLICT DO NOTHING` counting 0 changes, the
   conditional takeover, the guarded INSERT ... SELECT, and the batch that writes the order
   and the accepted claim together.

   Slow (it starts workerd), so it is its own command: `npm run test:workerd`. */

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import worker from '../helpers/page-worker.js';
import { menuStub, fakePayPal } from '../helpers/env.js';
import { forgetCache } from '../../worker/settings.js';

const SITE = 'https://kairo1980.de';
const SEND = '/botbot-token/sendMessage';
const ORDER = {
  items: { koshari: 2 }, type: 'delivery', business: false,
  postcode: '68766', town: 'Hockenheim',
  time: 'So schnell wie möglich', when: null,
  name: 'Test Gast', phone: '+49 000 0000000', address: 'Teststrasse 1'
};
const DAYS = { mon: { closed: true, lunch: null, evening: null } };
for (const k of ['tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
  DAYS[k] = { closed: false, lunch: ['16:00', '21:00'], evening: null };
}
const at = (time) => Date.parse(`2026-12-03T${time}+01:00`);
const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const state = mkdtempSync(join(tmpdir(), 'kairo-workerd-ah-'));
let proxy;
let DB;
let paypal;

before(async () => {
  execFileSync(process.execPath, [
    'node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'kairo1980-payments',
    '--local', '--persist-to', state
  ], { stdio: 'pipe', env: { ...process.env, CI: '1' } });
  proxy = await getPlatformProxy({ persist: { path: join(state, 'v3') } });
  DB = proxy.env.DB;
  await setting('hours', { days: DAYS, deliveryFrom: '' });
  await setting('service_mode', 'delivery');
  paypal = fakePayPal({
    [SEND]: () => ({ ok: true }),
    '/v2/checkout/orders': () => ({ id: 'PP-1', status: 'CREATED', links: [] })
  });
});

after(async () => {
  paypal?.restore();
  await proxy?.dispose();
  rmSync(state, { recursive: true, force: true });
});

async function setting(key, value) {
  await DB.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime(\'now\'))')
    .bind(key, JSON.stringify(value)).run();
}

function world(time) {
  const clock = { now: at(time) };
  const promises = [];
  const env = {
    ...menuStub({ koshari: { price: 1450, name: 'Koshari' } }),
    DB,
    PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'secret', PAYPAL_WEBHOOK_ID: 'hook', PAYPAL_ENV: 'live',
    TELEGRAM_BOT_TOKEN: 'bot-token', TELEGRAM_CHAT_ID: '4242',
    CLOCK: () => clock.now
  };
  forgetCache(env);
  return { env, clock, c: { waitUntil: (p) => promises.push(p), settled: () => Promise.all(promises) } };
}

async function announce(w, body) {
  const res = await worker.fetch(new Request(`${SITE}/api/orders/announce`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  }), w.env, w.c);
  return { status: res.status, body: await res.json().catch(() => null) };
}

const orderCount = async () => (await DB.prepare('SELECT COUNT(*) AS n FROM orders').first()).n;
const attempt = (id) => DB.prepare('SELECT * FROM checkout_attempts WHERE checkout_id = ?1').bind(id).first();
const providerCalls = () => paypal.calls.filter((k) => k.path.includes('/v2/checkout')).length;

function barrier() {
  let open; let reached;
  const gate = new Promise((r) => { open = r; });
  const there = new Promise((r) => { reached = r; });
  return { gate, there, open: () => open(), reached: () => reached() };
}

test('on D1, 21:01:23 is refused on both routes: no order, no payment started', async () => {
  const w = world('21:01:23');
  const before = await orderCount();
  const providers = providerCalls();
  const res = await announce(w, { ...ORDER, checkoutId: ID(1) });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'ordering_closed_now');
  assert.equal((await attempt(ID(1))).state, 'refused');
  const pay = await worker.fetch(new Request(`${SITE}/api/payments`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...ORDER, method: 'paypal', expectedTotal: 2610 })
  }), w.env, w.c);
  assert.equal(pay.status, 409);
  await w.c.settled();
  assert.equal(await orderCount(), before);
  assert.equal(providerCalls(), providers);
});

test('on D1, a live claim crossing closing: B is pending, A commits once, the retry gets A', async () => {
  const w = world('20:59:59.900');
  const before = await orderCount();
  const hold = barrier();
  let calls = 0;
  w.env.TEST_HOOKS = { beforeOutcome: async () => { calls += 1; if (calls === 1) { hold.reached(); await hold.gate; } } };
  const a = announce(w, { ...ORDER, checkoutId: ID(2) });
  await hold.there;
  w.clock.now = at('21:00:00.100');
  const b = await announce(w, { ...ORDER, checkoutId: ID(2) });
  assert.equal(b.status, 202);
  assert.equal(b.body.definitive, undefined);
  hold.open();
  const done = await a;
  assert.equal(done.status, 200);
  const retry = await announce(w, { ...ORDER, checkoutId: ID(2) });
  assert.equal(retry.body.reference, done.body.reference);
  assert.equal(await orderCount(), before + 1);
  assert.equal((await attempt(ID(2))).state, 'accepted');
});

test('on D1, a holder past the lease is taken over and its late write is fenced out', async () => {
  const w = world('20:59:59.900');
  const before = await orderCount();
  const hold = barrier();
  let calls = 0;
  w.env.TEST_HOOKS = { beforeOutcome: async () => { calls += 1; if (calls === 1) { hold.reached(); await hold.gate; } } };
  const a = announce(w, { ...ORDER, checkoutId: ID(3) });
  await hold.there;
  await DB.prepare(
    "UPDATE checkout_attempts SET claimed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-120 seconds') WHERE checkout_id = ?1"
  ).bind(ID(3)).run();
  w.clock.now = at('21:01:00');
  const c = await announce(w, { ...ORDER, checkoutId: ID(3) });
  assert.equal(c.status, 409);
  hold.open();
  assert.equal((await a).status, 202);
  assert.equal(await orderCount(), before, 'the fenced holder wrote no order');
  assert.equal((await attempt(ID(3))).state, 'refused');
});

test('on D1, the decision is taken after the claim, at its own t0', async () => {
  const w = world('20:59:59.900');
  const hold = barrier();
  w.env.TEST_HOOKS = { afterClaim: async () => { hold.reached(); await hold.gate; } };
  const a = announce(w, { ...ORDER, checkoutId: ID(4) });
  await hold.there;
  assert.equal((await attempt(ID(4))).state, 'pending');
  w.clock.now = at('21:00:00.100');
  hold.open();
  assert.equal((await a).status, 409);
});

test('on D1, a lost refusal is answered again with the same next time', async () => {
  const w = world('21:01:23');
  const first = await announce(w, { ...ORDER, checkoutId: ID(5) });
  const again = await announce(w, { ...ORDER, checkoutId: ID(5) });
  assert.equal(again.status, 409);
  assert.deepEqual(again.body.next, first.body.next);
  assert.deepEqual(first.body.next, { date: '2026-12-04', time: '16:00' });
});

test('on D1, a closure of the wrong shape refuses while open, and nothing is written', async () => {
  await setting('ordering', { open: false, resumesAt: 'invalid' });
  try {
    const w = world('18:00:00');
    const before = await orderCount();
    const res = await announce(w, { ...ORDER, checkoutId: ID(6) });
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'ordering_unavailable');
    assert.equal(await orderCount(), before);
  } finally {
    await DB.prepare("DELETE FROM settings WHERE key = 'ordering'").run();
  }
});
