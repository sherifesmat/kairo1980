/* The settings of /admin, changed from KBOSS (KBOSS loop PRODUCT round 48, package 1).

   What must hold: nothing is written over a change the owner has not seen, the same press
   never works twice, a moment that passed is never set again, and what the owner is told is
   what a guest's order would be told. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { workerEnv } from '../helpers/env.js';
import { TOPICS, BAD, LATE } from '../../worker/setting-commands.js';
import { readSettings, forgetCache, openOrdering, writeHours, defaultHours, writeSoldOut, writeServiceMode } from '../../worker/settings.js';
import { nextMidnight, dayOf } from '../../worker/berlin.js';
import { liveETag } from '../../worker/page-render.js';

const KEY = 'command-key-of-its-own-0123456789abcdef';
const MENU = { koshari: { price: 1450, name: 'Koshari' }, hummus: { price: 650, name: 'Hummus' } };
let count = 0;
const uuid = () => `${String(count += 1).padStart(8, '0')}-1111-4111-8111-111111111111`;
const inMs = (ms) => new Date(Date.now() + ms).toISOString();
const HOUR = 3600000;

const setUp = (overrides = {}, options) => workerEnv(MENU,
  { REPORT_TOKEN: 'report-key-of-its-own-0123456789abcdefg', COMMAND_TOKEN: KEY, COMMAND_SETTINGS: 'on', ...overrides }, options);

async function post(env, path, payload, key = KEY) {
  const res = await worker.fetch(new Request(`https://kairo1980.de/api/commands/settings${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(payload)
  }), env, { waitUntil() {} });
  return { status: res.status, json: await res.json(), headers: res.headers };
}
const look = async (env, commandId = null) => (await post(env, '/look', { version: 1, commandId })).json;
async function set(env, topic, value, over = {}) {
  const expectedState = over.expectedState ?? (await look(env)).look.topics[topic].state;
  return post(env, '', { version: 1, commandId: over.commandId ?? uuid(), topic, expectedState, value });
}
const said = ({ status, json }) => [status, json.error?.code ?? json.outcome];
const row = (env, key) => env.DB._raw.prepare('SELECT * FROM settings WHERE key = ?').get(key);
const receipts = (env) => env.DB._raw.prepare('SELECT * FROM setting_commands').all();
const generations = (env) => JSON.stringify(env.DB._raw.prepare('SELECT * FROM setting_generations ORDER BY key').all());

test('looking writes nothing, needs the key, and works while changing is switched off', async () => {
  const env = setUp({ COMMAND_SETTINGS: undefined });
  const was = generations(env);
  const { look: seen, receipt } = await look(env);
  assert.equal(receipt, null);
  assert.deepEqual(Object.keys(seen.topics), ['ordering', 'extension', 'driver', 'mode', 'holiday', 'hours', 'sold_out']);
  assert.deepEqual(seen.can, { settings: [], orders: ['delivered'] });
  assert.deepEqual(seen.serves, { pickup: { open: true, why: null, next: null }, delivery: { open: true, why: null, next: null } });
  assert.deepEqual(seen.menu.map((i) => [i.id, i.parent, i.offSince]), [['koshari', null, null], ['hummus', null, null]]);
  assert.equal(generations(env), was);
  assert.deepEqual(said(await post(env, '/look', { version: 1, commandId: null }, 'x'.repeat(40))), [401, 'unauthorised']);
  assert.deepEqual(said(await set(env, 'ordering', { open: true })), [503, 'settings_off']);
  assert.deepEqual((await look(setUp({ COMMAND_CANCEL: 'on', COMMAND_UNDO: 'on' }))).look.can.orders,
    ['delivered', 'cancelled', 'retracted', 'restored']);
  assert.deepEqual((await look(setUp({ COMMAND_UNDO: 'on' }))).look.can.orders, ['delivered', 'retracted']);
});

test('each setting is applied, in force at once, and answered with how everything stands now', async () => {
  const env = setUp({}, { alwaysOpen: false });
  const week = { ...defaultHours(), deliveryFrom: '17:00' };
  week.days = { ...week.days, mon: { closed: false, lunch: ['16:00', '21:00'], evening: null } };
  const until = inMs(HOUR);
  const cases = [
    ['ordering', { open: false, reason: 'demand', until, named: true }, (s) => [s.ordering.open, s.ordering.resumesAt], [false, until]],
    ['extension', { from: inMs(0), until }, (s) => s.extension.until, until],
    ['driver', { day: dayOf(), from: null, until: new Date(nextMidnight()).toISOString() }, (s) => s.deliveryShift.from, null],
    ['holiday', { from: dayOf(Date.now() + 240 * HOUR), until: dayOf(Date.now() + 480 * HOUR) }, (s) => s.holiday.from, dayOf(Date.now() + 240 * HOUR)],
    ['hours', { mode: 'delivery', week }, (s) => [s.hoursAreCustom, s.hours.deliveryFrom], [true, '17:00']],
    ['sold_out', { items: { hummus: true } }, (s) => Object.keys(s.soldOut), ['hummus']],
    ['mode', { mode: 'pickup' }, (s) => s.serviceMode, 'pickup']
  ];
  for (const [topic, value, inForce, expected] of cases) {
    const done = await set(env, topic, value);
    assert.deepEqual(said(done), [200, 'applied'], `${topic} ${JSON.stringify(done.json)}`);
    assert.deepEqual([done.json.receipt.topic, done.json.receipt.changed], [topic, true]);
    assert.deepEqual(inForce(await readSettings(env)), expected, topic);
    assert.deepEqual(done.json.look.topics[topic].state, (await look(env)).look.topics[topic].state);
  }
  const { look: now } = await look(env);
  assert.deepEqual(now.serves.delivery, { open: false, why: 'pickup_only', next: null });
  assert.equal(now.serves.pickup.open, false, 'a closed till was shown as taking orders');
  for (const topic of ['extension', 'holiday']) {
    assert.deepEqual(said(await set(env, topic, null)), [200, 'applied']);
    assert.equal(row(env, topic), undefined);
  }
  assert.deepEqual(said(await set(env, 'hours', { mode: 'pickup', reset: true })), [200, 'applied']);
  // No value, no name and no item id of a command is readable by anybody but KBOSS.
  assert.equal((await look(env)).look.readAt.endsWith('Z'), true);
});

test('the same press again gets its receipt and changes nothing, whatever happened since', async () => {
  const env = setUp();
  const commandId = uuid();
  const { look: seen } = await look(env);
  const expectedState = seen.topics.ordering.state;
  const value = { open: false, reason: null, until: inMs(HOUR), named: true };
  const first = await set(env, 'ordering', value, { commandId, expectedState });
  await openOrdering(env);
  const was = [row(env, 'ordering').value, generations(env)];
  const again = await set(env, 'ordering', value, { commandId, expectedState });
  assert.deepEqual(said(again), [200, 'applied']);
  assert.deepEqual(again.json.receipt, first.json.receipt);
  assert.equal(again.json.look.topics.ordering.value.open, true, 'the state now, not the state then');
  assert.deepEqual([row(env, 'ordering').value, generations(env)], was);
  assert.deepEqual((await look(env, commandId)).receipt, first.json.receipt);

  for (const other of [{ topic: 'extension', value: null }, { topic: 'ordering', value: { open: true } }]) {
    const reused = await set(env, other.topic, other.value, { commandId });
    assert.deepEqual(said(reused), [409, 'command_reused']);
  }
  assert.equal(receipts(env).length, 1);
});

test('a change nobody here saw is never overwritten, not even one changed back within the second', async () => {
  const env = setUp();
  const state = async (topic) => (await look(env)).look.topics[topic].state;
  const shut = { open: false, reason: null, until: inMs(HOUR), named: true };

  const before = await state('ordering');
  const raw = row(env, 'ordering')?.value;
  await openOrdering(env);
  env.DB._raw.prepare("DELETE FROM settings WHERE key = 'ordering'").run();
  assert.equal(row(env, 'ordering')?.value, raw, 'the row is exactly as it was');
  assert.deepEqual(said(await set(env, 'ordering', shut, { expectedState: before })), [409, 'changed']);

  // What a change rests on counts as much as the row itself.
  const hours = await state('hours');
  const extension = await state('extension');
  const mode = await state('mode');
  await writeServiceMode(env, 'pickup');
  assert.deepEqual(said(await set(env, 'hours', { mode: 'delivery', reset: true }, { expectedState: hours })), [409, 'changed']);
  assert.deepEqual(said(await set(env, 'extension', null, { expectedState: extension })), [409, 'changed']);
  await writeServiceMode(env, 'delivery');
  await writeHours(env, { ...defaultHours(), deliveryFrom: '18:00' }, 'pickup');
  assert.deepEqual(said(await set(env, 'mode', { mode: 'pickup' }, { expectedState: mode })), [409, 'changed']);

  const soldOut = await state('sold_out');
  const gone = workerEnv({ koshari: MENU.koshari }, { COMMAND_TOKEN: KEY, COMMAND_SETTINGS: 'on' });
  assert.notEqual((await look(gone)).look.topics.sold_out.state, soldOut, 'another menu is another question');
  assert.equal(receipts(env).length, 0);
});

test('/admin changing it between the look and the write: nothing is written', async () => {
  const env = setUp();
  const expectedState = (await look(env)).look.topics.ordering.state;
  const batch = env.DB.batch;
  let batches = 0;
  env.DB.batch = async (statements) => {
    batches += 1;
    if (batches === 2) await openOrdering(env);
    return batch(statements);
  };
  const late = await set(env, 'ordering', { open: false, reason: null, until: inMs(HOUR), named: true }, { expectedState });
  assert.deepEqual(said(late), [409, 'changed']);
  assert.equal(receipts(env).length, 0);
  assert.equal(JSON.parse(row(env, 'ordering').value).open, true);
});

test('two presses on one state: one applies, the other is told', async () => {
  const env = setUp();
  const expectedState = (await look(env)).look.topics.sold_out.state;
  const answers = await Promise.all([{ koshari: true }, { hummus: true }]
    .map((items) => set(env, 'sold_out', { items }, { expectedState })));
  assert.deepEqual(answers.map((a) => said(a)[1]).sort(), ['applied', 'changed']);
  assert.equal(Object.keys(JSON.parse(row(env, 'soldout').value)).length, 1);
});

test('a setting that already is so gets a receipt and is not touched', async () => {
  const env = setUp();
  await writeSoldOut(env, ['hummus'], { hummus: '2026-12-01T10:00:00.000Z' });
  env.DB._raw.prepare("INSERT INTO settings (key, value, updated_at) VALUES ('ordering', ?, '2026-01-01 00:00:00')")
    .run(JSON.stringify({ open: false, reason: null, resumesAt: '2026-01-02T00:00:00.000Z', namedEnd: true }));
  const was = [generations(env), row(env, 'soldout'), row(env, 'ordering')];
  for (const [topic, value] of [['ordering', { open: true }], ['holiday', null], ['mode', { mode: 'delivery' }],
    ['hours', { mode: 'delivery', reset: true }], ['sold_out', { items: { hummus: true, koshari: false } }]]) {
    const done = await set(env, topic, value);
    assert.deepEqual([...said(done), done.json.receipt?.changed], [200, 'applied', false], topic);
  }
  assert.deepEqual([generations(env), row(env, 'soldout'), row(env, 'ordering')], was);
});

test('sold out is a patch: what is not named keeps its mark and its time', async () => {
  const env = setUp();
  await writeSoldOut(env, ['hummus', 'left-the-menu'], { hummus: '2026-12-01T10:00:00.000Z', 'left-the-menu': '2026-11-01T10:00:00.000Z' });
  await set(env, 'sold_out', { items: { koshari: true } });
  const marks = JSON.parse(row(env, 'soldout').value);
  assert.deepEqual([marks.hummus, marks['left-the-menu']], ['2026-12-01T10:00:00.000Z', '2026-11-01T10:00:00.000Z']);
  assert.ok(Math.abs(Date.parse(marks.koshari) - Date.now()) < 5000);
  await set(env, 'sold_out', { items: { hummus: false } });
  assert.deepEqual(Object.keys(JSON.parse(row(env, 'soldout').value)).sort(), ['koshari', 'left-the-menu']);
});

test('a saved row nobody can read: said, replaced only by a whole value of its own topic', async () => {
  const env = setUp();
  const spoil = (key, value) => env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  spoil('hours', '{"days":');
  let seen = (await look(env)).look;
  assert.deepEqual([seen.topics.hours.corrupt, seen.topics.hours.value, seen.serves.pickup.why], [true, null, 'ordering_unavailable']);
  assert.deepEqual(said(await set(env, 'extension', null)), [409, 'unreadable'], 'a change resting on it went through');
  assert.deepEqual(said(await set(env, 'hours', { mode: 'delivery', week: defaultHours() })), [200, 'applied']);
  spoil('ordering', '{"open":false}');
  assert.deepEqual(said(await set(env, 'ordering', { open: true })), [200, 'applied']);
  assert.equal(JSON.parse(row(env, 'ordering').value).open, true);
  spoil('soldout', '"everything"');
  assert.deepEqual(said(await set(env, 'sold_out', { items: { hummus: true } })), [409, 'unreadable']);
  seen = (await look(env)).look;
  assert.equal(seen.topics.sold_out.corrupt, true);
});

test('what is not exactly the agreed form, or not a value for it, writes nothing', async () => {
  const env = setUp();
  const good = { version: 1, commandId: uuid(), topic: 'ordering', expectedState: 'a'.repeat(64), value: { open: true } };
  for (const over of [{ version: 2 }, { topic: 'prices' }, { topic: 'constructor' }, { expectedState: 'A' }, { commandId: 'x' },
    { value: 'open' }, { value: [] }, { extra: 1 }]) {
    assert.deepEqual(said(await post(env, '', { ...good, ...over })), [400, 'bad_command'], JSON.stringify(over));
  }
  assert.deepEqual(said(await post(env, '', { ...good, value: { open: 'x'.repeat(9000) } })), [400, 'bad_command']);
  const until = inMs(HOUR);
  const bad = [
    ['ordering', null], ['ordering', { open: false }], ['ordering', { open: false, reason: 'tired', until, named: true }],
    ['ordering', { open: false, reason: null, until, named: false }], ['ordering', { open: false, reason: null, until: inMs(93 * 24 * HOUR), named: true }],
    ['ordering', { open: false, reason: null, until: until.slice(0, 19), named: true }],
    ['extension', { until }], ['extension', { from: inMs(0), until: inMs(9 * HOUR) }], ['extension', { from: inMs(2 * HOUR), until: inMs(3 * HOUR) }],
    ['extension', { from: inMs(4 * 60000), until: inMs(2 * 60000) }], ['extension', { from: inMs(60000), until: inMs(60000) }],
    ['extension', { from: inMs(60000), until: inMs(61000) }], ['extension', { from: inMs(-2 * HOUR), until: inMs(HOUR) }],
    ['driver', { day: '2026-02-30', from: '', until }], ['driver', { day: dayOf(), from: '', until }],
    ['driver', { day: dayOf(Date.now() + 48 * HOUR), from: '', until: new Date(nextMidnight()).toISOString() }],
    ['driver', { day: dayOf(), from: '1800', until: new Date(nextMidnight()).toISOString() }],
    ['mode', { mode: 'both' }], ['holiday', { from: '2027-02-30', until: '2027-03-02' }], ['holiday', { from: '2027-01-01', until: '2027-06-01' }],
    ['hours', { mode: 'pickup', reset: true }], ['hours', { mode: 'delivery', week: { days: {} } }],
    ['sold_out', { items: {} }], ['sold_out', { items: { caviar: true } }], ['sold_out', { items: { hummus: 1 } }],
    ['sold_out', { items: { constructor: true } }]
  ];
  for (const [topic, value] of bad) {
    assert.deepEqual(said(await set(env, topic, value)), [409, 'bad_value'], `${topic} ${JSON.stringify(value)}`);
  }
  // A second window alone would be kept as the first: not the week the owner was shown.
  const week = defaultHours();
  week.days.tue = { closed: false, lunch: null, evening: ['17:00', '21:00'] };
  assert.deepEqual(said(await set(env, 'hours', { mode: 'delivery', week })), [409, 'bad_value']);
  for (const [topic, value] of [['ordering', { open: false, reason: null, until: inMs(-1000), named: true }],
    ['extension', { from: inMs(-HOUR / 2), until: inMs(-1000) }], ['holiday', { from: '2026-01-01', until: '2026-01-09' }]]) {
    assert.deepEqual(said(await set(env, topic, value)), [409, 'expired'], topic);
  }
  assert.equal(receipts(env).length, 0);
});

/* The database's clock as the write sees it, moved on since everything was read. */
function writtenAt(env, instant) {
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => prepare(sql.startsWith('INSERT INTO setting_commands')
    ? sql.replaceAll("strftime('%Y-%m-%dT%H:%M:%fZ', 'now')", `'${new Date(instant).toISOString()}'`) : sql);
  return () => { env.DB.prepare = prepare; };
}

