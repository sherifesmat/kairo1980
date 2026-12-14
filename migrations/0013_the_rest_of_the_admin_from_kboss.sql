-- The rest of /admin, from KBOSS (KBOSS loop PRODUCT round 48, package 1).
--
--   1. settings changed by a command, with a receipt, and never over a newer change;
--   2. the two undos of an order ("put it back", "not delivered after all") by a command;
--   3. every refund kept on its own: how much, and the day the money went back.
--
-- `settings`, `orders`, `order_events` and `payments` keep their rows and columns as they are.

-- 1. ---------------------------------------------------------------------------------------

-- How often each setting was changed, whoever changed it: /admin, a command or a person with
-- the database open. `updated_at` is to the second and goes when the row goes, so it cannot
-- tell "as it was" from "changed and changed back". This can: it only ever grows, and it
-- outlives the row. A setting without a line here was never changed since: that is 0.
CREATE TABLE setting_generations (
  key        TEXT    PRIMARY KEY,
  generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation >= 0)
);

-- Two plain statements rather than an upsert: the conflict rule of the statement that fires a
-- trigger would replace the trigger's own.
CREATE TRIGGER a_setting_written_is_counted AFTER INSERT ON settings
BEGIN
  INSERT INTO setting_generations (key, generation)
    SELECT NEW.key, 0 WHERE NOT EXISTS (SELECT 1 FROM setting_generations WHERE key = NEW.key);
  UPDATE setting_generations SET generation = generation + 1 WHERE key = NEW.key;
END;
CREATE TRIGGER a_setting_changed_is_counted AFTER UPDATE ON settings
BEGIN
  INSERT INTO setting_generations (key, generation)
    SELECT NEW.key, 0 WHERE NOT EXISTS (SELECT 1 FROM setting_generations WHERE key = NEW.key);
  UPDATE setting_generations SET generation = generation + 1 WHERE key = NEW.key;
END;
CREATE TRIGGER a_setting_taken_away_is_counted AFTER DELETE ON settings
BEGIN
  INSERT INTO setting_generations (key, generation)
    SELECT OLD.key, 0 WHERE NOT EXISTS (SELECT 1 FROM setting_generations WHERE key = OLD.key);
  UPDATE setting_generations SET generation = generation + 1 WHERE key = OLD.key;
END;

-- One row per command that was accepted, and the row IS the change: the trigger below writes
-- the setting. So there is no receipt without its change and no change without its receipt,
-- and an old command sent again finds its receipt and changes nothing.
CREATE TABLE setting_commands (
  command_id        TEXT    PRIMARY KEY
    CHECK (length(command_id) = 36 AND command_id = lower(command_id)),
  topic             TEXT    NOT NULL CHECK (topic IN
    ('ordering', 'extension', 'driver', 'mode', 'holiday', 'hours', 'sold_out')),
  key               TEXT    NOT NULL CHECK (key IN
    ('ordering', 'extension', 'shift', 'service_mode', 'holiday', 'hours', 'pickup_hours', 'soldout')),
  -- What was asked, so that the same id about something else is recognised.
  request_digest    TEXT    NOT NULL CHECK (length(request_digest) = 64),
  generation_before INTEGER NOT NULL CHECK (typeof(generation_before) = 'integer' AND generation_before >= 0),
  -- 0: it already was exactly so. Nothing is written then, not even a new time.
  changed           INTEGER NOT NULL CHECK (changed IN (0, 1)),
  -- The row as it is to be, or NULL for no row at all: back to the default.
  value             TEXT    CHECK (value IS NULL OR json_valid(value)),
  at                TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)
);

CREATE TRIGGER a_setting_command_is_about_what_is_there
BEFORE INSERT ON setting_commands
BEGIN
  SELECT RAISE(ABORT, 'this setting was changed meanwhile')
   WHERE NEW.generation_before IS NOT
         COALESCE((SELECT generation FROM setting_generations WHERE key = NEW.key), 0);
  SELECT RAISE(ABORT, 'a command says whether it changes anything')
   WHERE NEW.changed IS NOT (NEW.value IS NOT (SELECT value FROM settings WHERE key = NEW.key));
END;

CREATE TRIGGER a_setting_command_is_the_change
AFTER INSERT ON setting_commands WHEN NEW.changed = 1
BEGIN
  DELETE FROM settings WHERE key = NEW.key AND NEW.value IS NULL;
  UPDATE settings SET value = NEW.value, updated_at = datetime('now')
   WHERE key = NEW.key AND NEW.value IS NOT NULL;
  INSERT INTO settings (key, value, updated_at)
    SELECT NEW.key, NEW.value, datetime('now')
     WHERE NEW.value IS NOT NULL AND NOT EXISTS (SELECT 1 FROM settings WHERE key = NEW.key);
