CREATE TABLE bags (
  id          TEXT PRIMARY KEY,          -- short printable code, e.g. P2EZYY
  name        TEXT NOT NULL,
  location    TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE items (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  bag_id     TEXT NOT NULL REFERENCES bags(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  quantity   INTEGER NOT NULL DEFAULT 1,
  notes      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX items_bag ON items(bag_id);

CREATE TABLE photos (
  key        TEXT PRIMARY KEY,           -- R2 object key
  bag_id     TEXT NOT NULL REFERENCES bags(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX photos_bag ON photos(bag_id, created_at);
