/* The menu as one document (KBOSS loop PRODUCT round 51, package 2).
   ---------------------------------------------------------------------------
   Until the restaurant sends a menu from KBOSS, the menu is what index.html says. Once it has,
   the menu is the document in the row `menu` of `settings`, and index.html's own is never
   used again, not for a price, not for an allergen, not when something cannot be read.

   This file touches nothing. It knows:
     documentFrom(html)   the menu a page states, all of it;
     faultsIn(doc)        every reason a document cannot be this site's menu;
     menuMarkup(doc)      the same menu as the page's own markup, between the page's markers;
     inForce(doc, ...)    the document with what /admin has laid over it.
   Everything that reads a menu (the till, the sold-out list, /admin, the page) goes on reading
   that markup with parseMenu(), so there is one reading and not two menus.

   The words for allergens and additives are the law's, agreed with KBOSS
   (docs/contract-examples.json); the page's attributes have names of their own. */

export const CONTRACT = 1;
/** Changes whenever the same document would be written differently. */
export const RENDERER = 'menu-1';

export const LANGUAGES = ['de', 'en', 'ar'];

/* LMIV Annex II in its order, the cereals and the nuts by name, as the page's attributes call
   them. `gluten` has meant wheat here since the authority asked for the cereal by name. */
const ALLERGENS = new Map([
  ['wheat', 'gluten'], ['rye', 'rye'], ['barley', 'barley'], ['oats', 'oats'], ['spelt', 'spelt'],
  ['khorasan', 'khorasan'],
  ['crustaceans', 'crustaceans'], ['eggs', 'eggs'], ['fish', 'fish'], ['peanuts', 'peanuts'],
  ['soy', 'soy'], ['milk', 'milk'],
  ['almonds', 'almonds'], ['hazelnuts', 'hazelnuts'], ['walnuts', 'walnuts'], ['cashews', 'cashews'],
  ['pecans', 'pecans'], ['brazil_nuts', 'brazil_nuts'], ['pistachios', 'pistachios'],
  ['macadamias', 'macadamias'],
  ['celery', 'celery'], ['mustard', 'mustard'], ['sesame', 'sesame'], ['sulphites', 'sulphites'],
  ['lupin', 'lupin'], ['molluscs', 'molluscs']
]);
/* What a maker warns of can be as general as the maker was: "nuts" stays "nuts" and is never
   turned into one particular nut. */
const TRACES = new Map([...ALLERGENS, ['cereals', 'cereals'], ['nuts', 'nuts']]);
// § 5 LMZDV, and quinine, in the order they are printed.
const ADDITIVES = new Map(['colour', 'preservative', 'nitrite_salt', 'nitrate', 'nitrite_salt_and_nitrate',
  'antioxidant', 'flavour_enhancer', 'blackened', 'waxed', 'phosphate', 'sweeteners', 'phenylalanine',
  'laxative', 'quinine'].map((word) => [word, word]));
/** Each diet's class on the page, and its words. */
export const DIETS = {
  vegetarian: ['veg', { de: 'Vegetarisch', en: 'Vegetarian', ar: 'نباتي' }],
  vegan: ['v', { de: 'Vegan', en: 'Vegan', ar: 'نباتي بالكامل' }]
};
export const FROM = { de: 'ab', en: 'from', ar: 'من' };

/** What this site can print. KBOSS offers its owner nothing else for it. */
export const PRINTS = {
  languages: LANGUAGES,
  allergens: [...ALLERGENS.keys()],
  traces: [...TRACES.keys()],
  additives: [...ADDITIVES.keys()]
};
export const LIMITS = {
  categories: 40, dishes: 200, choices: 5, options: 30, groups: 30, refs: 40, parts: 20,
  name: 80, text: 600, id: 60, groupId: 40, groupName: 60, optionId: 80, price: 99999,
  lineKey: 400, lineName: 250, linePrice: 500000, bytes: 200000
};

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (map, key) => Object.prototype.hasOwnProperty.call(map, key);

