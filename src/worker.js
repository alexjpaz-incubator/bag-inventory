import qrcode from 'qrcode-generator';
import { bagChanges, entry, itemAdded, itemChanges, itemRemoved, log, readLog } from './activity.js';
import { route as analysis } from './analysis.js';
import { describeBag, describeItems, embedImage, encodeEmbedding, isSameBag, rankBags } from './vision.js';

// Codes avoid look-alike characters (no 0/O, 1/I/L) so they are easy to read off a label.
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const CODE_LENGTH = 6;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_IDENTIFY_PHOTOS = 3;
const SCAN_MIN_SCORE = 0.75;
const MAX_BULK_BAGS = 200;
const MAX_BULK_ITEMS = 200;

// The tap-to-pick groups. Each is a column in bags, holding "A, B".
const GROUPS = ['location', 'room', 'contents', 'status'];
// Badge colors, defined in public/styles.css. New names take the least used one in their group.
const COLORS = ['blue', 'orange', 'green', 'purple', 'red', 'teal', 'amber', 'pink', 'indigo', 'brown', 'gray'];

// Sign-in is handled by Cloudflare Access before a request gets here; see the README.
export default {
  async fetch(request, env, ctx) {
    try {
      return await route(request, env, ctx);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Internal error' }, 500);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function route(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  let m;
  const found = await analysis(request, env, ctx, path, method);
  if (found) return found;
  if (path === '/api/bags') {
    if (method === 'GET') return listBags(env, ['archived', 'review'].find((k) => url.searchParams.get(k) === '1'));
    if (method === 'POST') return createBag(request, env);
  }
  if (path === '/api/bulk' && method === 'POST') return bulkEdit(request, env);
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)$/i))) {
    const code = m[1].toUpperCase();
    if (method === 'GET') return getBag(env, code);
    if (method === 'PUT') return updateBag(request, env, code);
    if (method === 'DELETE') return deleteBag(env, code);
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/items$/i)) && method === 'POST') {
    return addItem(request, env, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/photos$/i)) && method === 'POST') {
    return addPhoto(request, env, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/archived$/i)) && method === 'PUT') {
    return setArchived(request, env, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/review$/i)) && method === 'PUT') {
    return setReview(request, env, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/merge$/i)) && method === 'POST') {
    return mergeBag(request, env, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/qr\.svg$/i)) && method === 'GET') {
    return qrSvg(url, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/items\/bulk$/i)) && method === 'POST') {
    return addItems(request, env, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/items\/photo$/i)) && method === 'POST') {
    return addItemsFromPhoto(request, env, m[1].toUpperCase(), url.searchParams.get('many') === '1');
  }
  if ((m = path.match(/^\/api\/items\/(\d+)\/photo$/))) {
    if (method === 'PUT') return setItemPhoto(request, env, Number(m[1]));
    if (method === 'DELETE') return setItemPhoto(null, env, Number(m[1]));
  }
  if ((m = path.match(/^\/api\/items\/(\d+)\/page$/)) && method === 'POST') return itemToPage(env, Number(m[1]));
  if ((m = path.match(/^\/api\/items\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === 'PUT') return updateItem(request, env, id);
    if (method === 'DELETE') return deleteItem(env, id);
  }
  if ((m = path.match(/^\/api\/photos\/([\w.-]+)$/))) {
    if (method === 'PUT') return movePhoto(request, env, m[1]);
    if (method === 'DELETE') return deletePhoto(env, m[1]);
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/reminder$/i))) {
    if (method === 'PUT') return setReminder(request, env, m[1].toUpperCase());
    if (method === 'DELETE') return deleteReminder(env, m[1].toUpperCase());
  }
  if ((m = path.match(/^\/api\/bags\/([A-Z0-9]+)\/duplicate$/i))) {
    if (method === 'PUT') return markDuplicate(request, env, m[1].toUpperCase());
    if (method === 'DELETE') return unmarkDuplicate(env, m[1].toUpperCase());
  }
  if (path === '/api/plans') {
    if (method === 'GET') return listPlans(env);
    if (method === 'POST') return createPlan(request, env);
  }
  if ((m = path.match(/^\/api\/plans\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === 'GET') return getPlan(env, id);
    if (method === 'PUT') return updatePlan(request, env, id);
    if (method === 'DELETE') return deletePlan(env, id);
  }
  if ((m = path.match(/^\/api\/plans\/(\d+)\/bags\/([A-Z0-9]+)$/i)) && method === 'PUT') {
    return tickPlanBag(request, env, Number(m[1]), m[2].toUpperCase());
  }
  if (path === '/api/lists') {
    if (method === 'GET') return json({ lists: await readLists(env) });
    if (method === 'POST') return createList(request, env);
  }
  if ((m = path.match(/^\/api\/lists\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === 'PUT') return updateList(request, env, id);
    if (method === 'DELETE') return deleteList(env, id);
  }
  if ((m = path.match(/^\/api\/lists\/(\d+)\/bags\/([A-Z0-9]+)$/i)) && method === 'PUT') {
    return setListBag(request, env, Number(m[1]), m[2].toUpperCase());
  }
  if (path === '/api/choices') {
    if (method === 'GET') return listChoices(env);
    if (method === 'POST') return addChoice(request, env);
    if (method === 'DELETE') return deleteChoice(url, env);
  }
  if (path === '/api/colors' && method === 'PUT') return setColor(request, env);
  if (path === '/api/identify' && method === 'POST') return identify(request, env, ctx, url);
  if (path === '/api/scan' && method === 'POST') return scan(request, env, url);
  if (path === '/api/search' && method === 'GET') return search(env, url.searchParams.get('q') || '');
  if ((m = path.match(/^\/photos\/([\w.-]+)$/)) && method === 'GET') return servePhoto(env, m[1]);

  throw new HttpError(404, 'Not found');
}

// ---------- bags ----------

// What a bag card shows. The cover is the newest photo: how the bag looks now.
const SUMMARY = `b.*,
  (SELECT COUNT(*) FROM items i WHERE i.bag_id = b.id) + (SELECT COUNT(*) FROM bags x WHERE x.inside = b.id AND x.archived_at IS NULL AND x.review = '') AS item_count,
  (SELECT json_object('id', c.id, 'name', c.name) FROM bags c WHERE c.id = b.inside) AS container,
  (SELECT p.key FROM photos p WHERE p.bag_id = b.id ORDER BY p.created_at DESC, p.key DESC LIMIT 1) AS cover,
  (SELECT json_group_array(t.tag) FROM bag_tags t WHERE t.bag_id = b.id) AS tags,
  (SELECT json_object('note', r.note, 'date', r.date) FROM reminders r WHERE r.bag_id = b.id) AS reminder`;
// A bag with no items and no contents is empty. Nothing sets that by hand; the bags.empty column (migration 0009) is no longer used.
// Only a bag can be empty; an item (kind 'item', migration 0016) holds nothing.
const IS_EMPTY = "(b.kind = 'bag' AND b.contents = '' AND NOT EXISTS (SELECT 1 FROM items i WHERE i.bag_id = b.id) AND NOT EXISTS (SELECT 1 FROM bags x WHERE x.inside = b.id))";
const summary = (row) => ({
  ...row, empty: row.kind === 'bag' && !row.contents && !row.item_count, tags: JSON.parse(row.tags), reminder: JSON.parse(row.reminder), container: JSON.parse(row.container),
});

// A bag in use: not archived, and not held for review. Everything that lists bags or their items uses it.
const USED = "b.archived_at IS NULL AND b.review = ''";

// The bags in use, the archived ones ('archived') or the ones held for review ('review').
// archived and review are how many of those there are.
async function listBags(env, which) {
  const where = {
    archived: 'b.archived_at IS NOT NULL ORDER BY b.archived_at DESC',
    review: "b.review <> '' AND b.archived_at IS NULL ORDER BY b.created_at DESC",
  }[which] ?? `${USED} ORDER BY b.updated_at DESC`;
  const [bags, count] = await env.DB.batch([
    env.DB.prepare(`SELECT ${SUMMARY} FROM bags b WHERE ${where}`),
    env.DB.prepare("SELECT COUNT(archived_at) AS archived, COALESCE(SUM(review <> '' AND archived_at IS NULL), 0) AS review FROM bags"),
  ]);
  return json({ bags: bags.results.map(summary), ...count.results[0] });
}

async function getBag(env, code) {
  const bag = await env.DB.prepare('SELECT * FROM bags WHERE id = ?').bind(code).first();
  if (!bag) throw new HttpError(404, 'No bag with that code');
  const [items, photos, tags, reminders, activity, originals, duplicates, holds, containers] = await env.DB.batch([
    env.DB.prepare('SELECT * FROM items WHERE bag_id = ? ORDER BY name COLLATE NOCASE').bind(code),
    env.DB.prepare('SELECT key, bag_id, created_at FROM photos WHERE bag_id = ? ORDER BY created_at DESC, key DESC').bind(code),
    env.DB.prepare('SELECT tag FROM bag_tags WHERE bag_id = ? ORDER BY tag').bind(code),
    env.DB.prepare('SELECT note, date FROM reminders WHERE bag_id = ?').bind(code),
    readLog(env, code),
    env.DB.prepare('SELECT id, name FROM bags WHERE id = ?').bind(bag.duplicate_of),
    env.DB.prepare('SELECT id, name FROM bags WHERE duplicate_of = ? ORDER BY name COLLATE NOCASE, id').bind(code),
    env.DB.prepare(`SELECT ${SUMMARY} FROM bags b WHERE b.inside = ? AND ${USED} ORDER BY b.name COLLATE NOCASE, b.id`).bind(code),
    env.DB.prepare('SELECT id, name FROM bags WHERE id = ?').bind(bag.inside),
  ]);
  return json({ bag: {
    ...bag, empty: bag.kind === 'bag' && !bag.contents && !items.results.length && !holds.results.length, items: items.results,
    holds: holds.results.map(summary), container: containers.results[0] ?? null, photos: photos.results, tags: tags.results.map((t) => t.tag), reminder: reminders.results[0] ?? null,
    activity: activity.results, original: originals.results[0] ?? null, duplicates: duplicates.results,
  } });
}

async function createBag(request, env) {
  const data = await body(request);
  const name = requiredText(data.name, 'name');
  const review = text(data.review).slice(0, 100);
  const kind = data.kind === 'item' ? 'item' : 'bag';
  const what = kind === 'item' ? 'Item' : 'Bag';
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = newCode();
    try {
      await env.DB.batch([
        env.DB.prepare(`INSERT INTO bags (id, name, description, review, kind, ${GROUPS.join(', ')}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(code, name, text(data.description), review, kind, ...GROUPS.map((g) => picks(data[g]))),
        ...addTags(env, code, tagList(data.tags)),
        log(env, [entry(code, 'bag', review ? `${what} added and held for review: ${review}` : `${what} added`)]),
      ]);
      return getBag(env, code).then((r) => withStatus(r, 201));
    } catch (err) {
      if (!String(err.message).includes('UNIQUE')) throw err;
    }
  }
  throw new HttpError(500, 'Could not allocate a bag code');
}

async function updateBag(request, env, code) {
  const data = await body(request);
  const row = await env.DB.prepare(`SELECT ${SUMMARY} FROM bags b WHERE b.id = ?`).bind(code).first();
  if (!row) throw new HttpError(404, 'No bag with that code');
  const bag = summary(row);
  const name = data.name !== undefined ? requiredText(data.name, 'name') : bag.name;
  const groups = Object.fromEntries(GROUPS.map((g) => [g, data[g] !== undefined ? picks(data[g]) : bag[g]]));
  const tags = data.tags === undefined ? bag.tags : tagList(data.tags);
  const willHold = data.will_hold === undefined ? bag.will_hold : text(data.will_hold).slice(0, 200);
  const kind = data.kind === undefined ? bag.kind : data.kind === 'item' ? 'item' : 'bag';
  if (kind === 'item' && bag.kind === 'bag' && bag.item_count) throw new HttpError(400, 'Take out what is inside first');
  const inside = data.inside === undefined ? bag.inside : text(data.inside).toUpperCase() || null;
  const moved = inside !== bag.inside ? await placeChanges(env, bag, inside) : [];
  await env.DB.batch([
    env.DB.prepare(`UPDATE bags SET name = ?, will_hold = ?, kind = ?, inside = ?, ${GROUPS.map((g) => `${g} = ?`).join(', ')},
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(name, willHold, kind, inside, ...GROUPS.map((g) => groups[g]), code),
    ...(inside && inside !== bag.inside ? [touch(env, inside)] : []),
    log(env, [...(kind !== bag.kind ? [entry(code, 'name', kind === 'item' ? 'Now an item' : 'Now a bag')] : []), ...moved]),
    ...(data.tags === undefined ? [] : [
      env.DB.prepare('DELETE FROM bag_tags WHERE bag_id = ?').bind(code),
      ...addTags(env, code, tags),
    ]),
    log(env, bagChanges(asLists(bag), asLists({ name, ...groups, tags, will_hold: willHold }))),
  ]);
  return getBag(env, code);
}

// Checks that a thing may go in the bag with code inside (or out, with null), and says what the log gets.
async function placeChanges(env, bag, inside) {
  const entries = [];
  if (bag.container) {
    entries.push(entry(bag.id, 'item', `Taken out of "${bag.container.name}" (${bag.container.id})`), entry(bag.container.id, 'item', `"${bag.name}" (${bag.id}) taken out`));
  }
  if (!inside) return entries;
  const into = await env.DB.prepare('SELECT id, name, kind, inside FROM bags WHERE id = ?').bind(inside).first();
  if (!into) throw new HttpError(404, 'No bag with that code');
  if (into.kind !== 'bag') throw new HttpError(400, `"${into.name}" is not a bag, so nothing can go in it`);
  // A bag can't end up inside itself, however many bags are in between.
  for (let up = into, steps = 0; up; up = up.inside && await env.DB.prepare('SELECT id, inside FROM bags WHERE id = ?').bind(up.inside).first()) {
    if (up.id === bag.id || ++steps > 20) throw new HttpError(400, "A bag can't go inside itself");
  }
  entries.push(entry(bag.id, 'item', `Put in "${into.name}" (${into.id})`), entry(into.id, 'item', `"${bag.name}" (${bag.id}) put in`));
  return entries;
}

// A bag as the activity log compares it: every group as an array, like tags.
const asLists = (bag) => ({ ...bag, ...Object.fromEntries(GROUPS.map((g) => [g, splitPicks(bag[g])])) });

const addTags = (env, code, tags) => tags.map((tag) =>
  env.DB.prepare('INSERT OR IGNORE INTO bag_tags (bag_id, tag) VALUES (?, ?)').bind(code, tag));

// Changes several bags at once: { codes, set: { room: 'Attic' }, add: { status: [...], tags: [...] }, remove: { ... } }.
// "set" replaces a whole group; "add" and "remove" leave its other names alone.
async function bulkEdit(request, env) {
  const { codes, set = {}, add = {}, remove = {} } = await body(request);
  if (!Array.isArray(codes) || !codes.length) throw new HttpError(400, 'codes is required');
  if (codes.length > MAX_BULK_BAGS) throw new HttpError(400, `Change at most ${MAX_BULK_BAGS} bags at a time`);
  const ids = JSON.stringify(codes.map((c) => text(c).toUpperCase()));
  const load = () => env.DB.prepare(`SELECT ${SUMMARY} FROM bags b WHERE b.id IN (SELECT value FROM json_each(?))`).bind(ids).all();

  const bags = (await load()).results.map(summary);
  const rows = bags.map((bag) => {
    const row = { id: bag.id };
    for (const g of GROUPS) {
      const gone = splitPicks(remove[g]).map((n) => n.toLowerCase());
      const kept = splitPicks(set[g] ?? bag[g]).filter((n) => !gone.includes(n.toLowerCase()));
      row[g] = picks([...kept, ...splitPicks(add[g])]);
    }
    return row;
  });
  if (!rows.length) throw new HttpError(404, 'None of those bags exist any more');
  const goneTags = tagList(remove.tags);
  const newTags = tagList(add.tags);
  const changes = rows.flatMap((row, i) => bagChanges(asLists(bags[i]), asLists({
    ...row, tags: [...new Set([...bags[i].tags.filter((t) => !goneTags.includes(t)), ...newTags])],
  })));
  // One statement for all bags, because D1 limits how many a request may run.
  await env.DB.batch([
    env.DB.prepare(`UPDATE bags SET ${GROUPS.map((g) => `${g} = json_extract(r.value, '$.${g}')`).join(', ')},
      updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM json_each(?) r WHERE bags.id = json_extract(r.value, '$.id')`).bind(JSON.stringify(rows)),
    env.DB.prepare('DELETE FROM bag_tags WHERE bag_id IN (SELECT value FROM json_each(?)) AND tag IN (SELECT value FROM json_each(?))')
      .bind(ids, JSON.stringify(goneTags)),
    env.DB.prepare('INSERT OR IGNORE INTO bag_tags (bag_id, tag) SELECT b.id, t.value FROM bags b, json_each(?2) t WHERE b.id IN (SELECT value FROM json_each(?1))')
      .bind(ids, JSON.stringify(newTags)),
    log(env, changes),
  ]);
  return json({ bags: (await load()).results.map(summary) });
}

// Moves everything in one bag into another and deletes the emptied one. Its log of items and photos moves along.
async function mergeBag(request, env, code) {
  const into = text((await body(request)).into).toUpperCase();
  if (into === code) throw new HttpError(400, "Can't merge a bag into itself");
  const [from, to] = await Promise.all([code, into].map((id) => env.DB.prepare('SELECT * FROM bags WHERE id = ?').bind(id).first()));
  if (!from || !to) throw new HttpError(404, 'No bag with that code');
  const willHold = [...new Set([to.will_hold, from.will_hold])].filter(Boolean).join(', ').slice(0, 200);
  await env.DB.batch([
    env.DB.prepare('UPDATE bags SET contents = ?, status = ?, will_hold = ? WHERE id = ?')
      .bind(picks(`${to.contents},${from.contents}`), picks(`${to.status},${from.status}`), willHold, into),
    env.DB.prepare('UPDATE items SET bag_id = ? WHERE bag_id = ?').bind(into, code),
    // What was in the emptied bag is in the other one now. If that one was itself in the emptied bag, it takes its place.
    env.DB.prepare('UPDATE bags SET inside = CASE WHEN id = ?1 THEN ?3 ELSE ?1 END WHERE inside = ?2 AND id <> ?2').bind(into, code, from.inside === into ? to.inside : from.inside),
    env.DB.prepare('UPDATE photos SET bag_id = ? WHERE bag_id = ?').bind(into, code),
    env.DB.prepare('INSERT OR IGNORE INTO bag_tags (bag_id, tag) SELECT ?, tag FROM bag_tags WHERE bag_id = ?').bind(into, code),
    env.DB.prepare('DELETE FROM bag_tags WHERE bag_id = ?').bind(code),
    // On every checklist that either was on. Left out of one only if neither was on it.
    env.DB.prepare(`INSERT INTO plan_bags (plan_id, bag_id, ready, picked) SELECT o.plan_id, ?, COALESCE(x.ready, 0), COALESCE(x.picked, 0)
      FROM ${ON_PLAN} o LEFT JOIN plan_bags x ON x.plan_id = o.plan_id AND x.bag_id = o.bag_id WHERE o.bag_id = ?
      ON CONFLICT DO UPDATE SET picked = max(picked, excluded.picked)`).bind(into, code),
    env.DB.prepare(`INSERT OR IGNORE INTO plan_bags (plan_id, bag_id, picked) SELECT plan_id, ?, -1 FROM plan_bags x WHERE bag_id = ? AND picked = -1
      AND NOT EXISTS (SELECT 1 FROM ${ON_PLAN} o WHERE o.plan_id = x.plan_id AND o.bag_id = ?)`).bind(into, code, into),
    env.DB.prepare('INSERT OR IGNORE INTO list_bags (list_id, bag_id) SELECT list_id, ? FROM list_bags WHERE bag_id = ?').bind(into, code),
    // Both had a reminder: keep both notes, and the earlier date (none means now).
    env.DB.prepare(`INSERT INTO reminders (bag_id, note, date) SELECT ?, note, date FROM reminders WHERE bag_id = ?
      ON CONFLICT DO UPDATE SET note = trim(note || char(10) || excluded.note, char(10)), date = min(date, excluded.date)`).bind(into, code),
    // Other duplicates of the emptied bag now belong to the one it went into, or to that one's original.
    env.DB.prepare('UPDATE bags SET duplicate_of = ? WHERE duplicate_of = ? AND id <> ?')
      .bind(to.duplicate_of && to.duplicate_of !== code ? to.duplicate_of : into, code, into),
    env.DB.prepare("UPDATE activity SET bag_id = ? WHERE bag_id = ? AND kind IN ('item', 'photo')").bind(into, code),
    env.DB.prepare('DELETE FROM activity WHERE bag_id = ?').bind(code),
    log(env, [entry(into, 'bag', `Combined with "${from.name}" (${code})`)]),
    env.DB.prepare('DELETE FROM bags WHERE id = ?').bind(code),
    touch(env, into),
  ]);
  return getBag(env, into);
}

// { review }: '' keeps a bag that was held for review; a reason holds one.
async function setReview(request, env, code) {
  const review = text((await body(request)).review).slice(0, 100);
  const bag = await env.DB.prepare('SELECT review FROM bags WHERE id = ?').bind(code).first();
  if (!bag) throw new HttpError(404, 'No bag with that code');
  if (review !== bag.review) {
    await env.DB.batch([
      env.DB.prepare('UPDATE bags SET review = ? WHERE id = ?').bind(review, code),
      log(env, [entry(code, 'review', review ? `Held for review: ${review}` : 'Kept after review')]),
      touch(env, code),
    ]);
  }
  return getBag(env, code);
}

// { archived }. The bag keeps everything, and its place on lists and checklists, for when it is restored.
async function setArchived(request, env, code) {
  const archived = !!(await body(request)).archived;
  const bag = await requireBag(env, code);
  if (archived !== !!bag.archived_at) {
    await env.DB.batch([
      env.DB.prepare(`UPDATE bags SET archived_at = ${archived ? "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" : 'NULL'} WHERE id = ?`).bind(code),
      log(env, [entry(code, 'archive', archived ? 'Archived' : 'Restored from the archive')]),
      touch(env, code),
    ]);
  }
  return getBag(env, code);
}

async function deleteBag(env, code) {
  const { results } = await env.DB.prepare(`SELECT key FROM photos WHERE bag_id = ?1
    UNION SELECT photo FROM items WHERE bag_id = ?1 AND photo IS NOT NULL
      AND photo NOT IN (SELECT photo FROM items WHERE bag_id <> ?1 AND photo IS NOT NULL)`).bind(code).all();
  if (results.length) await env.PHOTOS.delete(results.map((r) => r.key));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM items WHERE bag_id = ?').bind(code),
    env.DB.prepare('UPDATE bags SET inside = NULL WHERE inside = ?').bind(code), // what was in it is kept
    env.DB.prepare('DELETE FROM photos WHERE bag_id = ?').bind(code),
    env.DB.prepare('DELETE FROM bag_tags WHERE bag_id = ?').bind(code),
    env.DB.prepare('DELETE FROM activity WHERE bag_id = ?').bind(code),
    env.DB.prepare('DELETE FROM bags WHERE id = ?').bind(code),
  ]);
  return json({ ok: true });
}

function touch(env, code) {
  return env.DB.prepare(`UPDATE bags SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`).bind(code);
}

async function requireBag(env, code) {
  const bag = await env.DB.prepare('SELECT id, name, duplicate_of, archived_at FROM bags WHERE id = ?').bind(code).first();
  if (!bag) throw new HttpError(404, 'No bag with that code');
  return bag;
}

// ---------- duplicates: the same bag added twice ----------

// Only a mark: both bags keep everything, and mergeBag combines them. { of } is the bag to keep.
async function markDuplicate(request, env, code) {
  const bag = await requireBag(env, code);
  let original = await requireBag(env, text((await body(request)).of).toUpperCase());
  if (original.duplicate_of && original.duplicate_of !== code) original = await requireBag(env, original.duplicate_of);
  if (original.id === code) throw new HttpError(400, "A bag can't be a duplicate of itself");
  if (original.duplicate_of) throw new HttpError(400, `"${original.name}" is already marked as a duplicate of this bag`);
  if (bag.duplicate_of !== original.id) {
    await env.DB.batch([
      // Duplicates of this bag are duplicates of the original too.
      env.DB.prepare('UPDATE bags SET duplicate_of = ?1 WHERE id = ?2 OR duplicate_of = ?2').bind(original.id, code),
      log(env, [
        entry(code, 'duplicate', `Marked as a duplicate of "${original.name}" (${original.id})`),
        entry(original.id, 'duplicate', `"${bag.name}" (${code}) marked as a duplicate of this bag`),
      ]),
      touch(env, code),
    ]);
  }
  return getBag(env, code);
}

async function unmarkDuplicate(env, code) {
  const bag = await requireBag(env, code);
  if (bag.duplicate_of) {
    const original = await requireBag(env, bag.duplicate_of);
    await env.DB.batch([
      env.DB.prepare('UPDATE bags SET duplicate_of = NULL WHERE id = ?').bind(code),
      log(env, [
        entry(code, 'duplicate', `No longer a duplicate of "${original.name}" (${original.id})`),
        entry(original.id, 'duplicate', `"${bag.name}" (${code}) is no longer a duplicate of this bag`),
      ]),
      touch(env, code),
    ]);
  }
  return getBag(env, code);
}

// ---------- reminders: come back to this bag ----------

async function setReminder(request, env, code) {
  await requireBag(env, code);
  const data = await body(request);
  const date = text(data.date);
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'date must look like 2027-01-31');
  const reminder = { note: text(data.note), date };
  await env.DB.prepare('INSERT INTO reminders (bag_id, note, date) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET note = excluded.note, date = excluded.date')
    .bind(code, reminder.note, date).run();
  return json({ reminder });
}

