-- A refund that went back before this site wrote its capture down (KBOSS PRODUCT round 62 B.3).
--
-- `payments.captured_at` is when THIS SITE recorded the capture, and stays exactly that: every
-- reader of capturedAt keeps its meaning. A capture recorded late (a lost callback, the sweep,
-- a webhook retried for days) made a real, earlier refund read as "before its capture" and kept
-- it out of the books as bad_refund. So the provider's own completion time is kept beside it,
-- only when the provider said it of that capture; a refund is checked against that proof where
-- there is one and against the recorded time where there is none. Nothing is backdated, and a
-- payment written before this migration has no proof and is not given one.
--
-- A verified completed refund that cannot be taken yet is kept as a candidate, in the provider's
-- own figures only, before the provider is answered. When the capture is written (or proven) the
-- candidates of that capture are taken in the same batch, by every identifier they carry, and
-- an exact resolution is appended for the one problem each of them explains. Old evidence and
-- the ledger are never changed.

ALTER TABLE payments ADD COLUMN provider_captured_at TEXT
  CHECK (provider_captured_at IS NULL OR strftime('%Y-%m-%dT%H:%M:%fZ', provider_captured_at) IS provider_captured_at);

-- Written once, never moved: proof is not revised by a later read.
CREATE TRIGGER provider_capture_time_is_written_once BEFORE UPDATE OF provider_captured_at ON payments
  WHEN OLD.provider_captured_at IS NOT NULL AND NEW.provider_captured_at IS NOT OLD.provider_captured_at
BEGIN SELECT RAISE(ABORT, 'the provider''s capture time is written once'); END;

CREATE TABLE refund_candidates (
  event_key          TEXT    NOT NULL,
  provider           TEXT    NOT NULL,
  provider_refund_id TEXT    NOT NULL CHECK (length(provider_refund_id) BETWEEN 1 AND 64),
  capture_id         TEXT    NOT NULL CHECK (length(capture_id) BETWEEN 1 AND 64),
  payment_id         TEXT,                -- named by the message, if it named one
  provider_order_id  TEXT,                -- likewise
  amount             INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
  currency           TEXT    NOT NULL CHECK (currency = 'EUR'),
  at                 TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at),
  recorded_at        TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', recorded_at) IS recorded_at),
  PRIMARY KEY (event_key, provider_refund_id)
);
CREATE INDEX idx_refund_candidates_capture ON refund_candidates (provider, capture_id);
CREATE TRIGGER refund_candidates_never_change BEFORE UPDATE ON refund_candidates
BEGIN SELECT RAISE(ABORT, 'refund_candidates is append-only'); END;
CREATE TRIGGER refund_candidates_are_never_deleted BEFORE DELETE ON refund_candidates
BEGIN SELECT RAISE(ABORT, 'refund_candidates is append-only'); END;

-- One problem, explained by one refund now written down, whose candidate agrees with that ledger
-- row in every figure and identity. Only that problem: not the others of the payment, and not
-- another payment's problem with the same refund id. `payment_id` is the payment the refund went
-- to, also for a problem first told of no known payment (KBOSS PRODUCT round 63, P4-63-02).
CREATE TABLE refund_problem_resolutions (
  event_key   TEXT NOT NULL,
  code        TEXT NOT NULL CHECK (code IN ('bad_refund', 'not_captured', 'unknown_payment', 'not_yet')),
  payment_id  TEXT NOT NULL REFERENCES payments (id),
  refund_key  TEXT NOT NULL REFERENCES payment_refunds (key),
  resolved_at TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', resolved_at) IS resolved_at),
  PRIMARY KEY (event_key, code, payment_id)
);
CREATE TRIGGER refund_resolutions_never_change BEFORE UPDATE ON refund_problem_resolutions
BEGIN SELECT RAISE(ABORT, 'refund_problem_resolutions is append-only'); END;
CREATE TRIGGER refund_resolutions_are_never_deleted BEFORE DELETE ON refund_problem_resolutions
BEGIN SELECT RAISE(ABORT, 'refund_problem_resolutions is append-only'); END;

-- The same rule as before, against the capture's proven time where there is proof.
DROP TRIGGER a_refund_fits_its_payment;
CREATE TRIGGER a_refund_fits_its_payment BEFORE INSERT ON payment_refunds
BEGIN
  SELECT RAISE(ABORT, 'this payment cannot have given that back')
   WHERE NOT EXISTS (SELECT 1 FROM payments p
     WHERE p.id = NEW.payment_id AND p.provider = NEW.provider AND p.currency = NEW.currency
       AND p.captured_at IS NOT NULL AND p.status IN ('captured', 'partially_refunded')
       AND NEW.at >= strftime('%Y-%m-%dT%H:%M:%fZ', COALESCE(p.provider_captured_at, p.captured_at))
       AND p.refunded_amount + NEW.amount <= p.amount);
END;
