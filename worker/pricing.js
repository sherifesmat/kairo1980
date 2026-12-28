/* What the order actually costs.

   The browser computes the same figures in order.js to show the guest a
   running total. This module recomputes them from scratch, in cents, from the
   published menu and the generated zones — because the browser's number is a
   claim by an untrusted party. Nothing a client sends about money is used:
   the client says WHAT it wants, the server says what it COSTS.

   The rules mirror totals() in order.js exactly:
     - the discount applies to food, never to driving
     - the delivery fee sits outside the discount
     - the fee is waived from `business.freeDeliveryFrom` on the food subtotal,
       for every order alike — company and private are the same trip
     - the per-zone minimum is asked of every order that has to be driven out,
       private or company (owner, 23.10.2026); a pickup is never held to it.
       It is advisory: a sub-minimum order is flagged, never refused
     - a delivery goes to a postcode-and-town pair chosen from the list (PO-15).
       Anything else is not deliverable: the quote says so, and a payment or an
       order is refused for it. An enquiry for an unlisted postcode is agreed in
       the chat, never priced here. Until 26.11.2026 an unrecognised postcode
       was priced as an order with no fee, which is how "68799 Reilingen" was
       charged nothing (KBOSS DELIVERY_PRICING round 20). */

import { CONFIG, menuData, revisionNow, effectiveMenu, effectiveSoldOut, zoneFor } from './site-data.js';
import { menuIsTold } from './menu-document.js';
import { readSettings, forgetCache, holidayClosure, MENU, PRICES, ADDONS } from './settings.js';
import { dayOf } from './berlin.js';

export const MAX_ITEMS = 200;

/* The two delivery rules, asked of the same config.js the browser reads.
   The server cannot trust the browser's answer — but it must never give a
   different one, so these are deliberately the same two questions by the same
   two names as in order.js. */

// Free delivery: one threshold, every order, company or private.
function freeDeliveryQualifies(subtotalCents) {
  const from = (CONFIG.business || {}).freeDeliveryFrom;
  return from != null && subtotalCents >= from * 100;
}

// The minimum order value is asked of an order that has to be driven out. A
// collected order is decided by the pickup rule alone, company or not: there
// is no trip and no zone (23.10.2026, when company deliveries joined the rule).
function minimumApplies(type, business) {
  const rule = (CONFIG.order || {}).minimumOrder || {};
  if (type !== 'delivery') return rule[type] === true;
  return business ? rule.business === true : rule.delivery === true;
}

/* The code for ordering during the holiday closure for after it (config.js ->
   order.closureCode). The percent it gives, or null when it does not count: the
   wrong word, another day, a holiday that is not running (or was ended early), or
   an order that is not for the day we are back or later. */
export function closureCodePercent(settings, req, now) {
  const offer = (CONFIG.order || {}).closureCode;
  if (!offer || typeof req.code !== 'string') return null;
  if (req.code.trim().toUpperCase() !== offer.code) return null;
  const today = dayOf(now);
  if (today < offer.from || today >= offer.until) return null;
  const closure = holidayClosure(settings.holiday, now);
  if (!closure) return null;
  const day = req.when && typeof req.when === 'object' ? String(req.when.date || '') : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < dayOf(Date.parse(closure.resumesAt))) return null;
  return offer.percent;
}

/* The time-limited code (config.js -> order.seasonOffer): the percent it gives, or null
   when it does not count: the wrong word or another day. */
export function seasonCodePercent(req, now) {
  const offer = (CONFIG.order || {}).seasonOffer;
  if (!offer || typeof req.code !== 'string') return null;
  if (req.code.trim().toUpperCase() !== offer.code) return null;
  const today = dayOf(now);
  return today >= offer.from && today < offer.until ? offer.percent : null;
}

/**
 * @param {object} env
 * @param {{items: Record<string, number>, type: string, business: boolean, postcode: string}} req
 * @returns {Promise<{lines: Array, subtotal: number, discount: number, discountPercent: number,
 *                    fee: number, total: number, zone: object|null, belowMinimum: boolean}>}
 */
