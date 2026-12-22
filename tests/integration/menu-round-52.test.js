/* The findings of KBOSS loop PRODUCT round 52 that live in the Worker: the figure a dish is
   printed with is one it can be had for, what lies over the menu is read whole or nothing is
   sold, and a menu is accepted only when everything the law asks for is stated. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { smallMenu, envWith, find, option, say } from '../helpers/menu.js';
import { settingsFrom, writePrices, forgetCache, readSettings } from '../../worker/settings.js';
import { withLiveData } from '../../worker/page-render.js';
import { quote } from '../../worker/pricing.js';
import { faultsIn, menuMarkup } from '../../worker/menu-document.js';
import * as pricesView from '../../worker/admin/prices.js';
import * as extrasView from '../../worker/admin/extras.js';
import * as dishesView from '../../worker/admin/dishes.js';

const fetchOn = (env, path, init) => worker.fetch(new Request(`https://kairo1980.de${path}`, init), env, { waitUntil() {} });
const put = (env, key, value) => {
  env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  forgetCache(env);
};
const shown = (html, id) => {
  const from = html.indexOf(`data-item="${id}"`);
  return /class="mprice">([\s\S]*?)<\/div>/.exec(html.slice(from))[1].replace(/<[^>]*>/g, '').trim();
};
/* The dish of the review: a base of its own, and choices that cost, some of them, nothing. */
const bowlWith = (base, options) => {
  const doc = smallMenu();
  const bowl = find(doc, 'bowl');
  for (const c of doc.categories) for (const d of c.dishes) d.offWith = [];
  bowl.price = base;
  bowl.choices = options.map((prices, g) => ({
    id: `g${g}`, name: say(`Wahl ${g}`), adds: true, options: prices.map((p, i) => option(`o${g}-${i}`, `O${g}${i}`, p))
  }));
  return doc;
};

test('the printed price is the cheapest order there is, whatever was changed at /admin', async () => {
  for (const [base, groups, prices] of [
    [100, [[900, 1100], [550, 700]], { bowl: 200 }],          // the review's case
    [100, [[900, 1100], [550, 700]], { 'bowl:o0-0': 1200 }],  // an option up: the other is cheapest now
    [1000, [[null, 200]], { bowl: 1200 }],                    // a free pick beside a paid one
    [1000, [[null, 200]], { 'bowl:o0-1': 100 }],
    [null, [[null, 800], [300, 400]], { 'bowl:o1-0': 900 }],
    [900, [[null, null]], { bowl: 700 }],                     // every pick free
    [900, [[100]], { bowl: 700, 'bowl:o0-0': 50 }]
  ]) {
    const doc = bowlWith(base, groups);
    assert.deepEqual(faultsIn(doc), []);
    const env = await envWith(doc);
    await writePrices(env, prices);
    const html = await (await fetchOn(env, '/')).text();
    // Every make-up there is, priced by the till.
    let keys = ['bowl'];
    groups.forEach((g, n) => { keys = keys.flatMap((k) => g.map((_, i) => `${k}|g${n}=o${n}-${i}`)); });
    const menu = JSON.parse(/id="kairoLive">([^<]+)/.exec(html)[1]).menu;
    const all = await Promise.all(keys.map(async (k) => (await quote(env, { items: { [k]: 1 }, type: 'pickup', menu })).subtotal));
    const least = `${(Math.min(...all) / 100).toFixed(2).replace('.', ',')} €`;
    assert.equal(shown(html, 'bowl').replace(/^ab /, ''), least, JSON.stringify([base, groups, prices]));
    // The figure the basket starts from is still the dish's own.
    if (base) assert.match(html, new RegExp(`data-item="bowl" data-price="${((prices.bowl || base) / 100).toFixed(2)}"`));
  }
});

const order = async (env, menu, path = '/api/orders/announce') => {
  const res = await fetchOn(env, path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ checkoutId: crypto.randomUUID(), items: { linsensuppe: 1 }, type: 'pickup', name: 'Guest', phone: '0171 1234567', menu }) });
  return { status: res.status, body: await res.json() };
};