END;

CREATE TRIGGER setting_commands_never_change BEFORE UPDATE ON setting_commands
BEGIN SELECT RAISE(ABORT, 'setting_commands is append-only'); END;
CREATE TRIGGER setting_commands_are_never_deleted BEFORE DELETE ON setting_commands
BEGIN SELECT RAISE(ABORT, 'setting_commands is append-only'); END;

-- 2. ---------------------------------------------------------------------------------------
-- The receipts of 0011 and 0012 again, with two more actions. As in 0012: one table, so that a
-- command id means one thing; every row copied and counted, or none of this happens.

DROP TRIGGER an_event_is_what_its_receipt_says;
CREATE TABLE order_commands_before_0013 AS SELECT * FROM order_commands;
DROP TABLE order_commands;

CREATE TABLE order_commands (
  command_id        TEXT    PRIMARY KEY
    CHECK (length(command_id) = 36 AND command_id = lower(command_id)),
  order_id          TEXT    NOT NULL REFERENCES orders (id),
  action            TEXT    NOT NULL CHECK (action IN ('confirm', 'cancel', 'retract', 'restore')),
  expected_revision INTEGER NOT NULL
    CHECK (typeof(expected_revision) = 'integer' AND expected_revision >= 0),
  revision          INTEGER NOT NULL
    CHECK (typeof(revision) = 'integer' AND revision = expected_revision + 1),
  at                TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at),
  reason_code       TEXT
    CHECK (reason_code IS NULL
           OR reason_code IN ('guest_cancelled', 'closed', 'unreachable', 'duplicate', 'other')),
  expected_payment  TEXT
    CHECK (expected_payment IS NULL OR length(expected_payment) BETWEEN 1 AND 160),
  CHECK ((action = 'cancel') = (reason_code IS NOT NULL)),
  -- Both of these move the sales, so both keep what the owner was shown of the payment.
  CHECK ((action IN ('cancel', 'restore')) = (expected_payment IS NOT NULL)),
  UNIQUE (order_id, revision),
  FOREIGN KEY (order_id, revision) REFERENCES order_events (order_id, revision)
    DEFERRABLE INITIALLY DEFERRED
);
INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at,
                            reason_code, expected_payment)
SELECT command_id, order_id, action, expected_revision, revision, at, reason_code, expected_payment
  FROM order_commands_before_0013;

CREATE TABLE receipts_kept_by_0013 (kept INTEGER NOT NULL CHECK (kept = 1));
INSERT INTO receipts_kept_by_0013
SELECT (SELECT count(*) FROM order_commands) = (SELECT count(*) FROM order_commands_before_0013)
   AND NOT EXISTS (
     SELECT command_id, order_id, action, expected_revision, revision, at, reason_code, expected_payment
       FROM order_commands_before_0013
     EXCEPT SELECT command_id, order_id, action, expected_revision, revision, at,
                   reason_code, expected_payment FROM order_commands);
DROP TABLE receipts_kept_by_0013;
DROP TABLE order_commands_before_0013;

CREATE TRIGGER a_receipt_comes_before_its_event
BEFORE INSERT ON order_commands
BEGIN
  SELECT RAISE(ABORT, 'that change was made by another press')
   WHERE EXISTS (SELECT 1 FROM order_events e
                  WHERE e.order_id = NEW.order_id AND e.revision = NEW.revision);
END;
CREATE TRIGGER an_event_is_what_its_receipt_says
BEFORE INSERT ON order_events
BEGIN
  SELECT RAISE(ABORT, 'the receipt for this change says something else')
   WHERE EXISTS (
     SELECT 1 FROM order_commands c JOIN orders o ON o.id = c.order_id
      WHERE c.order_id = NEW.order_id AND c.revision = NEW.revision
        AND (c.action IS NOT NEW.action OR NEW.source IS NOT 'owner_admin'
             OR NEW.reason IS NOT (CASE WHEN o.details_purged_at IS NULL THEN
                  CASE c.reason_code
                    WHEN 'guest_cancelled' THEN 'The guest cancelled.'
                    WHEN 'closed'          THEN 'We were closed.'
                    WHEN 'unreachable'     THEN 'The guest could not be reached.'
                    WHEN 'duplicate'       THEN 'It was ordered twice.'
                    WHEN 'other'           THEN 'Another reason.'
                  END END)));
