-- A checklist of bags for a move or a trip.
CREATE TABLE plans (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,              -- move or trip
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE TABLE plan_bags (
  plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  bag_id  TEXT NOT NULL REFERENCES bags(id) ON DELETE CASCADE,
  ready   INTEGER NOT NULL DEFAULT 0,    -- 1 once ticked off
  PRIMARY KEY (plan_id, bag_id)
);
CREATE INDEX plan_bags_bag ON plan_bags(bag_id);

-- A note to come back to a bag. A bag has at most one.
CREATE TABLE reminders (
  bag_id TEXT PRIMARY KEY REFERENCES bags(id) ON DELETE CASCADE,
  note   TEXT NOT NULL DEFAULT '',
  date   TEXT NOT NULL DEFAULT ''        -- YYYY-MM-DD: show it from that day on. Empty: show it now.
);