/** One document, one text: keys sorted, nothing between them. KBOSS writes the same bytes. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join()}]`;
  if (!isObject(value)) return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join()}}`;
}

/** A short name for a text: two FNV-1a runs, plenty to tell one menu from the next. */
export function shortDigest(text) {
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193) >>> 0;
    b = Math.imul(b ^ c, 0x01000193) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/* --- is this a menu? -------------------------------------------------------------------- */

const ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NEVER = new Set(['constructor', 'prototype']);
// Control characters, half characters, and whatever turns the direction of a text round.
const UNPRINTABLE = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}\uFEFF]/u;

const DISH = ['id', 'name', 'text', 'price', 'diet', 'allergens', 'additives', 'traces', 'caffeine',
  'choices', 'extras', 'includes', 'contains', 'offWith'];
const OPTION = ['id', 'name', 'text', 'price', 'allergens', 'additives', 'traces', 'caffeine', 'offWith'];

export const dishesOf = (doc) => new Map(doc.categories.flatMap((c) => c.dishes.map((d) => [d.id, d])));
const optionsOf = (d) => d.choices.flatMap((g) => g.options);
/** What is offered beside a dish, or is in its price: a plain dish with a price of its own. */
const isPlain = (d) => !!d && d.price !== null && !d.choices.length && !d.includes.length;

/**
 * Every fault as { at, code }, `at` naming the place by ids. An empty list means: this site can
 * print it, price it and sell from it. With `asking` what nobody has stated yet (allergens, the
 * amount of caffeine) is no fault: that is for telling what is there, never for accepting a menu.
 */
export function faultsIn(doc, { asking = false } = {}) {
  const faults = [];
  const no = (at, code) => { if (faults.length < 50) faults.push({ at, code }); return false; };
  if (!shapes(doc, no) || faults.length) return faults;
  const dishes = dishesOf(doc);
  const groups = new Map(doc.groups.map((g) => [g.id, g]));
  references(dishes, groups, no);
  if (faults.length) return faults;
  for (const d of dishes.values()) {
    if (!asking && declared(d, dishes).unknown) no(`${d.id}/allergens`, 'allergens_unknown');
    if (!asking) {
      // The law wants the amount beside the warning, so a warning without one is half a warning.
      for (const [at, x] of [[d.id, d], ...optionsOf(d).map((o) => [`${d.id}:${o.id}`, o])]) {
        if (x.caffeine && x.caffeine.mgPer100ml === null) no(`${at}/caffeine`, 'caffeine');
      }
    }
    if (cheapest(d) < 1) no(d.id, 'no_price');
    if (isTooMuch(d, dishes, groups)) no(d.id, 'too_much');
  }
  if (new TextEncoder().encode(canonicalJson(doc)).length > LIMITS.bytes) no('', 'too_large');
  return faults;
}

/* What each thing is on its own. Anything of the wrong shape stops the rest: nothing below has
   to ask again whether a list is a list. */
