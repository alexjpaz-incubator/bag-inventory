-- The bag this one is a duplicate of, or NULL. Never points at a bag that is itself marked as a duplicate.
ALTER TABLE bags ADD COLUMN duplicate_of TEXT REFERENCES bags(id) ON DELETE SET NULL;
CREATE INDEX bags_duplicate_of ON bags(duplicate_of);
