-- Lists that are active for a checklist: their bags are on it, also ones added to the list later.
CREATE TABLE plan_lists (
  plan_id INTEGER NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
  PRIMARY KEY (plan_id, list_id)
);
CREATE INDEX plan_lists_list ON plan_lists(list_id);

-- 1: picked by itself. 0: on the checklist only while an active list has it; the row keeps its tick.
-- -1: left out, though an active list has it.
ALTER TABLE plan_bags ADD COLUMN picked INTEGER NOT NULL DEFAULT 1;
