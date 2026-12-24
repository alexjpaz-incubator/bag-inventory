-- What happened to each bag, one row per change, written by the Worker (src/activity.js).
CREATE TABLE activity (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  bag_id     TEXT NOT NULL REFERENCES bags(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,              -- bag, name, location, room, status, contents, tags, item or photo
  text       TEXT NOT NULL,              -- as shown, e.g. "Room: added Attic, removed Garage"
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX activity_bag ON activity(bag_id, created_at);
-- Earlier changes were not recorded, but the day each bag was added is known.
INSERT INTO activity (bag_id, kind, text, created_at) SELECT id, 'bag', 'Bag added', created_at FROM bags;
