/* The server's view of the business facts — read from the same files the
   browser reads, never retyped.

   config.js  -> hours, discounts, thresholds, payment switches
   zones.js   -> postcodes, minimums, delivery fees (generated from the xlsx)
   index.html -> dish ids and prices, straight off the markup

   The menu is the one source that cannot simply be imported: prices live on
   `.mitem[data-item][data-price]` elements. So it is read out of the published
   index.html through the ASSETS binding. A menu sent from KBOSS (the row
   `menu`, worker/menu-document.js) takes its place in that same markup, so
   there is one reading of a menu wherever it came from.

   A dish may also carry choices: its own (the KAIRO Bowl's base and topping,
   written inside its row) and shared add-on groups defined once on the page
   and referenced by id. See menuData() for the shape. */

// The order of these three is load-bearing, exactly as it is in index.html:
// config.js reads `window.KAIRO_ZONES` while it is being evaluated, so zones.js
// has to have run first or `delivery.zones` is silently empty — and an empty
// zone list means every postcode looks like it is outside the delivery area.
import './browser-globals.js';
import '../zones.js';
import '../config.js';
import '../postcode.js';

import { withMenuInForce, menuRevision, menuIsTold } from './menu-document.js';

export const CONFIG = globalThis.KAIRO_CONFIG;
export const ZONES = globalThis.KAIRO_ZONES;


/* --- reading the menu out of the markup -------------------------------------
   Every tag is matched once and its attributes are read one at a time, so the
   order they are written in never matters. */
const TAG_RE = /<[a-z][^>]*>/gi;
const attr = (tag, name) => {
  const m = tag.match(new RegExp('\\s' + name + '="([^"]*)"'));
  return m ? m[1] : null;
};
const hasClass = (tag, cls) =>
  new RegExp('\\sclass="(?:[^"]*\\s)?' + cls + '(?:\\s[^"]*)?"').test(tag);

/* Where one dish's markup stops: at the next dish, the next category heading
   or the end of the menu section, whichever comes first. Never a character
   count — a bowl with four trilingual toppings is long, and a window that cuts
   it short silently loses the toppings at the end. */
