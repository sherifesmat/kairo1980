/* "Delivered", said in KBOSS (KBOSS loop PRODUCT round 40, W3).

   Real schema, real statements, one transaction per batch. Each test names what would be
   wrong without it. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv } from '../helpers/env.js';
import { transition, transitionStatement } from '../../worker/admin/fulfilment.js';

const URL_ = 'https://kairo1980.de/api/commands/orders/delivered';
const KEY = 'command-key-of-its-own-0123456789abcdef';
const REPORT = 'report-key-of-its-own-0123456789abcdefg';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const AT = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

function setUp(overrides = {}) {
  const env = workerEnv({ koshari: { price: 1450, name: 'Koshari' } },
    { REPORT_TOKEN: REPORT, COMMAND_TOKEN: KEY, ...overrides });
  for (const id of ['o-1', 'o-2']) {
    env.DB._raw.prepare(
      `INSERT INTO orders (id, reference, order_type, pay_method, lines, subtotal, total,
                           customer_name, customer_phone, customer_address, created_at)
       VALUES (?, ?, 'delivery', 'onsite', '[]', 1000, 1000, 'Guest Secret', '0170 5550000',
               'Geheimweg 9', datetime('now'))`).run(id, `KAIRO-${id}`);
  }
  return env;
}

const body = (over = {}) => ({ version: 1, commandId: A, orderId: 'o-1', expectedRevision: 0, ...over });
async function send(env, payload = body(), { key = KEY, type = 'application/json', raw, method = 'POST' } = {}) {
  const headers = { 'Content-Type': type };
  if (key !== null) headers.Authorization = `Bearer ${key}`;
  const res = await worker.fetch(new Request(URL_, {
    method, headers, ...(method === 'GET' ? {} : { body: raw ?? JSON.stringify(payload) })
  }), env, { waitUntil() {} });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text, json: JSON.parse(text) };
}
const order = (env, id = 'o-1') => env.DB._raw.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const all = (env, table) => env.DB._raw.prepare(`SELECT * FROM ${table}`).all();
const untouched = (env) => {
  assert.equal(all(env, 'order_events').length, 0, 'an event was written');
  assert.equal(all(env, 'order_commands').length, 0, 'a receipt was written');
  assert.equal(order(env).revision, 0);
};

test('a command marks the order delivered, with one event and its receipt', async () => {
  const env = setUp();
  const { status, json, text, headers } = await send(env);
  assert.equal(status, 200);
  assert.equal(json.outcome, 'applied');
  const [event] = all(env, 'order_events');
  assert.deepEqual([event.order_id, event.revision, event.action, event.source, event.actor, event.operation],
    ['o-1', 1, 'confirm', 'owner_admin', 'admin', null]);
  assert.deepEqual(json.receipt,
    { orderId: 'o-1', action: 'confirm', expectedRevision: 0, revision: 1, confirmedAt: event.at });
  assert.deepEqual(json.order, { id: 'o-1', cancelled: false, fulfilled: true,
    fulfilmentSource: 'owner_admin', fulfilmentConfirmedAt: event.at, fulfilmentActor: 'admin', revision: 1 });
  assert.ok(json.readAt >= event.at);
  assert.equal(order(env, 'o-2').revision, 0, 'another order moved');
  assert.doesNotMatch(text, /Guest Secret|0170|Geheimweg/, 'a guest detail left the site');
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('access-control-allow-origin'), null);
});

test('the same command again is answered with what it did, and does nothing', async () => {
  const env = setUp();
  const first = (await send(env)).json;
  const again = (await send(env)).json;
  assert.equal(again.outcome, 'applied');
  assert.deepEqual(again.receipt, first.receipt);
  assert.equal(all(env, 'order_events').length, 1);
});

test('after the owner took it back, the old command reports history and does not redo it', async () => {
  const env = setUp();
  const first = (await send(env)).json;
  assert.ok(await transition(env, { id: 'o-1', revision: 1, action: 'retract', source: 'owner_admin' }));
  const again = (await send(env)).json;
  assert.equal(again.outcome, 'applied');
  assert.deepEqual(again.receipt, first.receipt);
  assert.deepEqual([again.order.fulfilled, again.order.revision], [false, 2], 'the present was not told');
  assert.equal(order(env).fulfilment_source, null, 'a replay delivered it again');

  assert.ok(await transition(env, { id: 'o-1', revision: 2, action: 'cancel', source: 'owner_admin' }));
  const later = (await send(env)).json;
  assert.deepEqual([later.outcome, later.order.cancelled], ['applied', true]);
});

test('a command id says one thing only, whatever the other order is like', async () => {
  const env = setUp();
  await send(env);
  for (const other of [{ orderId: 'o-2' }, { expectedRevision: 1 }, { orderId: 'o-2', expectedRevision: 7 }, { orderId: 'none' }]) {
    const { status, json } = await send(env, body(other));
    assert.deepEqual([status, json.error.code], [409, 'command_reused'], JSON.stringify(other));
    assert.equal(json.order, null);
  }
  assert.equal(order(env, 'o-2').revision, 0);
  assert.equal(all(env, 'order_events').length, 1);
});

test('another press at the revision it left is "already", and is not claimed', async () => {
  const env = setUp();
  await transition(env, { id: 'o-1', revision: 0, action: 'confirm', source: 'owner_admin' });
  const { status, json } = await send(env, body({ expectedRevision: 1 }));
  assert.deepEqual([status, json.outcome, json.receipt], [200, 'already', null]);
  assert.equal(all(env, 'order_commands').length, 0);
});

test('an order that moved is "changed", and nothing is written', async () => {
  const env = setUp();
  await transition(env, { id: 'o-1', revision: 0, action: 'confirm', source: 'owner_admin' });
  const stale = await send(env);
  assert.deepEqual([stale.status, stale.json.error.code, stale.json.order.revision], [409, 'changed', 1]);

  await transition(env, { id: 'o-2', revision: 0, action: 'cancel', source: 'owner_admin' });
  for (const expectedRevision of [0, 1]) {
    const { status, json } = await send(env, body({ orderId: 'o-2', expectedRevision }));
    assert.deepEqual([status, json.error.code, json.order.cancelled], [409, 'changed', true]);
  }
  assert.equal((await send(env, body({ expectedRevision: 5 }))).json.error.code, 'changed');
  assert.equal(all(env, 'order_commands').length, 0);
});

test('an order taken back stands open again, and still only at its own revision', async () => {
  const env = setUp();
  await send(env);
  await transition(env, { id: 'o-1', revision: 1, action: 'retract', source: 'owner_admin' });
  // A fresh press from a screen that still shows the order as it was placed.
  const stale = await send(env, body({ commandId: B }));
  assert.deepEqual([stale.status, stale.json.error?.code], [409, 'changed']);
  // The used command, now naming the revision the order has: refused, and it wrote nothing.
  const reused = await send(env, body({ expectedRevision: 2 }));
  assert.deepEqual([reused.status, reused.json.error?.code], [409, 'command_reused']);
  assert.deepEqual([order(env).revision, order(env).fulfilment_source], [2, null]);
  // A new decision about the order as it stands is an ordinary one.
  assert.equal((await send(env, body({ commandId: B, expectedRevision: 2 }))).json.outcome, 'applied');
});

test('an unknown order is said to be unknown', async () => {
  const env = setUp();
  const { status, json } = await send(env, body({ orderId: 'nobody' }));
  assert.deepEqual([status, json.error.code, json.order], [404, 'unknown_order', null]);
  untouched(env);
});

test('two commands for one order: one is applied, the other is told it changed', async () => {
  const env = setUp();
  const answers = await Promise.all([send(env), send(env, body({ commandId: B }))]);
  assert.deepEqual(answers.map((a) => a.json.outcome).sort(), ['applied', 'refused']);
  assert.equal(all(env, 'order_events').length, 1);
  assert.equal(all(env, 'order_commands').length, 1);
});

test('each key opens its own door only', async () => {
  const env = setUp();
  for (const key of [REPORT, 'wrong', '', null]) {
    const { status, json } = await send(env, body(), { key });
    assert.deepEqual([status, json.version, json.error.code], [401, 1, 'unauthorised']);
  }
  untouched(env);
  for (const door of ['orders', 'settlement', 'evidence']) {
    const res = await worker.fetch(new Request(`https://kairo1980.de/api/reports/${door}`,
      { headers: { Authorization: `Bearer ${KEY}` } }), env, { waitUntil() {} });
    assert.equal(res.status, 401, `the command key read ${door}`);
  }
});

test('without a proper key of its own the door is shut', async () => {
  for (const COMMAND_TOKEN of [undefined, '', 'short', REPORT]) {
    const env = setUp({ COMMAND_TOKEN });
    const { status, json } = await send(env, body(), { key: COMMAND_TOKEN || KEY });
    assert.deepEqual([status, json.version, json.error.code], [503, 1, 'commands_off'], String(COMMAND_TOKEN));
    untouched(env);
  }
});

test('anything but the agreed form is refused before the database is asked', async () => {
  const env = setUp();
  env.DB.batch = () => { throw new Error('the database was asked'); };
  const bad = [
    body({ version: 2 }), body({ version: '1' }), body({ commandId: A.toUpperCase().replace(/1/g, 'A') }),
    body({ commandId: 'x' }), body({ commandId: null }), body({ orderId: "o-1' OR 1=1" }), body({ orderId: '' }),
    body({ orderId: 'a'.repeat(65) }), body({ orderId: 1 }), body({ expectedRevision: '0' }),
    body({ expectedRevision: 0.5 }), body({ expectedRevision: -1 }), body({ expectedRevision: 1e9 }),
    body({ expectedRevision: null }), { ...body(), reason: 'x' }, [body()], null, 'x', {}
  ];
  for (const payload of bad) {
    const { status, json } = await send(env, payload);
    assert.deepEqual([status, json.error.code], [400, 'bad_command'], JSON.stringify(payload));
  }
  for (const raw of ['', '{', JSON.stringify(body()) + ' '.repeat(1024), new Uint8Array([0x22, 0xff, 0x22])]) {
    assert.equal((await send(env, null, { raw })).status, 400);
  }
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'text/plain;application/json']) {
    assert.equal((await send(env, body(), { type })).status, 400);
  }
  assert.equal((await send(env, body(), { method: 'GET' })).status, 404);
});

test('a body without end is read no further than it may be long', async () => {
  const env = setUp();
  let pulled = 0;
  const stream = new ReadableStream({
    pull(c) { pulled += 1; c.enqueue(new Uint8Array(512).fill(32)); if (pulled > 1000) c.close(); }
  });
  const res = await worker.fetch(new Request(URL_, { method: 'POST', duplex: 'half', body: stream,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` } }), env, { waitUntil() {} });
  assert.equal(res.status, 400);
  assert.ok(pulled < 10, `${pulled} pieces were read`);
});

/* The pair: never a receipt without its event, nor one that claims another's. */