async function deleteReminder(env, code) {
  await env.DB.prepare('DELETE FROM reminders WHERE bag_id = ?').bind(code).run();
  return json({ ok: true });
}

// ---------- plans: activities, each a checklist of bags ----------

const IN_USE = `bag_id IN (SELECT b.id FROM bags b WHERE ${USED})`;

// The bags on each checklist: those picked by themselves, and those on its active lists unless left out.
const ON_PLAN = `(SELECT plan_id, bag_id FROM plan_bags WHERE picked = 1
  UNION SELECT a.plan_id, l.bag_id FROM plan_lists a JOIN list_bags l ON l.list_id = a.list_id
    WHERE NOT EXISTS (SELECT 1 FROM plan_bags o WHERE o.plan_id = a.plan_id AND o.bag_id = l.bag_id AND o.picked = -1))`;
const PLAN = `p.*, (SELECT json_group_array(json_object('id', l.id, 'name', l.name))
  FROM (SELECT l.* FROM plan_lists a JOIN lists l ON l.id = a.list_id WHERE a.plan_id = p.id ORDER BY l.id) l) AS lists`;
const planOf = (row) => ({ ...row, lists: JSON.parse(row.lists) });

async function listPlans(env) {
  const { results } = await env.DB.prepare(`SELECT ${PLAN}, COUNT(b.id) AS total, COALESCE(SUM(CASE WHEN b.id IS NOT NULL THEN x.ready END), 0) AS ready
    FROM plans p LEFT JOIN ${ON_PLAN} o ON o.plan_id = p.id LEFT JOIN bags b ON b.id = o.bag_id AND ${USED}
    LEFT JOIN plan_bags x ON x.plan_id = p.id AND x.bag_id = b.id GROUP BY p.id ORDER BY p.id DESC`).all();
  return json({ plans: results.map(planOf) });
}

