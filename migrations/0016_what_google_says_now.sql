-- What Google says about the restaurant now, told by KBOSS after a complete reading
-- (KBOSS loop REVIEWS_READY, D). reviews.json is fetched about once a week; a review Google
-- took down in between must not live on here in the texts, the rating, the count or the
-- structured data. One row: the latest word. No guest's words and no names.
CREATE TABLE reviews_told (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  read_at TEXT    NOT NULL CHECK (strftime('%Y-%m-%dT%H:%M:%fZ', read_at) IS read_at),
  rating  REAL,
  total   INTEGER NOT NULL CHECK (typeof(total) = 'integer' AND total >= 0),
  gone    TEXT    NOT NULL CHECK (json_valid(gone)),
  CHECK (CASE total WHEN 0 THEN rating IS NULL ELSE rating IS NOT NULL AND rating BETWEEN 1 AND 5 END)
);
