// The activity log: a line for every change to a bag, saved in the same batch as the change itself.

export const entry = (bagId, kind, text) => ({ bag_id: bagId, kind, text });

// One statement for any number of entries, because D1 limits how many a request may run.
export const log = (env, entries) =>
  env.DB.prepare(`INSERT INTO activity (bag_id, kind, text)
    SELECT json_extract(value, '$.bag_id'), json_extract(value, '$.kind'), json_extract(value, '$.text') FROM json_each(?) ORDER BY key`)
    .bind(JSON.stringify(entries));

export const readLog = (env, code) =>
  env.DB.prepare('SELECT id, kind, text, created_at FROM activity WHERE bag_id = ? ORDER BY created_at DESC, id DESC').bind(code);

// Names in one list but not in the other, ignoring case. "Location: added Beach house, removed Home"
function listChange(title, before, after) {
  const missingFrom = (list) => {
    const have = new Set(list.map((n) => n.toLowerCase()));
    return (n) => !have.has(n.toLowerCase());
  };
  const added = after.filter(missingFrom(before));
  const removed = before.filter(missingFrom(after));
  const parts = [added.length && `added ${added.join(', ')}`, removed.length && `removed ${removed.join(', ')}`].filter(Boolean);
  return parts.length ? `${title}: ${parts.join(', ')}` : '';
}

const TITLES = { location: 'Location', room: 'Room', status: 'Status', contents: 'Contents', tags: 'Tags' };

// before, after: bags with a name, will_hold and, for each key of TITLES, an array of names. Keys missing from after did not change.
export function bagChanges(before, after) {
  const entries = [];
  if (after.name !== undefined && after.name !== before.name) {
    entries.push(entry(before.id, 'name', `Renamed from "${before.name}" to "${after.name}"`));
  }
  for (const [kind, title] of Object.entries(TITLES)) {
    const text = after[kind] ? listChange(title, before[kind], after[kind]) : '';
    if (text) entries.push(entry(before.id, kind, text));
  }
  if (after.will_hold !== undefined && after.will_hold !== before.will_hold) {
    entries.push(entry(before.id, 'contents', after.will_hold ? `Planned to hold: ${after.will_hold}` : `Plan removed: ${before.will_hold}`));
  }
  return entries;
}

const counted = (item) => (item.quantity === 1 ? item.name : `${item.name} (${item.quantity})`);
export const itemAdded = (item) => entry(item.bag_id, 'item', `Added ${counted(item)}`);
export const itemRemoved = (item) => entry(item.bag_id, 'item', `Removed ${counted(item)}`);

// from, to: the bags the item was and is in, with id and name
export function itemChanges(before, after, from, to) {
  const entries = [];
  if (from.id !== to.id) {
    entries.push(entry(from.id, 'item', `Moved ${counted(before)} to ${to.name}`));
    entries.push(entry(to.id, 'item', `Moved ${counted(before)} here from ${from.name}`));
  }
  if (before.name !== after.name) entries.push(entry(to.id, 'item', `Renamed ${before.name} to ${after.name}`));
  if (before.quantity !== after.quantity) entries.push(entry(to.id, 'item', `${after.name}: quantity changed from ${before.quantity} to ${after.quantity}`));
  if (before.notes !== after.notes) entries.push(entry(to.id, 'item', `${after.name}: ${after.notes ? `notes changed to "${after.notes}"` : 'notes removed'}`));
  return entries;
}
