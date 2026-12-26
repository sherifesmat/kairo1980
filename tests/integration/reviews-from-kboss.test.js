/* What Google says now, told by KBOSS (KBOSS loop REVIEWS_READY, D): a review Google took down
   leaves this site's texts, rating and count without waiting for the weekly fetch. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../../worker/index.js';
import { PLACE_ID } from '../../worker/reviews.js';
import { workerEnv } from '../helpers/env.js';

const KEY = 'command-key-of-its-own-0123456789abcdef';
const ago = (hours) => new Date(Date.now() - hours * 3600000).toISOString();
const FILE = {
  lastUpdated: ago(72), rating: 4.9, totalRatings: 31,
  reviews: [
    { author: 'Gast Eins', rating: 5, text: 'Gut', publishTime: '2026-08-14T13:24:12.501221536Z' },
    { author: 'Gast Zwei', rating: 4, text: 'Weg', publishTime: '2026-10-01T21:45:51.623181000Z' }
  ]
};
const setUp = (file = FILE) => ({
  ...workerEnv({}, { COMMAND_TOKEN: KEY, REPORT_TOKEN: 'report-key-of-its-own-0123456789abcdefg' }),
  ASSETS: { fetch: async () => new Response(JSON.stringify(file), {
    status: 200, headers: { 'Content-Type': 'application/json', ETag: '"file"' } }) }
});
const word = (over = {}) => ({
  version: 1, placeId: PLACE_ID, rating: 5, total: 30, readAt: ago(1), gone: ['2026-10-01T21:45:51.623181'], ...over
});
async function tell(env, payload, key = KEY) {
  const res = await worker.fetch(new Request('https://kairo1980.de/api/commands/reviews', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(payload)
  }), env, { waitUntil() {} });
  return [res.status, (await res.json()).outcome];
}
const shown = async (env) => (await worker.fetch(
  new Request('https://kairo1980.de/reviews.json?v=1', { headers: { 'If-None-Match': '"file"' } }), env, {})).json();

test('a review Google took down is gone from the texts, the rating and the count at once', async () => {
  const env = setUp();
  assert.deepEqual(await shown(env), FILE);
  assert.deepEqual(await tell(env, word()), [200, 'applied']);
  const now = await shown(env);
  assert.deepEqual([now.rating, now.totalRatings], [5, 30]);
  assert.deepEqual(now.reviews.map((r) => r.author), ['Gast Eins']);
  // Google put it back: the next word brings it back.
  assert.deepEqual(await tell(env, word({ rating: 4.9, total: 31, readAt: ago(0.5), gone: [] })), [200, 'applied']);
  assert.equal((await shown(env)).reviews.length, 2);
});

test('the newer source gives the figures, and an older word never overrules a newer one', async () => {
  const env = setUp({ ...FILE, lastUpdated: ago(0), rating: 4.8, totalRatings: 35 });
  await tell(env, word());
  const now = await shown(env);
  assert.deepEqual([now.rating, now.totalRatings, now.reviews.length], [4.8, 35, 1]);
  const other = setUp();
  await tell(other, word());
  await tell(other, word({ rating: 1, total: 1, readAt: ago(5), gone: [] }));
  assert.deepEqual([(await shown(other)).rating, (await shown(other)).totalRatings], [5, 30]);
});

test('only the key, only the agreed form, only this restaurant', async () => {
  const env = setUp();
  assert.deepEqual(await tell(env, word(), 'x'.repeat(40)), [401, 'refused']);
  for (const bad of [{ rating: 0 }, { rating: 6 }, { total: 0 }, { rating: null }, { total: 0, rating: 5 }, { total: 1.5 }, { readAt: 'now' },
    { readAt: ago(-1) }, { gone: ['x'] }, { gone: ['2026-10-01T21:45:51'] }, { placeId: '' }, { gone: null }, { author: 'Gast' }]) {
    assert.deepEqual(await tell(env, word(bad)), [400, 'refused'], JSON.stringify(bad));
  }
  assert.deepEqual(await tell(env, word({ placeId: 'ChIJ-another-house' })), [409, 'refused']);
  assert.deepEqual(await shown(env), FILE);
  const fetching = readFileSync(new URL('../../fetch-reviews.js', import.meta.url), 'utf8');
  assert.ok(fetching.includes(`'${PLACE_ID}'`), 'both doors are of the same restaurant');
});

test('what was said cannot be looked up: nobody is shown who may be gone', async () => {
  const env = setUp();
  await tell(env, word());
  const broken = { ...env, DB: { prepare() { throw new Error('no database'); } } };
  assert.deepEqual(await shown(broken), { lastUpdated: null, rating: null, totalRatings: null, reviews: [] });
});

test('two reviews of one second are two; the same moment is the same, however long it is written', async () => {
  const at = (author, publishTime) => ({ author, rating: 5, text: 'x', publishTime });
  const env = setUp({ ...FILE, reviews: [
    at('Weg', '2026-12-01T21:45:51.623181000Z'), at('Da', '2026-12-01T21:45:51.823181000Z'),
    at('Auch weg', '2026-12-02T10:00:00.5Z'), at('Ohne Zeit', '')
  ] });
  await tell(env, word({ gone: ['2026-12-01T21:45:51.623181', '2026-12-02T10:00:00.500000'] }));
  assert.deepEqual((await shown(env)).reviews.map((r) => r.author), ['Da']);
});

test('the same figures read again are newer than a file fetched in between', async () => {
  const env = setUp({ ...FILE, lastUpdated: ago(0.5) });
  await tell(env, word());
  assert.equal((await shown(env)).totalRatings, 31);
  await tell(env, word({ readAt: ago(0.1) }));
  assert.equal((await shown(env)).totalRatings, 30);
});

test('no reviews at all is a figure, with no rating beside it', async () => {
  const env = setUp();
  const gone = ['2026-08-14T13:24:12.501221', '2026-10-01T21:45:51.623181'];
  assert.deepEqual(await tell(env, word({ rating: null, total: 0, gone })), [200, 'applied']);
  const now = await shown(env);
  assert.deepEqual([now.rating, now.totalRatings, now.reviews], [null, 0, []]);
  // Also at the first reading that finds none, before it is sure which ones are gone.
  const first = setUp();
  await tell(first, word({ rating: null, total: 0, gone: [] }));
  assert.deepEqual((await shown(first)).reviews, []);
});

test('the Worker is asked for reviews.json before the file is', () => {
  const config = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(config, /"\/reviews\.json"/);
});
