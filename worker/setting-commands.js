/* The settings of /admin, changed from KBOSS (KBOSS loop PRODUCT round 48, package 1).
   ---------------------------------------------------------------------------
   This site stays the authority: KBOSS looks, and sends one change of one topic, naming the
   state its owner was looking at. The database decides. Anything changed meanwhile, here or
   at /admin, also something the change rests on (the mode behind the hours, the menu behind
   the sold-out list), and nothing is written.

   Every time in a command is absolute. "One more hour" is worked out where it was pressed, so
   the same command arriving late can never mean a later hour.

   The message is written down in KBOSS, docs/integrations/WEBSITE_CONTRACT.md. The rules for
   each value are the ones /admin saves by (settings.js). */

import * as S from './settings.js';
import { CONFIG, menuData, menuPage, effectiveMenu, effectiveSoldOut } from './site-data.js';
import {
  CONTRACT, RENDERER, PRINTS, LIMITS, documentFrom, faultsIn, inForce as menuInForce, canonicalJson, shortDigest
} from './menu-document.js';
import { admissible, exactInstant } from './admission.js';
import { dayOf, nextMidnight } from './berlin.js';
import { DB_NOW } from './admin/fulfilment.js';
import { commandIn, refusal, isUuid, cancelIsOn, undoIsOn } from './commands.js';

const MAX_BYTES = 8192;
const MENU_BYTES = 256 * 1024;
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CLOSED_AT_MOST = 92 * DAY;
const LATER_AT_MOST = 8 * HOUR;
const ITEMS_AT_MOST = 60;

/** Changing settings needs the owner's switch besides the key. Looking needs only the key. */
export const settingsAreOn = (env) => env.COMMAND_SETTINGS === 'on';
/** Sending a menu has a switch of its own (PRODUCT round 51, C.3). */
export const menuIsOn = (env) => env.COMMAND_MENU === 'on';

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOnly = (v, ...keys) => isObject(v) && Object.keys(v).sort().join() === keys.sort().join();
const isInstant = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)
  && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v)
  && Number.isFinite(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);
const isClock = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** Same content, same text: for comparing and for the digest, whatever order it came in. */
const canonical = canonicalJson;
async function digest(value) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(value)));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const BAD = Symbol('not a value for this');
export const LATE = Symbol('that moment has passed');

/* One entry per topic.
     key(w)          the row it writes
     restsOn(w)      the other rows its effect depends on
     now(w)          the value in force, in the words of the command; null for none
     read(value, w)  the value as it is to be stored, `null` for no row, or why not
     ends(stored)    the moment it could not be decided any more, or is over: it must still be
                     ahead, by the database's clock, when it is written
   `w` is the world as one statement read it: raw rows, settings, menu and the database's clock. */