async function getPlan(env, id) {
  const [plans, bags] = await env.DB.batch([
    env.DB.prepare(`SELECT ${PLAN} FROM plans p WHERE p.id = ?`).bind(id),
    env.DB.prepare(`SELECT ${SUMMARY}, x.ready FROM ${ON_PLAN} o JOIN bags b ON b.id = o.bag_id LEFT JOIN plan_bags x ON x.plan_id = o.plan_id AND x.bag_id = o.bag_id
      WHERE o.plan_id = ? AND ${USED} ORDER BY b.name COLLATE NOCASE, b.id`).bind(id),
  ]);
  if (!plans.results.length) throw new HttpError(404, 'No such activity');
  return json({ plan: { ...planOf(plans.results[0]), bags: bags.results.map((b) => ({ ...summary(b), ready: !!b.ready })) } });
}

// { codes, lists }: the bags ticked on the form and the active lists. Without lists, those stay as they are.
// plan is SQL for the checklist's id. Bags that stay keep their tick. Archived bags can't be picked, so they stay too.
function setPlanBags(env, plan, { codes, lists }) {
  if (lists !== undefined && !(Array.isArray(lists) && lists.every(Number.isInteger))) throw new HttpError(400, 'Unknown list');
  if (!Array.isArray(codes) || (!codes.length && !lists?.length)) throw new HttpError(400, 'Pick at least one bag or list');
  const ticked = JSON.stringify(codes.map((c) => text(c).toUpperCase()));
  const listed = `(SELECT l.bag_id FROM list_bags l JOIN plan_lists a ON a.list_id = l.list_id WHERE a.plan_id = ${plan})`;
  return [
    ...(lists === undefined ? [] : [
      env.DB.prepare(`DELETE FROM plan_lists WHERE plan_id = ${plan}`),
      env.DB.prepare(`INSERT INTO plan_lists (plan_id, list_id) SELECT ${plan}, id FROM lists WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(lists)),
    ]),
    env.DB.prepare(`DELETE FROM plan_bags WHERE plan_id = ${plan} AND bag_id NOT IN (SELECT value FROM json_each(?)) AND ${IN_USE}`).bind(ticked),
    env.DB.prepare(`INSERT INTO plan_bags (plan_id, bag_id, picked) SELECT ${plan}, id, id NOT IN ${listed} FROM bags WHERE id IN (SELECT value FROM json_each(?))
      ON CONFLICT DO UPDATE SET picked = excluded.picked`).bind(ticked),
    env.DB.prepare(`INSERT INTO plan_bags (plan_id, bag_id, picked) SELECT ${plan}, id, -1 FROM bags
      WHERE id IN ${listed} AND archived_at IS NULL AND review = '' AND id NOT IN (SELECT value FROM json_each(?))`).bind(ticked),
  ];
}

async function createPlan(request, env) {
  const data = await body(request);
  const [plan] = await env.DB.batch([
    env.DB.prepare("INSERT INTO plans (kind, name) VALUES ('other', ?) RETURNING id").bind(requiredText(data.name, 'name')),
    // kind was move or trip once; now the name says it all.
    // A batch is one transaction, so the highest id is the plan just added.
    ...setPlanBags(env, '(SELECT MAX(id) FROM plans)', data),
  ]);
  return getPlan(env, plan.results[0].id).then((r) => withStatus(r, 201));
}

async function updatePlan(request, env, id) {
  const data = await body(request);
  const changes = [env.DB.prepare('UPDATE plans SET name = ? WHERE id = ?').bind(requiredText(data.name, 'name'), id), ...setPlanBags(env, id, data)];
  if (!(await env.DB.prepare('SELECT id FROM plans WHERE id = ?').bind(id).first())) throw new HttpError(404, 'No such activity');
  await env.DB.batch(changes);
  return getPlan(env, id);
}

async function tickPlanBag(request, env, id, code) {
  const ready = !!(await body(request)).ready;
  const { meta } = await env.DB.prepare(`INSERT INTO plan_bags (plan_id, bag_id, ready, picked) SELECT plan_id, bag_id, ?, 0 FROM ${ON_PLAN} WHERE plan_id = ? AND bag_id = ?
    ON CONFLICT DO UPDATE SET ready = excluded.ready`).bind(ready ? 1 : 0, id, code).run();
  if (!meta.changes) throw new HttpError(404, 'That bag is no longer in this activity');
  return json({ ready });
}

async function deletePlan(env, id) {
  await env.DB.prepare('DELETE FROM plans WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

// ---------- lists: the user's own groups of bags ----------

async function readLists(env) {
  const { results } = await env.DB.prepare(`SELECT l.id, l.name,
    (SELECT json_group_array(x.bag_id) FROM list_bags x WHERE x.list_id = l.id) AS bags FROM lists l ORDER BY l.id`).all();
  return results.map((l) => ({ ...l, bags: JSON.parse(l.bags) }));
}

async function requireList(env, id) {
  const list = (await readLists(env)).find((l) => l.id === id);
  if (!list) throw new HttpError(404, 'No such list');
  return list;
}

// A list may be empty, unlike a checklist.
const listCodes = (codes) => JSON.stringify((Array.isArray(codes) ? codes : []).map((c) => text(c).toUpperCase()));

async function createList(request, env) {
  const data = await body(request);
  const [list] = await env.DB.batch([
    env.DB.prepare('INSERT INTO lists (name) VALUES (?) RETURNING id').bind(requiredText(data.name, 'name')),
    // A batch is one transaction, so the highest id is the list just added.
    env.DB.prepare('INSERT INTO list_bags (list_id, bag_id) SELECT (SELECT MAX(id) FROM lists), id FROM bags WHERE id IN (SELECT value FROM json_each(?))')
      .bind(listCodes(data.codes)),
  ]);
  return json({ list: await requireList(env, list.results[0].id) }, 201);
}

// Changes the name, and with codes also which bags are on it. Archived bags can't be picked, so they stay.
async function updateList(request, env, id) {
  const data = await body(request);
  const name = requiredText(data.name, 'name');
  await requireList(env, id);
  const codes = listCodes(data.codes);
  await env.DB.batch([
    env.DB.prepare('UPDATE lists SET name = ? WHERE id = ?').bind(name, id),
    ...(data.codes === undefined ? [] : [
      env.DB.prepare(`DELETE FROM list_bags WHERE list_id = ? AND bag_id NOT IN (SELECT value FROM json_each(?)) AND ${IN_USE}`).bind(id, codes),
      env.DB.prepare('INSERT OR IGNORE INTO list_bags (list_id, bag_id) SELECT ?, id FROM bags WHERE id IN (SELECT value FROM json_each(?))').bind(id, codes),
    ]),
  ]);
  return json({ list: await requireList(env, id) });
}

// Puts one bag on a list ({ on: true }) or takes it off.
async function setListBag(request, env, id, code) {
  const on = !!(await body(request)).on;
  await Promise.all([requireList(env, id), requireBag(env, code)]);
  await env.DB.prepare(on ? 'INSERT OR IGNORE INTO list_bags (list_id, bag_id) VALUES (?, ?)' : 'DELETE FROM list_bags WHERE list_id = ? AND bag_id = ?')
    .bind(id, code).run();
  return json({ on });
}

async function deleteList(env, id) {
  await env.DB.prepare('DELETE FROM lists WHERE id = ?').bind(id).run();
  return json({ ok: true });
}

// ---------- choices: the tap-to-pick lists ----------

async function listChoices(env) {
  const [names, colors] = await env.DB.batch([
    env.DB.prepare('SELECT kind, name FROM choices ORDER BY name'),
    env.DB.prepare('SELECT kind, name, color FROM colors ORDER BY kind, name'),
  ]);
  const of = (kind) => names.results.filter((c) => c.kind === kind).map((c) => c.name);
  return json({ ...Object.fromEntries(GROUPS.map((g) => [g, of(g)])), colors: colors.results });
}

function choice(kind, name) {
  if (!GROUPS.includes(kind)) throw new HttpError(400, 'Unknown list');
  return [kind, cleanName(name)];
}

const cleanName = (name) => requiredText(text(name).replace(/[,\s]+/g, ' '), 'name').slice(0, 60);

async function addChoice(request, env) {
  const data = await body(request);
  const [kind, name] = choice(data.kind, data.name);
  const { results } = await env.DB.prepare(`SELECT x.color, COUNT(*) AS n FROM colors x
      JOIN choices c ON c.kind = x.kind AND c.name = x.name WHERE x.kind = ? GROUP BY x.color`).bind(kind).all();
  const used = (color) => results.find((r) => r.color === color)?.n ?? 0;
  const color = COLORS.reduce((best, c) => (used(c) < used(best) ? c : best));
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO choices (kind, name) VALUES (?, ?)').bind(kind, name),
    env.DB.prepare('INSERT OR IGNORE INTO colors (kind, name, color) VALUES (?, ?, ?)').bind(kind, name, color),
  ]);
  return listChoices(env);
}

// Bags that already use the name keep it, and so does its color.
async function deleteChoice(url, env) {
  await env.DB.prepare('DELETE FROM choices WHERE kind = ? AND name = ?')
    .bind(...choice(url.searchParams.get('kind'), url.searchParams.get('name'))).run();
  return listChoices(env);
}

async function setColor(request, env) {
  const { kind, name, color } = await body(request);
  if (kind !== 'tag' && !GROUPS.includes(kind)) throw new HttpError(400, 'Unknown list');
  if (!COLORS.includes(color)) throw new HttpError(400, 'Unknown color');
  await env.DB.prepare('INSERT INTO colors (kind, name, color) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET color = excluded.color')
    .bind(kind, cleanName(name), color).run();
  return listChoices(env);
}

// ---------- items ----------

async function addItem(request, env, code) {
  await requireBag(env, code);
  const data = await body(request);
  const item = { bag_id: code, name: requiredText(data.name, 'name'), quantity: quantity(data.quantity), notes: text(data.notes) };
  const [res] = await env.DB.batch([
    env.DB.prepare('INSERT INTO items (bag_id, name, quantity, notes) VALUES (?, ?, ?, ?) RETURNING *')
      .bind(item.bag_id, item.name, item.quantity, item.notes),
    log(env, [itemAdded(item)]),
    touch(env, code),
  ]);
  return json({ item: res.results[0] }, 201);
}

async function updateItem(request, env, id) {
  const item = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
  if (!item) throw new HttpError(404, 'No such item');
  const data = await body(request);
  const from = await requireBag(env, item.bag_id);
  const bagId = data.bag_id !== undefined ? String(data.bag_id).toUpperCase() : item.bag_id;
  const to = bagId === item.bag_id ? from : await requireBag(env, bagId);
  const next = {
    name: data.name !== undefined ? requiredText(data.name, 'name') : item.name,
    quantity: data.quantity !== undefined ? quantity(data.quantity) : item.quantity,
    notes: data.notes !== undefined ? text(data.notes) : item.notes,
    keywords: data.keywords !== undefined ? keywordList(data.keywords) : item.keywords,
  };
  const [res] = await env.DB.batch([
    env.DB.prepare('UPDATE items SET bag_id = ?, name = ?, quantity = ?, notes = ?, keywords = ? WHERE id = ? RETURNING *')
      .bind(to.id, next.name, next.quantity, next.notes, next.keywords, id),
    log(env, itemChanges(item, next, from, to)),
    touch(env, from.id),
    touch(env, to.id),
  ]);
  return json({ item: res.results[0] });
}

async function deleteItem(env, id) {
  const item = await env.DB.prepare('SELECT bag_id, name, quantity, photo FROM items WHERE id = ?').bind(id).first();
  if (!item) throw new HttpError(404, 'No such item');
  await env.DB.batch([
    env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id),
    log(env, [itemRemoved(item)]),
    touch(env, item.bag_id),
  ]);
  await dropItemPhoto(env, item.photo);
  return json({ ok: true });
}

// Gives one of a bag's listed items a page of its own: it becomes an item with a code, still in that bag,
// and takes the line's name, notes, search words and photo. With a quantity above 1, one of them gets the
// page and the line stays for the rest.
async function itemToPage(env, id) {
  const item = await env.DB.prepare('SELECT * FROM items WHERE id = ?').bind(id).first();
  if (!item) throw new HttpError(404, 'No such item');
  const bag = await requireBag(env, item.bag_id);
  let code = newCode();
  while (await env.DB.prepare('SELECT 1 FROM bags WHERE id = ?').bind(code).first()) code = newCode();
  // The photo gets a copy under a key of its own, with a fingerprint, so the camera finds the item again.
  const photo = [];
  const file = item.photo && await env.PHOTOS.get(item.photo);
  if (file) {
    const data = await file.arrayBuffer();
    const type = file.httpMetadata?.contentType || 'image/jpeg';
    const key = `${code}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${item.photo.split('.').pop()}`;
    const [embedding] = await Promise.all([tryEmbed(env, data, type), env.PHOTOS.put(key, data, { httpMetadata: { contentType: type } })]);
    photo.push(env.DB.prepare('INSERT INTO photos (key, bag_id, embedding) VALUES (?, ?, ?)').bind(key, code, embedding));
  }
  const rest = item.quantity - 1;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO bags (id, name, description, kind, inside) VALUES (?, ?, ?, 'item', ?)").bind(code, item.name, item.notes, bag.id),
    ...addTags(env, code, tagList(item.keywords)),
    ...photo,
    rest > 0 ? env.DB.prepare('UPDATE items SET quantity = ? WHERE id = ?').bind(rest, id) : env.DB.prepare('DELETE FROM items WHERE id = ?').bind(id),
    log(env, [entry(code, 'bag', `Item added from the list of "${bag.name}" (${bag.id})`), entry(bag.id, 'item', `"${item.name}" (${code}) given its own page`)]),
    touch(env, bag.id),
  ]);
  if (rest <= 0) await dropItemPhoto(env, item.photo);
  return getBag(env, code).then((r) => withStatus(r, 201));
}

// Adds many items at once from typed lines: { lines: ["2 x Headlamp", "Tent stakes x12", "Rope"] }, or one string with a line each.
async function addItems(request, env, code) {
  await requireBag(env, code);
  const { lines } = await body(request);
  const items = (Array.isArray(lines) ? lines : text(lines).split('\n')).map(text).filter(Boolean).map((line) => {
    const front = line.match(/^(\d{1,5})\s*[x×]\s+(.+)$/i);
    const back = line.match(/^(.+?)\s+[x×]\s*(\d{1,5})$/i);
    if (front) return { name: front[2], quantity: Number(front[1]) };
    return back ? { name: back[1], quantity: Number(back[2]) } : { name: line, quantity: 1 };
  });
  if (!items.length) throw new HttpError(400, 'Type at least one item');
  if (items.length > MAX_BULK_ITEMS) throw new HttpError(400, `Add at most ${MAX_BULK_ITEMS} items at a time`);
  return json({ items: await insertItems(env, code, items) }, 201);
}

// One statement for all of them, because D1 limits how many a request may run.
async function insertItems(env, code, items, photo = null) {
  const rows = items.map((i) => ({ bag_id: code, name: requiredText(i.name, 'name'), quantity: quantity(i.quantity), keywords: keywordList(i.keywords) }));
  const [res] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO items (bag_id, name, quantity, keywords, photo)
      SELECT ?1, json_extract(value, '$.name'), json_extract(value, '$.quantity'), json_extract(value, '$.keywords'), ?3 FROM json_each(?2) ORDER BY key RETURNING *`)
      .bind(code, JSON.stringify(rows), photo),
    log(env, rows.map(itemAdded)),
    touch(env, code),
  ]);
  return res.results;
}

// ---------- item photos ----------
// Kept in the same bucket as bag photos under keys starting with "item-", and served the same way, but
// never rows in photos: they are not fingerprinted and never match a bag.

async function saveItemPhoto(env, code, { type, data }) {
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
  const key = `item-${code}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  await env.PHOTOS.put(key, data, { httpMetadata: { contentType: type } });
  return key;
}

// Removes the file once no item shows it any more.
async function dropItemPhoto(env, key) {
  if (!key || await env.DB.prepare('SELECT 1 FROM items WHERE photo = ? LIMIT 1').bind(key).first()) return;
  await env.PHOTOS.delete(key);
}

// A photo becomes an item, named from what it shows; with many, every item in the photo. The photo is
// always kept: when it can't be read, it becomes one item to name by hand, and named says so.
async function addItemsFromPhoto(request, env, code, many) {
  await requireBag(env, code);
  const image = await readImage(request);
  const [key, found] = await Promise.all([
    saveItemPhoto(env, code, image),
    describeItems(env, image, many).catch((err) => { console.error('Naming items failed', err); return []; }),
  ]);
  const items = await insertItems(env, code, found.length ? found : [{ name: 'Unnamed item' }], key);
  return json({ items, named: found.length > 0 }, 201);
}

// Gives an item a photo, or with no request takes it away. Its name stays as it is.
async function setItemPhoto(request, env, id) {
  const item = await env.DB.prepare('SELECT id, bag_id, photo FROM items WHERE id = ?').bind(id).first();
  if (!item) throw new HttpError(404, 'No such item');
  const key = request ? await saveItemPhoto(env, item.bag_id, await readImage(request)) : null;
  const [res] = await env.DB.batch([
    env.DB.prepare('UPDATE items SET photo = ? WHERE id = ? RETURNING *').bind(key, id),
    touch(env, item.bag_id),
  ]);
  await dropItemPhoto(env, item.photo);
  return json({ item: res.results[0] });
}

// ---------- photos ----------

// source: a Request, or a File from a multipart form
async function readImage(source) {
  const type = (source instanceof Request ? source.headers.get('Content-Type') || '' : source.type).split(';')[0].trim();
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(type)) {
    throw new HttpError(415, 'Upload a JPEG, PNG or WebP image');
  }
  const data = await source.arrayBuffer();
  if (!data.byteLength) throw new HttpError(400, 'Empty upload');
  if (data.byteLength > MAX_PHOTO_BYTES) throw new HttpError(413, 'Photo is larger than 10 MB');
  return { type, data };
}

// The fingerprint is a bonus: a photo is still saved when Workers AI is down or over its daily limit.
async function tryEmbed(env, data, type) {
  try {
    return encodeEmbedding(await embedImage(env, data, type));
  } catch (err) {
    console.error('Embedding failed', err);
    return null;
  }
}

async function addPhoto(request, env, code) {
  await requireBag(env, code);
  const { type, data } = await readImage(request);
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
  const key = `${code}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  const [embedding] = await Promise.all([
    tryEmbed(env, data, type),
    env.PHOTOS.put(key, data, { httpMetadata: { contentType: type } }),
  ]);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO photos (key, bag_id, embedding) VALUES (?, ?, ?)').bind(key, code, embedding),
    log(env, [entry(code, 'photo', 'Photo added')]),
    touch(env, code),
  ]);
  return json({ photo: { key, bag_id: code } }, 201);
}

