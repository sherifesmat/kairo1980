-- The owner says an order was delivered, or handed over (PO-17).
--
-- The site does not observe deliveries. Until now an order was only ever `placed`, so the
-- books could never tell an order that reached the guest from one still on the pass, and
-- the delivery price reading had no completed website orders at all. The owner now says
-- so himself: a Delivered / Handed over button on each order in /admin, and, once, his
-- statement about the 30 orders taken before the button existed.
--
-- `fulfilment_confirmed_at` is when that was RECORDED -- never when the food arrived; the
-- site does not know that, and nothing here pretends to. `fulfilment_source` says who said
-- it: the button (`owner_admin`) or the one-off statement (`owner_bulk_po17`). Both are
-- null on an order nobody has confirmed, and both are set together or not at all.
--
-- **What became of an order changes in exactly one way: an `order_events` row.** Inserting
-- the event IS the change -- the trigger `an_event_is_the_change` applies it to the order,
-- from the revision the event names, or refuses the event. So an event cannot exist
-- without its change, nor a change without its event: a direct UPDATE of these columns is
-- refused (`an_order_changes_only_through_its_event`), and an event whose transition does
-- not hold for the order as it stands is refused before it is written. `revision` counts
-- the changes; a stale form, a second tab or a replayed request names a revision that is
-- no longer current and is written nowhere.
--
-- Orders are never deleted (the retention sweep only empties the guest's details), so the
-- events of an order are kept for as long as the order is. A cancellation's reason is the
-- owner's free text and may name the guest, so it goes with the guest's details: the sweep
-- empties it on the order and on its event, and that is the one change either may undergo
-- outside an event (`a_reason_goes_with_the_guests_details`).
--
-- Every instant written here is the database's own clock, as an exact UTC instant
-- (`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`) -- the same clock the books' report says it
-- answered at, so an event can never seem to postdate the read that saw it.

-- A whole number in fact, not by column affinity alone: '1' or 1.5 is refused.
ALTER TABLE orders ADD COLUMN revision INTEGER NOT NULL DEFAULT 0
  CHECK (typeof(revision) = 'integer' AND revision >= 0);
ALTER TABLE orders ADD COLUMN fulfilment_confirmed_at TEXT;
ALTER TABLE orders ADD COLUMN fulfilment_source TEXT
  CHECK (fulfilment_source IS NULL OR fulfilment_source IN ('owner_admin', 'owner_bulk_po17'))
  -- Written as equalities so that NULL cannot slip through a CHECK the way it would
  -- through `a IS NULL OR b IS NOT NULL`: each side is 0 or 1, never NULL.
  CHECK ((fulfilment_source IS NULL) = (fulfilment_confirmed_at IS NULL))
  -- An order the restaurant never took was not delivered.
  CHECK (fulfilment_source IS NULL OR cancelled_at IS NULL);

CREATE TABLE IF NOT EXISTS order_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id   TEXT    NOT NULL REFERENCES orders (id),
  revision   INTEGER NOT NULL CHECK (typeof(revision) = 'integer' AND revision >= 1),
  action     TEXT    NOT NULL CHECK (action IN ('confirm', 'retract', 'cancel', 'restore')),
  source     TEXT    NOT NULL CHECK (source IN ('owner_admin', 'owner_bulk_po17')),
  -- The admin ACCOUNT that did it. One shared login proves the account, not the person,
  -- and the account's username is half of its credential, so it is never written here.
  actor      TEXT    NOT NULL CHECK (actor = 'admin'),
  -- A named one-off operation. Only PO-17 exists, and only it uses the bulk source.
  operation  TEXT    CHECK (operation IS NULL OR operation = 'po17'),
  -- Why, for a cancellation: the owner's own words, clipped by the page to 200 characters.
  reason     TEXT    CHECK (reason IS NULL OR (action = 'cancel' AND length(reason) <= 200)),
  -- An exact UTC instant from the database's clock, and a real one: not 'x', not a date
  -- that does not exist, not a local time without its zone. It must read back as itself
  -- through the clock's own format -- `IS`, so an unreadable text (NULL) fails rather than
  -- passing as CHECKs pass NULL. (No GLOB: D1 refuses a pattern this long.)
  at         TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at),
  CHECK ((source = 'owner_bulk_po17') = (operation IS NOT NULL)),
  CHECK (operation IS NULL OR action = 'confirm'),
  UNIQUE (order_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events (order_id, revision);
CREATE INDEX IF NOT EXISTS idx_order_events_operation ON order_events (operation);

-- The event must name the order's next revision, and its transition must hold for the
-- order as it stands. Refused otherwise, so a refused event is never written.
CREATE TRIGGER IF NOT EXISTS an_event_names_a_transition_that_holds
BEFORE INSERT ON order_events
BEGIN
  SELECT RAISE(ABORT, 'this order cannot make that change from where it stands')
   WHERE NOT EXISTS (
     SELECT 1 FROM orders o
      WHERE o.id = NEW.order_id
        AND o.revision = NEW.revision - 1
        AND CASE NEW.action
              WHEN 'confirm' THEN o.cancelled_at IS NULL AND o.fulfilment_source IS NULL
              WHEN 'retract' THEN o.fulfilment_source IS NOT NULL
              WHEN 'cancel'  THEN o.cancelled_at IS NULL AND o.fulfilment_source IS NULL
              WHEN 'restore' THEN o.cancelled_at IS NOT NULL AND o.fulfilment_source IS NULL
            END
   );
END;

-- A reason is personal free text, kept only with the guest's details: never written onto
-- an order whose details were swept, however the event is inserted (KBOSS R48 (5) O1).
CREATE TRIGGER IF NOT EXISTS a_swept_order_takes_no_reason
BEFORE INSERT ON order_events
WHEN NEW.reason IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'this order''s guest details were erased: no reason is kept for it')
   WHERE EXISTS (SELECT 1 FROM orders o
                  WHERE o.id = NEW.order_id AND o.details_purged_at IS NOT NULL);
