/* What Google says now, told by KBOSS (KBOSS loop REVIEWS_READY, D): a review Google took down
   leaves this site's texts, rating and count without waiting for the weekly fetch. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../../worker/index.js';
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
  version: 1, rating: 5, total: 30, readAt: ago(1), gone: ['2026-10-01T21:45:51'], ...over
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

test('only the key, only the agreed form, and without the database the file as it is', async () => {
  const env = setUp();
  assert.deepEqual(await tell(env, word(), 'x'.repeat(40)), [401, 'refused']);
  for (const bad of [{ rating: 0 }, { rating: 6 }, { total: 0 }, { total: 1.5 }, { readAt: 'now' },
    { readAt: ago(-1) }, { gone: ['x'] }, { gone: null }, { author: 'Gast' }]) {
    assert.deepEqual(await tell(env, word(bad)), [400, 'refused'], JSON.stringify(bad));
  }
  assert.deepEqual(await shown(env), FILE);
  assert.deepEqual(await shown({ ...env, DB: undefined }), FILE);
});

test('the Worker is asked for reviews.json before the file is', () => {
  const config = readFileSync(new URL('../../wrangler.jsonc', import.meta.url), 'utf8');
  assert.match(config, /"\/reviews\.json"/);
});
