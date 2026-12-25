-- Why a new bag is held for review ("Blurry photo"), or '' when it is fine. A bag under review
-- only shows on the review page until it is kept or deleted.
ALTER TABLE bags ADD COLUMN review TEXT NOT NULL DEFAULT '';

-- Bags saved before this check that never got a name: their photo could not be read.
UPDATE bags SET review = 'Unclear photo'
  WHERE name = 'Unnamed bag' AND archived_at IS NULL AND contents = ''
    AND NOT EXISTS (SELECT 1 FROM items i WHERE i.bag_id = bags.id);