async function movePhoto(request, env, key) {
  const photo = await env.DB.prepare('SELECT bag_id FROM photos WHERE key = ?').bind(key).first();
  if (!photo) throw new HttpError(404, 'No such photo');
  const into = text((await body(request)).bag_id).toUpperCase();
  const [from, to] = await Promise.all([requireBag(env, photo.bag_id), requireBag(env, into)]);
  await env.DB.batch([
    env.DB.prepare('UPDATE photos SET bag_id = ? WHERE key = ?').bind(into, key),
    log(env, from.id === to.id ? [] : [
      entry(from.id, 'photo', `Photo moved to ${to.name}`),
      entry(to.id, 'photo', `Photo moved here from ${from.name}`),
    ]),
    touch(env, photo.bag_id),
    touch(env, into),
  ]);
  return json({ photo: { key, bag_id: into } });
}

async function deletePhoto(env, key) {
  const photo = await env.DB.prepare('SELECT bag_id FROM photos WHERE key = ?').bind(key).first();
  if (!photo) throw new HttpError(404, 'No such photo');
  await env.PHOTOS.delete(key);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM photos WHERE key = ?').bind(key),
    log(env, [entry(photo.bag_id, 'photo', 'Photo deleted')]),
    touch(env, photo.bag_id),
  ]);
  return json({ ok: true });
}

