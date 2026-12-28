/* The time-limited code (config.js -> order.seasonOffer): counts when typed on its days,
   instead of the usual discount, and is refused the day after. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quote } from '../../worker/pricing.js';
import { workerEnv } from '../helpers/env.js';

const env = workerEnv({ hummus: { price: 950, name: 'Hummus' } });
const at = (instant, code) =>
  quote(env, { items: { hummus: 2 }, type: 'pickup', code }, Date.parse(instant)).then((q) => q.discountPercent);

test('20 % with the code from the first day to the last day of the year, Berlin time', async () => {
  assert.equal(await at('2026-12-28T00:00:00+01:00', 'NEWYEAR20'), 20);
  assert.equal(await at('2026-12-31T23:59:00+01:00', ' newyear20 '), 20);
});

test('without the code it is the usual 10 %', async () => {
  assert.equal(await at('2026-12-29T12:00:00+01:00'), 10);
});

test('the code is refused before it starts and from the new year on', async () => {
  await assert.rejects(at('2026-12-27T23:59:00+01:00', 'NEWYEAR20'), { code: 'code_invalid' });
  await assert.rejects(at('2027-01-01T00:00:00+01:00', 'NEWYEAR20'), { code: 'code_invalid' });
});
