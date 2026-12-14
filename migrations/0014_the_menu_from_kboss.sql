-- The menu, sent from KBOSS (KBOSS loop PRODUCT round 51, package 2).
--
--   1. a command may also be about the menu: the whole of it, as one setting;
--   2. an order and a payment keep which menu they were made from.
--
-- `settings` and `setting_generations` are not touched, and no setting is written here.

-- 1. ---------------------------------------------------------------------------------------
-- The receipts of 0013 again, with one more topic. As there: every row copied and compared, or
-- none of this happens. The triggers come after the copy, so no old command is carried out again.

CREATE TABLE setting_commands_before_0014 AS SELECT * FROM setting_commands;
DROP TABLE setting_commands;

CREATE TABLE setting_commands (
  command_id        TEXT    PRIMARY KEY
    CHECK (length(command_id) = 36 AND command_id = lower(command_id)),
  topic             TEXT    NOT NULL CHECK (topic IN
    ('ordering', 'extension', 'driver', 'mode', 'holiday', 'hours', 'sold_out', 'menu')),
  key               TEXT    NOT NULL CHECK (key IN
    ('ordering', 'extension', 'shift', 'service_mode', 'holiday', 'hours', 'pickup_hours', 'soldout', 'menu')),
  request_digest    TEXT    NOT NULL CHECK (length(request_digest) = 64),
  generation_before INTEGER NOT NULL CHECK (typeof(generation_before) = 'integer' AND generation_before >= 0),
  -- 0: it already was exactly so. Nothing is written then, not even a new time.
  changed           INTEGER NOT NULL CHECK (changed IN (0, 1)),
  -- The row as it is to be, or NULL for no row at all: back to the default.
  value             TEXT    CHECK (value IS NULL OR json_valid(value)),
  at                TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', at) IS at),
  -- The menu that was in force until this one, with the prices and extras /admin had laid over
  -- it: what there is to go back to.
  replaced          TEXT    CHECK (replaced IS NULL OR json_valid(replaced)),
  CHECK ((topic = 'menu') = (key = 'menu')),
  -- A menu is replaced by a menu, never by none.
  CHECK (topic <> 'menu' OR changed = 0 OR value IS NOT NULL),
  CHECK ((replaced IS NOT NULL) <= (topic = 'menu' AND changed = 1))
);
INSERT INTO setting_commands (command_id, topic, key, request_digest, generation_before, changed, value, at)
SELECT command_id, topic, key, request_digest, generation_before, changed, value, at
  FROM setting_commands_before_0014;

CREATE TABLE receipts_kept_by_0014 (kept INTEGER NOT NULL CHECK (kept = 1));
INSERT INTO receipts_kept_by_0014
SELECT (SELECT count(*) FROM setting_commands) = (SELECT count(*) FROM setting_commands_before_0014)
   AND NOT EXISTS (
     SELECT command_id, topic, key, request_digest, generation_before, changed, value, at
       FROM setting_commands_before_0014
     EXCEPT SELECT command_id, topic, key, request_digest, generation_before, changed, value, at
              FROM setting_commands);
DROP TABLE receipts_kept_by_0014;
DROP TABLE setting_commands_before_0014;

-- The menu is in three rows: the one that was sent, and what /admin laid over it since. So
-- sending the very same menu again is a change while something lies over it, and no change at all
-- when the menu in force is what was asked for, also while no menu was ever sent.
CREATE TRIGGER a_setting_command_is_about_what_is_there
BEFORE INSERT ON setting_commands
BEGIN
  SELECT RAISE(ABORT, 'this setting was changed meanwhile')
   WHERE NEW.generation_before IS NOT
         COALESCE((SELECT generation FROM setting_generations WHERE key = NEW.key), 0);
  SELECT RAISE(ABORT, 'a command says whether it changes anything')
   WHERE NEW.changed IS NOT (
     NEW.value IS NOT (SELECT value FROM settings WHERE key = NEW.key)
     OR (NEW.topic = 'menu' AND NEW.changed = 1
         AND EXISTS (SELECT 1 FROM settings WHERE key IN ('prices', 'addons'))));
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
  -- The menu that was sent carries its prices and extras; what lay over the last one is over.
  DELETE FROM settings WHERE NEW.topic = 'menu' AND key IN ('prices', 'addons');
END;

CREATE TRIGGER setting_commands_never_change BEFORE UPDATE ON setting_commands
BEGIN SELECT RAISE(ABORT, 'setting_commands is append-only'); END;
CREATE TRIGGER setting_commands_are_never_deleted BEFORE DELETE ON setting_commands
BEGIN SELECT RAISE(ABORT, 'setting_commands is append-only'); END;

-- 2. ---------------------------------------------------------------------------------------
-- Which menu the guest ordered from (worker/menu-document.js, menuRevision). The lines beside it
-- stay the order as it was accepted. Null on orders and payments from before.
ALTER TABLE orders ADD COLUMN menu_revision TEXT;
ALTER TABLE payments ADD COLUMN menu_revision TEXT;