function shapes(doc, no) {
  let sound = true;
  const bad = (at, code) => { sound = false; return no(at, code); };
  const shape = (v, at, keys) => (isObject(v) && Object.keys(v).sort().join() === [...keys].sort().join()) || bad(at, 'shape');
  const list = (v, at, most, least = 0) => (Array.isArray(v) && v.length >= least && v.length <= most) || bad(at, 'count');
  const refs = (v, at, most, least = 0) => {
    if (!list(v, at, most, least)) return;
    if (v.some((x) => typeof x !== 'string')) bad(at, 'id');
    else if (new Set(v).size !== v.length) no(at, 'twice');
  };
  const id = (v, at, most = LIMITS.id) => (typeof v === 'string' && v.length <= most && ID.test(v) && !NEVER.has(v)) || bad(at, 'id');
  const words = (v, at, most) => {
    if (!shape(v, at, LANGUAGES)) return;
    for (const l of LANGUAGES) {
      if (v[l] === null && l !== 'de') continue;
      if (typeof v[l] !== 'string' || !v[l] || v[l] !== v[l].trim() || v[l].length > most || UNPRINTABLE.test(v[l])) bad(`${at}/${l}`, 'text');
    }
  };
  const some = (v, at, known) => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !known.has(x))
      || new Set(v).size !== v.length || [...v].sort().join() !== v.join()) bad(at, 'declaration');
  };
  const price = (v, at) => v === null || (Number.isInteger(v) && v >= 1 && v <= LIMITS.price) || bad(at, 'price');
  /* What has to be said besides allergens, of a dish and of one thing to choose. The caffeine
     notice is for more than 150 mg a litre (LMIV Annex III, 4.1): less does not carry it. */
  const notices = (x, at) => {
    some(x.additives, `${at}/additives`, ADDITIVES);
    some(x.traces, `${at}/traces`, TRACES);
    if (x.caffeine !== null && shape(x.caffeine, `${at}/caffeine`, ['mgPer100ml'])) {
      const mg = x.caffeine.mgPer100ml;
      if (mg !== null && !(Number.isInteger(mg) && mg > 15 && mg <= 500)) bad(`${at}/caffeine`, 'declaration');
    }
  };
  const seen = new Map();
  const once = (kind, key, at) => {
    const known = seen.get(kind) ?? seen.set(kind, new Set()).get(kind);
    if (known.has(key)) no(at, 'twice');
    known.add(key);
  };

  if (!shape(doc, '', ['version', 'currency', 'languages', 'categories', 'groups'])) return false;
  if (doc.version !== CONTRACT || doc.currency !== 'EUR' || canonicalJson(doc.languages) !== canonicalJson(LANGUAGES)) bad('version', 'shape');
  if (!list(doc.categories, 'categories', LIMITS.categories, 1) || !list(doc.groups, 'groups', LIMITS.groups)) return false;

  let count = 0;
  for (const c of doc.categories) {
    if (!shape(c, 'category', ['id', 'name', 'dishes']) || !id(c.id, 'category')) continue;
    once('category', c.id, c.id);
    words(c.name, `${c.id}/name`, LIMITS.name);
    if (!list(c.dishes, c.id, LIMITS.dishes, 1)) continue;
    count += c.dishes.length;
    for (const d of c.dishes) {
      if (!shape(d, `${c.id}/${isObject(d) && typeof d.id === 'string' ? d.id.slice(0, LIMITS.id) : 'dish'}`, DISH) || !id(d.id, `${c.id}/dish`)) continue;
      const at = d.id;
      once('dish', at, at);
      words(d.name, `${at}/name`, LIMITS.name);
      if (d.text !== null) words(d.text, `${at}/text`, LIMITS.text);
      price(d.price, `${at}/price`);
      if (d.diet !== null && !(typeof d.diet === 'string' && has(DIETS, d.diet))) bad(`${at}/diet`, 'declaration');
      if (d.allergens !== null && d.allergens !== 'parts') some(d.allergens, `${at}/allergens`, ALLERGENS);
      notices(d, at);
      for (const kind of ['extras', 'includes', 'contains', 'offWith']) refs(d[kind], `${at}/${kind}`, LIMITS.parts);
      if (!list(d.choices, `${at}/choices`, LIMITS.choices)) continue;
      for (const g of d.choices) {
        if (!shape(g, `${at}/choice`, ['id', 'name', 'adds', 'options']) || !id(g.id, `${at}/choice`, LIMITS.groupId)) continue;
        words(g.name, `${at}/${g.id}/name`, LIMITS.name);
        if (typeof g.adds !== 'boolean') bad(`${at}/${g.id}`, 'shape');
        if (!list(g.options, `${at}/${g.id}`, LIMITS.options, 1)) continue;
        for (const o of g.options) {
          if (!shape(o, `${at}/${g.id}`, OPTION) || !id(o.id, `${at}/${g.id}`)) continue;
          const here = `${at}:${o.id}`;
          // A choice is priced and marked sold out as "dish:option": one meaning in a dish.
          once(`options of ${at}`, o.id, here);
          if (here.length > LIMITS.optionId) bad(here, 'id');
          words(o.name, `${here}/name`, LIMITS.name);
          if (o.text !== null) words(o.text, `${here}/text`, LIMITS.text);
          price(o.price, `${here}/price`);
          if (o.allergens !== null) some(o.allergens, `${here}/allergens`, ALLERGENS);
          notices(o, here);
          refs(o.offWith, `${here}/offWith`, LIMITS.parts);
        }
      }
    }
  }
  if (count > LIMITS.dishes) bad('dishes', 'count');
  for (const g of doc.groups) {
    if (!shape(g, 'group', ['id', 'name', 'max', 'dishes']) || !id(g.id, 'group', LIMITS.groupId)) continue;
    once('group', g.id, g.id);
    words(g.name, `${g.id}/name`, LIMITS.groupName);
    refs(g.dishes, g.id, LIMITS.refs, 1);
    if (!Number.isInteger(g.max) || g.max < 1 || !Array.isArray(g.dishes) || g.max > g.dishes.length) bad(g.id, 'max');
  }
  return sound;
}

