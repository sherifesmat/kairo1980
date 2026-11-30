/* PO-17, once: the 30 orders taken before the Delivered button, marked as the owner said.
   ---------------------------------------------------------------------------
   The owner said on 29 November 2026 that every website order until then was delivered
   or handed over. This page writes exactly that, for exactly the frozen set he approved
   (po17-manifest.js), and nothing else. It is behind the admin login like every page here,
   and it does nothing at all once it has been done.

   It reads before it writes, and says which of three states the orders are in:

     initial  -- all 30 exist with the manifest's exact type and placing time, none is
                 cancelled or marked, and the excluded order is still cancelled. Only then
                 is the button offered.
     applied  -- the receipt exists AND checks out: the expected count, the approved digest,
                 the account, and exactly the 30 confirm events under this operation.
                 Nothing is written, ever again -- even if an order has since been taken
                 back by hand: that later word is the owner's, and wins.
     drifted  -- anything else, including a receipt that does not check out. Nothing is
                 written, and every difference is listed.

   The write is ONE D1 batch, which D1 runs as one transaction: 30 event inserts, each
   guarded on the revision just read and on the order's exact type and placing time, and
   last a receipt whose CHECK requires `applied = expected`. `applied` is the number of
   distinct manifest orders confirmed under this operation by the bulk source -- or -1 if
   the excluded order is no longer exactly as it was read. So an order that changed between
   the read and the write, or the excluded order put back meanwhile, fails the CHECK, and
   the whole batch -- every one of the 30 -- is rolled back. Never 29. */

import { layout, esc, newNonce, adminHeaders } from './pages.js';
import { fromOurOwnPage, transitionStatement, ACTOR, DB_NOW } from './fulfilment.js';
import { OPERATION, DIGEST, EXCLUDED_ORDERS, ORDERS } from './po17-manifest.js';

const enc = new TextEncoder();
const SOURCE = 'owner_bulk_po17';

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** SQLite's `datetime('now')` carries no zone; it is UTC. */
const instant = (stored) => {
  const text = String(stored || '');
  return Date.parse(/[Zz]|[+-]\d{2}:?\d{2}$/.test(text) ? text : text.replace(' ', 'T') + 'Z');
};

const IDS = ORDERS.map(([id]) => id);
const MARKS = IDS.map((_, i) => `?${i + 1}`).join(',');

/** Whether the receipt and the events it stands for are exactly what PO-17 wrote. */
async function receiptHolds(env, receipt) {
  const problems = [];
  if (receipt.expected !== ORDERS.length || receipt.applied !== ORDERS.length) problems.push('the receipt counts another number of orders');
  if (receipt.digest !== DIGEST) problems.push('the receipt names another digest');
  if (receipt.actor !== ACTOR) problems.push('the receipt names another account');
  const { results } = await env.DB.prepare(
    'SELECT order_id, action, source FROM order_events WHERE operation = ?1'
  ).bind(OPERATION).all();
  const confirmed = new Set(results.filter((e) => e.action === 'confirm' && e.source === SOURCE).map((e) => e.order_id));
  if (results.length !== ORDERS.length || confirmed.size !== ORDERS.length || IDS.some((id) => !confirmed.has(id))) {
    problems.push('the events under this operation are not exactly the 30 orders');
  }
  return problems;
}

