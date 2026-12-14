/* The menu sent from KBOSS (PRODUCT round 51): what is told, what is accepted, and that nothing is
   sold from a menu the guest was not shown. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../helpers/page-worker.js';
import { fakePayPal } from '../helpers/env.js';
import { smallMenu, envWith, find, dish } from '../helpers/menu.js';
import { writePrices, writeAddons, writeSoldOut, forgetCache } from '../../worker/settings.js';
import * as extrasView from '../../worker/admin/extras.js';
import * as pricesView from '../../worker/admin/prices.js';
import * as dishesView from '../../worker/admin/dishes.js';
import { PRINTS } from '../../worker/menu-document.js';

const KEY = 'command-key-of-its-own-0123456789abcdef';
const VARS = { COMMAND_TOKEN: KEY, COMMAND_MENU: 'on', COMMAND_SETTINGS: 'on', REPORT_TOKEN: 'r'.repeat(40) };
const id = (n) => `${String(n).padStart(8, '0')}-1111-4111-8111-111111111111`;
const fetchOn = (env, path, init) => worker.fetch(new Request(`https://kairo1980.de${path}`, init), env, { waitUntil() {} });
const command = async (env, path, body) => {
  const res = await fetchOn(env, `/api/commands/${path}`, { method: 'POST', body: JSON.stringify({ version: 1, ...body }),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` } });
  return { status: res.status, ...(await res.json()) };
};
const look = async (env) => (await command(env, 'menu/look', { commandId: null })).look;
const send = async (env, n, value, expectedState) => command(env, 'menu', { commandId: id(n), value, expectedState: expectedState || (await look(env)).state });
const sql = (env, text, ...binds) => env.DB._raw.prepare(text).all(...binds);
const live = async (env) => {
  const html = await (await fetchOn(env, '/')).text();
  const island = /<script[^>]*id="kairoLive"[^>]*>([\s\S]*?)<\/script>/.exec(html);
  return { html, island: JSON.parse(island[1]) };
};
const order = async (env, menu, more = {}) => {
  const res = await fetchOn(env, '/api/orders/announce', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ checkoutId: crypto.randomUUID(), items: { linsensuppe: 1 }, type: 'pickup', name: 'Guest', phone: '0171 1234567', ...(menu === undefined ? {} : { menu }), ...more }) });
  return { status: res.status, ...(await res.json()) };
};

test('before anything is sent, the menu in force is the page\'s, told whole', async () => {
  const env = await envWith(smallMenu(), VARS);
  const seen = await look(env);
  // A Menü is published with what its parts come to, so it reads back with that.
  const told = smallMenu();
  find(told, 'menue').allergens = ['wheat'];
  find(told, 'bowl').allergens = ['milk', 'sesame', 'wheat'];
  assert.deepEqual(seen.document, told);
  assert.deepEqual([seen.source, seen.corrupt, seen.faults, seen.can], ['site', false, [], { menu: true }]);
  assert.deepEqual(seen.prints, JSON.parse(JSON.stringify(PRINTS)));
  // Asking for exactly what is so writes nothing, and /admin can still change the page's menu.
  const same = await send(env, 1, seen.document);
  assert.deepEqual([same.outcome, same.receipt.changed, sql(env, "SELECT * FROM settings WHERE key = 'menu'")], ['applied', false, []]);
});

test('a menu that is sent is on the page, in the basket and in the order, and ends what /admin had laid over the last', async () => {
  const env = await envWith(smallMenu(), VARS);
  await writePrices(env, { linsensuppe: 650 });
  await writeAddons(env, { groups: { neu: { de: 'Neu', en: 'New', ar: 'جديد', max: 1, refs: ['wasser'] } }, dishes: { leberteller: ['neu'] } });
  const before = await live(env);
  const seen = await look(env);
  assert.equal(find(seen.document, 'linsensuppe').price, 650);
  assert.deepEqual(find(seen.document, 'leberteller').extras, ['neu']);
  assert.deepEqual(seen.admin, { prices: true, extras: true, unused: [] });
  assert.equal((await order(env, before.island.menu)).recorded, true);

  const mine = smallMenu();
  find(mine, 'linsensuppe').price = 700;
  mine.categories[0].dishes.push(dish('koshari', 'Koshari', 1450, { allergens: ['soy'] }));
  const done = await send(env, 2, mine);
  assert.deepEqual([done.outcome, done.receipt.changed, done.look.source, done.look.admin.prices, done.look.admin.extras], ['applied', true, 'sent', false, false]);
  assert.deepEqual(done.look.document, mine);
  assert.deepEqual(sql(env, "SELECT key FROM settings WHERE key IN ('menu', 'prices', 'addons')").map((r) => r.key), ['menu']);
  // What there was until then, prices of /admin included, is kept with the receipt.
  assert.deepEqual(JSON.parse(sql(env, 'SELECT replaced FROM setting_commands')[0].replaced), seen.document);

  const now = await live(env);
  assert.match(now.html, /data-item="koshari" data-price="14.50" data-allergens="soy"/);
  assert.notEqual(now.island.menu, before.island.menu);
  for (const menu of [before.island.menu, null, undefined, 'x']) {
    const stale = await order(env, menu);
    assert.deepEqual([stale.recorded, stale.definitive, stale.error.code], [false, true, 'menu_changed'], String(menu));
  }
  const good = await order(env, now.island.menu, { items: { koshari: 2, linsensuppe: 1 } });
  assert.equal(good.recorded, true);
  const rows = sql(env, 'SELECT subtotal, menu_revision FROM orders ORDER BY rowid');
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ subtotal: 650, menu_revision: before.island.menu }, { subtotal: 3600, menu_revision: now.island.menu }]);

  // The same command again is the same receipt, whatever happened since.
  await writePrices(env, { koshari: 1500 });
  const again = await command(env, 'menu', { commandId: id(2), value: mine, expectedState: seen.state });
  assert.deepEqual([again.outcome, again.receipt], ['applied', done.receipt]);
  assert.equal(find(again.look.document, 'koshari').price, 1500);
  // And the same menu as a new decision is a change while a price lies over it.
  const reset = await send(env, 3, mine);
  assert.deepEqual([reset.receipt.changed, find(reset.look.document, 'koshari').price, sql(env, "SELECT * FROM settings WHERE key = 'prices'")], [true, 1450, []]);
});

test('the same name, the same price, another allergen: another menu', async () => {
  const env = await envWith(smallMenu(), VARS);
  const first = await live(env);
  const mine = (await look(env)).document;
  find(mine, 'linsensuppe').allergens = ['celery', 'wheat'];
  await send(env, 1, mine);
  assert.equal((await order(env, first.island.menu)).error.code, 'menu_changed');
  assert.match((await live(env)).html, /data-item="linsensuppe" data-price="6.00" data-allergens="gluten celery"/);
});

test('refused: changed meanwhile, not a menu, switched off, unknown allergens', async () => {
  const env = await envWith(smallMenu(), VARS);
  const seen = await look(env);
  for (const change of [() => writePrices(env, { cola: 400 }), () => writeAddons(env, { groups: {}, dishes: {} }), () => writePrices(env, {})]) {
    await change();
    const no = await send(env, 1, smallMenu(), seen.state);
    assert.deepEqual([no.status, no.error.code, no.receipt], [409, 'changed', null]);
  }
  const open = smallMenu();
  find(open, 'cola').allergens = null;
  const bad = await send(env, 2, open);
  assert.deepEqual([bad.status, bad.error.code, bad.faults], [409, 'bad_value', [{ at: 'cola/allergens', code: 'allergens_unknown' }]]);
  assert.equal((await send(env, 3, null)).error.code, 'bad_value');
  assert.equal((await send(env, 3, { ...smallMenu(), big: 'x'.repeat(300000) })).error.code, 'bad_command');
  env.COMMAND_MENU = 'off';
  const off = await send(env, 4, smallMenu());
  assert.deepEqual([off.status, off.error.code, (await look(env)).can], [503, 'menu_off', { menu: false }]);
  assert.deepEqual(sql(env, 'SELECT * FROM setting_commands'), []);
});

test('a saved menu that cannot be read: nothing is sold, shown or put in its place, and a new one mends it', async () => {
  const env = await envWith(smallMenu(), VARS);
  for (const broken of ['{"version":1}', 'null', '[]']) {
    env.DB._raw.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('menu', ?)").run(broken);
    forgetCache(env);
    const { html, island } = await live(env);
    assert.doesNotMatch(html, /data-item=/);
    assert.match(html, /menu-unavailable/);
    assert.equal((await order(env, island.menu)).recorded, false);
    const seen = await look(env);
    assert.deepEqual([seen.corrupt, seen.document, seen.source], [true, null, 'sent']);
  }
  const off = await command(env, 'settings/look', { commandId: null });
  assert.equal(off.outcome, 'look');
  const mended = await send(env, 5, smallMenu());
  assert.deepEqual([mended.outcome, mended.look.corrupt], ['applied', false]);
  assert.match((await live(env)).html, /data-item="bowl"/);
});

test('sold out is about one menu, and so is every form of /admin', async () => {
  const env = await envWith(smallMenu(), VARS);
  const settings = (await command(env, 'settings/look', { commandId: null })).look;
  const pages = { prices: [pricesView, { 'price:cola': '4,00' }], extras: [extrasView, {}], dishes: [dishesView, { soldout: 'cola' }] };
  const base = async (view) => /name="menu" value="(\d+)"/.exec(await (await view.page(new Request('https://x/'), env, new URL('https://x/'))).text())[1];
  for (const [view] of Object.values(pages)) assert.equal(await base(view), '0');
  await writeSoldOut(env, ['bowl:leber'], {});
  const mine = (await look(env)).document;
  mine.categories[0].dishes.push(dish('koshari', 'Koshari', 1450));
  const sent = await send(env, 1, mine);
  assert.equal(sent.outcome, 'applied');
  // The marks stay: what is out is out on the new menu as well.
  assert.match((await live(env)).html, /data-item="leberteller"[^>]*data-soldout="1"/);
  const late = await command(env, 'settings', { commandId: id(2), topic: 'sold_out', expectedState: settings.topics.sold_out.state, value: { items: { cola: true } } });
  assert.equal(late.error.code, 'changed');

  const rows = () => sql(env, "SELECT key, value FROM settings WHERE key IN ('prices', 'addons', 'soldout')").map((r) => ({ ...r }));
  const was = rows();
  const post = (view, door, fields) => view[door](new Request('https://x/', { method: 'POST', body: new URLSearchParams(fields) }), env);
  for (const [view, fields] of Object.values(pages)) {
    for (const menu of [{ menu: '0' }, {}, { menu: 'x' }]) {
      const res = await post(view, 'save', { ...fields, ...menu });
      assert.equal(res.status, 409);
      assert.match(await res.text(), /Nothing was saved/);
    }
    assert.equal(await base(view), '1');
  }
  assert.equal((await post(extrasView, 'reset', { menu: '0' })).status, 409);
  assert.deepEqual(rows(), was);
  assert.equal((await post(dishesView, 'save', { menu: '1', soldout: 'cola' })).status, 303);
});

test('a menu that lands between the price and the payment: nothing is written and nobody pays', async (t) => {
  const env = await envWith(smallMenu(), VARS);
  const { island } = await live(env);
  let before = async () => {};
  const paypal = fakePayPal({ '/v2/checkout/orders': async () => { await before(); return { id: 'PP-1', status: 'CREATED' }; } });
  t.after(() => paypal.restore());
  const pay = (menu) => fetchOn(env, '/api/payments', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items: { linsensuppe: 1 }, type: 'pickup', method: 'paypal', expectedTotal: 540, menu }) });
  before = async () => {
    const mine = (await look(env)).document;
    find(mine, 'linsensuppe').allergens = [];
    assert.equal((await send(env, 1, mine)).outcome, 'applied');
  };
  const res = await pay(island.menu);
  assert.deepEqual([res.status, (await res.json()).error.code, sql(env, 'SELECT * FROM payments')], [400, 'menu_changed', []]);
  before = async () => {};
  const now = (await live(env)).island.menu;
  const good = await pay(now);
  assert.equal(good.status, 201, JSON.stringify(await good.clone().json()));
  const { id: paymentId } = await good.json();

  // Paid for under that menu: the order is what was paid, whatever is on the menu by then.
  env.DB._raw.prepare("UPDATE payments SET status = 'captured', captured_at = datetime('now'), capture_id = 'C1'").run();
  const gone = (await look(env)).document;
  gone.categories[0].dishes = gone.categories[0].dishes.filter((d) => d.id !== 'linsensuppe' && d.id !== 'menue');
  gone.groups = [];
  assert.equal((await send(env, 2, gone)).outcome, 'applied');
  const handed = await order(env, now, { paymentId });
  assert.equal(handed.recorded, true, JSON.stringify(handed));
  assert.deepEqual({ ...sql(env, 'SELECT subtotal, menu_revision, payment_id FROM orders')[0] }, { subtotal: 600, menu_revision: now, payment_id: paymentId });
});

test('two menus at once: one is in force, and the other is told so', async () => {
  const env = await envWith(smallMenu(), VARS);
  const { state, document } = await look(env);
  const a = structuredClone(document); find(a, 'cola').price = 360;
  const b = structuredClone(document); find(b, 'cola').price = 370;
  const both = await Promise.all([send(env, 1, a, state), send(env, 2, b, state)]);
  assert.deepEqual(both.map((r) => r.error?.code ?? r.outcome).sort(), ['applied', 'changed']);
  assert.equal(sql(env, 'SELECT * FROM setting_commands').length, 1);
  for (const text of ["UPDATE setting_commands SET at = at", 'DELETE FROM setting_commands']) {
    assert.throws(() => env.DB._raw.prepare(text).run(), /append-only/);
  }
  const put = (cols) => env.DB._raw.prepare(`INSERT INTO setting_commands (command_id, topic, key, request_digest, generation_before, changed, value, at)
    VALUES ('${id(9)}', ${cols}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`).run();
  const digest = `'${'0'.repeat(64)}'`;
  assert.throws(() => put(`'menu', 'menu', ${digest}, 1, 1, NULL`), /CHECK/);
  assert.throws(() => put(`'menu', 'prices', ${digest}, 0, 1, '{}'`), /CHECK/);
  assert.throws(() => put(`'menu', 'menu', ${digest}, 0, 1, '{}'`), /changed meanwhile/);
  assert.throws(() => put(`'menu', 'menu', ${digest}, 1, 1, (SELECT value FROM settings WHERE key = 'menu')`), /says whether/);
});
