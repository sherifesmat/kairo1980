/* Which celebration a banner is dressed for.
   ---------------------------------------------------------------------------
   The holiday band carries two dates; this says what they are the dates OF, so that the page can
   dress it (festive.js). The restaurant may name the occasion at /admin. Where it did not, or where
   the dates came from KBOSS, which knows only the dates, the calendar answers.

   Nothing here opens or closes anything: a wrong guess is a wrong picture, never a lost order. */

export const OCCASIONS = [
  ['christmas', 'Christmas'],
  ['newyear', 'New Year'],
  ['ramadan', 'Ramadan'],
  ['eid', 'Eid (al-Fitr and al-Adha)'],
  ['easter', 'Easter'],
  ['summer', 'Summer holiday'],
  ['party', 'A celebration of our own'],
  ['simple', 'No pictures: the plain band']
];
const KNOWN = new Set(OCCASIONS.map(([id]) => id));

/** One of the ids above, or null for "let the calendar choose". */
export const occasion = (value) => (KNOWN.has(value) ? value : null);

const DAY = 86400000;
const noon = (iso) => Date.parse(iso + 'T12:00:00Z');

/** Easter Sunday of a year, at noon UTC (Gauss, in the form of Meeus/Jones/Butcher). */
export function easterSunday(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  return Date.UTC(year, month - 1, ((h + l - 7 * m + 114) % 31) + 1, 12);
}

let hijri;
/* The month and day of the Umm al-Qura calendar. A calculated one: the sighting of the moon can be a
   day off it, which is why /admin lets the occasion be named. */
function islamic(ms) {
  try {
    hijri = hijri || new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn',
      { timeZone: 'UTC', month: 'numeric', day: 'numeric' });
    const parts = hijri.formatToParts(new Date(ms));
    const get = (type) => Number((parts.find((p) => p.type === type) || {}).value);
    return { month: get('month'), day: get('day') };
  } catch { return { month: 0, day: 0 }; }
}

function onDay(ms) {
  const date = new Date(ms);
  const month = date.getUTCMonth() + 1, day = date.getUTCDate();
  if (month === 12 && day <= 26) return 'christmas';
  if (month === 12 || (month === 1 && day <= 6)) return 'newyear';
  const fromEaster = Math.round((ms - easterSunday(date.getUTCFullYear())) / DAY);
  if (fromEaster >= -2 && fromEaster <= 1) return 'easter';
  const moon = islamic(ms);
  if (moon.month === 9) return 'ramadan';
  if ((moon.month === 10 && moon.day <= 3) || (moon.month === 12 && moon.day >= 10 && moon.day <= 13)) return 'eid';
  if (month === 7 || month === 8) return 'summer';
  return null;
}

/** The occasion of `from` up to and not including `until`: the first the calendar knows. */
export function occasionOf(from, until) {
  for (let ms = noon(from), end = noon(until), n = 0; ms < end && n < 100; ms += DAY, n++) {
    const hit = onDay(ms);
    if (hit) return hit;
  }
  return 'simple';
}