/** Where the 30 orders stand now, and whether the write may run. Writes nothing. */
export async function preflight(env) {
  const problems = [];
  if (new Set(IDS).size !== IDS.length || IDS.length !== 30) problems.push('the manifest does not hold 30 distinct orders');
  if (await sha256Hex([...IDS].sort().join('\n')) !== DIGEST) problems.push('the manifest no longer matches its approved digest');

  const receipt = await env.DB.prepare('SELECT * FROM operation_receipts WHERE operation = ?1')
    .bind(OPERATION).first();
  if (receipt) {
    // Applied only when nothing at all is wrong: a manifest that no longer matches its
    // digest is drift even beside a receipt that checks out (KBOSS R48 (5) O6).
    const wrong = [...problems, ...(await receiptHolds(env, receipt))];
    return wrong.length
      ? { state: 'drifted', receipt, problems: wrong, rows: [] }
      : { state: 'applied', receipt, problems: [], rows: [] };
  }

  const { results } = await env.DB.prepare(
    `SELECT id, order_type, created_at, cancelled_at, fulfilment_source, revision
       FROM orders WHERE id IN (${MARKS})`
  ).bind(...IDS).all();
  const byId = new Map(results.map((r) => [r.id, r]));

  for (const [id, type, placedAt] of ORDERS) {
    const row = byId.get(id);
    if (!row) { problems.push(`${id}: not on the site`); continue; }
    if (row.order_type !== type) problems.push(`${id}: is ${row.order_type}, the manifest says ${type}`);
    if (instant(row.created_at) !== Date.parse(placedAt)) problems.push(`${id}: placed at another time than the manifest says`);
    if (row.cancelled_at) problems.push(`${id}: has been marked as not taken`);
    if (row.fulfilment_source) problems.push(`${id}: is already marked as delivered`);
  }
  // Events under this operation with no receipt: something wrote part of it. Never added to.
  if (await operationEvents(env)) problems.push('events of this operation exist without its receipt');
  const excluded = [];
  for (const [id, type, placedAt] of EXCLUDED_ORDERS) {
    const left = await env.DB.prepare(
      'SELECT id, order_type, created_at, cancelled_at, revision FROM orders WHERE id = ?1'
    ).bind(id).first();
    if (!left) { problems.push(`${id}: the excluded order is not on the site`); continue; }
    if (left.order_type !== type) problems.push(`${id}: the excluded order is ${left.order_type}, the manifest says ${type}`);
    if (instant(left.created_at) !== Date.parse(placedAt)) problems.push(`${id}: the excluded order was placed at another time than the manifest says`);
    if (!left.cancelled_at) problems.push(`${id}: was left out as cancelled, and is not cancelled now`);
    else excluded.push(left);
  }
  return { state: problems.length ? 'drifted' : 'initial', problems, rows: results, excluded };
}

/** Whether anything of the operation is on the site: its receipt and its events, read
 *  in ONE statement, so a commit can never fall between the two reads (KBOSS R48 (5) O6). */