// Takes up to 3 photos of one bag ("image" fields of a multipart form). Returns the saved bag they show,
// if any, other bags that look similar, and a name, description and tags. The photos are not stored.
// ?describe=0 leaves out the last part, for when a new bag won't be made.
async function identify(request, env, ctx, url) {
  const form = await request.formData().catch(() => { throw new HttpError(400, 'Expected a multipart form'); });
  const files = form.getAll('image').filter((f) => typeof f !== 'string').slice(0, MAX_IDENTIFY_PHOTOS);
  if (!files.length) throw new HttpError(400, 'image is required');
  const images = await Promise.all(files.map(readImage));

  const [found, described] = await Promise.allSettled([findBag(env, images), url.searchParams.get('describe') === '0' ? null : describe(env, images)]);
  for (const r of [found, described]) if (r.status === 'rejected') console.error('Identify failed', r.reason);
  if (found.status === 'fulfilled') ctx.waitUntil(fillMissingEmbeddings(env));
  return json({
    checked: found.status === 'fulfilled',
    match: null,
    similar: [],
    ...(found.status === 'fulfilled' ? found.value : {}),
    suggestion: described.status === 'fulfilled' ? described.value : null,
  });
}

async function describe(env, images) {
  const suggestion = await describeBag(env, images);
  return { ...suggestion, tags: tagList(suggestion.tags) };
}

