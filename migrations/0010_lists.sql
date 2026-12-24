-- Named lists of bags, such as "Beach bags". A bag can be on any number of them.
-- Checklists for a move or a trip are in plans.
CREATE TABLE lists (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE list_bags (
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  bag_id  TEXT NOT NULL REFERENCES bags(id) ON DELETE CASCADE,
  PRIMARY KEY (list_id, bag_id)
);
CREATE INDEX list_bags_bag ON list_bags(bag_id);