async function traces(env) {
  const row = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM operation_receipts WHERE operation = ?1) AS receipts,
            (SELECT count(*) FROM order_events WHERE operation = ?1) AS events`
  ).bind(OPERATION).first();
  if (!row) throw new Error('the database answered nothing');
  return { receipts: Number(row.receipts), events: Number(row.events) };
}

/** How many events name this operation, receipt or not. */
async function operationEvents(env) {
  const row = await env.DB.prepare('SELECT count(*) AS n FROM order_events WHERE operation = ?1')
    .bind(OPERATION).first();
  return row?.n ?? 0;
}

/** The exact orders' current state, read again after a write: never a global count. */
async function readback(env) {
  const { results } = await env.DB.prepare(
    `SELECT count(*) AS n FROM orders WHERE id IN (${MARKS}) AND fulfilment_source = '${SOURCE}'`
  ).bind(...IDS).all();
  return results[0]?.n ?? 0;
}

/* What the page may say after a write. Each needs its own evidence (KBOSS R48 (4) O6):

     written     -- the receipt exists and checks out (`applied`).
     not written -- read again: no receipt, and not one event of the operation.
     unknown     -- anything else, including a read that failed. The button is not offered
                    in that answer, and the owner is told to stop. Nothing durable holds the
                    page shut: reopening it reads the database afresh, and it offers the
                    button again only when not one trace of the operation is there -- which is
                    exactly when nothing was written, so pressing then cannot write twice.

     A receipt that checks out with a readback that fails is still written: what was done
     is known, how many are marked now is not.

   Every read goes to the primary database: the Worker uses `env.DB` without a read-replica
   session, so what it reads is what was committed. */
const UNKNOWN = 'Whether the write happened is not known. Stop here and do not press again. '
  + 'Open this page again later: it reads the database afresh, and offers the button only if not '
  + 'one trace of this operation is there.';

async function outcome(env, conflict) {
  let after;
  try {
    after = await preflight(env);
    if (after.state === 'applied') {
      let marked = null;
      try { marked = await readback(env); } catch { /* applied is known; the count is not */ }
      return { ...after, written: true, marked };
    }
    const seen = await traces(env);
    if (seen.receipts === 0 && seen.events === 0) {
      return {
        ...after,
        written: false,
        error: conflict
          ? 'An order changed while this ran. Nothing was written.'
          : 'The write did not complete, and nothing of it is on the site. It was not retried.'
      };
    }
  } catch {
    after = { problems: ['the database could not be read after the write'], rows: [] };
  }
  return { ...after, state: 'unknown', written: null, error: UNKNOWN };
}

/** The write. Runs only from `initial`; returns what it found and what it did. */
export async function apply(env) {
  const found = await preflight(env);
  if (found.state !== 'initial') return { ...found, written: false };

  const statements = found.rows.map((row) => transitionStatement(env.DB, {
    id: row.id, revision: row.revision, action: 'confirm', source: SOURCE,
    operation: OPERATION, also: [['order_type', row.order_type], ['created_at', row.created_at]]
  }));
  // The excluded order exactly as read: still cancelled, at the same revision, with the
  // same type and placing time.
  const base = 2 + IDS.length;
  const stillExcluded = found.excluded
    .map((_, i) => `EXISTS (SELECT 1 FROM orders WHERE id = ?${base + 4 * i + 1}
                              AND revision = ?${base + 4 * i + 2} AND order_type = ?${base + 4 * i + 3}
                              AND created_at = ?${base + 4 * i + 4} AND cancelled_at IS NOT NULL)`)
    .join(' AND ') || '0';
  // Exactly the 30 manifest orders confirmed by the bulk source, and not one other event
  // under this operation -- counted inside the same transaction, so an orphan event can
  // never be found only after the commit.
  const ids = IDS.map((_, i) => `?${3 + i}`).join(',');
  statements.push(env.DB.prepare(
    `INSERT INTO operation_receipts (operation, expected, applied, digest, actor, at)
     SELECT ?1, ${ORDERS.length},
            CASE WHEN ${stillExcluded}
                  AND (SELECT count(*) FROM order_events WHERE operation = ?1) = ${ORDERS.length}
                 THEN (SELECT count(DISTINCT order_id) FROM order_events
                        WHERE operation = ?1 AND action = 'confirm' AND source = '${SOURCE}'
                          AND order_id IN (${ids}))
                 ELSE -1 END,
            ?2, '${ACTOR}', ${DB_NOW}`
  ).bind(OPERATION, DIGEST, ...IDS,
    ...found.excluded.flatMap((e) => [e.id, e.revision, e.order_type, e.created_at])));

  try {
    await env.DB.batch(statements);
  } catch (error) {
    // Never guessed, and never retried: what the database holds now says what happened.
    return outcome(env, /applied = expected|cannot make that change/.test(String(error?.message || error)));
  }
  const done = await outcome(env, false);
  // The batch committed, so "nothing was written" can never be the answer here.
  return done.written === true ? done : { ...done, state: 'unknown', written: null, error: UNKNOWN };
}

export async function page(request, env) {
  return render(await preflight(env));
}

export async function save(request, env, url) {
  if (!fromOurOwnPage(request, url)) {
    return new Response('This form can only be sent from the admin pages.', { status: 403 });
  }
  const form = await request.formData();
  // The owner confirms the digest he approved, not merely a button.
  if (String(form.get('digest') || '') !== DIGEST) return render(await preflight(env), 'The digest did not match. Nothing was written.');
  const result = await apply(env);
  const done = result.marked === null
    ? 'Done: the receipt checks out. How many of the 30 are marked now could not be read.'
    : `Done: ${result.marked} of the 30 orders are marked as delivered.`;
  return render(result, result.error || (result.written ? done : null));
}

function render(found, message = null) {
  const nonce = newNonce();
  const state = {
    initial: 'Ready. All 30 orders are as the manifest says.',
    applied: `Already done${found.receipt ? ` on ${esc(found.receipt.at)}` : ''}. Nothing more will be written.`,
    drifted: 'Not ready. Nothing will be written until every line below is resolved.',
    unknown: 'Stopped. Whether it was written is not known; this answer offers nothing to press.'
  }[found.state];
  const body = `<h1>PO-17: orders before the Delivered button</h1>
${message ? `<div class="hint"><b>${esc(message)}</b></div>` : ''}
<p>${state}</p>
<p>30 orders (20 delivery, 10 pickup), placed 7 August to 25 November 2026, are marked as
delivered or handed over on your word of 29 November. Digest:<br><code>${esc(DIGEST)}</code></p>
${found.problems.length ? `<ul>${found.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>` : ''}
${found.state === 'initial' ? `<form method="post" action="/admin/po17">
  <input type="hidden" name="digest" value="${esc(DIGEST)}">
  <button type="submit">Mark these 30 orders as delivered</button>
</form>` : ''}`;
  return new Response(layout({ title: 'PO-17', nonce, body, logout: true, back: '/admin/orders' }),
    { headers: adminHeaders(nonce) });
}
