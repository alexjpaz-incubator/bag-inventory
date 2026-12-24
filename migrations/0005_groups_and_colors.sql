-- Splits "location" into the place (a house, a trip) and the room, and adds a status such as "Moving".
ALTER TABLE bags ADD COLUMN room TEXT NOT NULL DEFAULT '';
ALTER TABLE bags ADD COLUMN status TEXT NOT NULL DEFAULT '';

CREATE TABLE room_names (name TEXT PRIMARY KEY COLLATE NOCASE);
INSERT INTO room_names (name) VALUES
  ('Attic'), ('Basement'), ('Bathroom'), ('Bedroom'), ('Closet'), ('Dining room'), ('Family room'), ('Garage'),
  ('Guest room'), ('Hallway'), ('Kitchen'), ('Laundry'), ('Laundry room'), ('Living room'), ('Mudroom'), ('Office'),
  ('Pantry'), ('Shed');

-- The list of kinds lives in the Worker, so the table no longer checks it.
CREATE TABLE choices_new (
  kind TEXT NOT NULL,                    -- location, room, contents or status
  name TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (kind, name)
);
INSERT INTO choices_new (kind, name)
  SELECT CASE WHEN kind = 'location' AND name IN (SELECT name FROM room_names) THEN 'room' ELSE kind END, name FROM choices;
DROP TABLE choices;
ALTER TABLE choices_new RENAME TO choices;
INSERT OR IGNORE INTO choices (kind, name) VALUES ('location', 'Traveling'), ('status', 'Moving');

-- Every name in every bag's location, one row each, spelled the way the list spells it.
CREATE TABLE location_parts AS
  WITH RECURSIVE parts(bag_id, n, name, rest) AS (
    SELECT id, 0, '', location || ',' FROM bags WHERE location <> ''
    UNION ALL
    SELECT bag_id, n + 1, trim(substr(rest, 1, instr(rest, ',') - 1)), substr(rest, instr(rest, ',') + 1)
      FROM parts WHERE rest <> ''
  )
  SELECT p.bag_id, p.n, coalesce((SELECT c.name FROM choices c WHERE c.kind IN ('location', 'room') AND c.name = p.name), p.name) AS name,
    EXISTS (SELECT 1 FROM room_names r WHERE r.name = p.name) AS is_room
  FROM parts p WHERE p.name <> '';
UPDATE bags SET
  room = coalesce((SELECT group_concat(name, ', ') FROM (SELECT name FROM location_parts WHERE bag_id = bags.id AND is_room ORDER BY n)), ''),
  location = coalesce((SELECT group_concat(name, ', ') FROM (SELECT name FROM location_parts WHERE bag_id = bags.id AND NOT is_room ORDER BY n)), '')
  WHERE location <> '';
DROP TABLE location_parts;
DROP TABLE room_names;

-- Badge colors. A name without a row gets a default in the app.
CREATE TABLE colors (
  kind  TEXT NOT NULL,                   -- as in choices, or "tag"
  name  TEXT NOT NULL COLLATE NOCASE,
  color TEXT NOT NULL,                   -- a palette name, see COLORS in src/worker.js
  PRIMARY KEY (kind, name)
);
INSERT INTO colors (kind, name, color)
  SELECT kind, name, json_extract('["blue","orange","green","purple","red","teal","amber","pink","indigo","brown"]',
    '$[' || ((row_number() OVER (PARTITION BY kind ORDER BY name) - 1
      + CASE kind WHEN 'room' THEN 2 WHEN 'contents' THEN 5 WHEN 'status' THEN 1 ELSE 0 END) % 10) || ']')
  FROM choices;
