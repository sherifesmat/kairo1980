/* /speisekarte: the menu to READ.
   ---------------------------------------------------------------------------
   The menu to order from is the homepage's, with the basket. This page tells
   the same dishes to somebody who came from a search and does not know yet
   what Foool is: what each one is, what is vegan, what it costs, and where to
   order it.

   Nothing on it is a second copy. speisekarte.html carries two markers and no
   dish; what stands between them is written here on every request, from the
   menu in force — index.html's or the one KBOSS sent — with the prices and the
   sold-out marks of /admin. A dish added there is on this page at once.

   It sells nothing. No row carries data-item, so order.js builds no basket and
   never reaches for the checkout, and the page keeps the strict policy.

   Allergens are deliberately not repeated: the whole declaration (options,
   additives, traces, what a maker warns of) is on the ordering page, and half
   of one would be worse than the sentence that says where it is. */

import { documentFrom, dishesOf, inForce, cheapest, menuIsTold, withMenuInForce, DIETS, FROM } from './menu-document.js';
import { parseMenu, effectiveSoldOut } from './site-data.js';

const START = '<!--guide:start-->';
const END = '<!--guide:end-->';
const SCHEMA = /(<script id="menuSchema"[^>]*>)([\s\S]*?)(<\/script>)/;
const URL_OF = 'https://kairo1980.de/speisekarte';
const LANGS = ['de', 'en', 'ar'];

const SOLD_OUT = { de: 'Ausverkauft', en: 'Sold out', ar: 'خلص' };
const GLANCE = { de: 'Vegan und vegetarisch auf einen Blick', en: 'Vegan and vegetarian at a glance', ar: 'الأطباق النباتية في نظرة' };
const SCHEMA_DIET = { vegan: 'https://schema.org/VeganDiet', vegetarian: 'https://schema.org/VegetarianDiet' };

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ESC[c]);
const euro = (cents) => (cents / 100).toFixed(2).replace('.', ',') + ' €';
/** One text in the three languages; German where a menu has no other. */
const el = (tag, cls, text, more = '') => `<${tag} class="${cls}"${more}${
  LANGS.map((l) => ` data-${l}="${esc(text[l] || text.de)}"`).join('')}>${esc(text.de)}</${tag}>`;
const anchor = (id) => `gericht-${id}`;
const each = (make) => Object.fromEntries(LANGS.map((l) => [l, make((text) => text[l] || text.de)]));

/** The menu in force, as this page tells it, or null where it cannot be told. */
function menuTold(index, settings) {
  if (!index || !menuIsTold(settings)) return null;
  const html = withMenuInForce(index, settings);
  const { document } = inForce(documentFrom(html), settings.prices, settings.addons);
  const marks = effectiveSoldOut(parseMenu(html).dishes, settings.soldOut);
  const off = (d) => !!marks[d.id]
    || d.choices.some((g) => g.options.every((o) => marks[`${d.id}:${o.id}`]));
  return { document, marks, off };
}

const varies = (d) => d.choices.some((g) => g.options.some((o) => o.price !== null));

function row(d, { marks, off }) {
  const gone = off(d);
  const choices = d.choices.map((g) => each((say) => `${say(g.name)}: ${
    g.options.map((o) => say(o.name) + (marks[`${d.id}:${o.id}`] ? ` (${say(SOLD_OUT)})` : '')).join(', ')}`));
  const [cls, diet] = d.diet ? DIETS[d.diet] : [];
  return [
    `<div class="mitem${gone ? ' is-soldout' : ''}" id="${esc(anchor(d.id))}">`,
    '<div>',
    el('h3', 'mname t', d.name),
    d.text ? el('p', 'mdesc t', d.text) : '',
    ...choices.map((text) => el('p', 'mdesc t', text)),
    cls || gone ? `<div class="mtags">${cls ? el('span', `tag ${cls} t`, diet) : ''}${gone ? el('span', 'soldout-tag t', SOLD_OUT) : ''}</div>` : '',
    '</div>',
    `<div class="mprice">${varies(d) ? `${el('span', 't', FROM)} ` : ''}${euro(cheapest(d))}</div>`,
    '</div>'
  ].filter(Boolean).join('\n');
}

function glance(document) {
  const all = [...dishesOf(document).values()];
  const lines = ['vegan', 'vegetarian'].map((key) => {
    const dishes = all.filter((d) => d.diet === key);
    const [cls, name] = DIETS[key];
    return dishes.length ? `<li>${el('span', `tag ${cls} t`, name)} ${
      dishes.map((d) => el('a', 't', d.name, ` href="#${esc(anchor(d.id))}"`)).join(' · ')}</li>` : '';
  }).filter(Boolean);
  return lines.length ? `<section class="guide-diet">\n${el('h2', 'guide-diet-title t', GLANCE)}\n<ul>\n${lines.join('\n')}\n</ul>\n</section>` : '';
}

/** As the page states it. A dish whose price depends on a choice has no one price, so none is claimed. */
function menuNode({ document, off }) {
  return {
    '@type': 'Menu',
    '@id': `${URL_OF}#menu`,
    name: 'Speisekarte',
    url: URL_OF,
    inLanguage: 'de',
    hasMenuSection: document.categories.filter((c) => c.dishes.length).map((c) => ({
      '@type': 'MenuSection',
      name: c.name.de,
      hasMenuItem: c.dishes.map((d) => ({
        '@type': 'MenuItem',
        name: d.name.de,
        url: `${URL_OF}#${anchor(d.id)}`,
        ...(d.text ? { description: d.text.de } : {}),
        ...(d.diet ? { suitableForDiet: SCHEMA_DIET[d.diet] } : {}),
        ...(varies(d) ? {} : { offers: {
          '@type': 'Offer', price: (cheapest(d) / 100).toFixed(2), priceCurrency: 'EUR',
          ...(off(d) ? { availability: 'https://schema.org/SoldOut' } : {})
        } })
      }))
    }))
  };
}

/** speisekarte.html with the menu in it. Where the menu cannot be told the page
 *  keeps its own sentence, which sends the reader to the ordering page. */
export function withMenuGuide(html, index, settings) {
  const told = menuTold(index, settings);
  const from = html.indexOf(START);
  const to = html.indexOf(END);
  if (!told || from < 0 || to < from) return html;

  const body = [
    glance(told.document),
    ...told.document.categories.filter((c) => c.dishes.length).flatMap((c) => [
      `<div class="cat-head">${el('h2', 'cat-name t', c.name)}<div class="cat-line"></div></div>`,
      ...c.dishes.map((d) => row(d, told))
    ])
  ].filter(Boolean).join('\n');

  return `${html.slice(0, from + START.length)}\n${body}\n${html.slice(to)}`
    .replace(SCHEMA, (whole, open, json, close) => {
      try {
        const data = JSON.parse(json);
        data.mainEntity = { ...data.mainEntity, ...menuNode(told) };
        return open + JSON.stringify(data).replace(/</g, '\\u003c') + close;
      } catch { return whole; }
    });
}
