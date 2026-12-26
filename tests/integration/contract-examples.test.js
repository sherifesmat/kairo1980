/* The message KBOSS and this site agreed on, one real exchange per door.

   docs/contract-examples.json is what this site really answers; KBOSS holds the same file
   (docs/integrations/website-contract-examples.json) and reads every answer in it with the code
   that reads the live ones. So neither side can change its half alone. After a change agreed on
   both sides:  UPDATE_CONTRACT=1 node --test tests/integration/contract-examples.test.js
   and copy the file to KBOSS. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import worker from '../helpers/page-worker.js';
import { workerEnv, fakePayPal, refundEvent, webhookHeaders } from '../helpers/env.js';
import { smallMenu, envWith, find } from '../helpers/menu.js';
import { nextMidnight } from '../../worker/berlin.js';

const FILE = new URL('../../docs/contract-examples.json', import.meta.url);
const KEY = 'command-key-of-its-own-0123456789abcdef';
const REPORT = 'report-key-of-its-own-0123456789abcdefg';
const MIDNIGHT = new Date(nextMidnight()).toISOString();
const id = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;

/* The clock, the digests and the random keys differ from run to run. "Now" is written as noon of
   one fixed day, tonight's midnight as that day's, and the rest as the first, second… of its
   kind; times the test set itself stay as they are. */
function steady(told) {
  const seen = new Map();
  const nth = (value, make) => seen.get(value) ?? (seen.set(value, make(seen.size)), seen.get(value));
  return JSON.parse(JSON.stringify(told)
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z/g, (t) => (
      Math.abs(Date.parse(t) - Date.now()) < 60000 ? '2026-12-14T12:00:00.000Z'
        : t === MIDNIGHT ? '2026-12-14T23:00:00.000Z' : t))
    .replace(/"day":"[^"]+"/g, '"day":"2026-12-14"')
    .replace(/(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/g, (d) => nth(d, (n) => String(n + 1).padStart(64, '0')))
    .replace(/(?<="key":")[^"]{36}/g, (k) => nth(k, () => id(900))));
}