// Photos a new one can match. A bag held for review is not one yet, so its photos are left out.
const MATCHABLE = "SELECT key, bag_id, embedding FROM photos WHERE embedding IS NOT NULL AND bag_id IN (SELECT id FROM bags WHERE review = '')";

async function matchesPhoto(env, image, key) {
  const obj = await env.PHOTOS.get(key);
  if (!obj) return false;
  return isSameBag(env, image, { data: await obj.arrayBuffer(), type: obj.httpMetadata?.contentType || 'image/jpeg' });
}

// One frame from the live camera. Cheap by design: a fingerprint every time, and a side-by-side check
// only for the closest bag, if it is close. ?skip lists bags already ruled out for this view.
async function scan(request, env, url) {
  const image = await readImage(request);
  const skip = new Set((url.searchParams.get('skip') || '').split(','));
  const [target, { results }] = await Promise.all([
    embedImage(env, image.data, image.type),
    env.DB.prepare(MATCHABLE).all(),
  ]);
  const [best] = rankBags([target], results.filter((r) => !skip.has(r.bag_id)), 1);
  if (!best || best.score < SCAN_MIN_SCORE) return json({ match: null, rejected: null });
  if (!(await matchesPhoto(env, image, best.key))) return json({ match: null, rejected: best.bag_id });
  const bag = await env.DB.prepare(`SELECT ${SUMMARY} FROM bags b WHERE b.id = ?`).bind(best.bag_id).first();
  return json({ match: summary(bag), rejected: null });
}

