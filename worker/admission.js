/* May this order be cooked at the moment it asks for?
   ---------------------------------------------------------------------------
   The one server-side answer (KBOSS loop WEBSITE_AFTER_HOURS, Agreed 1).

   On 03.12.2026 an "as soon as possible" order was recorded at 21:01:23 on a
   Thursday that closes at 21:00. The Worker refused orders only while the
   ordering switch or a holiday was on; the weekly hours, tonight's extension
   and the delivery shift were read in the browser alone, and a tab opened at
   20:50 still believed it was open. This module is the server's own reading
   of the same settings, so a stale or hand-made page cannot place an order the
   restaurant is not open to cook.

   Rules, each one agreed:
   - every window is START-INCLUSIVE, END-EXCLUSIVE, as real instants: on a
     day closing at 21:00, 20:59:59 is open and 21:00:00 is not. No last-order
     cutoff (H);
   - `when` absent or null means as soon as possible, i.e. `now`; a `when` that
     is present but not a real Berlin wall-clock moment is `invalid_when` and is
     never read as "as soon as possible";
   - a scheduled moment must be strictly in the future, inside an opening window
     on its own date, with a driver out for a delivery, outside a holiday and
     past a closure the owner set;
   - settings that could not be read, or a saved week that does not parse,
     refuse every new order (`ordering_unavailable`). Never a guess that opens.

   Pure: the settings and `now` are passed in. The routes read the settings
   fresh, take `now` once (`t0`) and ask here. */

import { dayOf, timeOf, instantOf } from './berlin.js';
import { normaliseHoliday } from './settings.js';

const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ZONE = 'Europe/Berlin';

/* Every refusal the route returns BEFORE anything is written. The browser
   treats exactly these (and the pricing refusals) as "not placed"; anything
   else is an unknown outcome (Agreed 6). Exported so a test holds the page's
   copy to this one. */
export const ADMISSION_REFUSALS = Object.freeze([
  'ordering_closed_now', 'outside_hours', 'ordering_unavailable', 'invalid_when'
]);

const STATUS = {
  ordering_closed_now: 409, outside_hours: 409, ordering_unavailable: 503, invalid_when: 400
};

const refuse = (code, next = null) => ({ ok: false, code, status: STATUS[code], next });

