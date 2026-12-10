/* May this order be cooked at the moment it asks for? (KBOSS loop
   WEBSITE_AFTER_HOURS, Agreed 1.) The settings below are the LIVE ones of
   03.12.2026: Tuesday to Sunday 16:00-21:00, Monday closed, delivery mode, a
   driver for the whole opening. That evening an "as soon as possible" order was
   recorded at 21:01:23; every case here would have been answered "yes" by the
   Worker before this module existed, because it asked only the switch. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { admissible, nextOpening, ADMISSION_REFUSALS } from '../../worker/admission.js';
import { readSettings } from '../../worker/settings.js';
import { DEFINITIVE_REFUSALS } from '../../worker/index.js';
import { berlinTime, berlinDay, parseStamp } from '../../worker/berlin.js';

const DAYS = { mon: { closed: true, lunch: null, evening: null } };
for (const k of ['tue', 'wed', 'thu', 'fri', 'sat', 'sun']) {
  DAYS[k] = { closed: false, lunch: ['16:00', '21:00'], evening: null };
}
const LIVE = {
  hours: { days: DAYS, deliveryFrom: '' },
  pickup_hours: { days: { ...DAYS, mon: { closed: false, lunch: ['11:00', '21:00'], evening: null },
                          sun: { closed: true, lunch: null, evening: null } }, deliveryFrom: '' },
  service_mode: 'delivery',
  ordering: { open: false, reason: null, resumesAt: '2026-12-01T23:00:00.000Z', namedEnd: false }
};

/** A row stored as text that is not JSON. */
class Raw { constructor(text) { this.text = text; } }

/** readSettings over rows, exactly as the Worker reads them. */
async function settingsOf(rows, { fail = false } = {}) {
  const env = { DB: { prepare: () => ({ all: async () => {
    if (fail) throw new Error('D1 down');
    return { results: Object.entries(rows).map(([key, value]) => ({
      key, value: value instanceof Raw ? value.text : JSON.stringify(value), updated_at: '2026-11-28 11:43:05' })) };
  } }) } };
  return readSettings(env, { fresh: true });
}

// Berlin wall clock -> instant. 03.12.2026 is winter time, UTC+1.
const winter = (date, time) => Date.parse(`${date}T${time}+01:00`);
const asap = (type = 'delivery') => ({ type, when: null });

test('03.12.2026: open at 20:59:59, closed at 21:00:00 and at 21:01:23 — end exclusive', async () => {
  const s = await settingsOf(LIVE);
  assert.equal(admissible(s, asap(), winter('2026-12-03', '20:59:59')).ok, true);
  for (const time of ['21:00:00', '21:01:23']) {
    const v = admissible(s, asap(), winter('2026-12-03', time));
    assert.equal(v.ok, false, time);
    assert.equal(v.code, 'ordering_closed_now');
    assert.equal(v.status, 409);
    assert.deepEqual(v.next, { date: '2026-12-04', time: '16:00' }, 'the next opening is Friday 16:00');
  }
  assert.equal(admissible(s, asap('pickup'), winter('2026-12-03', '21:01:23')).ok, false, 'pickup too');
});

test('before opening, Monday, and a lapsed closure are answered from the week', async () => {
  const s = await settingsOf(LIVE);
  assert.equal(admissible(s, asap(), winter('2026-12-03', '15:59:59')).code, 'ordering_closed_now');
  assert.equal(admissible(s, asap(), winter('2026-12-03', '16:00:00')).ok, true);
  const monday = admissible(s, asap(), winter('2026-12-07', '18:00:00'));
  assert.equal(monday.code, 'ordering_closed_now');
  assert.deepEqual(monday.next, { date: '2026-12-08', time: '16:00' });
});

test('tonight\'s extension is real instants, end exclusive', async () => {
  const s = await settingsOf({ ...LIVE, extension: { from: '2030-12-05T19:30:00.000Z', until: '2030-12-05T20:30:00.000Z' } });
  const at = (time) => admissible(s, asap(), winter('2030-12-05', time));
  assert.equal(at('21:15:00').ok, true, 'staying open until 21:30');
  assert.equal(at('21:29:59').ok, true);
  assert.equal(at('21:30:00').ok, false);
});