async function findBag(env, images) {
  const targets = await Promise.all(images.map((i) => embedImage(env, i.data, i.type)));
  const { results } = await env.DB.prepare(MATCHABLE).all();
  const ranked = rankBags(targets, results);
  if (!ranked.length) return { match: null, similar: [] };

  const [same, { results: rows }] = await Promise.all([
    Promise.all(ranked.map(({ key, target }) => matchesPhoto(env, images[target], key))),
    env.DB.prepare(`SELECT ${SUMMARY} FROM bags b WHERE b.id IN (${ranked.map(() => '?').join(', ')})`)
      .bind(...ranked.map((r) => r.bag_id)).all(),
  ]);
  const bags = ranked.map((r) => summary(rows.find((b) => b.id === r.bag_id)));
  const match = bags.find((_, i) => same[i]) ?? null;
  return { match, similar: bags.filter((b) => b !== match) };
}

// Photos saved while Workers AI was unavailable, or before matching existed.
async function fillMissingEmbeddings(env) {
  const { results } = await env.DB.prepare('SELECT key FROM photos WHERE embedding IS NULL ORDER BY created_at DESC LIMIT 5').all();
  for (const { key } of results) {
    const obj = await env.PHOTOS.get(key);
    if (!obj) continue;
    const embedding = await tryEmbed(env, await obj.arrayBuffer(), obj.httpMetadata?.contentType || 'image/jpeg');
    if (embedding) await env.DB.prepare('UPDATE photos SET embedding = ? WHERE key = ?').bind(embedding, key).run();
  }
}

