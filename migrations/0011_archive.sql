-- When the bag was archived, or NULL. An archived bag keeps everything but only shows on the Archive page.
ALTER TABLE bags ADD COLUMN archived_at TEXT;
