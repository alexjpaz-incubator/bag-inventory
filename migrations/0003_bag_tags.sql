CREATE TABLE bag_tags (
  bag_id TEXT NOT NULL REFERENCES bags(id) ON DELETE CASCADE,
  tag    TEXT NOT NULL,                  -- lowercase, e.g. "pink flowers"
  PRIMARY KEY (bag_id, tag)
);
CREATE INDEX bag_tags_tag ON bag_tags(tag);
