/* One-time, evidence-only backfill of refund candidates (KBOSS PRODUCT round 62 B.3).

   Before migration 0015 a verified completed refund that could not be taken was written down
   as a problem only. Where the verified webhook itself was logged (payment_events keeps the
   event the signature check passed), its own figures can be kept as a candidate now, so that a
   later proof of that capture can take it. Nothing else: no time is guessed, no amount filled
   in, no provider asked, nothing taken. A problem without its logged event stays a problem.

     node tools/late-refund-candidates.mjs            dry run: what would be kept, changes nothing
     node tools/late-refund-candidates.mjs --apply    keeps them (INSERT OR IGNORE: run twice, same result)
     add --local to read the local database instead of production. */

import { execFileSync } from 'node:child_process';
import { refundIn, identifyEvent } from '../worker/payments/paypal.js';
import { candidateWorthy } from '../worker/payments/late-refunds.js';

const apply = process.argv.includes('--apply');
const where = process.argv.includes('--local') ? '--local' : '--remote';
const d1 = (sql) => JSON.parse(execFileSync('npx', ['wrangler', 'd1', 'execute', 'kairo1980-payments', where, '--json',
  '--command', sql], { encoding: 'utf8', shell: process.platform === 'win32' }))[0].results;
const text = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);

const rows = d1(`SELECT x.event_key, x.code, x.payment_id, x.provider, x.provider_refund_id, e.payload
  FROM payment_refund_problems x
  LEFT JOIN payment_events e ON e.event_key = x.event_key
 WHERE x.code IN ('bad_refund', 'not_captured', 'unknown_payment')
   AND NOT EXISTS (SELECT 1 FROM refund_candidates c WHERE c.event_key = x.event_key)
 ORDER BY x.recorded_at`);

const keep = [];
const left = [];
for (const r of rows) {
  let event = null;
  try { event = r.payload ? JSON.parse(r.payload) : null; } catch { /* below */ }
  const told = event ? refundIn(event) : null;
  if (!told || !candidateWorthy(told) || told.refundId !== r.provider_refund_id) {
    left.push({ event: r.event_key, code: r.code, why: !event ? 'no logged event' : 'not a whole completed refund' });
    continue;
  }
  const ids = identifyEvent(event);
  keep.push({ event: r.event_key, code: r.code, payment: r.payment_id, amount: told.amount, at: told.at,
    sql: `INSERT OR IGNORE INTO refund_candidates (event_key, provider, provider_refund_id, capture_id, payment_id,
      provider_order_id, amount, currency, at, recorded_at) VALUES (${text(r.event_key)}, ${text(r.provider)},
      ${text(told.refundId)}, ${text(told.captureId)}, ${text(r.payment_id ?? ids.paymentId)}, ${text(ids.providerOrderId)},
      ${told.amount}, 'EUR', ${text(told.at)}, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))` });
}

console.log(`problems without a candidate: ${rows.length}`);
console.log(`can be kept from their own verified event: ${keep.length}, cents ${keep.reduce((s, k) => s + k.amount, 0)}`);
for (const k of keep) console.log(`  ${k.code} ${k.event} payment ${k.payment ?? '-'} ${k.amount} ct at ${k.at}`);
console.log(`left as they are: ${left.length}`);
for (const l of left) console.log(`  ${l.code} ${l.event}: ${l.why}`);
// Three separate things (KBOSS PRODUCT round 63, P4-63-01): a candidate repairs nothing by
// itself; only the ledger rows a capture or a proof actually took, with their exact
// resolutions, do. What is neither is still a problem, and is counted as one.
const [taken] = d1(`SELECT COUNT(DISTINCT r.key) AS n, COALESCE(SUM(r.amount), 0) AS cents
  FROM payment_refunds r WHERE EXISTS (SELECT 1 FROM refund_problem_resolutions z WHERE z.refund_key = r.key)`);
const [open] = d1(`SELECT COUNT(*) AS n FROM payment_refund_problems x
  WHERE x.code IN ('bad_refund', 'not_captured', 'unknown_payment')
    AND NOT EXISTS (SELECT 1 FROM refund_problem_resolutions z WHERE z.event_key = x.event_key AND z.code = x.code)`);
console.log(`already taken into the ledger by a capture or proof: ${taken.n} refunds, cents ${taken.cents}`);
console.log(`still unresolved (candidate or not): ${open.n}`);
if (apply && keep.length) {
  for (const k of keep) d1(k.sql);
  console.log('kept. Each is taken only when its capture is proven (a read of that capture).');
} else if (!apply) {
  console.log('dry run: nothing written.');
}