const ADDONS = { groups: { neu: { de: 'Neu', en: 'New', ar: 'جديد', max: 1, refs: ['wasser'] } }, dishes: { leberteller: ['neu'] } };
const DAMAGED = {
  prices: ['{"linsensuppe":', '[]', 'null', '{"linsensuppe":650,"cola":"4,00"}', '{"linsensuppe":0}', '{"linsensuppe":100000}', '{"Linsen Suppe":650}'],
  addons: ['{', 'null', '{"groups":{}}', JSON.stringify({ ...ADDONS, dishes: { leberteller: ['weg'] } }),
    JSON.stringify({ ...ADDONS, dishes: { leberteller: 'neu' } }), JSON.stringify({ ...ADDONS, dishes: { 'Leber Teller': ['neu'] } }),
    JSON.stringify({ groups: { neu: { ...ADDONS.groups.neu, refs: ['wasser', 7] } }, dishes: {} })],
  soldout: ['{', '[]', 'null', '{"linsensuppe":true}', '{"linsensuppe":"gestern","cola":"2026-12-14T10:00:00.000Z"}']
};

test('a row over the menu that loses anything on the way stops the sale, cold and warm, on both roads', async () => {
  for (const [key, rows] of Object.entries(DAMAGED)) {
    for (const row of rows) {
      const read = settingsFrom([{ key, value: row, updated_at: '1', generation: 1 }]);
      assert.deepEqual([read.damaged, read.corrupt, read.unreadable], [[key], true, false], `${key} ${row}`);
      const env = await envWith(smallMenu());
      // Warm: the good answer is held when the row breaks under it.
      const good = JSON.parse(/id="kairoLive">([^<]+)/.exec(await (await fetchOn(env, '/')).text())[1]).menu;
      env.DB._raw.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, row);
      for (const road of ['/api/orders/announce', '/api/payments']) {
        const said = await order(env, good, road);
        assert.ok(said.status >= 400, `${key} ${row} ${road}`);
      }
      // Cold: the page says it has no menu, and names one no order can be made from.
      forgetCache(env);
      const html = await (await fetchOn(env, '/')).text();
      assert.match(html, /menu-unavailable/);
      assert.doesNotMatch(html, /data-item=/);
      const now = JSON.parse(/id="kairoLive">([^<]+)/.exec(html)[1]).menu;
      assert.ok((await order(env, now)).status >= 400);
      await assert.rejects(quote(env, { items: { linsensuppe: 1 }, type: 'pickup', menu: now }), { code: 'prices_unavailable' });
      assert.equal(env.DB._raw.prepare('SELECT count(*) AS n FROM orders').get().n, 0);
    }
  }
});

test('what is legitimate stays so: no row, an empty one, and what names a dish that is gone', async () => {
  for (const [key, value] of [['prices', { 'long-gone': 900 }], ['prices', {}], ['soldout', {}],
    ['soldout', { 'gone:too': '2026-12-14T10:00:00.000Z' }], ['addons', { groups: {}, dishes: {} }],
    ['addons', { ...ADDONS, dishes: { 'long-gone': ['neu'] } }]]) {
    const env = await envWith(smallMenu());
    put(env, key, JSON.stringify(value));
    assert.deepEqual((await readSettings(env, { fresh: true })).damaged, []);
    assert.match(withLiveData(menuMarkup(smallMenu()), await readSettings(env)), /data-item="linsensuppe"/);
  }
});

test('/admin shows no form over what it cannot read, and has one press that ends it', async () => {
  for (const [key, view, name] of [['prices', pricesView, 'prices'], ['addons', extrasView, 'extras'], ['soldout', dishesView, 'dishes']]) {
    const env = await envWith(smallMenu());
    put(env, key, DAMAGED[key][3]);
    const url = new URL(`https://x/admin/${name}`);
    const page = await view.page(new Request(url), env, url);
    const html = await page.text();
    assert.equal(page.status, 503);
    assert.match(html, new RegExp(`action="/admin/${name}/reset"`));
    const form = (data) => new Request(url, { method: 'POST', body: new URLSearchParams(data) });
    assert.equal((await view.save(form({ menu: '0' }), env)).status, 503);
    assert.equal(env.DB._raw.prepare('SELECT value FROM settings WHERE key = ?').get(key).value, DAMAGED[key][3]);
    assert.equal((await view.reset(form({ menu: '0' }), env)).status, 303);
    assert.deepEqual((await readSettings(env, { fresh: true })).damaged, []);
    // Another page is not in the way of it, and is itself still usable.
    put(env, key, DAMAGED[key][3]);
    const other = key === 'prices' ? dishesView : pricesView;
    assert.equal((await other.page(new Request(url), env, url)).status, 200);
  }
});