export async function quote(env, req, now = Date.now()) {
  checkRequestShape(req);
  /* THE ONE REFUSAL ON THIS SITE. An unknown postcode, a closed slot and a
     sub-minimum basket are all warnings that let the order through, because
     the guest may be right and we may be wrong. A dish the kitchen has run out
     of is not that: the ingredient is not in the building, and taking the money
     would mean ringing the guest back to say so. The browser dims it too, but
     the browser is not to be trusted with the answer. */
  // An order must honor the current mode, not another isolate's five-second page cache.
  forgetCache(env);
  const settings = await readSettings(env, { fresh: true });
  const { soldOut, prices: overrides, addons, unreadable, serviceMode } = settings;
  if (serviceMode === "pickup" && req.type !== "pickup") {
    throw new PricingError("pickup_only", "We currently offer pickup only. Please select pickup.");
  }
  /* Money is the one thing a settings outage may not paper over. The page may
     have shown a price the restaurant set at /admin; the defaults are not the
     same claim. The guest is offered the way this site always offers when a
     payment cannot be taken: send the order and pay on arrival. */
  if (unreadable || !menuIsTold(settings)) {
    throw new PricingError('prices_unavailable', 'Prices cannot be confirmed right now.');
  }
  /* The guest orders from the menu they read: its prices, and what it said is in a dish. A
     basket filled from another one is not priced from this one, not even at the same total. A
     page that names none is from before pages did, and is taken only while the menu is the one
     those pages had. (KBOSS loop PRODUCT round 51, C.6) */
  const revision = await revisionNow(env, settings);
  if (req.menu === undefined || req.menu === null ? settings.menu : req.menu !== revision) {
    throw new PricingError('menu_changed', 'The menu has changed. Please reload the page and choose again.');
  }
  const published = await menuData(env, settings);
  // The extras offered today — the menu's, or the setup saved at /admin/extras.
  const { dishes, addonGroups } = effectiveMenu(published, addons);
  const unavailable = effectiveSoldOut(dishes, soldOut);
  const price = (id) => priceOf(dishes, overrides, id);
  const type = req.type;
  const business = req.business === true;

  const lines = [];
  let subtotal = 0;
  let units = 0;

  for (const [key, rawQty] of Object.entries(req.items || {})) {
    const qty = Math.floor(Number(rawQty));
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const line = resolveLine(key, dishes, addonGroups, unavailable, price);
    units += qty;
    if (units > MAX_ITEMS) throw new PricingError('too_many_items', 'Order exceeds ' + MAX_ITEMS + ' items');
    const amount = line.unit * qty;
    subtotal += amount;
    lines.push({ id: key, dish: line.dish, name: line.name, qty, unit: line.unit, amount,
                 ...(line.choices.length ? { choices: line.choices } : {}) });
  }

  if (!lines.length) throw new PricingError('empty_cart', 'The basket is empty');

  const order = CONFIG.order || {};
  /* A code that does not count is refused, never quietly priced without it: the
     guest was shown the total with it. */
  const byCode = req.code == null || req.code === '' ? null : (closureCodePercent(settings, req, now) ?? seasonCodePercent(req, now));
  if (byCode === null && req.code) {
    throw new PricingError('code_invalid', 'This discount code is not valid for this order.');
  }
  const percent = byCode !== null ? byCode : (business && type === 'pickup' && order.businessPickupDiscountPercent != null)
    ? order.businessPickupDiscountPercent
    : (order.directDiscountPercent || 0);
  const discount = Math.round(subtotal * percent / 100);

  const zone = type === 'delivery' ? zoneFor(req.postcode, req.town) : null;
  const waived = freeDeliveryQualifies(subtotal);
  const fee = (zone && !waived) ? Math.round(zone.fee * 100) : 0;

  const total = subtotal - discount + fee;
  if (total <= 0) throw new PricingError('zero_total', 'Nothing to pay');

  return {
    // What this was priced from; it must still be so when it is written (menuStands).
    menu: { revision, generations: MENU_ROWS.map((key) => settings.generations[key] || 0) },
    lines,
    subtotal,
    discount,
    discountPercent: percent,
    fee,
    total,
    zone,
    // A pickup always is; a delivery only to a listed pair.
    deliverable: type === 'pickup' || !!zone,
    destination: zone ? { postcode: zone.postcode, town: zone.town } : null,
    freeDelivery: waived,
    // Advisory only, exactly as in the browser: a sub-minimum order is flagged
    // in the chat, never refused. It must not block a payment either — and it
    // is not raised at all against an order the minimum is not asked of.
    belowMinimum: !!(zone && minimumApplies(type, business) &&
                     subtotal < zone.minimum * 100)
  };
}