test('the driver: no driver tonight refuses delivery but not pickup; a later shift starts delivery later', async () => {
  const none = await settingsOf({ ...LIVE, shift: { from: null, until: '2030-12-05T23:00:00.000Z' } });
  assert.equal(admissible(none, asap('delivery'), winter('2030-12-05', '18:00:00')).ok, false);
  assert.equal(admissible(none, asap('pickup'), winter('2030-12-05', '18:00:00')).ok, true);
  const late = await settingsOf({ ...LIVE, shift: { from: '18:00', until: '2030-12-05T23:00:00.000Z' } });
  assert.equal(admissible(late, asap('delivery'), winter('2030-12-05', '17:00:00')).ok, false);
  assert.equal(admissible(late, asap('delivery'), winter('2030-12-05', '18:00:00')).ok, true);
  assert.equal(admissible(late, asap('pickup'), winter('2030-12-05', '17:00:00')).ok, true);
  // The shift is tonight's only: tomorrow the standing rule (a driver all opening).
  assert.equal(admissible(late, { type: 'delivery', when: { date: '2030-12-06', time: '16:30' } },
    winter('2030-12-05', '17:00:00')).ok, true);
});

test('pickup mode reads pickup_hours; a delivery there is left to pricing to refuse', async () => {
  const s = await settingsOf({ ...LIVE, service_mode: 'pickup' });
  assert.equal(admissible(s, asap('pickup'), winter('2026-12-07', '11:30:00')).ok, true, 'Monday 11-21 in pickup');
  assert.equal(admissible(s, asap('pickup'), winter('2026-12-06', '12:00:00')).ok, false, 'Sunday closed in pickup');
  assert.equal(admissible(s, asap('delivery'), winter('2026-12-07', '11:30:00')).ok, true,
    'pricing.js answers delivery-in-pickup with its own code');
});

test('a scheduled moment: future, real, inside a window, outside a holiday', async () => {
  const s = await settingsOf({ ...LIVE, holiday: { from: '2026-12-20', until: '2026-12-27' } });
  const now = winter('2026-12-03', '21:01:23');
  const when = (date, time, type = 'delivery') => admissible(s, { type, when: { date, time } }, now);
  assert.equal(when('2026-12-04', '18:00').ok, true, 'tomorrow evening');
  assert.equal(when('2026-12-04', '21:00').code, 'outside_hours', 'closing time is not inside');
  assert.equal(when('2026-12-03', '20:00').code, 'outside_hours', 'already past');
  assert.equal(when('2026-12-07', '18:00').code, 'outside_hours', 'Monday');
  assert.equal(when('2026-12-21', '18:00').code, 'outside_hours', 'a holiday announced for later');
  assert.equal(when('2026-12-27', '18:00').ok, true, 'the day we are back');
  for (const [date, time] of [['2026-02-30', '18:00'], ['2026-12-04', '24:00'], ['2026-12-4', '18:00'],
                               ['2027-03-28', '02:30'], ['2026-10-25', '02:30']]) {
    assert.equal(when(date, time).code, 'invalid_when', `${date} ${time}`);
  }
  for (const bad of ['tomorrow', 7, [], { date: '2026-12-04' }]) {
    assert.equal(admissible(s, { type: 'delivery', when: bad }, now).code, 'invalid_when',
      'present and malformed is never "as soon as possible"');
  }
});

test('a closure set by the owner: refused until it ends, taken after it', async (t) => {
  const now = winter('2026-12-03', '18:00:00');
  /* Read at the test's own moment. readSettings drops a closure whose end has
     passed on the real clock — rightly — so from 04.12.2026 18:00 this test
     read an open shop and failed on every run, blocking every deploy. */
  t.mock.timers.enable({ apis: ['Date'], now });
  const s = await settingsOf({ ...LIVE, ordering: { open: false, resumesAt: '2026-12-04T17:00:00.000Z' } });
  t.mock.timers.reset();
  assert.equal(admissible(s, asap(), now).code, 'ordering_closed_now');
  assert.equal(admissible(s, { type: 'delivery', when: { date: '2026-12-04', time: '17:30' } }, now).code,
    'outside_hours', 'still inside the closure');
  assert.equal(admissible(s, { type: 'delivery', when: { date: '2026-12-04', time: '18:30' } }, now).ok, true);
  assert.deepEqual(nextOpening(s, 'delivery', now), { date: '2026-12-04', time: '18:00' });
});

