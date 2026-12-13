-- "Not taken", said in KBOSS instead of in /admin (KBOSS loop PRODUCT round 45, W4).
--
-- The receipt table of migration 0011 is rebuilt so that a receipt can also be one for a
-- cancellation. One table, so that a command id means one thing whatever it was about.
-- `orders`, `order_events` and everything about payments are left exactly as they are.
--
-- A cancellation's receipt also keeps WHY, as one of a fixed list (never free text, which
-- could name the guest), and WHAT THE OWNER WAS SHOWN about the payment when they decided.
-- The order itself keeps a fixed sentence for the reason, and none once the guest's details
-- were erased.

-- It speaks of the table that is about to go.
DROP TRIGGER an_event_is_what_its_receipt_says;

CREATE TABLE order_commands_before_0012 AS SELECT * FROM order_commands;
DROP TABLE order_commands;

CREATE TABLE order_commands (
  command_id        TEXT    PRIMARY KEY
    CHECK (length(command_id) = 36 AND command_id = lower(command_id)),
  order_id          TEXT    NOT NULL REFERENCES orders (id),
  action            TEXT    NOT NULL CHECK (action IN ('confirm', 'cancel')),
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
  CHECK ((action = 'cancel') = (expected_payment IS NOT NULL)),
  UNIQUE (order_id, revision),
  FOREIGN KEY (order_id, revision) REFERENCES order_events (order_id, revision)
    DEFERRABLE INITIALLY DEFERRED
);

INSERT INTO order_commands (command_id, order_id, action, expected_revision, revision, at)
SELECT command_id, order_id, action, expected_revision, revision, at
  FROM order_commands_before_0012;

-- Every receipt is there as it was, and no other, or none of this happens.
CREATE TABLE receipts_kept_by_0012 (kept INTEGER NOT NULL CHECK (kept = 1));
INSERT INTO receipts_kept_by_0012
SELECT (SELECT count(*) FROM order_commands) = (SELECT count(*) FROM order_commands_before_0012)
   AND NOT EXISTS (
     SELECT command_id, order_id, action, expected_revision, revision, at, NULL, NULL
       FROM order_commands_before_0012
     EXCEPT SELECT command_id, order_id, action, expected_revision, revision, at,
                   reason_code, expected_payment FROM order_commands);
DROP TABLE receipts_kept_by_0012;
DROP TABLE order_commands_before_0012;

-- The rules of 0011 again, after the copy: the events of the copied receipts exist already.
CREATE TRIGGER a_receipt_comes_before_its_event
BEFORE INSERT ON order_commands
BEGIN
  SELECT RAISE(ABORT, 'that change was made by another press')
   WHERE EXISTS (SELECT 1 FROM order_events e
                  WHERE e.order_id = NEW.order_id AND e.revision = NEW.revision);
END;

-- The event that follows must be the change the receipt speaks of, with the receipt's
-- reason in words (the same words as REASONS in worker/commands.js), or with none on an
-- order whose guest details were erased.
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

CREATE TRIGGER order_commands_never_change
BEFORE UPDATE ON order_commands
BEGIN
  SELECT RAISE(ABORT, 'order_commands is append-only');
END;

CREATE TRIGGER order_commands_are_never_deleted
BEFORE DELETE ON order_commands
BEGIN
  SELECT RAISE(ABORT, 'order_commands is append-only');
END;
