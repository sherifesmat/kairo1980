/* The reviews this site shows, and what KBOSS says about them (KBOSS loop REVIEWS_READY, D).
   ---------------------------------------------------------------------------
   reviews.json is written about once a week by the fetch-reviews workflow. In between, KBOSS
   reads the same listing many times a day through the owner's own access, and says here what
   Google shows now: the rating, the count, and when each review was written that Google no
   longer lists. The newer of the two sources gives the figures; a review that is gone is
   shown by neither.

   Before KBOSS has ever said anything the file is served as it is. When what it said cannot be
   looked up, neither texts nor figures are served: the file alone may show somebody whose
   review was taken down. */

import { commandIn, refusal } from './commands.js';

/** This restaurant, as Google Maps names it. The same as in fetch-reviews.js. */
export const PLACE_ID = 'ChIJdwpqXHy5l0cRyzEKo1_yYRE';

const MAX_GONE = 1000;
const MAX_BYTES = 40000;
/** Later than this is a clock that is wrong, not a reading. */
const AHEAD_MS = 2 * 60 * 1000;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** A review is known by the moment it was written, to the millionth of a second: this site's
 *  door to Google tells billionths, KBOSS's tells millionths, of the same moment. */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const WRITTEN = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z$/;

const SAID = {
  placeId: (v) => typeof v === 'string' && /^[\w-]{10,200}$/.test(v),
  rating: (v) => v === null || (typeof v === 'number' && v >= 1 && v <= 5),
  total: (v) => Number.isInteger(v) && v >= 0 && v < 1000000,
  readAt: (v) => typeof v === 'string' && INSTANT.test(v) && !Number.isNaN(Date.parse(v))
    && Date.parse(v) <= Date.now() + AHEAD_MS,
  gone: (v) => Array.isArray(v) && v.length <= MAX_GONE && v.every((g) => typeof g === 'string' && MOMENT.test(g))
};

const writtenAt = (time) => {
  const found = WRITTEN.exec(String(time || ''));
  return found && `${found[1]}.${(found[2] || '').padEnd(6, '0').slice(0, 6)}`;
};

/** What Google says now, from KBOSS. The caller has checked the key. An older word than the one
 *  here changes nothing and is no fault: the newer one stands. */
export async function reviewsTold(request, env) {
  const said = await commandIn(request, SAID, MAX_BYTES);
  // No rating is what a restaurant without reviews has, and only that one.
  if (!said || (said.rating === null) !== (said.total === 0)) return refusal(400, 'bad_command', 'The command is not in the agreed form.');
  if (said.placeId !== PLACE_ID) return refusal(409, 'other_place', 'These are the reviews of another place.');
  await env.DB.prepare(
    `INSERT INTO reviews_told (id, read_at, rating, total, gone) VALUES (1, ?1, ?2, ?3, ?4)
     ON CONFLICT (id) DO UPDATE SET read_at = excluded.read_at, rating = excluded.rating,
       total = excluded.total, gone = excluded.gone
     WHERE excluded.read_at > reviews_told.read_at`
  ).bind(said.readAt, said.rating, said.total, JSON.stringify(said.gone)).run();
  return { status: 200, body: { version: 1, outcome: 'applied' } };
}

/** The file with what was told laid over it. */
export function reviewsNow(file, told) {
  if (!told) return file;
  const gone = new Set(JSON.parse(told.gone));
  // One whose moment cannot be read cannot be told from one that is gone.
  const still = (r) => { const at = writtenAt(r.publishTime); return at ? !gone.has(at) : gone.size === 0; };
  const reviews = (file.reviews || []).filter(still);
  const newer = !file.lastUpdated || Date.parse(told.read_at) > Date.parse(file.lastUpdated);
  return newer
    ? { ...file, lastUpdated: told.read_at, rating: told.rating, totalRatings: told.total,
      // None at all: then no card either, whether or not it is already sure which one went.
      reviews: told.total === 0 ? [] : reviews }
    : { ...file, reviews };
}

/** `/reviews.json`, as the page asks for it. */
export async function reviewsFile(request, env) {
  const plain = new Request(new URL('/reviews.json', request.url));
  const response = await env.ASSETS.fetch(plain);
  if (!response.ok) return response;
  const text = await response.text();
  let body = JSON.stringify({ lastUpdated: null, rating: null, totalRatings: null, reviews: [] });
  try {
    const told = await env.DB.prepare('SELECT read_at, rating, total, gone FROM reviews_told WHERE id = 1').first();
    body = JSON.stringify(reviewsNow(JSON.parse(text), told));
  } catch (err) {
    console.error('reviews: withheld', err && err.message);
  }
  const out = new Response(body, { status: 200, headers: response.headers });
  // The body no longer matches the file's own length or hash.
  for (const name of ['etag', 'content-length', 'last-modified']) out.headers.delete(name);
  out.headers.set('Cache-Control', 'no-cache');
  return out;
}
