/* The time-limited offer (config.js -> order.seasonOffer): taken by itself on its days,
   instead of the usual discount, and gone the day after. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { quote } from '../../worker/pricing.js';
import { CONFIG } from '../../worker/site-data.js';
import { workerEnv } from '../helpers/env.js';

// The offer as config.js has it; env.js switches it off for every other test.
const written = /seasonOffer: (\{[^}]*\})/.exec(readFileSync(new URL('../../config.js', import.meta.url), 'utf8'))[1];
const offer = Function('return ' + written)();

const env = workerEnv({ hummus: { price: 950, name: 'Hummus' } });
const percentAt = async (instant) => {
  CONFIG.order.seasonOffer = offer;
  try {
    return (await quote(env, { items: { hummus: 2 }, type: 'pickup' }, Date.parse(instant))).discountPercent;
  } finally {
    CONFIG.order.seasonOffer = null;
  }
};

test('20 % from the first day to the last day of the year, Berlin time', async () => {
  assert.equal(await percentAt('2026-12-28T00:00:00+01:00'), 20);
  assert.equal(await percentAt('2026-12-31T23:59:00+01:00'), 20);
});

test('the usual 10 % before it starts and from the new year on', async () => {
  assert.equal(await percentAt('2026-12-27T23:59:00+01:00'), 10);
  assert.equal(await percentAt('2027-01-01T00:00:00+01:00'), 10);
});
