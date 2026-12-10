/* A date on Berlin's calendar, `days` after the Berlin date of the instant `at`
   (DELIVERY_PRICING DP-26-03).

   The restaurant's closures and opening hours are Berlin's. A test that picks
   "tomorrow" from the browser's or the machine's own clock picks a different
   day for an hour or two around midnight whenever that clock is not Berlin's,
   and a mandatory gate test did exactly that: it failed every night between
   23:30 and 01:00 Berlin on a UTC machine. No dependencies, so the arithmetic
   can be checked on its own (tests/unit/berlin-dates.test.js). */

export function berlinDay(at) {
  return new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
}

export function berlinDate(at, days) {
  const [y, m, d] = berlinDay(at).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/* The last Berlin day a closure "until HH:MM today" can reach from `at`: today
   if that time is still ahead, otherwise tomorrow (it rolls over). */
export function closureEndDay(at, untilTime) {
  const hm = new Date(at).toLocaleTimeString('en-GB', { timeZone: 'Europe/Berlin', hour12: false }).slice(0, 5);
  return hm < untilTime ? berlinDate(at, 0) : berlinDate(at, 1);
}

/* The first Berlin date at least `days` after the Berlin date of `at` on which
   the week `week` (config.js `hours.days`) is open at `time`. A scheduled order
   on a closed day is refused by the server (PO-21), so "two days out" alone is
   wrong once a week: on Saturday it lands on Monday. */
export function firstOpenDate(at, days, week, time) {
  const keys = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
  for (let k = days; k < days + 7; k++) {
    const iso = berlinDate(at, k);
    const day = week[keys[new Date(iso + 'T12:00:00Z').getUTCDay()]];
    if (!day || day.closed) continue;
    const open = [day.lunch, day.evening].filter(Boolean)
      .some(([from, to]) => from <= time && time < to);
    if (open) return iso;
  }
  throw new Error(`no day open at ${time} in the week after ${berlinDate(at, days)}`);
}