/* What they say about each other. */
function references(dishes, groups, no) {
  const exists = (ref) => {
    const [dish, option, more] = ref.split(':');
    const d = dishes.get(dish);
    return more === undefined && !!d
      && (option === undefined || d.choices.some((g) => g.options.some((o) => o.id === option)));
  };
  for (const g of groups.values()) {
    for (const ref of g.dishes) if (!isPlain(dishes.get(ref))) no(`${g.id}/${ref}`, 'not_offered');
  }
  const used = new Map();
  for (const d of dishes.values()) {
    const keys = [...d.choices.map((g) => g.id), ...d.includes, ...d.extras];
    if (new Set(keys).size !== keys.length) no(`${d.id}/choices`, 'twice');
    for (const kind of ['includes', 'extras']) {
      for (const g of d[kind]) {
        if (!groups.has(g)) no(`${d.id}/${kind}/${g}`, 'unknown');
        // In the price here and paid for there: one group cannot be both.
        else if ((used.get(g) ?? kind) !== kind) no(g, 'two_uses');
        used.set(g, kind);
      }
    }
    for (const ref of d.contains) {
      const part = dishes.get(ref);
      if (!part) no(`${d.id}/contains/${ref}`, 'unknown');
      // Which of its choices would be served with this one? Nothing says, so nobody could be told.
      else if (part.choices.length || part.includes.length) no(`${d.id}/contains/${ref}`, 'part_has_choices');
    }
    for (const ref of d.offWith) if (ref === d.id || !exists(ref)) no(`${d.id}/offWith/${ref}`, 'unknown');
    for (const o of d.choices.flatMap((g) => g.options)) {
      for (const ref of o.offWith) if (ref === `${d.id}:${o.id}` || !exists(ref)) no(`${d.id}:${o.id}/offWith/${ref}`, 'unknown');
    }
    if (d.allergens === 'parts' && !d.contains.length) no(`${d.id}/allergens`, 'declaration');
  }
  for (const g of groups.keys()) if (!used.has(g)) no(g, 'unused');
  // Nothing is made of itself, directly or round a corner.
  const done = new Set();
  const fine = (key, path) => {
    if (path.has(key)) return no(key, 'circle');
    if (!done.has(key)) {
      path.add(key);
      for (const ref of dishes.get(key)?.contains ?? []) if (!fine(ref, path)) return false;
      path.delete(key);
      done.add(key);
    }
    return true;
  };
  for (const key of dishes.keys()) if (!fine(key, new Set())) break;
}

/** The least a dish can cost: its own price and the cheapest of each choice. */
export const cheapest = (d) => (d.price || 0)
  + d.choices.reduce((sum, g) => sum + Math.min(...g.options.map((o) => o.price || 0)), 0);

/* The longest basket line this dish can be: the till refuses a longer key, and its name and
   price go into an order, a payment and a message. Counted at each one's worst. */
