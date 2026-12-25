-- A photo of the item: an R2 object key starting with "item-", or NULL. Not a row in photos, so it
-- never takes part in matching bags. Items listed from one photo share its key.
ALTER TABLE items ADD COLUMN photo TEXT;
-- Extra words to find the item by, such as "flashlight, camping" for a headlamp. Written from its photo.
ALTER TABLE items ADD COLUMN keywords TEXT NOT NULL DEFAULT '';