const BLOCK_END_RE = /<div\b[^>]*\bclass="[^"]*\b(?:mitem|cat-head)\b|<\/section>/g;
const GROUP_END_RE = /<[a-z][^>]*\sdata-addon-group="|<div\b[^>]*\bclass="[^"]*\b(?:mitem|cat-head)\b|<\/section>/gi;

/* A menu that names the same thing twice cannot be priced without guessing
   which one was meant, so it is not priced at all. The test that reads the
   real index.html fails first, which keeps it from being deployed. */
function malformed(what) {
  throw new Error('menu malformed: ' + what);
}

/* One cache per ASSETS binding: index.html, which changes only with a deploy,
   and the last menu read out of it, which is whichever is in force. A test that
   hands in its own markup gets its own parse instead of the first one made. */
const cache = new WeakMap();

/* The heading each dish sits under. Read the same way and for the same reason
   as the name: German, because the three spellings are one house rule apart and
   German is the one always present. Used by /admin/dishes so the sold-out list
   reads in the same groups and the same order as the printed menu — a cook
   hunting for a dish mid-service looks where the menu puts it. */
const CAT_RE = /<h3\b[^>]*\bclass="cat-name[^"]*"[^>]*\bdata-de="([^"]+)"/g;

/**
 * The published menu.
 *
 * dishes: id -> {
 *   price     cents, or null for a dish priced entirely by its options
 *   name      German, as printed
 *   category  the heading it sits under
 *   groups    [{ id, name, options: [{ id, name, price|null }] }]
 *             the dish's OWN choices — pick exactly one per group
 *   addons    [groupId]  optional extras, charged at the referenced dish price
 *   includes  [groupId]  pick exactly one, already in the dish's price
 *   contains  [dishId]   what the dish is made of — sold out with any of them
 * }
 * addonGroups: id -> { id, name, max, refs: [dishId] }
 *
 * An add-on is a REFERENCE to a dish on the menu and carries no price of its
 * own: Salata Baladi costs what its own row says, wherever it is offered.
 * Throws if the menu cannot be read — charging an amount we could not derive
 * from the published menu is never acceptable.
 */
export async function menuData(env, settings) {
  const html = await menuPage(env);
  const held = cache.get(env.ASSETS);
  const which = !menuIsTold(settings) ? 'unknown' : settings.menu ? settings.menu.identity : 'file';
  if (held.which === which) return held.data;

  const data = parseMenu(withMenuInForce(html, settings));
  if (!data.dishes.size) throw new Error('menu unavailable: no priced items found');
  Object.assign(held, { which, data });
  return data;
}

/** The page the menu stands on, as it was published. */
export async function menuPage(env) {
  const held = cache.get(env.ASSETS);
  if (held) return held.html;
  const res = await env.ASSETS.fetch(new Request('https://kairo1980.de/index.html'));
  if (!res.ok) throw new Error('menu unavailable: index.html returned ' + res.status);
  const html = await res.text();
  cache.set(env.ASSETS, { html, which: null, data: null });
  return html;
}

/** Which menu is in force, prices and extras of /admin included (menuRevision). */
export const revisionNow = async (env, settings) => menuRevision(await menuPage(env), settings);

/** id -> dish, in menu order. See menuData() for the shape. */
export async function menu(env, settings) {
  return (await menuData(env, settings)).dishes;
}

/** Derive availability without storing dependent switches. Unchecking a source
 * restores its dependents, while independently marked dishes remain off.
 * The fixed point also handles shared ingredients (mutual links) and chains. */
export function effectiveSoldOut(dishes, marked = {}) {
  const off = { ...marked };
  let changed;
  do {
    changed = false;
    const inherit = (id, refs) => {
      if (off[id]) return;
      const source = refs.find((ref) => off[ref]);
      if (source) { off[id] = off[source]; changed = true; }
    };
    for (const [id, dish] of dishes) {
      inherit(id, [...(dish.contains || []), ...(dish.unavailableWith || [])]);
      for (const group of dish.groups || []) {
        for (const option of group.options) {
          inherit(id + ':' + option.id, option.unavailableWith || []);
        }
      }
    }
  } while (changed);
  return off;
}

export function parseMenu(html) {
  /* Where each category heading starts, so a dish can be told which one it
     falls under by position — the markup nests nothing, the heading simply
     precedes its dishes. */
  const cats = [];
  CAT_RE.lastIndex = 0;
  let cat;
  while ((cat = CAT_RE.exec(html)) !== null) {
    cats.push({ at: cat.index, name: decodeEntities(cat[1]) });
  }
  const categoryAt = (index) => {
    let name = '';
    for (const entry of cats) {
      if (entry.at > index) break;
      name = entry.name;
    }
    return name;
  };

  const addonGroups = new Map();
  const dishes = new Map();
  TAG_RE.lastIndex = 0;
  let match;
  while ((match = TAG_RE.exec(html)) !== null) {
    const tag = match[0];

    const groupId = attr(tag, 'data-addon-group');
    if (groupId) {
      /* A group runs until the next group, the next dish or heading, or the
         end of the menu — never to "the first </div>", which a harmless
         wrapper around one ref would move. data-ref means nothing anywhere
         else on the page. */
      GROUP_END_RE.lastIndex = TAG_RE.lastIndex;
      const end = GROUP_END_RE.exec(html);
      const body = html.slice(TAG_RE.lastIndex, end ? end.index : html.length);
      const refs = [...body.matchAll(/\sdata-ref="([^"]+)"/g)].map((m) => m[1]);
      const max = parseInt(attr(tag, 'data-max'), 10);
      if (addonGroups.has(groupId)) malformed('add-on group "' + groupId + '" is defined twice');
      if (new Set(refs).size !== refs.length) malformed('add-on group "' + groupId + '" names a dish twice');
      addonGroups.set(groupId, {
        id: groupId,
        name: decodeEntities(attr(tag, 'data-de') || groupId),
        // All three, so a page rewritten from this model says what it said.
        labels: {
          de: decodeEntities(attr(tag, 'data-de') || groupId),
          en: decodeEntities(attr(tag, 'data-en') || attr(tag, 'data-de') || groupId),
          ar: decodeEntities(attr(tag, 'data-ar') || attr(tag, 'data-de') || groupId)
        },
        max: Number.isFinite(max) && max > 0 ? max : refs.length,
        refs
      });
      continue;
    }

    if (!/^<div\b/i.test(tag) || !hasClass(tag, 'mitem')) continue;
    const id = attr(tag, 'data-item');
    if (!id) continue;

    BLOCK_END_RE.lastIndex = TAG_RE.lastIndex;
    const next = BLOCK_END_RE.exec(html);
    const block = html.slice(TAG_RE.lastIndex, next ? next.index : html.length);
    const dish = parseDish(tag, block);
    dish.category = categoryAt(match.index);
    if (!dish.name) dish.name = id;

    /* A dish needs a price of its own, or options that carry one. Anything
       else could only ever be priced at nothing. */
    if (dish.price == null && !dish.groups.some((g) => g.options.some((o) => o.price > 0))) continue;
    dishes.set(id, dish);
  }

  return { dishes, addonGroups };
}

/**
 * The extras in effect: the menu's own, or the complete setup saved at
 * /admin/extras (settings.addons). Everything that offers, draws or charges an
 * extra asks this one function, so the till checks exactly what the page shows.
 *
 * What the admin setup can never touch: a group some dish INCLUDES (the Menü
 * drink). That is what a fixed-price Menü is made of, not an optional extra,
 * so it stays as the markup has it and an override may not reuse its id.
 * What it can never add: a ref that is not a plain priced dish on the current
 * menu — no dish since removed, and nothing that needs choices of its own.
 */
export function effectiveMenu(data, override) {
  if (!override) return data;
  const { dishes, addonGroups } = data;
  const included = new Set();
  for (const dish of dishes.values()) dish.includes.forEach((g) => included.add(g));

  const groups = new Map();
  for (const [id, g] of addonGroups) if (included.has(id)) groups.set(id, g);

  const offerable = (id) => {
    const d = dishes.get(id);
    return !!d && d.price > 0 && !d.groups.length && !d.includes.length;
  };
  for (const [id, g] of Object.entries(override.groups || {})) {
    if (included.has(id)) continue;
    const refs = g.refs.filter(offerable);
    /* A dish that has left the menu leaves its groups by itself. But if what
       is left can no longer honour the limit that was saved ("pick 3" with
       two dishes left), that group is dropped rather than given a limit
       nobody chose — and /admin/extras shows it gone, to be set up again. */
    if (!refs.length || g.max > refs.length) continue;
    groups.set(id, {
      id, name: g.de, labels: { de: g.de, en: g.en, ar: g.ar },
      max: g.max, refs
    });
  }

  const effective = new Map();
  for (const [id, dish] of dishes) {
    const addons = (override.dishes && override.dishes[id] || []).filter((g) => groups.has(g) && !included.has(g));
    effective.set(id, { ...dish, addons });
  }
  return { dishes: effective, addonGroups: groups };
}

const words = (text) => (text || '').split(/\s+/).filter(Boolean);

function parseDish(tag, block) {
  const price = cents(attr(tag, 'data-price'));
  const dish = {
    price,
    name: '',
    category: '',
    groups: [],
    addons: words(attr(tag, 'data-addons')),
    includes: words(attr(tag, 'data-includes')),
    contains: words(attr(tag, 'data-contains')),
    unavailableWith: words(attr(tag, 'data-unavailable-with'))
  };

  let group = null;
  let option = null;
  const inner = new RegExp(TAG_RE.source, 'gi');
  let m;
  while ((m = inner.exec(block)) !== null) {
    const t = m[0];
    const de = attr(t, 'data-de');
    if (!dish.name && hasClass(t, 'mname') && de) { dish.name = decodeEntities(de); continue; }

    const g = attr(t, 'data-group');
    if (g) {
      if (dish.groups.some((x) => x.id === g)) malformed('choice "' + g + '" appears twice in one dish');
      // data-surcharge: this group ADDS to the rest of the dish (the bowl's
      // toppings on top of its base) — which changes how its prices are shown,
      // never how they are summed.
      group = { id: g, name: decodeEntities(de || g), surcharge: attr(t, 'data-surcharge') != null, options: [] };
      dish.groups.push(group);
      option = null;
      continue;
    }
    const o = attr(t, 'data-option');
    if (o && group) {
      if (group.options.some((x) => x.id === o)) malformed('option "' + o + '" appears twice in "' + group.id + '"');
      option = { id: o, name: o, price: cents(attr(t, 'data-price')) };
      const refs = words(attr(t, 'data-unavailable-with'));
      if (refs.length) option.unavailableWith = refs;
      group.options.push(option);
      continue;
    }
    // The option's printed name, in German for the same reason the dish's is.
    if (option && option.name === option.id && hasClass(t, 'mchoice-name') && de) {
      option.name = decodeEntities(de);
    }
  }
  return dish;
}

function cents(text) {
  if (text == null) return null;
  const value = parseFloat(text);
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : null;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" };
function decodeEntities(text) {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (whole, key) => ENTITIES[key] || whole);
}

/** The delivery zone of a postcode-and-town pair chosen from the list, or null.
 *  Strict (postcode.js pairFor): exactly what the list offers, no trimming, no
 *  coercion -- the same answer the basket gives, because it is the same function.
 *  PO-15; KBOSS DELIVERY_PRICING round 21 (G3). */
export function zoneFor(postcode, town) {
  const pair = globalThis.KAIRO_POSTCODE.pairFor(postcode, town, ZONES);
  if (!pair) return null;
  const row = pair.zone;
  return { postcode: row[0], town: pair.town, place: pair.town, minimum: row[3], fee: row[4] };
}

/** The postcode an already-stored value stands for (legacy, permissive), or null. */
/** The towns the list has for one postcode, in list order; none if unlisted. */
export function townsOf(code) {
  const row = (globalThis.KAIRO_ZONES || []).find((zone) => zone[0] === code);
  return row ? row[5].slice() : [];
}

/** A stored postcode field read: {status, code, town}. */
export function readPostcode(value) {
  return globalThis.KAIRO_POSTCODE.parse(value);
}

export function legacyPostcode(value) {
  return globalThis.KAIRO_POSTCODE.legacyCode(value);
}