export const TOPICS = {
  ordering: {
    key: () => S.ORDERING,
    restsOn: () => [],
    now: ({ settings: { ordering: o } }) => (o.open ? { open: true }
      : { open: false, reason: o.reason, until: o.resumesAt, named: o.namedEnd }),
    read(value, { at }) {
      if (hasOnly(value, 'open') && value.open === true) return { open: true, reason: null, resumesAt: null };
      if (!hasOnly(value, 'open', 'reason', 'until', 'named') || value.open !== false) return BAD;
      if (value.reason !== null && !S.REASONS.includes(value.reason)) return BAD;
      if (!isInstant(value.until) || typeof value.named !== 'boolean') return BAD;
      const until = Date.parse(value.until);
      if (until <= at) return LATE;
      // Without a named end it is "for today": midnight, and no other moment.
      if (until > at + CLOSED_AT_MOST || (!value.named && until !== nextMidnight(at))) return BAD;
      return { open: false, reason: value.reason, resumesAt: value.until, namedEnd: value.named };
    },
    ends: (stored) => stored.resumesAt
  },

  extension: {
    key: () => S.EXTENSION,
    restsOn: (w) => [S.SERVICE_MODE, hoursKey(w)],
    now: ({ settings: { extension: e } }) => e && { from: e.from, until: e.until },
    read(value, { at }) {
      if (value === null) return null;
      if (!hasOnly(value, 'from', 'until') || !isInstant(value.from) || !isInstant(value.until)) return BAD;
      const [from, until] = [Date.parse(value.from), Date.parse(value.until)];
      if (until <= at) return LATE;
      // From the press, and the press was just now: not an evening planned for another day.
      if (from > at + 5 * MINUTE || from <= at - HOUR) return BAD;
      if (until < from + MINUTE || until > from + LATER_AT_MOST) return BAD;
      return { from: value.from, until: value.until };
    },
    ends: (stored) => new Date(Math.min(Date.parse(stored.until), Date.parse(stored.from) + HOUR)).toISOString()
  },

  driver: {
    key: () => S.SHIFT,
    restsOn: (w) => [S.SERVICE_MODE, hoursKey(w)],
    now: ({ settings: { deliveryShift: d }, at }) => d && { day: dayOf(at), from: d.from, until: d.until },
    read(value, { at, settings }) {
      if (value === null) return null;
      if (!hasOnly(value, 'day', 'from', 'until') || !isDate(value.day) || !isInstant(value.until)) return BAD;
      if (value.from !== null && value.from !== '' && !isClock(value.from)) return BAD;
      if (Date.parse(value.until) <= at) return LATE;
      // Today's driver, until today is over. `null` is nobody, '' is all opening.
      if (value.day !== dayOf(at) || Date.parse(value.until) !== nextMidnight(at)) return BAD;
      if (value.from && !Number.isFinite(exactInstant(value.day, value.from))) return BAD;
      if (settings.serviceMode === 'pickup') return BAD;
      return { from: value.from, until: value.until };
    },
    ends: (stored) => stored.until
  },

  mode: {
    key: () => S.SERVICE_MODE,
    restsOn: () => [S.HOURS, S.PICKUP_HOURS],
    now: (w) => {
      const other = w.settings.serviceMode === 'pickup' ? 'delivery' : 'pickup';
      return { mode: w.settings.serviceMode, other: { mode: other, ...weekOf(w, other) } };
    },
    read: (value) => (hasOnly(value, 'mode') && ['pickup', 'delivery'].includes(value.mode) ? value.mode : BAD)
  },

  holiday: {
    key: () => S.HOLIDAY,
    restsOn: () => [],
    now: ({ settings: { holiday: h } }) => h && { from: h.from, until: h.until },
    read(value, { at }) {
      if (value === null) return null;
      if (!hasOnly(value, 'from', 'until') || !isDate(value.from) || !isDate(value.until)) return BAD;
      if (value.until <= dayOf(at)) return LATE;
      const days = (Date.parse(value.until) - Date.parse(value.from)) / DAY;
      return days > 0 && days <= S.HOLIDAY_MAX_DAYS ? { from: value.from, until: value.until } : BAD;
    },
    // The day we are back must still be to come: until the midnight it begins with.
    ends: (stored) => new Date(exactInstant(stored.until, '00:00')).toISOString()
  },

  hours: {
    key: (w) => hoursKey(w),
    restsOn: () => [S.SERVICE_MODE],
    now: (w) => ({
      mode: w.settings.serviceMode, ...weekOf(w, w.settings.serviceMode), standard: standardWeek(w.settings.serviceMode)
    }),
    read(value, { settings }) {
      const reset = hasOnly(value, 'mode', 'reset') && value.reset === true;
      if ((!reset && !hasOnly(value, 'mode', 'week')) || value.mode !== settings.serviceMode) return BAD;
      if (reset) return null;
      // Exactly the form it is kept in: a week this site would have put right is not the week
      // the owner was shown.
      const week = S.normaliseHours(value.week);
      return week && canonical(week) === canonical(value.week) ? week : BAD;
    }
  },

  sold_out: {
    key: () => S.SOLDOUT,
    // A list of dishes off the menu is about one menu: another one, another decision.
    restsOn: () => [S.ADDONS, S.MENU],
    now: ({ settings: { soldOut } }) => ({ items: { ...soldOut } }),
    /* A patch: what is not named stays as it is, with the time it has been off since. */
    read(value, { settings: { soldOut }, dishes, readAt }) {
      const entries = hasOnly(value, 'items') && isObject(value.items) ? Object.entries(value.items) : [];
      if (!entries.length || entries.length > ITEMS_AT_MOST) return BAD;
      const known = new Set(items(dishes).map((i) => i.id));
      const next = { ...soldOut };
      for (const [id, off] of entries) {
        if (typeof off !== 'boolean' || !known.has(id)) return BAD;
        if (!off) delete next[id];
        else if (!next[id]) next[id] = readAt;
      }
      return next;
    }
  }
};
const NAMES = Object.keys(TOPICS);

/* The whole menu is one more setting, behind doors of its own (round 51, C.3): what is in force
   is the menu that was sent, or index.html's, with the prices and extras of /admin over it. So a
   decision about it rests on all three rows, and accepting one ends the other two (migration
   0014). */
