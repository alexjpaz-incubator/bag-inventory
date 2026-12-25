-- What AI Analysis found, and what it already looked at so it never pays to look twice.
-- kind 'duplicate': bag_id and other_id (bag_id < other_id) may be the same bag. detail: { a_photo, b_photo, score }.
-- kind 'rotate':    photo may need turning. detail: { turn } in degrees clockwise.
-- kind 'scanned':   bag_id has been compared with the other bags.
-- status: 'open' to show, 'dismissed' by the person, 'clear' when the check found nothing.
CREATE TABLE findings (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  bag_id     TEXT REFERENCES bags(id) ON DELETE CASCADE,
  other_id   TEXT REFERENCES bags(id) ON DELETE CASCADE,
  photo      TEXT,
  detail     TEXT NOT NULL DEFAULT '{}',
  status     TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX findings_subject ON findings(kind, COALESCE(bag_id, ''), COALESCE(other_id, ''), COALESCE(photo, ''));
CREATE INDEX findings_photo ON findings(photo);
