/* What the banner is dressed for: named at /admin, or read out of the calendar. And the one rule
   that costs money: a greeting for days we are open never closes anything. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OCCASIONS, occasionOf, easterSunday } from '../../worker/occasions.js';
import { normaliseHoliday, orderingNow, settingsFrom, holidayClosure } from '../../worker/settings.js';
import { liveETag } from '../../worker/page-render.js';
import { dayOf } from '../../worker/berlin.js';

const day = (n) => dayOf(Date.now() + n * 86400000);
const row = (key, value) => ({ key, value: JSON.stringify(value), updated_at: '1', generation: 1 });

test('the calendar knows the big days', () => {
  assert.equal(occasionOf('2026-12-24', '2026-12-27'), 'christmas');
  assert.equal(occasionOf('2026-12-31', '2027-01-02'), 'newyear');
  assert.equal(new Date(easterSunday(2027)).toISOString().slice(0, 10), '2027-03-28');
  assert.equal(occasionOf('2027-03-26', '2027-03-30'), 'easter');
  assert.equal(occasionOf('2027-02-15', '2027-02-20'), 'ramadan');
  assert.equal(occasionOf('2027-03-10', '2027-03-12'), 'eid');
  assert.equal(occasionOf('2027-05-17', '2027-05-18'), 'eid');
  assert.equal(occasionOf('2026-08-03', '2026-08-15'), 'summer');
  assert.equal(occasionOf('2026-10-12', '2026-10-14'), 'simple');
});

test('a named occasion wins over the calendar, and an unknown one does not', () => {
  const dates = { from: '2026-12-24', until: '2026-12-27' };
  assert.equal(normaliseHoliday({ ...dates, theme: 'party' }, '2026-12-24').theme, 'party');
  assert.equal(normaliseHoliday({ ...dates, theme: '<b>' }, '2026-12-24').theme, 'christmas');
});

test('a greeting greets and closes nothing', () => {
  const open = settingsFrom([row('celebration', { from: day(0), until: day(30), theme: 'ramadan' })]);
  assert.equal(open.celebration.theme, 'ramadan');
  assert.equal(open.holiday, null);
  assert.equal(open.corrupt, false);
  assert.equal(orderingNow(open).open, true);

  const both = settingsFrom([row('celebration', { from: day(0), until: day(30) }), row('holiday', { from: day(0), until: day(2) })]);
  assert.equal(orderingNow(both).open, false);
  assert.equal(orderingNow(both).resumesAt, holidayClosure(both.holiday).resumesAt);
});

test('a cached page is out of date when only the occasion changed', () => {
  const tag = (theme) => liveETag('"a"', settingsFrom([row('celebration', { from: day(0), until: day(3), theme })]));
  assert.notEqual(tag('eid'), tag('ramadan'));
  assert.doesNotMatch(tag('eid'), /,/);
});

test('every occasion /admin offers can be painted, in all three languages', () => {
  const js = readFileSync(new URL('../../festive.js', import.meta.url), 'utf8');
  for (const [id] of OCCASIONS.filter(([o]) => o !== 'simple')) {
    const at = js.indexOf(`\n    ${id}: {`);
    assert.ok(at > 0, id);
    const words = js.slice(at, js.indexOf('sky:', at));
    for (const l of ['de', 'en', 'ar']) assert.equal(words.match(new RegExp(`\\b${l}: '`, 'g'))?.length, 2, `${id} ${l}`);
  }
});