test('what was right when it was read and is not any more when it is written is not set', async () => {
  const midnight = nextMidnight();
  const tomorrow = dayOf(midnight + HOUR);
  for (const [topic, value, at] of [
    // Back tomorrow, saved a moment after midnight: a holiday that is over.
    ['holiday', { from: dayOf(Date.now() - 48 * HOUR), until: tomorrow }, midnight],
    ['driver', { day: dayOf(), from: '', until: new Date(midnight).toISOString() }, midnight],
    ['ordering', { open: false, reason: null, until: new Date(midnight).toISOString(), named: false }, midnight + 1],
    ['extension', { from: inMs(-HOUR / 2), until: inMs(6 * HOUR) }, Date.now() + HOUR / 2 + 1000]
  ]) {
    const env = setUp();
    const back = writtenAt(env, at);
    assert.deepEqual([...said(await set(env, topic, value)), receipts(env).length], [409, 'expired', 0], topic);
    back();
    // A moment earlier it is, and its old receipt is still given long after it is over.
    const id = uuid();
    const expectedState = (await look(env)).look.topics[topic].state;
    const just = writtenAt(env, Math.min(at, midnight) - 5000);
    assert.deepEqual(said(await set(env, topic, value, { commandId: id, expectedState })), [200, 'applied'], topic);
    just();
    writtenAt(env, at + 400 * HOUR);
    assert.deepEqual([...said(await set(env, topic, value, { commandId: id, expectedState })), receipts(env).length], [200, 'applied', 1], topic);
  }
});