test('settings that cannot be read, or a saved week that does not parse, refuse — never a default', async () => {
  assert.equal(admissible(await settingsOf(LIVE, { fail: true }), asap(), winter('2026-12-03', '18:00:00')).code,
    'ordering_unavailable');
  const broken = await settingsOf({ ...LIVE, hours: { days: { mon: 'x' } } });
  assert.equal(broken.corrupt, true);
  const v = admissible(broken, asap(), winter('2026-12-03', '18:00:00'));
  assert.equal(v.code, 'ordering_unavailable');
  assert.equal(v.status, 503);
  assert.equal((await settingsOf({ ...LIVE, shift: new Raw('{not json') })).corrupt, true);
  assert.equal((await settingsOf({ service_mode: 'delivery' })).corrupt, false, 'an absent row is not corrupt');
});

test('both clock changes of 2026/27 keep the 16:00 opening and the 21:00 close', async () => {
  const s = await settingsOf(LIVE);
  // Sunday 25.10.2026 (clocks back) and Sunday 28.03.2027 (clocks forward).
  assert.equal(admissible(s, asap(), Date.parse('2026-10-25T20:59:59+01:00')).ok, true);
  assert.equal(admissible(s, asap(), Date.parse('2026-10-25T21:00:00+01:00')).ok, false);
  assert.equal(admissible(s, asap(), Date.parse('2027-03-28T20:59:59+02:00')).ok, true);
  assert.equal(admissible(s, asap(), Date.parse('2027-03-28T21:00:00+02:00')).ok, false);
});

test('the page treats exactly the server\'s definitive refusals as "not placed"', () => {
  const page = readFileSync(new URL('../../order.js', import.meta.url), 'utf8');
  const list = page.match(/var DEFINITIVE_REFUSALS = \[([\s\S]*?)\];/);
  assert.ok(list, 'order.js names its list');
  const codes = [...list[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...codes].sort(), [...DEFINITIVE_REFUSALS].sort());
  for (const code of ADMISSION_REFUSALS) assert.ok(DEFINITIVE_REFUSALS.includes(code), code);
  /* Every refusal pricing can raise is in the list, whichever quotes it was
     written with. 'pickup_only' was not, and a page would have waited on
     "not confirmed yet" for an order already refused (Round 11). */
  for (const file of ['pricing.js', 'orders.js', 'index.js']) {
    const src = readFileSync(new URL('../../worker/' + file, import.meta.url), 'utf8');
    for (const m of src.matchAll(/new PricingError\(\s*['"]([a-z_]+)['"]/g)) {
      assert.ok(DEFINITIVE_REFUSALS.includes(m[1]), `${file}: ${m[1]} is not definitive`);
    }
  }
});

test('admin times are Berlin\'s: 20:01:23 UTC in winter is 21:01, in summer 22:01', () => {
  assert.equal(berlinTime('2026-12-03 20:01:23'), '21:01');
  assert.equal(berlinTime('2026-07-03 20:01:23'), '22:01');
  assert.equal(berlinTime('2026-12-03T20:03:30.891Z'), '21:03');
  assert.equal(berlinDay('2026-12-03 23:30:00'), '2026-12-04');
  assert.equal(berlinTime('2026-12-03'), '', 'a shape that is not a timestamp is not guessed');
  assert.ok(Number.isNaN(parseStamp('yesterday')));
});

test('no admin page prints the UTC wall clock of a stamp', () => {
  for (const file of ['orders.js', 'sales.js', 'pages.js', 'fulfilment.js']) {
    const text = readFileSync(new URL(`../../worker/admin/${file}`, import.meta.url), 'utf8');
    assert.equal(/\.slice\(\s*11\s*,\s*16\s*\)/.test(text), false, file);
  }
});