const MENU_TOPIC = {
  key: () => S.MENU,
  restsOn: () => [S.PRICES, S.ADDONS],
  now: (w) => w.menuNow.document,
  read: (value) => (faultsIn(value).length ? BAD : value),
  text: canonicalJson
};
const topicOf = (name) => (name === 'menu' ? MENU_TOPIC : TOPICS[name]);

const keyOf = (mode) => (mode === 'pickup' ? S.PICKUP_HOURS : S.HOURS);
const hoursKey = (w) => keyOf(w.settings.serviceMode);
const standardWeek = (mode) => S.normaliseHours(mode === 'pickup' ? S.pickupHours() : S.defaultHours());
function weekOf(w, mode) {
  const own = S.normaliseHours(parsed(w, keyOf(mode)));
  return { custom: !!own, week: own || standardWeek(mode) };
}

/** Everything that can be ordered, in menu order, a dish's own choices under it. */
function items(dishes) {
  const out = [];
  for (const [id, dish] of dishes) {
    out.push({ id, name: dish.name, category: dish.category || '', parent: null,
      refs: [...(dish.contains || []), ...(dish.unavailableWith || [])] });
    for (const group of dish.groups || []) {
      for (const o of group.options) {
        out.push({ id: `${id}:${o.id}`, name: o.name, category: dish.category || '', parent: id,
          refs: o.unavailableWith || [] });
      }
    }
  }
  return out;
}

const NOTHING = Symbol('nothing readable');
function parsed(w, key) {
  const row = w.rows.get(key);
  if (!row || row.value === null) return null;
  try { return JSON.parse(row.value); } catch { return NOTHING; }
}
/** A row that is there and says nothing this site understands. */
function isCorrupt(w, key) {
  const value = parsed(w, key);
  if (value === NOTHING) return true;
  if (value === null) return (w.rows.get(key)?.value ?? null) !== null;
  if (key === S.HOURS || key === S.PICKUP_HOURS) return !S.normaliseHours(value);
  if (key === S.SOLDOUT) return !isObject(value);
  if (key === S.ADDONS) return !isWholeAddons(value);
  if (key === S.PRICES) return !isObject(value) || Object.keys(S.normalisePrices(value)).length !== Object.keys(value).length;
  if (key === S.MENU) return !!w.settings.menu?.broken;
  return !S.SHAPES[key](value);
}

/** Extras that are read as they were saved, with nothing left out on the way. */
function isWholeAddons(value) {
  const read = S.normaliseAddons(value);
  return !!read && isObject(value.groups) && Object.keys(read.groups).length === Object.keys(value.groups).length;
}

async function world(env, all, readAt) {
  const settings = S.settingsFrom(all);
  // A menu that cannot be read has no dishes to say anything about.
  const data = settings.menu?.broken ? { dishes: new Map(), addonGroups: new Map() } : await menuData(env, settings);
  return {
    rows: new Map(all.map((r) => [r.key, r])),
    settings,
    dishes: effectiveMenu(data, settings.addons).dishes,
    readAt,
    at: Date.parse(readAt)
  };
}

const rowsOf = (name, w) => [topicOf(name).key(w), ...topicOf(name).restsOn(w)];

/** What a change of this topic is decided against: its row and those it rests on, each with how
 *  often it was changed; what applies where there is no row; and for sold-out the menu. */
const stateOf = (name, w) => digest({
  topic: name,
  rows: rowsOf(name, w).map((k) => [k, w.rows.get(k)?.generation ?? 0, w.rows.get(k)?.value ?? null]),
  standard: name === 'sold_out' ? items(w.dishes)
    : name === 'menu' ? [CONTRACT, RENDERER, w.menuNow.file]
      : [CONFIG.service ?? null, CONFIG.hours ?? null]
});