END;
CREATE TRIGGER order_commands_never_change BEFORE UPDATE ON order_commands
BEGIN SELECT RAISE(ABORT, 'order_commands is append-only'); END;
CREATE TRIGGER order_commands_are_never_deleted BEFORE DELETE ON order_commands
BEGIN SELECT RAISE(ABORT, 'order_commands is append-only'); END;

-- 3. ---------------------------------------------------------------------------------------

-- One refund the provider completed: its own identity, its own amount, and when the money went
-- back by the provider's clock. The row IS the change here too: the payment's total and status
-- follow from it in the same statement, so two refunds at once can never lose one of them.
CREATE TABLE payment_refunds (
  key                TEXT    PRIMARY KEY CHECK (length(key) = 36),   -- ours; the only one that leaves
  payment_id         TEXT    NOT NULL REFERENCES payments (id),
  provider           TEXT    NOT NULL,
  provider_refund_id TEXT    NOT NULL CHECK (length(provider_refund_id) BETWEEN 1 AND 64),
  amount             INTEGER NOT NULL CHECK (typeof(amount) = 'integer' AND amount > 0),
  currency           TEXT    NOT NULL CHECK (currency = 'EUR'),
  at                 TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at),
  recorded_at        TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', recorded_at) IS recorded_at),
  UNIQUE (provider, provider_refund_id),
  CHECK (at <= recorded_at)
);
CREATE INDEX idx_payment_refunds_payment ON payment_refunds (payment_id);

CREATE TRIGGER a_refund_fits_its_payment BEFORE INSERT ON payment_refunds
BEGIN
  SELECT RAISE(ABORT, 'this payment cannot have given that back')
   WHERE NOT EXISTS (SELECT 1 FROM payments p
     WHERE p.id = NEW.payment_id AND p.provider = NEW.provider AND p.currency = NEW.currency
       AND p.captured_at IS NOT NULL AND p.status IN ('captured', 'partially_refunded')
       AND NEW.at >= strftime('%Y-%m-%dT%H:%M:%fZ', p.captured_at)
       AND p.refunded_amount + NEW.amount <= p.amount);
END;
CREATE TRIGGER a_refund_is_the_change AFTER INSERT ON payment_refunds
BEGIN
  UPDATE payments SET
    status = CASE WHEN refunded_amount + NEW.amount >= amount THEN 'refunded' ELSE 'partially_refunded' END,
    refunded_amount = refunded_amount + NEW.amount,
    updated_at = NEW.recorded_at
  WHERE id = NEW.payment_id;
END;
CREATE TRIGGER payment_refunds_never_change BEFORE UPDATE ON payment_refunds
BEGIN SELECT RAISE(ABORT, 'payment_refunds is append-only'); END;
CREATE TRIGGER payment_refunds_are_never_deleted BEFORE DELETE ON payment_refunds
BEGIN SELECT RAISE(ABORT, 'payment_refunds is append-only'); END;

-- What the provider said about money going back that could not be taken as a refund: no amount,
-- another currency, more than was paid, a payment nobody knows, names that mean two payments,
-- a reversal. Kept, never guessed
-- at, and the reason the books call that order's refunds incomplete until it is explained.
CREATE TABLE payment_refund_problems (
  event_key          TEXT NOT NULL,
  payment_id         TEXT REFERENCES payments (id),
  provider           TEXT NOT NULL,
  provider_refund_id TEXT CHECK (provider_refund_id IS NULL OR length(provider_refund_id) <= 64),
  code               TEXT NOT NULL CHECK (code IN ('unknown_payment', 'bad_refund', 'not_completed',
    'not_captured', 'not_yet', 'too_much', 'conflict', 'reversed')),
  recorded_at        TEXT NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', recorded_at) IS recorded_at)
);
-- One message can be in the way twice: first too early, then, sent again, more than was paid.
CREATE UNIQUE INDEX idx_refund_problems_once
  ON payment_refund_problems (event_key, code, COALESCE(payment_id, ''));
CREATE INDEX idx_refund_problems_payment ON payment_refund_problems (payment_id);
CREATE TRIGGER refund_problems_never_change BEFORE UPDATE ON payment_refund_problems
BEGIN SELECT RAISE(ABORT, 'payment_refund_problems is append-only'); END;
CREATE TRIGGER refund_problems_are_never_deleted BEFORE DELETE ON payment_refund_problems
BEGIN SELECT RAISE(ABORT, 'payment_refund_problems is append-only'); END;
