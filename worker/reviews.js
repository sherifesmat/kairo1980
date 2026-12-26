/* The reviews this site shows, and what KBOSS says about them (KBOSS loop REVIEWS_READY, D).
   ---------------------------------------------------------------------------
   reviews.json is written about once a week by the fetch-reviews workflow. In between, KBOSS
   reads the same listing many times a day through the owner's own access, and says here what
   Google shows now: the rating, the count, and when each review was written that Google no
   longer lists. The newer of the two sources gives the figures; a review that is gone is
   shown by neither.

   Without a word from KBOSS, or without the database, the file is served as it is. */

import { commandIn, refusal } from './commands.js';

const MAX_BYTES = 4096;
/** Later than this is a clock that is wrong, not a reading. */
const AHEAD_MS = 2 * 60 * 1000;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const SECOND = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

const SAID = {
  rating: (v) => typeof v === 'number' && v >= 1 && v <= 5,
  total: (v) => Number.isInteger(v) && v > 0 && v < 1000000,
  readAt: (v) => typeof v === 'string' && INSTANT.test(v) && !Number.isNaN(Date.parse(v))
    && Date.parse(v) <= Date.now() + AHEAD_MS,
  gone: (v) => Array.isArray(v) && v.length <= 50 && v.every((g) => typeof g === 'string' && SECOND.test(g))
};

/** What Google says now, from KBOSS. The caller has checked the key. An older word than the one
 *  here changes nothing and is no fault: the newer one stands. */
export async function reviewsTold(request, env) {
  const said = await commandIn(request, SAID, MAX_BYTES);
  if (!said) return refusal(400, 'bad_command', 'The command is not in the agreed form.');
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
  const reviews = (file.reviews || []).filter((r) => !gone.has(String(r.publishTime || '').slice(0, 19)));
  const newer = !file.lastUpdated || Date.parse(told.read_at) > Date.parse(file.lastUpdated);
  return newer
    ? { ...file, lastUpdated: told.read_at, rating: told.rating, totalRatings: told.total, reviews }
    : { ...file, reviews };
}

/** `/reviews.json`, as the page asks for it. */
export async function reviewsFile(request, env) {
  const plain = new Request(new URL('/reviews.json', request.url));
  const response = await env.ASSETS.fetch(plain);
  if (!response.ok) return response;
  const text = await response.text();
  let body = text;
  try {
    const told = await env.DB.prepare('SELECT read_at, rating, total, gone FROM reviews_told WHERE id = 1').first();
    body = JSON.stringify(reviewsNow(JSON.parse(text), told));
  } catch (err) {
    console.error('reviews: served as published', err && err.message);
  }
  const out = new Response(body, { status: 200, headers: response.headers });
  // The body no longer matches the file's own length or hash.
  for (const name of ['etag', 'content-length', 'last-modified']) out.headers.delete(name);
  out.headers.set('Cache-Control', 'no-cache');
  return out;
}