async function exchanges(t) {
  const vars = { REPORT_TOKEN: REPORT, COMMAND_TOKEN: KEY, COMMAND_CANCEL: 'on', COMMAND_UNDO: 'on', COMMAND_SETTINGS: 'on', COMMAND_MENU: 'on' };
  let env = workerEnv({ koshari: { price: 1450, name: 'Koshari' }, hummus: { price: 650, name: 'Hummus' } }, vars);
  const paypal = fakePayPal({ '/v1/notifications/verify-webhook-signature': () => ({ verification_status: 'SUCCESS' }) });
  t.after(() => paypal.restore());
  env.DB._raw.exec(`INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total, customer_name, payment_id, created_at)
    VALUES ('o-1', 'KAIRO1', 'pickup', 'online', '[]', 2200, 2200, 'Guest Secret', NULL, '2026-11-27 17:05:00'),
           ('o-2', 'KAIRO2', 'pickup', 'onsite', '[]', 1000, 1000, 'Guest Secret', NULL, '2026-11-27 18:05:00');
    INSERT INTO payments (id, reference, provider, status, amount, subtotal, refunded_amount, order_type, lines,
      provider_order_id, capture_id, created_at, updated_at, captured_at)
    VALUES ('pay-1', 'KAIRO1', 'paypal', 'captured', 2200, 2200, 0, 'pickup', '[]', 'PP-1', 'CAP-1', datetime('now'),
      strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), '2026-11-27T17:05:00.000Z');
    UPDATE orders SET payment_id = 'pay-1' WHERE id = 'o-1'`);

  const call = async (path, init) => {
    const res = await worker.fetch(new Request(`https://kairo1980.de${path}`, init), env, { waitUntil() {} });
    return { status: res.status, answer: await res.json() };
  };
  const out = [];
  const post = async (name, path, body) => {
    const request = { version: 1, ...body };
    const got = await call(`/api/commands/${path}`, { method: 'POST', body: JSON.stringify(request),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` } });
    out.push({ name, path: `/api/commands/${path}`, request, ...got });
    return got.answer;
  };
  const hook = await call('/api/webhooks/paypal', { method: 'POST', headers: webhookHeaders(), body: JSON.stringify(
    refundEvent({ id: 'WH-1', paymentId: 'pay-1', refundId: 'REF-1', amount: 650, at: '2026-11-28T11:00:00Z' })) });
  assert.equal(hook.status, 200);

  await post('delivered', 'orders/delivered', { commandId: id(1), orderId: 'o-2', expectedRevision: 0 });
  await post('retracted', 'orders/retracted', { commandId: id(2), orderId: 'o-2', expectedRevision: 1 });
  await post('cancelled preview, as before refunds had days', 'orders/cancelled/preview', { orderId: 'o-1' });
  const before = await post('cancelled preview', 'orders/cancelled/preview', { orderId: 'o-1', refunds: true });
  await post('cancelled', 'orders/cancelled', { commandId: id(3), orderId: 'o-1', expectedRevision: 0,
    expectedPayment: before.payment.state, reason: 'closed' });
  const back = await post('restored preview', 'orders/restored/preview', { orderId: 'o-1' });
  await post('restored', 'orders/restored', { commandId: id(4), orderId: 'o-1', expectedRevision: 1,
    expectedPayment: back.payment.state });

  const { look } = await post('settings look', 'settings/look', { commandId: null });
  const stop = { topic: 'ordering', expectedState: look.topics.ordering.state,
    value: { open: false, reason: 'demand', until: MIDNIGHT, named: false } };
  await post('setting applied', 'settings', { commandId: id(5), ...stop });
  await post('setting changed meanwhile', 'settings', { commandId: id(6), ...stop });
  await post('not a command', 'settings', {});
  const report = await call('/api/reports/orders?from=2026-11-27&to=2026-11-27', { headers: { Authorization: `Bearer ${REPORT}` } });
  const order = report.answer.orders.find((o) => o.id === 'o-1');
  out.push({ name: 'refunds in the orders report', path: '/api/reports/orders', request: null, status: report.status,
    answer: { readAt: report.answer.readAt, money: { refunded: order.money.refunded }, refunds: order.refunds, refundNews: report.answer.refundNews } });

  // The menu, on a page that has one of everything.
  env = await envWith(smallMenu(), vars);
  const menu = (await post('menu look', 'menu/look', { commandId: null })).look;
  const mine = structuredClone(menu.document);
  find(mine, 'cola').price = 380;
  await post('menu applied', 'menu', { commandId: id(7), expectedState: menu.state, value: mine });
  await post('menu changed meanwhile', 'menu', { commandId: id(8), expectedState: menu.state, value: mine });
  const sent = (await post('menu look after', 'menu/look', { commandId: id(7) })).look;
  // A copy: what was asked before is written down as it was asked.
  const asking = structuredClone(mine);
  find(asking, 'cola').allergens = null;
  await post('menu with an open question', 'menu', { commandId: id(9), expectedState: sent.state, value: asking });

  // What Google says of the restaurant now. No guest's words, no names.
  await post('reviews told', 'reviews', { placeId: 'ChIJdwpqXHy5l0cRyzEKo1_yYRE', rating: 5, total: 30, readAt: '2026-12-14T11:59:00.000Z',
    gone: ['2026-10-01T21:45:51.623181'] });
  return out;
}

test('every door still answers as agreed with KBOSS', async (t) => {
  const told = `${JSON.stringify(steady(await exchanges(t)), null, 1)}\n`;
  // Which weekday it is decides "what comes next", and no more than that.
  const now = told.replace(/"next": \{[^}]*\}/g, '"next": null');
  assert.doesNotMatch(now, /Guest Secret|REF-1|CAP-1|PP-1|pay-1|-of-its-own-/, 'it carries something private');
  if (process.env.UPDATE_CONTRACT) writeFileSync(FILE, now);
  assert.equal(now, readFileSync(FILE, 'utf8').replaceAll('\r\n', '\n'));
});
