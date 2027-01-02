/* The dated bands, decided before the page is sent.
   ---------------------------------------------------------------------------
   order.js shows and hides the announcement bands by the clock. A reader that
   runs no script was left with the markup as it was published: every band at
   once, each `hidden`, with whatever dates somebody had last typed as a
   fallback. In January 2027 that was a September closure, a New Year offer
   that had ended and a festival that had been over since September.

   So the same verdict is reached here. The band that is up is sent visible,
   with its dates written from the settings. A band that is not up says nothing
   at all: its templates stay in the data-* attributes, where order.js finds
   them the minute its day comes.

   The rules are renderBands()'s in order.js, by the same order of precedence
   and from the same settings and config.js. tests/e2e/menu-guide.spec.js holds
   the two together: what is sent is what the page says once it has run. */

import { CONFIG } from './site-data.js';
import { matchingClose } from './service-mode.js';
import { dayOf } from './berlin.js';

const within = (today, block) => !!(block && block.from && block.until && today >= block.from && today < block.until);

const dayMonth = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ''))
  ? new Intl.DateTimeFormat('de-DE', { timeZone: 'UTC', day: 'numeric', month: 'long' })
    .format(new Date(iso + 'T12:00:00Z'))
  : '');
const dayBefore = (iso) => {
  const ms = Date.parse(String(iso || '') + 'T12:00:00Z');
  return Number.isNaN(ms) ? '' : new Date(ms - 86400000).toISOString().slice(0, 10);
};

/** Which bands are up at `now`, and the figures their copy is filled with. */
export function bandsAt(settings, now = Date.now()) {
  const today = dayOf(now);
  const order = CONFIG.order || {};
  const code = order.closureCode || {};
  const season = order.seasonOffer || {};
  const away = settings.holiday || {};

  // Announced from the moment it is saved until the day we are back.
  const holiday = !!(away.from && away.until && today < away.until);
  const seasonOn = !holiday && within(today, season);
  const greeting = !holiday && !seasonOn && within(today, settings.celebration);
  const event = !holiday && !seasonOn && !greeting
    && !!(CONFIG.event || {}).enabled && within(today, CONFIG.event);

  return {
    up: {
      holiday,
      'closure-code': holiday && within(today, away) && within(today, code),
      'season-offer': seasonOn,
      celebration: greeting,
      event,
      business: !!(CONFIG.business || {}).enabled && !holiday && !seasonOn && !greeting && !event
    },
    values: {
      holidayFrom: dayMonth(away.from),
      holidayTo: dayMonth(dayBefore(away.until)),
      holidayBack: dayMonth(away.until),
      closureCode: code.code,
      closureCodeTo: dayMonth(dayBefore([code.until, away.until].filter(Boolean).sort()[0])),
      closurePercent: code.percent,
      seasonPercent: season.percent,
      seasonCode: season.code,
      ringDistanceKm: (CONFIG.event || {}).ringDistanceKm
    }
  };
}

const OPENING = '<(a|div)\\b[^>]*\\bdata-requires="NAME"[^>]*>';
const TEXT = /(<[a-z]+\b[^>]*\bclass="(?:[^"]*\s)?t(?:\s[^"]*)?"[^>]*>)([^<]*)/g;

export function withBands(html, settings, now = Date.now()) {
  const { up, values } = bandsAt(settings, now);
  // A template is attribute text already, so it is written out as it stands.
  const say = (tag, on) => {
    if (!on) return '';
    const template = (/\sdata-de="([^"]*)"/.exec(tag) || [])[1] || '';
    return template.replace(/\{(\w+)\}/g, (whole, key) => (values[key] == null ? whole : String(values[key])));
  };

  let out = html;
  // `holiday` comes before `closure-code`, which stands inside it and has the last word on itself.
  for (const [name, on] of Object.entries(up)) {
    const m = new RegExp(OPENING.replace('NAME', name)).exec(out);
    // data-requires="business" is also on a nav entry and a section: only the band is meant.
    if (!m || (name === 'business' && !/\sclass="announce"/.test(m[0]))) continue;
    const end = matchingClose(out, m[1], m.index + m[0].length);
    if (end < 0) continue;

    const tag = m[0].replace(/\shidden(?=[\s>])/, '');
    let band = (on ? tag : tag.replace(/>$/, ' hidden>')) + out.slice(m.index + m[0].length, end);
    // The standing offer has no date to go stale, and keeps its words.
    if (name !== 'business') band = band.replace(TEXT, (whole, open) => open + say(open, on));
    out = out.slice(0, m.index) + band + out.slice(end);
  }
  return out;
}