function isTooMuch(d, dishes, groups) {
  let key = d.id.length;
  let name = d.name.de.length;
  let price = d.price || 0;
  const add = (group, from, n, free) => {
    const top = (of) => from.map(of).sort((a, b) => b - a).slice(0, n).reduce((sum, x) => sum + x, 0);
    key += group.length + 1 + top((x) => x.id.length + 1);
    name += top((x) => x.name.de.length + 3);
    if (!free) price += top((x) => x.price || 0);
  };
  const offered = (g) => groups.get(g).dishes.map((ref) => dishes.get(ref));
  for (const g of d.choices) add(g.id, g.options, 1);
  for (const g of d.includes) add(g, offered(g), 1, true);
  for (const g of d.extras) add(g, offered(g), groups.get(g).max);
  return key > LIMITS.lineKey || name > LIMITS.lineName || price > LIMITS.linePrice;
}

/* --- what is in it ------------------------------------------------------------------------ */

const inOrder = (known, list) => [...known.keys()].filter((word) => list.includes(word));

/**
 * The allergens a dish is declared with: its own, its fixed parts', and those of every choice of
 * its own, because any of them may be on the plate. `unknown` when somebody still has to say;
 * what is known is told all the same.
 */
export function declared(dish, dishes) {
  const found = new Set();
  const seen = new Set();
  let unknown = false;
  const take = (list) => { if (list === null) unknown = true; else list.forEach((a) => found.add(a)); };
  const visit = (d) => {
    if (!d) { unknown = true; return; }
    if (seen.has(d.id)) return;
    seen.add(d.id);
    if (d.allergens !== 'parts') take(d.allergens);
    for (const g of d.choices) for (const o of g.options) take(o.allergens);
    for (const ref of d.contains) visit(dishes.get(ref));
  };
  visit(dish);
  return { allergens: inOrder(ALLERGENS, [...found]), unknown };
}

/* --- out of the page ---------------------------------------------------------------------- */

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: String.fromCharCode(160) };
const decode = (text) => text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (whole, key) => ENTITIES[key] || whole);
const TAG = /<[a-z][a-z0-9]*\b[^>]*>/gi;
const attr = (tag, name) => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decode(m[1]) : null;
};
const isA = (tag, cls) => ` ${attr(tag, 'class') || ''} `.includes(` ${cls} `);
const split = (text) => (text || '').split(/\s+/).filter(Boolean);
const malformed = (what) => { throw new Error(`menu malformed: ${what}`); };
const cents = (text) => {
  if (text === null) return null;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) malformed(`price "${text}"`);
  return Math.round(Number(text) * 100) || null;
};
const spoken = (tag) => {
  const said = Object.fromEntries(LANGUAGES.map((l) => [l, (attr(tag, `data-${l}`) || '').trim() || null]));
  return said.de === null ? null : said;
};
const wordsOn = (tag, name, known) => {
  const names = new Map([...known].map(([word, called]) => [called, word]));
  return split(attr(tag, name)).map((called) => names.get(called) || malformed(`${name} "${called}"`)).sort();
};
const allergensOn = (tag) => {
  const text = attr(tag, 'data-allergens');
  return text === null || text.trim() === 'pending' ? null : wordsOn(tag, 'data-allergens', ALLERGENS);
};
const noticesOn = (tag) => ({
  additives: wordsOn(tag, 'data-additives', ADDITIVES),
  traces: wordsOn(tag, 'data-traces', TRACES),
  caffeine: attr(tag, 'data-caffeine') ? { mgPer100ml: Number(attr(tag, 'data-caffeine-mg')) || null } : null
});
const slug = (text) => text.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
  .normalize('NFD').replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'menu';

/** The menu a page's markup states. Throws when it says something this cannot hold: a menu read
 *  with a hole in it would be sent back with one. */