const MENU_ROWS = [MENU, PRICES, ADDONS];

/** The condition, for the statement that writes an order or a payment, that the menu it was
 *  priced from is still the one in force: `n` is the first of three parameters, the menu's
 *  `generations`, or three nulls for what was priced earlier and is only written down now. */
export const menuStands = (n) => `(?${n} IS NULL OR (${MENU_ROWS.map((key, i) =>
  `COALESCE((SELECT generation FROM setting_generations WHERE key = '${key}'), 0) = ?${n + i}`).join(' AND ')}))`;

/** Nothing was written: was it the menu? Then it is told as that. */
export async function refuseIfMenuMoved(env, menu) {
  if (!menu) return;
  const row = await env.DB.prepare(`SELECT ${menuStands(1)} AS stands`).bind(...menu.generations).first();
  if (!row.stands) {
    throw new PricingError('menu_changed', 'The menu has changed. Please reload the page and choose again.');
  }
}

/* --- one basket line ---------------------------------------------------------
   The browser names a line by WHAT is in it, never by what it costs:

     hawawshy
     kairo-bowl|basis=nudeln|topping=kebda|getraenk=fritz-kola-0-33-l
     hawawshy-menue|menue-getraenk=hausgemachter-karkadeh-0-5-l

   Every choice is checked against the markup the price comes from, and a line
   that could not have been built from the menu on the page is refused rather
   than repaired: a guessed correction is an order nobody placed. */

const MAX_KEY = 400;

/** "dish|group=a,b|group2=c" -> { dish, picks: Map(group -> [ids]) } */
export function parseLineKey(key) {
  if (typeof key !== 'string' || !key || key.length > MAX_KEY) return null;
  const [dish, ...parts] = key.split('|');
  if (!/^[a-z0-9-]+$/.test(dish)) return null;
  const picks = new Map();
  for (const part of parts) {
    const m = part.match(/^([a-z0-9-]+)=([a-z0-9-]+(?:,[a-z0-9-]+)*)$/);
    if (!m || picks.has(m[1])) return null;
    picks.set(m[1], m[2].split(','));
  }
  return { dish, picks };
}

/**
 * The price in effect for a dish or a "dish:option", in cents.
 *
 * The menu's own figure, unless the restaurant has set another at
 * /admin/prices. An override counts only for an id the CURRENT menu prices:
 * a dish since removed, an option with no price written, a mistyped id — all inert,
 * however long the row has sat in the database.
 */
export function priceOf(dishes, overrides, id) {
  const colon = id.indexOf(':');
  const dish = dishes.get(colon < 0 ? id : id.slice(0, colon));
  if (!dish) return null;
  let base = dish.price;
  if (colon >= 0) {
    const optionId = id.slice(colon + 1);
    const option = dish.groups.flatMap((g) => g.options).find((o) => o.id === optionId);
    base = option ? option.price : null;
  }
  if (!(base > 0)) return base;
  const override = overrides && overrides[id];
  return Number.isInteger(override) && override > 0 ? override : base;
}