async function servePhoto(env, key) {
  const obj = await env.PHOTOS.get(key);
  if (!obj) throw new HttpError(404, 'No such photo');
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('ETag', obj.httpEtag);
  // Photo keys are unique and never overwritten, so they can be cached forever.
  headers.set('Cache-Control', 'private, max-age=31536000, immutable');
  return new Response(obj.body, { headers });
}

// ---------- search ----------

// Leaves out archived bags and ones held for review, except by their exact code.
async function search(env, q) {
  q = q.trim();
  if (!q) return json({ items: [], bags: [] });
  const like = `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
  const [items, bags] = await env.DB.batch([
    env.DB.prepare(`
      SELECT i.*, b.name AS bag_name, b.location AS bag_location, b.room AS bag_room,
        (SELECT p.key FROM photos p WHERE p.bag_id = b.id ORDER BY p.created_at DESC, p.key DESC LIMIT 1) AS bag_cover
      FROM items i JOIN bags b ON b.id = i.bag_id
      WHERE ${USED} AND (i.name LIKE ?1 ESCAPE '\\' OR i.notes LIKE ?1 ESCAPE '\\' OR i.keywords LIKE ?1 ESCAPE '\\')
      ORDER BY i.name COLLATE NOCASE LIMIT 100`).bind(like),
    env.DB.prepare(`
      SELECT ${SUMMARY} FROM bags b
      WHERE b.id = ?2 OR ${USED} AND (b.name LIKE ?1 ESCAPE '\\' OR ${GROUPS.map((g) => `b.${g} LIKE ?1 ESCAPE '\\'`).join(' OR ')}
        OR b.description LIKE ?1 ESCAPE '\\' OR b.will_hold LIKE ?1 ESCAPE '\\' OR (?2 = 'EMPTY' AND ${IS_EMPTY})
        OR EXISTS (SELECT 1 FROM bag_tags t WHERE t.bag_id = b.id AND t.tag LIKE ?1 ESCAPE '\\'))
      ORDER BY b.updated_at DESC LIMIT 200`).bind(like, q.toUpperCase()),
  ]);
  return json({ items: items.results, bags: bags.results.map(summary) });
}

// ---------- QR ----------

function qrSvg(url, code) {
  const qr = qrcode(0, 'M');
  qr.addData(`${url.origin}/b/${code}`);
  qr.make();
  const svg = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  return new Response(svg, {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'public, max-age=86400' },
  });
}

// ---------- helpers ----------

export function newCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

async function body(request) {
  try {
    return await request.json();
  } catch {
    throw new HttpError(400, 'Expected a JSON body');
  }
}

function text(v) {
  return v == null ? '' : String(v).trim().slice(0, 2000);
}

const splitPicks = (v) => (Array.isArray(v) ? v.map(text) : text(v).split(',')).map((n) => n.trim()).filter(Boolean);

// Picked names as "A, B", without repeats. Accepts an array or a comma-separated string.
function picks(v) {
  const names = splitPicks(v);
  return names.filter((n, i) => names.findIndex((x) => x.toLowerCase() === n.toLowerCase()) === i).join(', ').slice(0, 1000);
}

// Accepts an array or a comma-separated string.
function tagList(v) {
  const raw = Array.isArray(v) ? v : text(v).split(',');
  const tags = raw.map((t) => text(t).toLowerCase().replace(/[,\s]+/g, ' ').trim().slice(0, 40)).filter(Boolean);
  return [...new Set(tags)].slice(0, 20);
}

// Search words for an item as "a, b". Accepts an array or a comma-separated string.
const keywordList = (v) => tagList(v).join(', ');

function requiredText(v, field) {
  const t = text(v);
  if (!t) throw new HttpError(400, `${field} is required`);
  return t.slice(0, 200);
}

function quantity(v) {
  const n = v === undefined || v === '' ? 1 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 100000) throw new HttpError(400, 'quantity must be a whole number');
  return n;
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  });
}

function withStatus(response, status) {
  return new Response(response.body, { status, headers: response.headers });
}

// For src/analysis.js.
export { HttpError, SUMMARY, USED, fillMissingEmbeddings, json, readImage, summary, tryEmbed };
