/* PO-17, once: the 30 orders taken before the Delivered button, marked as the owner said.
   ---------------------------------------------------------------------------
   The owner said on 29 November 2026 that every website order until then was delivered
   or handed over. This page writes exactly that, for exactly the frozen set he approved
   (po17-manifest.js), and nothing else. It is behind the admin login like every page here,
   and it does nothing at all once it has been done.

   It reads before it writes, and says which of three states the orders are in:

     initial  -- all 30 exist, match the manifest's type and time, are neither cancelled
                 nor marked, and the excluded order is still cancelled. Only then is the
                 button offered.
     applied  -- the receipt exists. Nothing is written, ever again, even if an order has
                 since been taken back by hand: that later word is the owner's, and wins.
     drifted  -- anything else. Nothing is written, and every difference is listed.

   The write is ONE D1 batch, which D1 runs as one transaction: for each order the same
   guarded event-then-change as the button (fulfilment.js), from the revision just read,
   and last a receipt whose CHECK requires that exactly 30 events were recorded. An order
   that changed between the read and the write records no event, the receipt's CHECK
   fails, and the whole batch -- every one of the 30 -- is rolled back. Never 29. */

import { layout, esc, newNonce, adminHeaders } from './pages.js';
import { fromOurOwnPage, transitionStatements, ACTOR } from './fulfilment.js';
import { OPERATION, DIGEST, EXCLUDED, ORDERS } from './po17-manifest.js';

const enc = new TextEncoder();

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** SQLite's `datetime('now')` carries no zone; it is UTC. */
const instant = (stored) => {
  const text = String(stored || '');
  return Date.parse(/[Zz]|[+-]\d{2}:?\d{2}$/.test(text) ? text : text.replace(' ', 'T') + 'Z');
};

/** Where the 30 orders stand now, and whether the write may run. Writes nothing. */
export async function preflight(env) {
  const problems = [];
  const ids = ORDERS.map(([id]) => id);
  if (new Set(ids).size !== ids.length || ids.length !== 30) problems.push('the manifest does not hold 30 distinct orders');
  if (await sha256Hex([...ids].sort().join('\n')) !== DIGEST) problems.push('the manifest no longer matches its approved digest');

  const receipt = await env.DB.prepare('SELECT * FROM operation_receipts WHERE operation = ?1')
    .bind(OPERATION).first();
  if (receipt) return { state: 'applied', receipt, problems, rows: [] };

  const marks = ids.map((_, i) => `?${i + 1}`).join(',');
  const { results } = await env.DB.prepare(
    `SELECT id, order_type, created_at, cancelled_at, fulfilment_source, revision
       FROM orders WHERE id IN (${marks})`
  ).bind(...ids).all();
  const byId = new Map(results.map((r) => [r.id, r]));

  for (const [id, type, placedAt] of ORDERS) {
    const row = byId.get(id);
    if (!row) { problems.push(`${id}: not on the site`); continue; }
    if (row.order_type !== type) problems.push(`${id}: is ${row.order_type}, the manifest says ${type}`);
    if (instant(row.created_at) !== Date.parse(placedAt)) problems.push(`${id}: placed at another time than the manifest says`);
    if (row.cancelled_at) problems.push(`${id}: has been marked as not taken`);
    if (row.fulfilment_source) problems.push(`${id}: is already marked as delivered`);
  }
  for (const id of EXCLUDED) {
    const left = await env.DB.prepare('SELECT cancelled_at FROM orders WHERE id = ?1').bind(id).first();
    if (!left?.cancelled_at) problems.push(`${id}: was left out as cancelled, and is not cancelled now`);
  }
  return { state: problems.length ? 'drifted' : 'initial', problems, rows: results };
}

/** The write. Runs only from `initial`; returns what it found and what it did. */
export async function apply(env, now = new Date().toISOString()) {
  const found = await preflight(env);
  if (found.state !== 'initial') return { ...found, written: false };

  const statements = [];
  for (const row of found.rows) {
    statements.push(...transitionStatements(env.DB, {
      id: row.id, revision: row.revision, action: 'confirm',
      source: 'owner_bulk_po17', now, operation: OPERATION
    }));
  }
  // Last, so it counts what the statements above actually recorded.
  statements.push(env.DB.prepare(
    `INSERT INTO operation_receipts (operation, expected, applied, digest, actor, at)
     SELECT ?1, ?2, (SELECT count(*) FROM order_events WHERE operation = ?1), ?3, ?4, ?5`
  ).bind(OPERATION, ORDERS.length, DIGEST, ACTOR, now));

  try {
    await env.DB.batch(statements);
  } catch (error) {
    return { ...(await preflight(env)), written: false, error: 'An order changed while this ran. Nothing was written.' };
  }
  const after = await env.DB.prepare(
    `SELECT count(*) AS n FROM orders WHERE fulfilment_source = 'owner_bulk_po17'`
  ).first();
  return { ...(await preflight(env)), written: true, marked: after.n };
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
  return render(result, result.error || (result.written ? `Done: ${result.marked} orders marked as delivered.` : null));
}

function render(found, message = null) {
  const nonce = newNonce();
  const state = {
    initial: 'Ready. All 30 orders are as the manifest says.',
    applied: `Already done${found.receipt ? ` on ${esc(found.receipt.at)}` : ''}. Nothing more will be written.`,
    drifted: 'Not ready. Nothing will be written until every line below is resolved.'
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