test('a moment that passes between the look and the write is not set', async () => {
  const env = setUp();
  const expectedState = (await look(env)).look.topics.ordering.state;
  const batch = env.DB.batch;
  let batches = 0;
  env.DB.batch = async (statements) => {
    batches += 1;
    if (batches === 2) await new Promise((done) => setTimeout(done, 700));
    return batch(statements);
  };
  const late = await set(env, 'ordering', { open: false, reason: null, until: inMs(500), named: true }, { expectedState });
  assert.deepEqual(said(late), [409, 'expired']);
  assert.equal(receipts(env).length, 0);
});

test('midnight is the right midnight on both nights the clocks change, and a driver at no such time is refused', () => {
  const at = (iso) => ({ at: Date.parse(iso), settings: { serviceMode: 'delivery' } });
  const today = (day, from, until) => ({ day, from, until });
  const { driver, ordering } = TOPICS;
  // Spring, 23 hours: 02:30 does not exist. Autumn, 25 hours: 02:30 happens twice.
  assert.deepEqual(driver.read(today('2027-03-28', '18:00', '2027-03-28T22:00:00.000Z'), at('2027-03-28T09:00:00Z')).from, '18:00');
  assert.equal(driver.read(today('2027-03-28', '18:00', '2027-03-28T23:00:00.000Z'), at('2027-03-28T09:00:00Z')), BAD);
  assert.equal(driver.read(today('2027-03-28', '02:30', '2027-03-28T22:00:00.000Z'), at('2027-03-28T00:30:00Z')), BAD);
  assert.equal(driver.read(today('2026-10-25', '02:30', '2026-10-25T23:00:00.000Z'), at('2026-10-25T00:00:00Z')), BAD);
  assert.equal(driver.read(today('2026-10-25', '', '2026-10-25T23:00:00.000Z'), at('2026-10-25T23:00:00Z')), LATE);
  const shut = (until) => ({ open: false, reason: null, until, named: false });
  assert.equal(ordering.read(shut('2026-10-25T23:00:00.000Z'), at('2026-10-25T12:00:00Z')).resumesAt, '2026-10-25T23:00:00.000Z');
  assert.equal(ordering.read(shut('2026-10-25T22:00:00.000Z'), at('2026-10-25T12:00:00Z')), BAD);
});

