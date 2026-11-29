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
-- Every change to what became of an order -- confirm, take back, cancel, put back -- is
-- also an `order_events` row, and the database itself refuses one without the other:
-- `revision` counts the changes, and an order's revision may move only by one, and only to
-- a revision that has its event. A stale form, a second tab or a replayed request names a
-- revision that is no longer current and changes nothing.

ALTER TABLE orders ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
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
  revision   INTEGER NOT NULL,
  action     TEXT    NOT NULL CHECK (action IN ('confirm', 'retract', 'cancel', 'restore')),
  source     TEXT    NOT NULL CHECK (source IN ('owner_admin', 'owner_bulk_po17')),
  -- The admin ACCOUNT that did it. One shared login proves the account, not the person.
  actor      TEXT    NOT NULL,
  -- A named one-off operation, such as 'po17'; null for a button press.
  operation  TEXT,
  at         TEXT    NOT NULL,
  UNIQUE (order_id, revision)
);
CREATE INDEX IF NOT EXISTS idx_order_events_order ON order_events (order_id, revision);

CREATE TRIGGER IF NOT EXISTS order_events_never_change
BEFORE UPDATE ON order_events
BEGIN
  SELECT RAISE(ABORT, 'order_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS order_events_outlive_nothing
BEFORE DELETE ON order_events
WHEN EXISTS (SELECT 1 FROM orders WHERE id = OLD.order_id)
BEGIN
  SELECT RAISE(ABORT, 'order_events is append-only');
END;

CREATE TRIGGER IF NOT EXISTS an_order_changes_only_with_its_event
BEFORE UPDATE ON orders
WHEN NEW.revision IS NOT OLD.revision
  OR NEW.fulfilment_source IS NOT OLD.fulfilment_source
  OR NEW.fulfilment_confirmed_at IS NOT OLD.fulfilment_confirmed_at
  OR NEW.cancelled_at IS NOT OLD.cancelled_at
BEGIN
  SELECT RAISE(ABORT, 'an order changes only with its event')
   WHERE NEW.revision IS NOT OLD.revision + 1
      OR NOT EXISTS (SELECT 1 FROM order_events
                      WHERE order_id = NEW.id AND revision = NEW.revision);
END;

-- A one-off operation over many orders commits whole or not at all: its receipt is the
-- last statement of the same batch, and its CHECK refuses a receipt whose count of
-- applied orders is not exactly the count expected -- which rolls the batch back. The
-- primary key means it can never be applied twice.
CREATE TABLE IF NOT EXISTS operation_receipts (
  operation TEXT    PRIMARY KEY,
  expected  INTEGER NOT NULL,
  applied   INTEGER NOT NULL CHECK (applied = expected),
  digest    TEXT    NOT NULL,
  actor     TEXT    NOT NULL,
  at        TEXT    NOT NULL
);

CREATE TRIGGER IF NOT EXISTS operation_receipts_never_change
BEFORE UPDATE ON operation_receipts
BEGIN
  SELECT RAISE(ABORT, 'operation_receipts is append-only');
END;