function resolveLine(key, dishes, addonGroups, soldOut, price = (id) => priceOf(dishes, {}, id)) {
  const parsed = parseLineKey(key);
  if (!parsed) throw new PricingError('unknown_item', 'Unknown menu item: ' + String(key).slice(0, 80));
  const dish = dishes.get(parsed.dish);
  if (!dish) throw new PricingError('unknown_item', 'Unknown menu item: ' + parsed.dish);

  const refuse = (what) => { throw new PricingError('invalid_choice', dish.name + ': ' + what); };
  const gone = (name) => { throw new PricingError('sold_out', 'Currently unavailable: ' + name); };

  if (soldOut[parsed.dish]) gone(dish.name);
  // A Menü is its parts: no Hawawshy, no Hawawshy Menü.
  for (const part of dish.contains) {
    if (soldOut[part]) gone(dish.name);
  }

  const picks = new Map(parsed.picks);
  let unit = price(parsed.dish) || 0;
  const own = [];       // printed in brackets: the topping, the base, the drink of a Menü
  const extras = [];    // printed after a "+"
  const choices = [];

  for (const group of dish.groups) {
    const chosen = picks.get(group.id) || [];
    picks.delete(group.id);
    if (chosen.length !== 1) refuse('choose one ' + group.name);
    const option = group.options.find((o) => o.id === chosen[0]);
    if (!option) refuse('no such ' + group.name + ' ' + chosen[0]);
    if (soldOut[parsed.dish + ':' + option.id]) gone(dish.name + ' ' + option.name);
    const optionPrice = price(parsed.dish + ':' + option.id) || 0;
    unit += optionPrice;
    own.push(option.name);
    choices.push({ group: group.id, id: option.id, name: option.name, price: optionPrice });
  }

  const referenced = (groupId, included) => {
    const group = addonGroups.get(groupId);
    const chosen = picks.get(groupId) || [];
    picks.delete(groupId);
    if (!group) refuse('unknown group ' + groupId);
    if (included ? chosen.length !== 1 : chosen.length > group.max) {
      refuse(included ? 'choose one ' + group.name : 'at most ' + group.max + ' ' + group.name);
    }
    if (new Set(chosen).size !== chosen.length) refuse('duplicate ' + group.name);
    for (const ref of chosen) {
      // Groups are shared, so one may hold the very dish it is offered on:
      // "Salata Baladi + Salata Baladi" is not an extra, it is a second dish.
      if (ref === parsed.dish) refuse('cannot add ' + dish.name + ' to itself');
      const target = group.refs.includes(ref) && dishes.get(ref);
      // An extra costs what its own row costs today, override and all.
      const refPrice = target ? price(ref) : null;
      if (!target || !(refPrice > 0)) refuse('no such ' + group.name + ' ' + ref);
      if (soldOut[ref]) gone(target.name);
      const charged = included ? 0 : refPrice;
      unit += charged;
      (included ? own : extras).push(target.name);
      choices.push({ group: groupId, id: ref, name: target.name, price: charged });
    }
  };
  for (const groupId of dish.includes) referenced(groupId, true);
  for (const groupId of dish.addons) referenced(groupId, false);

  // Anything left is a group this dish does not offer.
  if (picks.size) refuse('does not offer ' + [...picks.keys()].join(', '));
  if (unit <= 0) throw new PricingError('unknown_item', 'Unpriced menu item: ' + parsed.dish);

  const name = dish.name +
    (own.length ? ' (' + own.join(', ') + ')' : '') +
    extras.map((n) => ' + ' + n).join('');
  return { dish: parsed.dish, name, unit, choices };
}

/* What a request must say before anything is read from it, for every route that
   reads one (quote, payment, handover): delivery or pickup in so many words, and
   a company flag that is true, false, or absent. Absent (undefined or null) is
   not a company order. A request that leaves the type out is not taken for a
   delivery. One function, so the routes cannot drift apart. DP-22-01, DP-23. */
export function checkRequestShape(req) {
  if (!req || (req.type !== 'delivery' && req.type !== 'pickup')) {
    throw new PricingError('invalid_type', 'Please choose delivery or pickup.');
  }
  if (req.business != null && typeof req.business !== 'boolean') {
    throw new PricingError('invalid_request', 'The request could not be read.');
  }
}

export class PricingError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Cents -> the string PayPal wants: "23.40". */
export function toAmount(cents) {
  return (cents / 100).toFixed(2);
}