test('two changes within one second are two versions of the page', async () => {
  const env = setUp();
  const tags = [];
  for (const ids of [['hummus'], ['koshari'], ['hummus']]) {
    await writeSoldOut(env, ids);
    env.DB._raw.exec("UPDATE settings SET updated_at = '2026-12-14 12:00:00'");
    forgetCache(env);
    tags.push(liveETag('"x"', await readSettings(env)));
  }
  assert.equal(new Set(tags).size, 3);
});

test('the receipt is the change: no receipt without it, none over a newer state, never edited', async () => {
  const env = setUp();
  const put = env.DB._raw.prepare(`INSERT INTO setting_commands
    (command_id, topic, key, request_digest, generation_before, changed, value, at)
    VALUES (?, 'ordering', 'ordering', '${'a'.repeat(64)}', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`);
  assert.throws(() => put.run(uuid(), 7, 1, '{"open":true}'), /changed meanwhile/);
  assert.throws(() => put.run(uuid(), 0, 0, '{"open":true}'), /says whether it changes/);
  put.run(uuid(), 0, 1, '{"open":true}');
  assert.equal(row(env, 'ordering').value, '{"open":true}');
  assert.throws(() => env.DB._raw.exec("UPDATE setting_commands SET changed = 0"), /append-only/);
  assert.throws(() => env.DB._raw.exec('DELETE FROM setting_commands'), /append-only/);
});