async function look(env, w) {
  const topics = {};
  for (const name of NAMES) {
    const corrupt = isCorrupt(w, TOPICS[name].key(w));
    topics[name] = { state: await stateOf(name, w), corrupt, value: corrupt ? null : TOPICS[name].now(w) };
  }
  const off = effectiveSoldOut(w.dishes, w.settings.soldOut);
  const serves = (type) => {
    if (type === 'delivery' && w.settings.serviceMode === 'pickup') {
      return { open: false, why: 'pickup_only', next: null };
    }
    const said = admissible(w.settings, { type, when: null }, w.at);
    return said.ok ? { open: true, why: null, next: null } : { open: false, why: said.code, next: said.next };
  };
  return {
    timezone: 'Europe/Berlin',
    can: {
      settings: settingsAreOn(env) ? NAMES : [],
      orders: ['delivered', ...(cancelIsOn(env) ? ['cancelled'] : []),
        ...(undoIsOn(env) ? ['retracted'] : []), ...(undoIsOn(env) && cancelIsOn(env) ? ['restored'] : [])]
    },
    // What a guest pressing "order" at this moment would be told, by the rule that tells them.
    serves: { pickup: serves('pickup'), delivery: serves('delivery') },
    topics,
    menu: items(w.dishes).map(({ refs, ...item }) => ({
      ...item,
      offSince: w.settings.soldOut[item.id] || null,
      offBecause: w.settings.soldOut[item.id] ? null : (refs.find((r) => off[r]) || null)
    })),
    readAt: w.readAt
  };
}

/* The receipt of a command, every setting, and the clock, as one read. */
const reading = (db, commandId) => [
  db.prepare('SELECT topic, request_digest, changed, at FROM setting_commands WHERE command_id = ?1').bind(commandId),
  db.prepare(S.SETTINGS_SQL),
  db.prepare(`SELECT ${DB_NOW} AS t`)
];
async function read(env, [receipts, rows, clock], about = null) {
  const w = await world(env, rows.results, clock.results[0].t);
  return { receipt: receipts.results[0] || null, w: about === 'menu' ? await withMenu(env, w) : w };
}

/* The menu in force as a document, beside the rest of the world. */
async function withMenu(env, w) {
  const file = documentFrom(await menuPage(env));
  const { menu, prices, addons } = w.settings;
  const unreadable = [S.MENU, S.PRICES, S.ADDONS].some((key) => isCorrupt(w, key));
  const now = unreadable ? { document: null, unused: [] } : menuInForce(menu ? menu.document : file, prices, addons);
  return { ...w, menuNow: { ...now, unreadable, file: menu ? null : shortDigest(canonicalJson(file)) } };
}

async function menuTold(env, w) {
  const { document, unused, unreadable } = w.menuNow;
  return {
    can: { menu: menuIsOn(env) },
    state: await stateOf('menu', w),
    corrupt: unreadable,
    // "site": the one this website was published with. "sent": one that came from KBOSS.
    source: w.settings.menu ? 'sent' : 'site',
    document,
    // What keeps this menu, as it stands, from being sent back as it is.
    faults: document ? faultsIn(document) : [],
    admin: { prices: Object.keys(w.settings.prices).length > 0, extras: !!w.settings.addons, unused },
    // Marked sold out, by id. A menu that is sent leaves these marks as they are.
    off: Object.keys(w.settings.soldOut).sort(),
    prints: PRINTS,
    limits: LIMITS,
    readAt: w.readAt
  };
}

const receiptJson = (commandId, r) => ({ commandId, topic: r.topic, changed: !!r.changed, at: r.at });

/** How everything stands, and what became of `commandId` if it is named. Writes nothing. */
export async function settingsLook(request, env) {
  const asked = await commandIn(request, { commandId: (v) => v === null || isUuid(v) });
  if (!asked) return refusal(400, 'bad_command', 'The question is not in the agreed form.');
  const { receipt, w } = await read(env, await env.DB.batch(reading(env.DB, asked.commandId || '')));
  return { status: 200, body: { version: 1, outcome: 'look', look: await look(env, w),
    receipt: receipt && receiptJson(asked.commandId, receipt) } };
}

/** The menu in force, what this site can print, and what became of `commandId`. Writes nothing. */
export async function menuLook(request, env) {
  const asked = await commandIn(request, { commandId: (v) => v === null || isUuid(v) });
  if (!asked) return refusal(400, 'bad_command', 'The question is not in the agreed form.');
  const { receipt, w } = await read(env, await env.DB.batch(reading(env.DB, asked.commandId || '')), 'menu');
  return { status: 200, body: { version: 1, outcome: 'look', look: await menuTold(env, w),
    receipt: receipt && receiptJson(asked.commandId, receipt) } };
}

/** A stored value as `now` would tell it, so that "already so" is judged by its effect: an
 *  ended closure and an open till are the same thing. */
function inForce(name, stored, w) {
  if (name === 'menu') return stored;   // it comes with nothing laid over it
  const key = TOPICS[name].key(w);
  const rows = new Map(w.rows).set(key, {
    key, value: stored === null ? null : JSON.stringify(stored), updated_at: null, generation: 0
  });
  return TOPICS[name].now({ ...w, rows, settings: S.settingsFrom([...rows.values()]) });
}

