/* What a reader without JavaScript is told by the announcement bands.
   The search preview of January 2027 still carried a September closure, a New
   Year offer that had ended and a festival from the summer. The clock is
   passed in here, and the config's own windows are set by the test, so these
   hold in any year and whatever offer is running. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONFIG } from '../../worker/site-data.js';
import { settingsFrom } from '../../worker/settings.js';
import { withLiveData, liveETag } from '../../worker/page-render.js';

const file = (name) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const at = (iso, time = '12:00') => Date.parse(`${iso}T${time}:00+01:00`);
const settings = (more = {}) => ({
  ...settingsFrom([{ key: 'service_mode', value: '"delivery"' }]), ...more
});
const AWAY = { holiday: { from: '2030-12-31', until: '2031-01-04', theme: 'simple' } };

function setUp(t) {
  const before = { order: CONFIG.order, event: CONFIG.event };
  CONFIG.order = { ...CONFIG.order,
    closureCode: { code: 'PAUSE15', percent: 15, from: '2030-12-30', until: '2031-01-04' },
    seasonOffer: { code: 'FEST25', percent: 25, from: '2030-12-28', until: '2031-01-01' } };
  CONFIG.event = { enabled: true, from: '2030-09-03', until: '2030-09-07', ringDistanceKm: 3 };
  t.after(() => Object.assign(CONFIG, before));
}

/** The text of a page as a reader that runs nothing extracts it, hidden or not. */
const words = (html) => html.replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/g, '')
  .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const band = (html, name) => new RegExp(`<(?:a|div)\\b[^>]*class="announce[^>]*data-requires="${name}"[^>]*>`).exec(html)[0];
const up = (html, name) => !/\shidden[\s>]/.test(band(html, name));

test('while we are away the page says so with the saved dates and the code, before any script', (t) => {
  setUp(t);
  for (const name of ['index.html', 'firmencatering.html', 'speisekarte.html']) {
    const html = withLiveData(file(name), settings(AWAY), at('2031-01-02'));
    assert.ok(up(html, 'holiday'), name);
    assert.match(words(html), /vom 31\. Dezember bis 3\. Januar bleibt die Küche geschlossen\. Ab 4\. Januar/, name);
    assert.match(words(html), /Nur bis 3\. Januar vorbestellen und 15 % sparen: Code PAUSE15/, name);
    assert.doesNotMatch(words(html), /September|FEST25|Glücksgefühle|NEWYEAR20|\{\w+\}/, name);
  }
});

test('the morning we are back, every dated band is silent and the standing offer is up', (t) => {
  setUp(t);
  const back = at('2031-01-04', '00:00');
  const html = withLiveData(file('index.html'), settings(AWAY), back);
  for (const name of ['holiday', 'closure-code', 'season-offer', 'celebration', 'event']) {
    assert.match(html, new RegExp(`data-requires="${name}"[^>]*\\shidden`), name);
  }
  assert.ok(up(html, 'business'));
  assert.doesNotMatch(words(html), /macht Pause|Dezember|Januar|PAUSE15|FEST25|Glücksgefühle/);
  assert.doesNotMatch(html, /<html[^>]*data-ordering="off"/);
  // One minute earlier it was all still true.
  assert.ok(up(withLiveData(file('index.html'), settings(AWAY), back - 60000), 'holiday'));
});

test('one band at a time, by the order of precedence the page itself keeps', (t) => {
  setUp(t);
  const shown = (s, now) => ['holiday', 'season-offer', 'celebration', 'event', 'business']
    .filter((name) => up(withLiveData(file('index.html'), settings(s), now), name));
  const greeting = { celebration: { from: '2030-09-01', until: '2030-12-30', theme: 'own' } };
  assert.deepEqual(shown({}, at('2030-12-29')), ['season-offer']);
  assert.deepEqual(shown(greeting, at('2030-12-29')), ['season-offer']);
  assert.deepEqual(shown(AWAY, at('2030-12-29')), ['holiday'], 'announced before it begins');
  assert.deepEqual(shown(greeting, at('2030-09-04')), ['celebration']);
  assert.deepEqual(shown({}, at('2030-09-04')), ['event']);
  assert.deepEqual(shown({}, at('2030-09-07', '01:00')), ['business'], '`until` is exclusive');
  assert.match(words(withLiveData(file('index.html'), settings(), at('2030-12-29'))), /Code FEST25 im Warenkorb eingeben und 25/);
});

test('the code is not promised before its days or before the closure begins', (t) => {
  setUp(t);
  const html = withLiveData(file('index.html'), settings(AWAY), at('2030-12-30'));
  assert.ok(up(html, 'holiday'));
  assert.doesNotMatch(words(html), /PAUSE15/);
});

test('a copy from before a band or a closure began is not confirmed by a 304 after it', (t) => {
  setUp(t);
  const tag = (s, now) => liveETag('"abc"', settings(s), now);
  assert.notEqual(tag(AWAY, at('2030-12-30', '23:59')), tag(AWAY, at('2030-12-31', '00:00')));
  assert.notEqual(tag({}, at('2030-12-31', '23:59')), tag({}, at('2031-01-01', '00:00')));
  assert.equal(tag(AWAY, at('2031-01-01')), tag(AWAY, at('2031-01-02')), 'nothing said changed');
  assert.ok(!tag(AWAY, at('2031-01-01')).includes(','));
});

test('no page carries a typed date or code as its fallback', () => {
  for (const name of ['index.html', 'firmencatering.html', 'speisekarte.html']) {
    assert.doesNotMatch(words(file(name)), /\d\. (?:September|Dezember|Januar)|NEWYEAR20|XMAS20/, name);
  }
});

test('the collection-only guide and the delivery promises are each sent only in their own mode', () => {
  const index = file('index.html');
  const schema = (html) => JSON.parse(/<script id="restaurantSchema"[^>]*>([\s\S]*?)<\/script>/.exec(html)[1]);

  const delivering = withLiveData(index, settings());
  assert.doesNotMatch(words(delivering), /Nur Abholung/);
  assert.match(words(delivering), /Wir liefern in Ihre Stadt/);
  assert.equal(schema(delivering).hasDeliveryMethod.length, 2);
  assert.ok(schema(delivering).areaServed.length > 1);

  const pickup = withLiveData(index, settingsFrom([{ key: 'service_mode', value: '"pickup"' }]));
  assert.match(words(pickup), /Nur Abholung/);
  assert.deepEqual(schema(pickup).areaServed, ['Hockenheim']);
  assert.doesNotMatch(JSON.stringify(schema(pickup)), /DeliveryModeOwnFleet/);
});

test('a page\'s description is the same with and without JavaScript', () => {
  for (const name of ['index.html', 'firmencatering.html', 'speisekarte.html']) {
    const tag = /<meta name="description"[^>]*>/.exec(file(name))[0];
    assert.equal(/\scontent="([^"]*)"/.exec(tag)[1], /\sdata-de="([^"]*)"/.exec(tag)[1], name);
  }
});