export function documentFrom(html) {
  const doc = { version: CONTRACT, currency: 'EUR', languages: [...LANGUAGES], categories: [], groups: [] };
  let category = null;
  let dish = null;
  let choice = null;
  let option = null;
  let group = null;
  for (const [tag] of html.matchAll(TAG)) {
    const heading = isA(tag, 'cat-name') && spoken(tag);
    if (heading) {
      let id = attr(tag, 'data-cat') || slug(heading.de);
      while (doc.categories.some((c) => c.id === id)) id += '-2';
      category = { id, name: heading, dishes: [] };
      doc.categories.push(category);
      dish = choice = option = group = null;
    } else if (attr(tag, 'data-addon-group')) {
      group = { id: attr(tag, 'data-addon-group'), name: spoken(tag), max: Number(attr(tag, 'data-max')), dishes: [] };
      doc.groups.push(group);
      dish = choice = option = null;
    } else if (group && attr(tag, 'data-ref')) {
      group.dishes.push(attr(tag, 'data-ref'));
    } else if (isA(tag, 'mitem') && attr(tag, 'data-item')) {
      if (!category) {
        category = { id: 'menu', name: { de: 'Speisekarte', en: 'Menu', ar: 'المنيو' }, dishes: [] };
        doc.categories.push(category);
      }
      const contains = split(attr(tag, 'data-contains'));
      dish = {
        id: attr(tag, 'data-item'), name: null, text: null, price: cents(attr(tag, 'data-price')), diet: null,
        // A dish that says nothing itself but names its parts has its parts' allergens.
        allergens: contains.length && attr(tag, 'data-allergens') === null ? 'parts' : allergensOn(tag),
        ...noticesOn(tag),
        choices: [],
        extras: split(attr(tag, 'data-addons')),
        includes: split(attr(tag, 'data-includes')),
        contains,
        offWith: split(attr(tag, 'data-unavailable-with'))
      };
      category.dishes.push(dish);
      choice = option = group = null;
    } else if (dish && attr(tag, 'data-group')) {
      choice = { id: attr(tag, 'data-group'), name: spoken(tag), adds: attr(tag, 'data-surcharge') !== null, options: [] };
      dish.choices.push(choice);
      option = null;
    } else if (choice && attr(tag, 'data-option')) {
      option = {
        id: attr(tag, 'data-option'), name: null, text: null, price: cents(attr(tag, 'data-price')),
        allergens: allergensOn(tag), ...noticesOn(tag), offWith: split(attr(tag, 'data-unavailable-with'))
      };
      choice.options.push(option);
    } else if (option && isA(tag, 'mchoice-name')) option.name = spoken(tag);
    else if (option && isA(tag, 'mchoice-desc')) option.text = spoken(tag);
    else if (dish && isA(tag, 'mname')) dish.name = spoken(tag);
    else if (dish && isA(tag, 'mdesc')) dish.text = spoken(tag);
    else if (dish && isA(tag, 'tag')) {
      dish.diet = Object.keys(DIETS).find((key) => isA(tag, DIETS[key][0])) || malformed(`a tag on "${dish.id}"`);
    }
  }
  return doc;
}

/* --- and into it -------------------------------------------------------------------------- */

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ESCAPES[c]);
const euro = (value) => `${(value / 100).toFixed(2).replace('.', ',')} €`;
const plainPrice = (value) => (value === null ? null : (value / 100).toFixed(2));
const data = (pairs) => pairs.filter(([, v]) => v !== null).map(([k, v]) => ` data-${k}="${esc(v)}"`).join('');
// A text in every language it has; the page shows German where there is no other.
const said = (name) => LANGUAGES.map((l) => [l, name[l]]);
const el = (tag, cls, name) => `<${tag} class="${cls}"${data(said(name))}>${esc(name.de)}</${tag}>`;
const called = (known, list) => inOrder(known, list).map((word) => known.get(word)).join(' ');
const ids = (list) => (list.length ? list.join(' ') : null);

const noticePairs = (x) => [
  ['additives', called(ADDITIVES, x.additives) || null], ['traces', called(TRACES, x.traces) || null],
  ['caffeine', x.caffeine && '1'], ['caffeine-mg', x.caffeine && x.caffeine.mgPer100ml]
];

export const START = '<!--menu:start-->';
export const END = '<!--menu:end-->';