END;

-- The event IS the change. A guard on `revision` lets this one UPDATE through the trigger
-- below: it moves the revision to exactly the event's.
CREATE TRIGGER IF NOT EXISTS an_event_is_the_change
AFTER INSERT ON order_events
BEGIN
  UPDATE orders SET
    revision = NEW.revision,
    fulfilment_source = CASE NEW.action
      WHEN 'confirm' THEN NEW.source WHEN 'retract' THEN NULL ELSE fulfilment_source END,
    fulfilment_confirmed_at = CASE NEW.action
      WHEN 'confirm' THEN NEW.at WHEN 'retract' THEN NULL ELSE fulfilment_confirmed_at END,
    cancelled_at = CASE NEW.action
      WHEN 'cancel' THEN NEW.at WHEN 'restore' THEN NULL ELSE cancelled_at END,
    cancelled_reason = CASE NEW.action
      WHEN 'cancel' THEN NEW.reason WHEN 'restore' THEN NULL ELSE cancelled_reason END
  WHERE id = NEW.order_id AND revision = NEW.revision - 1;
END;

-- Nothing else may change these columns: only the UPDATE above, which moves the revision
-- to that of an event already written whose effect is exactly what is being set.
CREATE TRIGGER IF NOT EXISTS an_order_changes_only_through_its_event
BEFORE UPDATE ON orders
WHEN NEW.revision IS NOT OLD.revision
  OR NEW.fulfilment_source IS NOT OLD.fulfilment_source
  OR NEW.fulfilment_confirmed_at IS NOT OLD.fulfilment_confirmed_at
  OR NEW.cancelled_at IS NOT OLD.cancelled_at
  -- The sweep emptying the reason with the guest's details is not a change of what became
  -- of the order; anything else done to the reason is.
  OR (NEW.cancelled_reason IS NOT OLD.cancelled_reason
      AND NOT (NEW.cancelled_reason IS NULL AND NEW.details_purged_at IS NOT NULL))
BEGIN
  SELECT RAISE(ABORT, 'an order changes only through its event')
   WHERE NOT EXISTS (
     SELECT 1 FROM order_events e
      WHERE e.order_id = NEW.id
        AND e.revision = NEW.revision
        AND NEW.revision = OLD.revision + 1
        AND NEW.fulfilment_source IS (CASE e.action WHEN 'confirm' THEN e.source
                                      WHEN 'retract' THEN NULL ELSE OLD.fulfilment_source END)
        AND NEW.fulfilment_confirmed_at IS (CASE e.action WHEN 'confirm' THEN e.at
                                      WHEN 'retract' THEN NULL ELSE OLD.fulfilment_confirmed_at END)
        AND NEW.cancelled_at IS (CASE e.action WHEN 'cancel' THEN e.at
                                      WHEN 'restore' THEN NULL ELSE OLD.cancelled_at END)
        AND NEW.cancelled_reason IS (CASE e.action WHEN 'cancel' THEN e.reason
                                      WHEN 'restore' THEN NULL ELSE OLD.cancelled_reason END)
   );
END;

-- Append-only, with one exception: the reason of an order whose guest details were swept
-- is emptied, and nothing else about the event moves.
CREATE TRIGGER IF NOT EXISTS order_events_never_change
BEFORE UPDATE ON order_events
WHEN NOT (
  OLD.reason IS NOT NULL AND NEW.reason IS NULL
  AND NEW.id IS OLD.id AND NEW.order_id IS OLD.order_id AND NEW.revision IS OLD.revision
  AND NEW.action IS OLD.action AND NEW.source IS OLD.source AND NEW.actor IS OLD.actor
  AND NEW.operation IS OLD.operation AND NEW.at IS OLD.at
  AND EXISTS (SELECT 1 FROM orders o WHERE o.id = OLD.order_id AND o.details_purged_at IS NOT NULL)
)
BEGIN
  SELECT RAISE(ABORT, 'order_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS order_events_are_never_deleted
BEFORE DELETE ON order_events
BEGIN
  SELECT RAISE(ABORT, 'order_events is append-only');
END;

-- A one-off operation over many orders commits whole or not at all: its receipt is the
-- last statement of the same batch, and its CHECK refuses a receipt whose count of what
-- was applied is not exactly what was expected -- which rolls the batch back. The primary
-- key means it can never be applied twice; it is never changed or deleted.
CREATE TABLE IF NOT EXISTS operation_receipts (
  operation TEXT    PRIMARY KEY CHECK (operation = 'po17'),
  expected  INTEGER NOT NULL CHECK (expected > 0),
  applied   INTEGER NOT NULL CHECK (applied = expected),
  digest    TEXT    NOT NULL,
  actor     TEXT    NOT NULL CHECK (actor = 'admin'),
  at        TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at)
);

CREATE TRIGGER IF NOT EXISTS operation_receipts_never_change
BEFORE UPDATE ON operation_receipts
BEGIN
  SELECT RAISE(ABORT, 'operation_receipts is append-only');
END;

CREATE TRIGGER IF NOT EXISTS operation_receipts_are_never_deleted
BEFORE DELETE ON operation_receipts
BEGIN
  SELECT RAISE(ABORT, 'operation_receipts is append-only');
END;
