// AI Analysis: looks through the saved bags and photos for things worth fixing, a little at a time.
// It only suggests. Rows in `findings` (migration 0014) hold the suggestions and what was already checked.
import { entry, log } from './activity.js';
import { decodeEmbedding, isSameBag, photoTurn, rankBags } from './vision.js';
import { HttpError, SUMMARY, USED, fillMissingEmbeddings, json, readImage, summary, tryEmbed } from './worker.js';

// Fingerprints this close get a side-by-side check, at most MAX_PAIRS per bag.
const PAIR_MIN_SCORE = 0.75;
const MAX_PAIRS = 3;
const PHOTOS_PER_STEP = 3;

// Functions, because worker.js and this file import each other: USED isn't set yet when this file loads.
const unscanned = () => `FROM bags b WHERE ${USED}
  AND EXISTS (SELECT 1 FROM photos p WHERE p.bag_id = b.id AND p.embedding IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM findings f WHERE f.kind = 'scanned' AND f.bag_id = b.id)`;
const unturned = () => `FROM photos p JOIN bags b ON b.id = p.bag_id WHERE ${USED}
  AND NOT EXISTS (SELECT 1 FROM findings f WHERE f.kind = 'rotate' AND f.photo = p.key)`;

export async function route(request, env, ctx, path, method) {
  let m;
  if (path === '/api/analysis' && method === 'GET') return json(await report(env));
  if (path === '/api/analysis/step' && method === 'POST') return step(env, ctx);
  if ((m = path.match(/^\/api\/analysis\/(\d+)$/)) && method === 'DELETE') return dismiss(env, Number(m[1]));
  if ((m = path.match(/^\/api\/photos\/([\w.-]+)\/image$/)) && method === 'PUT') return replacePhoto(request, env, m[1]);
  return null;
}