function optionMarkup(o, adds) {
  return `<li class="mchoice"${data([
    ['option', o.id], ['allergens', o.allergens === null ? 'pending' : called(ALLERGENS, o.allergens)],
    ['price', plainPrice(o.price)], ...noticePairs(o), ['unavailable-with', ids(o.offWith)]
  ])}>${el('span', 'mchoice-name t', o.name)} ${o.text ? `${el('span', 'mchoice-desc t', o.text)} ` : ''}${
    o.price === null ? '' : `<span class="mchoice-price">${adds ? '+' : ''}${euro(o.price)}</span>`}</li>`;
}

function dishMarkup(d, dishes) {
  const { allergens, unknown } = declared(d, dishes);
  const own = declared({ ...d, choices: [] }, dishes);
  const varies = d.price === null || d.choices.some((g) => g.options.some((o) => o.price !== null));
  const [cls, diet] = d.diet ? DIETS[d.diet] : [];
  return [
    `<div class="mitem${d.choices.length ? ' mconfig' : ''}"${data([
      ['item', d.id], ['price', plainPrice(d.price)],
      ['allergens', unknown ? 'pending' : called(ALLERGENS, allergens)],
      // The dish without its choices, where that is less: what one guest's selection starts from.
      ['own-allergens', own.unknown || own.allergens.length === allergens.length ? null : called(ALLERGENS, own.allergens)],
      ...noticePairs(d),
      ['contains', ids(d.contains)], ['addons', ids(d.extras)], ['includes', ids(d.includes)],
      ['unavailable-with', ids(d.offWith)]
    ])}>`,
    '<div>',
    el('div', 'mname t', d.name),
    d.text ? el('p', 'mdesc t', d.text) : '',
    ...d.choices.map((g) => `<ul class="mchoices"${data([['group', g.id], ['surcharge', g.adds ? '1' : null], ...said(g.name)])}>\n${
      g.options.map((o) => optionMarkup(o, g.adds)).join('\n')}\n</ul>`),
    cls ? `<div class="mtags">${el('span', `tag ${cls} t`, diet)}</div>` : '',
    '</div>',
    `<div class="mprice">${varies ? `${el('span', 't', FROM)} ` : ''}${euro(cheapest(d))}</div>`,
    '</div>'
  ].filter(Boolean).join('\n');
}

/** The menu's markup, as index.html has it by hand. Only for a document without faults. */
export function menuMarkup(doc) {
  const dishes = dishesOf(doc);
  return [
    '<div class="addon-groups" hidden>',
    ...doc.groups.map((g) => `<div${data([['addon-group', g.id], ['max', g.max], ...said(g.name)])}>${
      g.dishes.map((ref) => `<span data-ref="${esc(ref)}"></span>`).join('')}</div>`),
    '</div>',
    ...doc.categories.flatMap((c) => [
      `<div class="cat-head"><h3 class="cat-name t"${data([['cat', c.id], ...said(c.name)])}>${esc(c.name.de)}</h3><div class="cat-line"></div></div>`,
      ...c.dishes.map((d) => dishMarkup(d, dishes))
    ])
  ].join('\n');
}

/** The page with another menu between its markers. One pair, or it is not this page. */
export function withMenu(html, markup) {
  const at = html.indexOf(START);
  const end = html.indexOf(END);
  if (at < 0 || end < at || html.indexOf(START, at + 1) >= 0 || html.indexOf(END, end + 1) >= 0) {
    malformed('the page does not have one menu between its markers');
  }
  return `${html.slice(0, at + START.length)}\n${markup}\n${html.slice(end)}`;
}

/* --- the menu that was sent ------------------------------------------------------------------- */

let last = null;

/**
 * The row `menu`, read: null where there is none, so index.html's menu is in force. Checked
 * again here and not only when it was accepted: what cannot be read in full is `broken`, and
 * then nothing is sold and nothing is shown, least of all index.html's prices in its place.
 * Kept for one text, because every page and every order asks.
 */
