-- "Delivered", said in KBOSS instead of in /admin (KBOSS loop PRODUCT round 40, W3).
--
-- The change itself is the same one row in `order_events` a press in /admin writes, under
-- the same triggers (migration 0009). This table is the command's receipt: which command
-- wrote which event, so that the same command sent again is answered with what it did the
-- first time and never does it twice.
--
-- The event keeps the source `owner_admin` and the actor `admin`. Both are the older words
-- for "the restaurant's owner said so, through an owner's door"; neither names a person,
-- and neither proves the /admin login was used. KBOSS records which of its users pressed.
--
-- Only commands that were applied have a receipt. A refused one changed nothing and is
-- remembered nowhere here, so this site promises "never twice", not "this id is taken".
CREATE TABLE IF NOT EXISTS order_commands (
  command_id        TEXT    PRIMARY KEY
    CHECK (length(command_id) = 36 AND command_id = lower(command_id)),
  order_id          TEXT    NOT NULL REFERENCES orders (id),
  action            TEXT    NOT NULL CHECK (action = 'confirm'),
  expected_revision INTEGER NOT NULL
    CHECK (typeof(expected_revision) = 'integer' AND expected_revision >= 0),
  revision          INTEGER NOT NULL
    CHECK (typeof(revision) = 'integer' AND revision = expected_revision + 1),
  at                TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at),
  UNIQUE (order_id, revision),
  -- The receipt is written first and the event second, in one transaction. Deferred, so
  -- the pair is judged when it commits: a receipt whose event was not written takes the
  -- whole transaction back with it.
  FOREIGN KEY (order_id, revision) REFERENCES order_events (order_id, revision)
    DEFERRABLE INITIALLY DEFERRED
);

-- ... and an event that was already there was somebody else's press. Without this, a
-- receipt could be written afterwards that claims it.
CREATE TRIGGER IF NOT EXISTS a_receipt_comes_before_its_event
BEFORE INSERT ON order_commands
BEGIN
  SELECT RAISE(ABORT, 'that change was made by another press')
   WHERE EXISTS (SELECT 1 FROM order_events e
                  WHERE e.order_id = NEW.order_id AND e.revision = NEW.revision);
END;

-- The event that follows must be the confirmation the receipt speaks of.
CREATE TRIGGER IF NOT EXISTS an_event_is_what_its_receipt_says
BEFORE INSERT ON order_events
BEGIN
  SELECT RAISE(ABORT, 'the receipt for this change says something else')
   WHERE EXISTS (SELECT 1 FROM order_commands c
                  WHERE c.order_id = NEW.order_id AND c.revision = NEW.revision
                    AND (c.action IS NOT NEW.action OR NEW.source IS NOT 'owner_admin'));
END;

CREATE TRIGGER IF NOT EXISTS order_commands_never_change
BEFORE UPDATE ON order_commands
BEGIN
  SELECT RAISE(ABORT, 'order_commands is append-only');
END;

CREATE TRIGGER IF NOT EXISTS order_commands_are_never_deleted
BEFORE DELETE ON order_commands
BEGIN
  SELECT RAISE(ABORT, 'order_commands is append-only');
END;