const save = (env, kind, { bag = null, other = null, photo = null, detail = {}, open = false }) =>
  env.DB.prepare('INSERT OR IGNORE INTO findings (kind, bag_id, other_id, photo, detail, status) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(kind, bag, other, photo, JSON.stringify(detail), open ? 'open' : 'clear');

// What is open, and how much is still to check.
async function report(env) {
  const [pairs, turns, bagsLeft, photosLeft] = await env.DB.batch([
    env.DB.prepare(`SELECT f.id, f.bag_id, f.other_id, f.detail FROM findings f JOIN bags b ON b.id = f.bag_id JOIN bags o ON o.id = f.other_id
      WHERE f.kind = 'duplicate' AND f.status = 'open' AND ${USED} AND ${USED.replaceAll('b.', 'o.')}
        AND b.duplicate_of IS NOT o.id AND o.duplicate_of IS NOT b.id ORDER BY f.id DESC`),
    env.DB.prepare(`SELECT f.id, f.photo, f.detail, b.id AS bag_id, b.name AS bag_name FROM findings f JOIN photos p ON p.key = f.photo JOIN bags b ON b.id = p.bag_id
      WHERE f.kind = 'rotate' AND f.status = 'open' AND ${USED} ORDER BY f.id DESC`),
    env.DB.prepare(`SELECT COUNT(*) AS n ${unscanned()}`),
    env.DB.prepare(`SELECT COUNT(*) AS n ${unturned()}`),
  ]);
  const ids = [...new Set(pairs.results.flatMap((f) => [f.bag_id, f.other_id]))];
  const { results: rows } = ids.length
    ? await env.DB.prepare(`SELECT ${SUMMARY} FROM bags b WHERE b.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)).all()
    : { results: [] };
  const bag = (id) => summary(rows.find((b) => b.id === id));
  return {
    // keep: the one added first; combining moves the other into it.
    duplicates: pairs.results.map((f) => {
      const [keep, extra] = [bag(f.bag_id), bag(f.other_id)].sort((x, y) => x.created_at.localeCompare(y.created_at));
      const { a_photo: a, b_photo: b } = JSON.parse(f.detail);
      const photo = (x) => (x.id === f.bag_id ? a : b) ?? x.cover;
      return { id: f.id, keep: { ...keep, cover: photo(keep) }, extra: { ...extra, cover: photo(extra) } };
    }),
    rotations: turns.results.map((f) => ({ id: f.id, photo: f.photo, turn: JSON.parse(f.detail).turn, bag: { id: f.bag_id, name: f.bag_name } })),
    left: { bags: bagsLeft.results[0].n, photos: photosLeft.results[0].n },
  };
}

// One small piece of work, so no request runs long: one bag compared with the others, or a few photos
// checked for which way is up. The page calls this until nothing is left.
async function step(env, ctx) {
  ctx.waitUntil(fillMissingEmbeddings(env));
  try {
    const bag = await env.DB.prepare(`SELECT b.id ${unscanned()} ORDER BY b.created_at DESC LIMIT 1`).first();
    const found = bag ? await compareBag(env, bag.id) : await turnPhotos(env);
    return json({ found, ...(await report(env)) });
  } catch (err) {
    if (err instanceof HttpError) throw err;
    console.error('Analysis step failed', err);
    throw new HttpError(503, "The AI isn't available right now. Try again later.");
  }
}

async function loadPhoto(env, key) {
  const obj = await env.PHOTOS.get(key);
  return obj && { data: await obj.arrayBuffer(), type: obj.httpMetadata?.contentType || 'image/jpeg' };
}

// Is this bag also saved under another code? Fingerprints shortlist, the vision model decides.
// A pair is only ever checked once, whichever of the two is compared first.
async function compareBag(env, code) {
  const [{ results: photos }, { results: known }] = await env.DB.batch([
    env.DB.prepare(`SELECT p.key, p.bag_id, p.embedding FROM photos p JOIN bags b ON b.id = p.bag_id WHERE ${USED} AND p.embedding IS NOT NULL`),
    env.DB.prepare("SELECT bag_id, other_id FROM findings WHERE kind = 'duplicate' AND (bag_id = ?1 OR other_id = ?1)").bind(code),
  ]);
  const mine = photos.filter((p) => p.bag_id === code);
  const seen = new Set(known.flatMap((f) => [f.bag_id, f.other_id]));
  const close = rankBags(mine.map((p) => decodeEmbedding(p.embedding)), photos.filter((p) => p.bag_id !== code && !seen.has(p.bag_id)), MAX_PAIRS)
    .filter((r) => r.score >= PAIR_MIN_SCORE);
  const same = await Promise.all(close.map(async (r) => {
    const [a, b] = await Promise.all([loadPhoto(env, mine[r.target].key), loadPhoto(env, r.key)]);
    return !!a && !!b && isSameBag(env, a, b);
  }));
  await env.DB.batch([
    ...close.map((r, i) => {
      const [bag, other] = [code, r.bag_id].sort();
      const [a, b] = bag === code ? [mine[r.target].key, r.key] : [r.key, mine[r.target].key];
      return save(env, 'duplicate', { bag, other, detail: { a_photo: a, b_photo: b, score: Math.round(r.score * 100) / 100 }, open: same[i] });
    }),
    save(env, 'scanned', { bag: code }),
  ]);
  return same.filter(Boolean).length;
}

// Which photos are sideways or upside down?
async function turnPhotos(env) {
  const { results } = await env.DB.prepare(`SELECT p.key ${unturned()} ORDER BY p.created_at DESC LIMIT ${PHOTOS_PER_STEP}`).all();
  const turns = await Promise.all(results.map(async ({ key }) => {
    const image = await loadPhoto(env, key);
    return image ? photoTurn(env, image) : 0;
  }));
  if (results.length) await env.DB.batch(results.map(({ key }, i) => save(env, 'rotate', { photo: key, detail: { turn: turns[i] }, open: turns[i] !== 0 })));
  return turns.filter(Boolean).length;
}

// "Different bags" or "Looks fine": the suggestion goes away and is not made again.
async function dismiss(env, id) {
  await env.DB.prepare("UPDATE findings SET status = 'dismissed' WHERE id = ? AND status = 'open'").bind(id).run();
  return json({ ok: true });
}

// Swaps a photo's file for a new version of the same picture, such as a turned one made in the browser.
// Photo files are cached forever by their key, so the new version gets a new key and keeps the old one's place.
async function replacePhoto(request, env, key) {
  const old = await env.DB.prepare('SELECT bag_id, created_at FROM photos WHERE key = ?').bind(key).first();
  if (!old) throw new HttpError(404, 'No such photo');
  const { type, data } = await readImage(request);
  const ext = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[type];
  const next = `${old.bag_id}-${Date.now().toString(36)}-${crypto.randomUUID().slice(0, 8)}.${ext}`;
  const [embedding] = await Promise.all([
    tryEmbed(env, data, type),
    env.PHOTOS.put(next, data, { httpMetadata: { contentType: type } }),
  ]);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO photos (key, bag_id, created_at, embedding) VALUES (?, ?, ?, ?)').bind(next, old.bag_id, old.created_at, embedding),
    env.DB.prepare('DELETE FROM photos WHERE key = ?').bind(key),
    env.DB.prepare('DELETE FROM findings WHERE photo = ?').bind(key),
    // The person just set which way is up, so don't ask about this one.
    save(env, 'rotate', { photo: next, detail: { turn: 0 } }),
    log(env, [entry(old.bag_id, 'photo', 'Photo turned')]),
  ]);
  await env.PHOTOS.delete(key);
  return json({ photo: { key: next, bag_id: old.bag_id } });
}