const receipt = (env, { id = A, order_ = 'o-1', expected = 0, revision = expected + 1 } = {}) =>
  env.DB.prepare(`INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at)
                  VALUES (?1, ?2, 'confirm', ?3, ?4, ${AT})`).bind(id, order_, expected, revision);

test('a receipt whose event was not written is taken back with the whole transaction', async () => {
  const env = setUp();
  await assert.rejects(env.DB.batch([receipt(env)]), /FOREIGN KEY/);
  untouched(env);
});

test('if the event cannot be written, the receipt goes too, and the owner is not told it worked', async () => {
  const env = setUp();
  env.DB._raw.exec(`CREATE TRIGGER broken BEFORE INSERT ON order_events
                    BEGIN SELECT RAISE(ABORT, 'disk'); END`);
  const { status, json } = await send(env);
  assert.equal(status, 500);
  assert.equal(json.version, undefined, 'an accident was dressed as an answer of this door');
  untouched(env);
});

test('a receipt cannot claim a press that was already made', async () => {
  const env = setUp();
  await transition(env, { id: 'o-1', revision: 0, action: 'confirm', source: 'owner_admin' });
  await assert.rejects(env.DB.batch([receipt(env)]), /another press/);
});

test('a receipt cannot stand beside a change of another kind', async () => {
  const env = setUp();
  await assert.rejects(env.DB.batch([receipt(env), transitionStatement(env.DB,
    { id: 'o-1', revision: 0, action: 'cancel', source: 'owner_admin' })]), /something else/);
  untouched(env);
});

test('a command without its receipt writes no event', async () => {
  const env = setUp();
  await transitionStatement(env.DB,
    { id: 'o-1', revision: 0, action: 'confirm', source: 'owner_admin', command: A }).all();
  untouched(env);
});

test('receipts are never changed or deleted', async () => {
  const env = setUp();
  await send(env);
  assert.throws(() => env.DB._raw.exec(`UPDATE order_commands SET at = ${AT}`), /append-only/);
  assert.throws(() => env.DB._raw.exec('DELETE FROM order_commands'), /append-only/);
});

test('only the order itself moves: no other table, and no other column of it', async () => {
  const env = setUp();
  const tables = env.DB._raw.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((t) => t.name);
  const snap = () => Object.fromEntries(tables.map((t) => [t, JSON.stringify(all(env, t))]));
  const [was, before] = [order(env), snap()];
  await send(env);
  const after = snap();
  assert.deepEqual(tables.filter((t) => before[t] !== after[t]).sort(), ['order_commands', 'order_events', 'orders']);
  const is = order(env);
  assert.deepEqual(Object.keys(was).filter((k) => was[k] !== is[k]).sort(),
    ['fulfilment_confirmed_at', 'fulfilment_source', 'revision']);
});