/** Seconds since Berlin midnight at an instant. */
function wallSeconds(at) {
  const t = new Date(at).toLocaleTimeString('sv-SE', {
    timeZone: ZONE, hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const [h, m, s] = t.split(':').map(Number);
  return h * 3600 + m * 60 + s;
}

const minutes = (hhmm) => {
  const [h, m] = String(hhmm).split(':').map(Number);
  return h * 60 + m;
};

function dayKey(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return DAY_KEYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7];
}

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The opening windows of one date, touching windows merged, as [from, to)
 *  in minutes. Mirrors slotsFor() in order.js. */
function windowsOn(hours, iso) {
  const day = ((hours && hours.days) || {})[dayKey(iso)];
  if (!day || day.closed) return [];
  const out = [];
  for (const w of [day.lunch, day.evening]) {
    if (!w) continue;
    const last = out[out.length - 1];
    if (last && last[1] === minutes(w[0])) last[1] = minutes(w[1]);
    else out.push([minutes(w[0]), minutes(w[1])]);
  }
  return out;
}

/** When a driver starts on the date of instant `at`: 'HH:MM', '' for the whole
 *  opening, or null for no driver. Today's moved shift applies until it lapses;
 *  the standing `deliveryFrom` otherwise. Pickup-only mode has no driver. */
function driverFrom(settings, at) {
  const hours = settings.hours || {};
  if (hours.pickupOnly) return null;
  const shift = settings.deliveryShift;
  if (shift && at < Date.parse(shift.until)) return shift.from;
  const from = String(hours.deliveryFrom || '');
  return TIME.test(from) ? from : '';
}

/** Inside tonight's extension, as real instants, end exclusive. */
function inExtension(settings, at) {
  const ext = settings.extension;
  if (!ext) return false;
  const from = Date.parse(ext.from);
  const until = Date.parse(ext.until);
  return Number.isFinite(until) && at < until && (!Number.isFinite(from) || at >= from);
}

/** Is the kitchen open, for this order type, at instant `at`? Holidays and
 *  the switch are asked by the caller; this is the week, the extension and the
 *  driver. */
function servesAt(settings, type, at) {
  const iso = dayOf(at);
  const sec = wallSeconds(at);
  const inWeek = windowsOn(settings.hours, iso).some(([a, b]) => sec >= a * 60 && sec < b * 60);
  const open = inWeek || inExtension(settings, at);
  if (!open) return false;
  if (type !== 'delivery') return true;

  const from = driverFrom(settings, at);
  if (from === null) return false;
  // A driver works from `from` to the end of whatever is open: the week's
  // window or an extension past it. Before the shift starts it is collection.
  // An extension running past midnight is the same evening's driver, as
  // deliversAt() in order.js reads it.
  return from === '' || sec >= minutes(from) * 60 || (!inWeek && sec < 6 * 3600);
}

/** The manual switch alone (the holiday is asked by date). Its own normalised
 *  shape: `{ open, resumesAt }`. */
function switchClosedAt(settings, at) {
  const o = settings.ordering;
  if (!o || o.open !== false) return false;
  const resumes = Date.parse(o.resumesAt);
  return !Number.isFinite(resumes) || at < resumes;
}

function holidayOn(settings, iso, now) {
  const h = normaliseHoliday(settings.holiday, dayOf(now));
  return !!h && iso >= h.from && iso < h.until;
}

/** A Berlin wall clock as one unambiguous instant, or NaN. The spring gap
 *  (02:xx that never happens) and the autumn repeat (02:xx that happens twice)
 *  are both refused: the restaurant is shut then anyway, and guessing which
 *  02:30 was meant is not worth a wrong order. */
export function exactInstant(date, time) {
  if (!DATE.test(date) || !TIME.test(time)) return NaN;
  const [y, m, d] = date.split('-').map(Number);
  const real = new Date(Date.UTC(y, m - 1, d));
  if (real.getUTCFullYear() !== y || real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return NaN;
  const at = instantOf(date, time);
  if (!Number.isFinite(at) || dayOf(at) !== date || timeOf(at) !== time) return NaN;
  for (const other of [at - 3600000, at + 3600000]) {
    if (dayOf(other) === date && timeOf(other) === time) return NaN;
  }
  return at;
}

/** Everything about the moment except "is it now or later". */
function admitsMoment(settings, type, at, now) {
  if (switchClosedAt(settings, at)) return false;
  if (holidayOn(settings, dayOf(at), now)) return false;
  return servesAt(settings, type, at);
}

/** The first moment from `now` this order type could be served: a window's
 *  start (or the driver's) on one of the next 14 days, or the end of a closure.
 *  `null` when nothing in a fortnight is open. */
export function nextOpening(settings, type, now) {
  const candidates = [];
  const today = dayOf(now);
  for (let i = 0; i < 15; i += 1) {
    const iso = addDays(today, i);
    for (const [a] of windowsOn(settings.hours, iso)) {
      const start = `${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
      candidates.push(exactInstant(iso, start));
    }
    const from = TIME.test(String((settings.hours || {}).deliveryFrom || ''))
      ? settings.hours.deliveryFrom : null;
    if (type === 'delivery' && from) candidates.push(exactInstant(iso, from));
  }
  if (settings.deliveryShift && settings.deliveryShift.from) {
    candidates.push(exactInstant(today, settings.deliveryShift.from));
  }
  if (settings.ordering && settings.ordering.open === false) {
    candidates.push(Math.ceil(Date.parse(settings.ordering.resumesAt) / 60000) * 60000);
  }
  const next = candidates
    .filter((at) => Number.isFinite(at) && at > now)
    .sort((a, b) => a - b)
    .find((at) => admitsMoment(settings, type, at, now));
  return next === undefined ? null : { date: dayOf(next), time: timeOf(next) };
}

/**
 * @param settings  readSettings() read fresh for this decision
 * @param order     { type: 'pickup' | 'delivery', when: null | { date, time } }
 * @param now       t0, epoch ms
 * @returns { ok: true, at } | { ok: false, code, status, next }
 */
export function admissible(settings, order, now) {
  if (!settings || settings.unreadable || settings.corrupt) return refuse('ordering_unavailable');
  const type = order && order.type === 'pickup' ? 'pickup' : 'delivery';
  const when = order ? order.when : null;
  /* A delivery (or an order of no known type) in pickup-only mode is not a
     question of hours: pricing.js refuses it with its own code before anything
     is written or charged, and the page says why. */
  if (type === 'delivery' && settings.hours && settings.hours.pickupOnly) return { ok: true, at: now };

  if (when === undefined || when === null) {
    if (admitsMoment(settings, type, now, now)) return { ok: true, at: now };
    return refuse('ordering_closed_now', nextOpening(settings, type, now));
  }

  if (typeof when !== 'object' || Array.isArray(when)) return refuse('invalid_when');
  const at = exactInstant(String(when.date || ''), String(when.time || ''));
  if (!Number.isFinite(at)) return refuse('invalid_when');
  if (at <= now || !admitsMoment(settings, type, at, now)) {
    return refuse('outside_hours', nextOpening(settings, type, now));
  }
  return { ok: true, at };
}

