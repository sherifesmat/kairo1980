/* KBOSS PRODUCT round 62 B.5: /admin prices and the menu KBOSS sends share one range, and a
   price saved here can never make the menu in force one the till would refuse. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../worker/index.js';
import { smallMenu, envWith, dish } from '../helpers/menu.js';
import * as pricesView from '../../worker/admin/prices.js';

const KEY = 'command-key-of-its-own-0123456789abcdef';
const VARS = { COMMAND_TOKEN: KEY, COMMAND_MENU: 'on', COMMAND_SETTINGS: 'on', REPORT_TOKEN: 'r'.repeat(40) };
const fetchOn = (env, path, init) => worker.fetch(new Request(`https://kairo1980.de${path}`, init), env, { waitUntil() {} });
const command = async (env, path, body) => {
  const res = await fetchOn(env, `/api/commands/${path}`, { method: 'POST', body: JSON.stringify({ version: 1, ...body }),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` } });
  return { status: res.status, ...(await res.json()) };
};
const look = async (env) => (await command(env, 'menu/look', { commandId: null })).look;
const prices = (env) => env.DB._raw.prepare("SELECT value FROM settings WHERE key = 'prices'").get()?.value ?? null;
/** The whole form as the page fills it, with what is typed over it: the page saves every row. */
async function save(env, typed) {
  const html = await (await pricesView.page(new Request('https://x/'), env, new URL('https://x/'))).text();
  const form = { menu: /name="menu" value="(\d+)"/.exec(html)[1] };
  for (const [, name, value] of html.matchAll(/name="(price:[^"]+)" value="([^"]*)"/g)) form[name] = value;
  return pricesView.save(new Request('https://x/', { method: 'POST', body: new URLSearchParams({ ...form, ...typed }) }), env);
}

/** A soup with six extras of its own, each one of them allowed at once. */
async function sentWithSixExtras() {
  const env = await envWith(smallMenu(), VARS);
  const mine = (await look(env)).document;
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((x) => dish(`beilage-${x}`, `Beilage ${x.toUpperCase()}`, 100));
  mine.categories[0].dishes.push(...six);
  mine.groups.push({ id: 'beilagen', name: { de: 'Beilagen', en: null, ar: null }, max: 6, dishes: six.map((d) => d.id) });
  mine.categories[0].dishes.find((d) => d.id === 'linsensuppe').extras = ['dazu', 'beilagen'];
  const sent = await command(env, 'menu', { commandId: '00000001-1111-4111-8111-111111111111', value: mine,
    expectedState: (await look(env)).state });
  assert.equal(sent.outcome, 'applied');
  return env;
}

test('a price KBOSS may send can be saved here unchanged, at both ends of the range', async () => {
  const env = await sentWithSixExtras();
  for (const [typed, cents] of [['0,01', 1], ['999,99', 99999]]) {
    const res = await save(env, { 'price:wasser': typed });
    assert.equal(res.status, 303, typed);
    assert.equal(JSON.parse(prices(env)).wasser, cents);
  }
  const res = await save(env, { 'price:wasser': '1000,00' });
  assert.equal(res.status, 400);
  assert.equal(JSON.parse(prices(env)).wasser, 99999);
});

test('prices that make a dish with every extra too dear for an order are refused whole', async () => {
  const env = await sentWithSixExtras();
  const was = prices(env);
  const dear = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((x) => [`price:beilage-${x}`, '999,99']));
  const res = await save(env, { ...dear, 'price:linsensuppe': '999,99' });
  assert.equal(res.status, 400);
  assert.match(await res.text(), /dearer than an order can carry/);
  assert.equal(prices(env), was);
  // One of them dear is still a menu.
  assert.equal((await save(env, { 'price:beilage-a': '999,99' })).status, 303);
});