export function sentMenu(text) {
  if (text === null || text === undefined) return null;
  if (last?.text !== text) {
    let doc = null;
    try { doc = JSON.parse(text); } catch { /* broken, below */ }
    const broken = doc === null || faultsIn(doc).length > 0;
    last = { text, broken, document: broken ? null : doc, markup: broken ? null : menuMarkup(doc),
      identity: `sent-${shortDigest(text)}` };
  }
  return last;
}

/* What a guest reads where the menu cannot be told. No dish, so no basket either. */
const NOT_NOW = '<p class="menu-legal menu-unavailable t" '
  + 'data-de="Unsere Speisekarte ist gerade nicht verfügbar. Bitte rufen Sie uns an oder versuchen Sie es in ein paar Minuten noch einmal." '
  + 'data-en="Our menu is not available right now. Please call us or try again in a few minutes." '
  + 'data-ar="المنيو مش متاح دلوقتي. من فضلك كلّمنا أو جرّب تاني بعد كام دقيقة.">'
  + 'Unsere Speisekarte ist gerade nicht verfügbar. Bitte rufen Sie uns an oder versuchen Sie es in ein paar Minuten noch einmal.</p>';

/** Whether what is for sale, at what price and with what in it, can be told at all. Where a row
 *  cannot be read in full it cannot: what was lost may be a price, an extra or a sold-out mark. */
export const menuIsTold = (settings) => !settings.menuUnknown && !settings.menu?.broken && !settings.damaged?.length;

/** The page with the menu in force in it, before prices and extras of /admin. A page that has
 *  no menu is left as it is. */
export function withMenuInForce(html, settings) {
  if (!html.includes(START)) return html;
  if (!menuIsTold(settings)) return withMenu(html, NOT_NOW);
  return settings.menu ? withMenu(html, settings.menu.markup) : html;
}

/** Which menu a page, a basket and an order speak of: any other dish, text, price, extra or
 *  allergen is another one. What is sold out is not part of it. */
export function menuRevision(html, settings) {
  const own = settings.menu ? settings.menu.identity
    : `file-${shortDigest(html.slice(Math.max(0, html.indexOf(START)), html.includes(END) ? html.indexOf(END) : undefined))}`;
  return shortDigest([RENDERER, own, canonicalJson(settings.prices || {}), canonicalJson(settings.addons || null)].join('|'));
}

/* --- with what /admin laid over it ---------------------------------------------------------- */

/**
 * The document as it is in force: with the prices and the extras set at /admin since. By the
 * same rules the till applies them (priceOf, effectiveMenu); a test holds it to them.
 * `unused` names what is saved at /admin and has no effect on this menu.
 */
export function inForce(doc, prices = {}, addons = null) {
  const out = structuredClone(doc);
  const dishes = dishesOf(out);
  const unused = new Set(Object.keys(prices));
  const over = (id, thing) => {
    if (thing.price === null || !has(prices, id)) return;
    thing.price = prices[id];
    unused.delete(id);
  };
  for (const d of dishes.values()) {
    over(d.id, d);
    for (const o of d.choices.flatMap((g) => g.options)) over(`${d.id}:${o.id}`, o);
  }
  if (addons) {
    const included = new Set([...dishes.values()].flatMap((d) => d.includes));
    const groups = out.groups.filter((g) => included.has(g.id));
    for (const [id, g] of Object.entries(addons.groups)) {
      const refs = g.refs.filter((ref) => isPlain(dishes.get(ref)));
      if (included.has(id) || !refs.length || g.max > refs.length) { unused.add(`extras/${id}`); continue; }
      groups.push({ id, name: { de: g.de, en: g.en, ar: g.ar }, max: g.max, dishes: refs });
    }
    const offered = new Set(groups.filter((g) => !included.has(g.id)).map((g) => g.id));
    for (const d of dishes.values()) d.extras = (addons.dishes[d.id] || []).filter((g) => offered.has(g));
    out.groups = groups;
  }
  const used = new Set([...dishes.values()].flatMap((d) => [...d.includes, ...d.extras]));
  out.groups = out.groups.filter((g) => used.has(g.id));
  return { document: out, unused: [...unused].sort() };
}