const COMMAND = {
  commandId: isUuid,
  expectedState: (v) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v),
  value: (v) => v === null || isObject(v)
};
/** One change of one topic. The caller has checked the key and the switch. */
export async function changeSetting(request, env) {
  const command = await commandIn(request, {
    ...COMMAND, topic: (v) => typeof v === 'string' && NAMES.includes(v)
  }, MAX_BYTES);
  return command ? change(env, command, look)
    : refusal(400, 'bad_command', 'The command is not in the agreed form.');
}
/** A whole menu in place of the one in force. */
export async function changeMenu(request, env) {
  const command = await commandIn(request, COMMAND, MENU_BYTES);
  return command ? change(env, { ...command, topic: 'menu' }, menuTold)
    : refusal(400, 'bad_command', 'The command is not in the agreed form.');
}

async function change(env, { commandId, topic: name, expectedState, value }, look) {
  const topic = topicOf(name);
  const asked = await digest({ topic: name, expectedState, value });

  /* What this very command did comes first: sent again, it gets its receipt and changes
     nothing, however often the setting was changed since and however long ago it ended. */
  const settled = async ({ receipt, w }) => {
    if (!receipt) return null;
    if (receipt.request_digest !== asked || receipt.topic !== name) {
      return refusal(409, 'command_reused', 'This command was already used for something else.',
        { commandId, receipt: null, look: null });
    }
    return { status: 200, body: { version: 1, outcome: 'applied', commandId,
      receipt: receiptJson(commandId, receipt), look: await look(env, w) } };
  };
  const first = await read(env, await env.DB.batch(reading(env.DB, commandId)), name);
  const before = await settled(first);
  if (before) return before;

  const { w } = first;
  const no = async (code, message, seen = w, facts = {}) => refusal(409, code, message,
    { commandId, receipt: null, look: await look(env, seen), ...facts });
  const changed = (seen) => no('changed', 'The setting changed meanwhile. Nothing was written.', seen);
  const late = (seen) => no('expired', 'That moment has passed. Nothing was written.', seen);
  if (await stateOf(name, w) !== expectedState) return changed(w);

  const keys = rowsOf(name, w);
  const key = keys[0];
  // A row nobody can read may be replaced by a whole new value of its own topic, and is in the
  // way of everything else: a patch on it, or a change that rests on it.
  if (keys.some((k) => isCorrupt(w, k) && (k !== key || name === 'sold_out'))) {
    return no('unreadable', 'A saved setting cannot be read. Nothing was written.');
  }
  const stored = topic.read(value, w);
  if (stored === LATE) return late(w);
  if (stored === BAD) {
    return no('bad_value', 'That value cannot be set. Nothing was written.', w,
      name === 'menu' ? { faults: faultsIn(value) } : {});
  }

  const raw = w.rows.get(key)?.value ?? null;
  const already = !isCorrupt(w, key) && canonical(inForce(name, stored, w)) === canonical(topic.now(w));
  const row = already ? raw : (stored === null ? null : (topic.text || JSON.stringify)(stored));

  /* The receipt is the change (migration 0013), and it is written only while every row the
     decision rests on is still the one just read, and by the database's clock not over. */
  const binds = [commandId, name, key, asked, w.rows.get(key)?.generation ?? 0, already ? 0 : 1, row,
    (!already && stored !== null && topic.ends?.(stored)) || null,
    name === 'menu' && !already && w.menuNow.document ? canonical(w.menuNow.document) : null];
  const asRead = keys.map((k) => {
    const n = binds.push(k, w.rows.get(k)?.generation ?? 0, w.rows.get(k)?.value ?? null);
    return `AND COALESCE((SELECT generation FROM setting_generations WHERE key = ?${n - 2}), 0) = ?${n - 1}
      AND (SELECT value FROM settings WHERE key = ?${n - 2}) IS ?${n}`;
  }).join('\n');
  const results = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO setting_commands (command_id, topic, key, request_digest, generation_before, changed, value, at, replaced)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ${DB_NOW}, ?9
        WHERE NOT EXISTS (SELECT 1 FROM setting_commands WHERE command_id = ?1)
          AND (?8 IS NULL OR ?8 > ${DB_NOW}) ${asRead}`
    ).bind(...binds),
    ...reading(env.DB, commandId)
  ]);
  S.forgetCache(env);

  const after = await read(env, results.slice(1), name);
  const done = await settled(after);
  if (done) return done;
  return await stateOf(name, after.w) !== expectedState ? changed(after.w) : late(after.w);
}
