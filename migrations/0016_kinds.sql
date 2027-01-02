-- Anything can be saved, not only bags. kind: 'bag' can hold other things and a list of items; 'item' is any other object.
-- Everything saved before this was a bag, and stays one.
ALTER TABLE bags ADD COLUMN kind TEXT NOT NULL DEFAULT 'bag';
-- The bag this one is in, or NULL. Only a bag can be pointed at.
ALTER TABLE bags ADD COLUMN inside TEXT;
CREATE INDEX bags_inside ON bags(inside);
-- Photos held back because no bag was in them were photos of something else: those are items now. They still wait for a look.
UPDATE bags SET kind = 'item', review = 'Not a bag' WHERE review = 'No bag in the photo';
