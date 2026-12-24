-- Tap-to-pick lists. Names are added in the app.
CREATE TABLE choices (
  kind TEXT NOT NULL CHECK (kind IN ('location', 'contents')),
  name TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY (kind, name)
);
-- What a bag is used for, picked from the list: comma-separated, like location.
ALTER TABLE bags ADD COLUMN contents TEXT NOT NULL DEFAULT '';
