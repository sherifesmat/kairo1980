-- One checkout, one outcome (KBOSS loop WEBSITE_AFTER_HOURS, Agreed 6 and 7).
--
-- On 03.12.2026 an order was recorded at 21:01 on a day that closes at 21:00. The fix
-- makes the server decide whether an order may be taken, and the page open WhatsApp only
-- after the server said yes (PO-21). That makes the server's answer something the guest
-- WAITS for, so an answer lost on the way back has to be safe to ask again: the retry must
-- find the original outcome, never decide a second one.
--
-- `checkout_attempts` holds that outcome, one row per checkout the page started:
--   - the first request to arrive CLAIMS the id (state 'pending', a fresh claim_token);
--   - only the holder of the current token may move it out of 'pending', and it does so
--     in the same transaction that writes the order (or records the refusal), conditioned
--     on still holding the token. A holder that stalled past the lease and was taken over
--     writes nothing at all;
--   - every other request answers from the row: accepted -> the original reference,
--     refused -> the same refusal, pending -> "not known yet" (202).
-- So an accepted order and a definitive refusal of the same checkout can never coexist.
--
-- `digest` is the SHA-256 of the order as the page sent it. The same id with another
-- digest is a different order under a reused id, and is never answered as accepted.
--
-- Times are the database's own clock as exact UTC instants, so the 60-second lease is
-- measured on one clock.
CREATE TABLE IF NOT EXISTS checkout_attempts (
  checkout_id  TEXT PRIMARY KEY,
  digest       TEXT NOT NULL,
  state        TEXT NOT NULL CHECK (state IN ('pending', 'accepted', 'refused')),
  claim_token  TEXT NOT NULL,
  claimed_at   TEXT NOT NULL,
  decided_at   TEXT,
  outcome_code TEXT,
  -- The next possible time offered with a refusal ({"date","time"} as JSON, or null), so
  -- a retry after a lost answer is told the same alternative (WA11-03).
  outcome_next TEXT,
  order_id     TEXT,
  CHECK ((state = 'accepted') = (order_id IS NOT NULL)),
  CHECK ((state = 'refused') = (outcome_code IS NOT NULL))
);

-- When the order was admitted (t0): the moment the server decided, which may be a little
-- before the row was written. An order admitted at 20:59:59.9 and written at 21:00:02 was
-- taken while open, and the admin can say so (Agreed 7). Null on orders from before.
ALTER TABLE orders ADD COLUMN admitted_at TEXT;

-- A paid order handed over while the restaurant was not open to new orders (Agreed 8). The
-- money was already taken, so it is recorded for the counter rather than lost, and the
-- admin says what the payment state proves, with its real times. 1 only on such an order.
ALTER TABLE orders ADD COLUMN late_handover INTEGER NOT NULL DEFAULT 0;
