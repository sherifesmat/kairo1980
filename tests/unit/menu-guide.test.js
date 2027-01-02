/* /speisekarte, as a crawler that runs no JavaScript is sent it: through the
   Worker, with the real pages behind it. Every dish on it is the ordering
   page's, so what is asserted is that it FOLLOWS: another price, another
   sold-out mark, another menu. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../../worker/index.js';
import { workerEnv } from '../helpers/env.js';
import { smallMenu } from '../helpers/menu.js';
import { parseMenu } from '../../worker/site-data.js';
import { writePrices, writeSoldOut, writeServiceMode } from '../../worker/settings.js';

const file = (name) => readFileSync(new URL('../../' + name, import.meta.url), 'utf8');
const INDEX = file('index.html');

/** The real files, as the assets binding answers them. `menu: false` loses the homepage. */
function siteEnv({ menu = true } = {}) {
  return { ...workerEnv({}), ASSETS: { fetch: async (request) => {
    const path = new URL(request.url).pathname;
    const name = { '/': 'index.html', '/index.html': 'index.html', '/speisekarte': 'speisekarte.html' }[path];
    if (!name || (name === 'index.html' && !menu)) return new Response('no', { status: 404 });
    return new Response(file(name), { status: 200, headers: { 'Content-Type': 'text/html', ETag: `"${name}-1"` } });
  } } };
}
const get = (env, path = '/speisekarte', headers = {}) =>
  worker.fetch(new Request('https://kairo1980.de' + path, { headers }), env, { waitUntil() {} });
const textOf = async (env) => (await get(env)).text();
const rowOf = (html, id) => html.slice(html.indexOf(`id="gericht-${id}"`)).split('<div class="mitem')[0];
const schemaOf = (html) => JSON.parse(/<script id="menuSchema"[^>]*>([\s\S]*?)<\/script>/.exec(html)[1]);

test('every dish on the menu is readable without JavaScript, and the file itself names none', async () => {
  const html = await textOf(siteEnv());
  const { dishes } = parseMenu(INDEX);
  assert.ok(dishes.size > 20);
  for (const [id, dish] of dishes) {
    assert.ok(html.includes(`id="gericht-${id}"`), id);
    assert.ok(rowOf(html, id).includes(`data-de="${dish.name.replace(/&/g, '&amp;')}"`), id);
  }
  const source = file('speisekarte.html').replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(source, /\d+,\d\d €|Koshary|Hawawshy|halal/i, 'no dish, price or claim typed into the page');
});

test('it is a page to read: no basket, no checkout, and the strict policy', async () => {
  const res = await get(siteEnv());
  const html = await res.text();
  assert.equal(res.status, 200);
  assert.doesNotMatch(html, /\sdata-item=|id="speisekarte"|paypal/i);
  assert.equal(res.headers.get('content-security-policy'), null, 'the Worker relaxes nothing here: _headers stands');
  assert.match(html, /<a href="\/#speisekarte" class="btn-primary t"/);
  assert.match(html, /<html[^>]*lang="de"/);
});

test('a price and a sold-out mark of /admin are on it at once, and no old copy is confirmed', async () => {
  const env = siteEnv();
  const before = await get(env);
  const tag = before.headers.get('etag');
  assert.equal((await get(env, '/speisekarte', { 'if-none-match': tag })).status, 304);

  await writePrices(env, { hummus: 1234 });
  const priced = await get(env, '/speisekarte', { 'if-none-match': tag });
  assert.equal(priced.status, 200);
  assert.match(rowOf(await priced.text(), 'hummus'), /12,34 €/);

  await writeSoldOut(env, ['hummus']);
  const gone = await get(env, '/speisekarte', { 'if-none-match': priced.headers.get('etag') });
  assert.equal(gone.status, 200);
  const html = await gone.text();
  assert.match(rowOf(html, 'hummus'), /Ausverkauft/);
  assert.doesNotMatch(rowOf(html, 'koshary'), /Ausverkauft/);
  const hummus = schemaOf(html).mainEntity.hasMenuSection.flatMap((s) => s.hasMenuItem).find((i) => i.name === 'Hummus');
  assert.equal(hummus.offers.price, '12.34');
  assert.equal(hummus.offers.availability, 'https://schema.org/SoldOut');
});

test('a menu sent from KBOSS takes the place of every dish here too', async () => {
  const env = siteEnv();
  const doc = smallMenu();
  env.DB._raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('menu', JSON.stringify(doc));
  const html = await textOf(env);
  for (const dish of doc.categories.flatMap((c) => c.dishes)) assert.ok(html.includes(`id="gericht-${dish.id}"`), dish.id);
  assert.equal(html.split('id="gericht-').length - 1, doc.categories.flatMap((c) => c.dishes).length);
});

test('where the menu cannot be told it names no dish and sends the reader to the ordering page', async () => {
  const broken = siteEnv();
  broken.DB._raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('menu', '{"half":');
  for (const env of [siteEnv({ menu: false }), broken]) {
    const res = await get(env);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.doesNotMatch(html, /id="gericht-|\d+,\d\d €/);
    assert.match(html, /Die aktuelle Speisekarte mit allen Preisen finden Sie auf der Startseite\./);
    assert.equal(schemaOf(html).mainEntity.hasMenuSection, undefined);
  }
});

test('the structured menu belongs to the restaurant and claims no single price for a dish with choices', async () => {
  const page = schemaOf(await textOf(siteEnv()));
  const menu = page.mainEntity;
  assert.equal(menu['@type'], 'Menu');
  assert.equal(menu.provider['@id'], 'https://kairo1980.de/#restaurant');
  const items = menu.hasMenuSection.flatMap((s) => s.hasMenuItem);
  assert.equal(items.length, parseMenu(INDEX).dishes.size);
  for (const [id, dish] of parseMenu(INDEX).dishes) {
    const item = items.find((i) => i.url.endsWith('#gericht-' + id));
    const chosen = dish.groups.some((g) => g.options.some((o) => o.price));
    assert.equal(!!item.offers, !chosen, id);
  }
});

test('in the collection-only mode nothing on it speaks of delivery', async () => {
  const env = siteEnv();
  await writeServiceMode(env, 'pickup');
  const html = (await textOf(env)).replace(/<!--[\s\S]*?-->/g, '').replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(html, /Liefer/);
});

test('the .html twin moves for good, and the pages link here with an ordinary link', async () => {
  const res = await get(siteEnv(), '/speisekarte.html?lang=en');
  assert.equal(res.status, 301);
  assert.equal(res.headers.get('location'), '/speisekarte?lang=en');
  for (const name of ['index.html', 'firmencatering.html']) assert.match(file(name), /<a href="\/speisekarte"/, name);
  assert.match(file('sitemap.xml'), /<loc>https:\/\/kairo1980\.de\/speisekarte<\/loc>/);
  assert.match(file('tools/build-sitemap.py'), /\('\/speisekarte',/);
});
