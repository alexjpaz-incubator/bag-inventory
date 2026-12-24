-- 1 when someone marked the bag as empty. Such a bag has no items and no contents.
ALTER TABLE bags ADD COLUMN empty INTEGER NOT NULL DEFAULT 0;
-- What the bag is meant to hold later, such as "my pens".
ALTER TABLE bags ADD COLUMN will_hold TEXT NOT NULL DEFAULT '';
