/* The menu as one document (worker/menu-document.js): reads the published page without losing
   anything, writes it back as it was, and refuses what this site cannot sell or print. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as M from '../../worker/menu-document.js';
import { parseMenu, effectiveMenu } from '../../worker/site-data.js';
import { priceOf } from '../../worker/pricing.js';
import { normaliseAddons } from '../../worker/settings.js';
import { CASES, smallMenu, dish, find, say } from '../helpers/menu.js';

const page = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const real = () => M.documentFrom(page);

/* The markup as data: every tag with its attributes sorted, every text, no comments. The order
   of words in a list, and the category's new id, are the only things that may differ. */
function pieces(html) {
  const part = html.slice(html.indexOf(M.START), html.indexOf(M.END)).replace(/<!--[\s\S]*?-->/g, '');
  const amp = (t) => t.replace(/&(?![a-z#0-9]+;)/g, '&amp;');
  return part.split(/(<[^>]*>)/).map((t) => t.trim().replace(/\s+/g, ' ')).filter(Boolean).map((t) => {
    if (!t.startsWith('<')) return amp(t);
    const attrs = [...t.matchAll(/\s([a-z-]+)(?:="([^"]*)")?/g)].filter(([, k]) => k !== 'data-cat')
      .map(([, k, v = '']) => `${k}=${['data-allergens', 'data-traces', 'data-additives'].includes(k) ? v.split(' ').sort().join(' ') : amp(v)}`);
    return [t.match(/^<\/?[a-z0-9]+/i)[0], ...attrs.sort()].join('|');
  });
}

test('the published menu comes through whole: read, written back, the same page', () => {
  const doc = real();
  // Two bottles whose label nobody has read yet: enough to show the page, not to send a menu.
  assert.deepEqual(M.faultsIn(doc, { asking: true }), []);
  assert.deepEqual(M.faultsIn(doc).map((f) => f.code), ['caffeine', 'caffeine']);
  assert.equal(doc.categories.flatMap((c) => c.dishes).length, 32);
  const again = M.withMenu(page, M.menuMarkup(doc));
  const was = pieces(page);
  const now = pieces(again);
  const differ = was.map((p, i) => [p, now[i]]).filter(([a, b]) => a !== b);
  // Three Menüs name their parts and leave their allergens to them; written back they say them.
  assert.equal(now.length, was.length);
  assert.deepEqual(differ.map(([, b]) => /data-item=([^|]+)/.exec(b)?.[1]).sort(),
    ['hawawshy-menue', 'kebda-eskandarany-menue', 'soguk-baladi-menue']);
  for (const [a, b] of differ) assert.equal(b.replace('|data-allergens=gluten milk sesame', ''), a);
  const view = (html) => { const m = parseMenu(html); return [[...m.dishes], [...m.addonGroups]]; };
  assert.deepEqual(view(again), view(page));
});

test('with the prices and extras of /admin over it, the document says what the till says', () => {
  const doc = real();
  const menu = parseMenu(page);
  const ids = [...menu.dishes.keys()];
  const prices = { 'kairo-bowl:kebda': 910, [ids[0]]: 1625, 'gone-since': 500 };
  const sides = ids.filter((id) => menu.dishes.get(id).price && !menu.dishes.get(id).groups?.length && !menu.dishes.get(id).includes?.length).slice(0, 3);
  const addons = normaliseAddons({ groups: {
    neu: { de: 'Neu', en: 'New', ar: 'جديد', max: 2, refs: sides },
    'menue-getraenk': { de: 'X', en: 'X', ar: 'X', max: 1, refs: sides },
    leer: { de: 'Leer', en: 'E', ar: 'E', max: 1, refs: ['not-a-dish'] }
  }, dishes: { [ids[0]]: ['neu', 'leer'] } });
  for (const [p, a] of [[prices, addons], [prices, null], [{}, addons], [{}, null]]) {
    const { document, unused } = M.inForce(doc, p, a);
    assert.deepEqual(M.faultsIn(document, { asking: true }), []);
    const mine = parseMenu(M.menuMarkup(document));
    const till = effectiveMenu(menu, a);
    for (const id of ids) {
      assert.equal(mine.dishes.get(id).price, priceOf(menu.dishes, p, id), id);
      for (const o of (menu.dishes.get(id).groups || []).flatMap((g) => g.options)) {
        assert.equal(priceOf(mine.dishes, {}, `${id}:${o.id}`), priceOf(menu.dishes, p, `${id}:${o.id}`));
      }
      assert.deepEqual(mine.dishes.get(id).addons, till.dishes.get(id).addons, id);
      assert.deepEqual(mine.dishes.get(id).includes, till.dishes.get(id).includes, id);
    }
    for (const [id, g] of mine.addonGroups) assert.deepEqual([g.refs, g.max], [till.addonGroups.get(id).refs, till.addonGroups.get(id).max], id);
    assert.deepEqual(unused, [...(a ? ['extras/leer', 'extras/menue-getraenk'] : []), ...(p === prices ? ['gone-since'] : [])]);
  }
});

test('a text is a text: nothing written by the restaurant becomes markup', () => {
  const doc = smallMenu();
  assert.deepEqual(M.faultsIn(doc), []);
  find(doc, 'wasser').name = say('<script>alert(1)</script>" onload="x & y');
  const html = M.menuMarkup(doc);
  assert.doesNotMatch(html, /<script|" onload/);
  assert.equal(find(M.documentFrom(html), 'wasser').name.de, '<script>alert(1)</script>" onload="x & y');
});

test('what a dish is declared with comes from all it can be', () => {
  const doc = smallMenu();
  const dishes = M.dishesOf(doc);
  for (const [id, allergens] of Object.entries(CASES.declared)) {
    assert.deepEqual(M.declared(dishes.get(id), dishes), { allergens, unknown: false }, id);
  }
  const html = M.menuMarkup(doc);
  assert.match(html, /data-item="bowl" data-allergens="gluten milk sesame" data-own-allergens="sesame"/);
  assert.match(html, /data-item="mandelkuchen" data-price="5.50" data-allergens="gluten eggs almonds" data-traces="nuts"/);
  assert.match(html, /data-caffeine="1" data-caffeine-mg="25"/);
  // Through two dishes, and whichever comes first on the menu.
  find(doc, 'leberteller').contains = ['linsensuppe'];
  find(doc, 'leberteller').allergens = null;
  const deep = M.declared(find(doc, 'leberteller'), M.dishesOf(doc));
  assert.deepEqual(deep, { allergens: ['wheat'], unknown: true });
  assert.deepEqual(M.faultsIn(doc), [{ at: 'leberteller/allergens', code: 'allergens_unknown' }]);
  assert.deepEqual(M.faultsIn(doc, { asking: true }), []);
  assert.match(M.menuMarkup(doc), /data-item="leberteller" data-price="15.00" data-allergens="pending"/);
});

test('every fault is named with its place', () => {
  for (const { at, code, set } of CASES.cases) {
    const doc = smallMenu();
    for (const [path, value] of set) path.slice(0, -1).reduce((x, k) => x[k], doc)[path.at(-1)] = value;
    const faults = M.faultsIn(doc);
    assert.ok(faults.some((f) => f.at === at && f.code === code), `${at} ${code}: ${JSON.stringify(faults)}`);
  }
  for (const nothing of [null, [], 'x', {}, { version: 1 }, { ...smallMenu(), categories: [null] }, { ...smallMenu(), groups: [[]] }]) {
    assert.ok(M.faultsIn(nothing).length, JSON.stringify(nothing));
  }
  // A basket line too long for the till is refused here, not at a guest's checkout.
  const doc = smallMenu();
  const many = Array.from({ length: 12 }, (_, i) => dish(`eine-sehr-lange-beilage-mit-nummer-${i}`, `Beilage ${i}`, 100));
  doc.categories[1].dishes.push(...many);
  doc.groups[1] = { ...doc.groups[1], max: 12, dishes: many.map((d) => d.id) };
  assert.deepEqual(M.faultsIn(doc), [{ at: 'linsensuppe', code: 'too_much' }]);
});

test('one document is one text, in JavaScript and in Python', () => {
  for (const { value, text } of CASES.canonical) assert.equal(M.canonicalJson(value), text);
  assert.equal(M.shortDigest('menu'), M.shortDigest('menu'));
  assert.notEqual(M.shortDigest('menu'), M.shortDigest('menv'));
});

test('a page without exactly one place for a menu is refused, not guessed at', () => {
  for (const html of ['', M.START, `${M.END}${M.START}`, `${M.START}${M.END}${M.START}${M.END}`]) {
    assert.throws(() => M.withMenu(html, 'x'), /malformed/);
  }
});
