// End-to-end API test against a local `wrangler dev` (local D1 + R2, no Cloudflare account needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const state = mkdtempSync(join(tmpdir(), 'bag-inv-'));
let dev;

before(async () => {
  execFileSync('npx', ['wrangler', 'd1', 'migrations', 'apply', 'bag-inventory', '--local', '--persist-to', state], { stdio: 'ignore' });
  dev = spawn('npx', ['wrangler', 'dev', 'test/worker.js', '--local', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', state], {
    stdio: ['ignore', 'pipe', 'pipe'], detached: true,
  });
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(`${BASE}/api/bags`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('wrangler dev did not start');
});

after(() => {
  try { process.kill(-dev.pid); } catch {}
  rmSync(state, { recursive: true, force: true });
});

const call = async (path, opts = {}) => {
  const res = await fetch(BASE + path, opts);
  const type = res.headers.get('content-type') || '';
  return { res, data: type.includes('json') ? await res.json() : await res.text() };
};
const send = (path, method, json) => call(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json) });

test('bag, item, photo, search, QR and SPA flow', async () => {
  const created = await send('/api/bags', 'POST', { name: 'Camping duffel', location: 'Garage, top shelf' });
  assert.equal(created.res.status, 201);
  const code = created.data.bag.id;
  assert.match(code, /^[2-9A-HJKMNP-Z]{6}$/);

  const other = (await send('/api/bags', 'POST', { name: 'Winter bin', location: 'Attic' })).data.bag.id;

  assert.equal((await send(`/api/bags/${code}`, 'POST', {})).res.status, 404);
  assert.equal((await send('/api/bags', 'POST', { name: '  ' })).res.status, 400);

  const item = (await send(`/api/bags/${code}/items`, 'POST', { name: 'Headlamp', quantity: 2 })).data.item;
  assert.equal(item.quantity, 2);
  await send(`/api/bags/${code}/items`, 'POST', { name: 'Tent stakes', quantity: 12, notes: 'aluminium' });

  // Lower-case code works too.
  const bag = (await call(`/api/bags/${code.toLowerCase()}`)).data.bag;
  assert.equal(bag.items.length, 2);

  // Photo upload, serve, delete.
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
  const up = await call(`/api/bags/${code}/photos`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
  assert.equal(up.res.status, 201);
  const photo = await fetch(`${BASE}/photos/${up.data.photo.key}`);
  assert.equal(photo.headers.get('content-type'), 'image/png');
  assert.equal((await photo.arrayBuffer()).byteLength, png.byteLength);
  assert.equal((await call(`/api/bags/${code}/photos`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).res.status, 415);

  // Gallery has the cover and count; most recently changed first.
  const { bags } = (await call('/api/bags')).data;
  assert.equal(bags[0].id, code);
  assert.equal(bags[0].item_count, 2);
  assert.equal(bags[0].cover, up.data.photo.key);

  // Search across items, bag location and code.
  const sr = (await call('/api/search?q=headl')).data;
  assert.equal(sr.items.length, 1);
  assert.equal(sr.items[0].bag_location, 'Garage, top shelf');
  assert.equal((await call('/api/search?q=attic')).data.bags[0].id, other);
  assert.equal((await call(`/api/search?q=${code.toLowerCase()}`)).data.bags[0].id, code);
  assert.equal((await call('/api/search?q=%25')).data.items.length, 0); // LIKE wildcards are escaped

  // Move item to another bag.
  const moved = (await send(`/api/items/${item.id}`, 'PUT', { bag_id: other.toLowerCase() })).data.item;
  assert.equal(moved.bag_id, other);
  assert.equal((await send(`/api/items/${item.id}`, 'PUT', { bag_id: 'ZZZZZZ' })).res.status, 404);

  // Edit bag.
  const edited = (await send(`/api/bags/${code}`, 'PUT', { location: 'Basement' })).data.bag;
  assert.equal(edited.location, 'Basement');
  assert.equal(edited.name, 'Camping duffel');

  // QR code.
  const qr = await call(`/api/bags/${code}/qr.svg`);
  assert.equal(qr.res.headers.get('content-type'), 'image/svg+xml');
  assert.match(qr.data, /^<svg/);

  // SPA fallback for deep links, and PWA files.
  const page = await call(`/b/${code}`);
  assert.equal(page.res.status, 200);
  assert.match(page.data, /rel="manifest"/);
  const manifest = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
  assert.equal(manifest.display, 'standalone');
  assert.equal((await fetch(`${BASE}/sw.js`)).status, 200);
  assert.equal((await call('/api/nope')).res.status, 404);

  // Delete bag removes items and photos.
  assert.equal((await call(`/api/bags/${code}`, { method: 'DELETE' })).res.status, 200);
  assert.equal((await call(`/api/bags/${code}`)).res.status, 404);
  assert.equal((await fetch(`${BASE}/photos/${up.data.photo.key}`)).status, 404);
  assert.equal((await call('/api/search?q=stakes')).data.items.length, 0);
});

const image = (tag) => ({ method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: `jpeg|${tag}` });
const newBag = async (name, tags) => (await send('/api/bags', 'POST', { name, tags })).data.bag.id;
const identify = async (...tags) => {
  const body = new FormData();
  for (const t of tags) body.append('image', new Blob([`jpeg|${t}`], { type: 'image/jpeg' }), 'photo.jpg');
  return call('/api/identify', { method: 'POST', body });
};

test('item photos, search by what a photo shows, and bulk add', async () => {
  const a = await newBag('Hiking duffel');
  const b = await newBag('Winter bin');
  const add = (code, tag, many) => call(`/api/bags/${code}/items/photo${many ? '?many=1' : ''}`, image(tag));
  const found = async (q) => (await call(`/api/search?q=${q}`)).data.items.map((i) => [i.name, i.bag_name]);
  const served = async (key) => (await fetch(`${BASE}/photos/${key}`)).status;

  // One photo, one item: named from the photo, with words to find it by.
  const one = await add(a, 'lantern+rope');
  assert.equal(one.res.status, 201);
  assert.deepEqual(one.data.items.map((i) => [i.name, i.quantity, i.keywords]), [['Black lantern', 1, 'lantern gear, camping']]);
  const { photo } = one.data.items[0];
  assert.match(photo, /^item-/);
  assert.equal(await served(photo), 200);
  assert.deepEqual(await found('lantern'), [['Black lantern', 'Hiking duffel']]);
  assert.deepEqual(await found('gear'), [['Black lantern', 'Hiking duffel']]); // a keyword
  assert.equal((await call('/api/search?q=lantern')).data.items[0].photo, photo);

  // It is not a photo of the bag: no cover, and nothing to match.
  const bag = (await call(`/api/bags/${a}`)).data.bag;
  assert.deepEqual([bag.photos.length, bag.items[0].photo], [0, photo]);
  assert.equal((await identify('lantern')).data.match, null);
  assert.equal(bag.activity[0].text, 'Added Black lantern');

  // One photo of several items lists them all; they share the photo until the last one goes.
  const many = (await add(b, 'stove+rope', true)).data.items;
  assert.deepEqual(many.map((i) => [i.name, i.quantity]), [['Black stove', 1], ['Black rope', 2]]);
  assert.equal(many[0].photo, many[1].photo);
  await call(`/api/items/${many[0].id}`, { method: 'DELETE' });
  assert.equal(await served(many[1].photo), 200);
  await send(`/api/items/${many[1].id}`, 'PUT', { bag_id: a }); // the photo moves along with the item
  await call(`/api/bags/${b}`, { method: 'DELETE' });
  assert.equal(await served(many[1].photo), 200);
  assert.deepEqual(await found('rope'), [['Black rope', 'Hiking duffel']]);
  await call(`/api/items/${many[1].id}`, { method: 'DELETE' });
  assert.equal(await served(many[1].photo), 404);

  // A photo that can't be read is kept as an item to name by hand.
  for (const tag of ['down', 'nothing']) {
    const { data } = await add(a, tag, tag === 'nothing');
    assert.deepEqual([data.named, data.items.length, data.items[0].name], [false, 1, 'Unnamed item']);
    assert.equal(await served(data.items[0].photo), 200);
  }
  assert.equal((await call(`/api/bags/${a}/items/photo`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' })).res.status, 415);
  assert.equal((await add('ZZZZZZ', 'rope')).res.status, 404);

  // An item added by name can get a photo later, change it and lose it; search words can be edited.
  const typed = (await send(`/api/bags/${a}/items/bulk`, 'POST', { lines: '2 x Tent stakes\nSleeping pad x3\n\n  Xbox 2  \nMug' })).data.items;
  assert.deepEqual(typed.map((i) => [i.name, i.quantity]), [['Tent stakes', 2], ['Sleeping pad', 3], ['Xbox 2', 1], ['Mug', 1]]);
  assert.equal((await send(`/api/bags/${a}/items/bulk`, 'POST', { lines: ' \n ' })).res.status, 400);
  assert.equal((await send(`/api/bags/${a}/items/bulk`, 'POST', { lines: Array(201).fill('Peg') })).res.status, 400);
  const mug = typed[3].id;
  const first = (await call(`/api/items/${mug}/photo`, { ...image('mug'), method: 'PUT' })).data.item;
  assert.deepEqual([first.name, await served(first.photo)], ['Mug', 200]);
  const second = (await call(`/api/items/${mug}/photo`, { ...image('mug2'), method: 'PUT' })).data.item;
  assert.deepEqual([await served(first.photo), await served(second.photo)], [404, 200]);
  assert.equal((await call(`/api/items/${mug}/photo`, { method: 'DELETE' })).data.item.photo, null);
  assert.equal(await served(second.photo), 404);
  assert.equal((await send(`/api/items/${mug}`, 'PUT', { keywords: 'Cup, enamel  ware' })).data.item.keywords, 'cup, enamel ware');
  assert.deepEqual(await found('enamel'), [['Mug', 'Hiking duffel']]);
  assert.equal((await send(`/api/items/${mug}`, 'PUT', { name: 'Blue mug' })).data.item.keywords, 'cup, enamel ware');

  // Deleting the bag removes its item photos.
  await call(`/api/bags/${a}`, { method: 'DELETE' });
  assert.equal(await served(photo), 404);
});

test('photo matching, name and tag suggestion', async () => {
  const red = await newBag('Red bag');
  const blue = await newBag('Blue bag');

  // Nothing to match yet, but a name and tags are suggested, and the lookup photo is not stored.
  assert.deepEqual((await identify('red')).data, {
    checked: true, match: null, similar: [],
    suggestion: { kind: 'bag', name: 'red floral tote', description: 'A red print.', tags: ['red flowers', 'tote'], unclear: false },
  });

  const up = await call(`/api/bags/${red}/photos`, image('red'));
  await call(`/api/bags/${blue}/photos`, image('blue'));

  // Another photo of the same bag matches; any photo in a group can be the one that does.
  const again = (await identify('red2')).data;
  assert.equal(again.match.id, red);
  assert.equal(again.match.cover, up.data.photo.key);
  assert.deepEqual(again.similar, []);
  assert.equal((await identify('other', 'red2')).data.match.id, red);

  // A look-alike is only offered as similar.
  const rose = (await identify('rose')).data;
  assert.equal(rose.match, null);
  assert.deepEqual(rose.similar.map((b) => b.id), [red]);

  assert.equal('embedding' in (await call(`/api/bags/${red}`)).data.bag.photos[0], false);

  // Live camera frames: a match, a look-alike that is ruled out and then skipped, and nothing close.
  const scan = async (tag, skip = '') => (await call(`/api/scan?skip=${skip}`, image(tag))).data;
  assert.equal((await scan('red2')).match.id, red);
  assert.deepEqual(await scan('rose'), { match: null, rejected: red });
  assert.deepEqual(await scan('rose', red), { match: null, rejected: null });
  assert.deepEqual(await scan('other'), { match: null, rejected: null });

  // Workers AI down: photos still save, and identify says it could not check.
  assert.equal((await call(`/api/bags/${blue}/photos`, image('down'))).res.status, 201);
  const down = await identify('down');
  assert.equal(down.res.status, 200);
  assert.deepEqual(down.data, { checked: false, match: null, similar: [], suggestion: null });

  assert.equal((await call('/api/identify', image('red'))).res.status, 400);
  assert.equal((await identify()).res.status, 400);
  for (const id of [red, blue]) await call(`/api/bags/${id}`, { method: 'DELETE' });
});

test('tags, moving photos and merging bags', async () => {
  const a = await newBag('Bag A', [' Pink  Flowers ', 'tote', 'TOTE', '']);
  const b = await newBag('Bag B', 'tote, blue leaves');
  const bag = async (id) => (await call(`/api/bags/${id}`)).data.bag;
  assert.deepEqual((await bag(a)).tags, ['pink flowers', 'tote']);
  assert.deepEqual((await bag(b)).tags, ['blue leaves', 'tote']);

  assert.deepEqual((await call('/api/search?q=pink%20flow')).data.bags.map((x) => x.id), [a]);
  assert.deepEqual((await call('/api/bags')).data.bags.find((x) => x.id === a).tags.sort(), ['pink flowers', 'tote']);

  // Editing without tags keeps them; an empty list clears them.
  await send(`/api/bags/${a}`, 'PUT', { location: 'Attic' });
  assert.equal((await bag(a)).tags.length, 2);
  assert.deepEqual((await send(`/api/bags/${a}`, 'PUT', { tags: '' })).data.bag.tags, []);
  await send(`/api/bags/${a}`, 'PUT', { tags: 'pink flowers' });

  const key = (await call(`/api/bags/${a}/photos`, image('red'))).data.photo.key;
  assert.equal((await send(`/api/photos/${key}`, 'PUT', { bag_id: 'ZZZZZZ' })).res.status, 404);
  await send(`/api/photos/${key}`, 'PUT', { bag_id: b });
  assert.equal((await bag(a)).photos.length, 0);
  assert.equal((await bag(b)).photos[0].key, key);

  // Merging moves items, photos and tags, then removes the emptied bag.
  await send(`/api/bags/${b}/items`, 'POST', { name: 'Umbrella' });
  assert.equal((await send(`/api/bags/${b}/merge`, 'POST', { into: b })).res.status, 400);
  assert.equal((await send(`/api/bags/${b}/merge`, 'POST', { into: 'ZZZZZZ' })).res.status, 404);
  const merged = (await send(`/api/bags/${b}/merge`, 'POST', { into: a })).data.bag;
  assert.equal(merged.location, 'Attic');
  assert.deepEqual(merged.tags, ['blue leaves', 'pink flowers', 'tote']);
  assert.deepEqual([merged.items[0].name, merged.photos[0].key], ['Umbrella', key]);
  assert.equal((await call(`/api/bags/${b}`)).res.status, 404);
  assert.equal((await fetch(`${BASE}/photos/${key}`)).status, 200);

  await call(`/api/bags/${a}`, { method: 'DELETE' });
  assert.equal((await call('/api/search?q=pink')).data.bags.length, 0);
});

test('location, room, contents and status lists', async () => {
  const add = (kind, name) => send('/api/choices', 'POST', { kind, name });
  const start = (await call('/api/choices')).data;
  assert.deepEqual([start.location, start.status], [['Traveling'], ['Moving']]);
  await add('room', 'Garage');
  await add('room', 'garage'); // same name, different case
  const { data } = await add('contents', ' Computer,  stuff ');
  assert.deepEqual([data.room, data.contents], [['Garage'], ['Computer stuff']]);
  assert.equal((await add('color', 'red')).res.status, 400);
  assert.equal((await add('location', ' ')).res.status, 400);

  const code = await newBag('Picks');
  const put = async (json) => (await send(`/api/bags/${code}`, 'PUT', json)).data.bag;
  assert.equal((await put({ location: 'House, Garage, house' })).location, 'House, Garage');
  assert.equal((await put({ contents: ['Pens', 'Gym'] })).contents, 'Pens, Gym');
  assert.equal((await put({ description: 'changed' })).description, ''); // descriptions are read-only
  assert.deepEqual((await call('/api/search?q=gym')).data.bags.map((b) => b.id), [code]);

  // Removing a name from the list leaves bags alone.
  assert.deepEqual((await call('/api/choices?kind=room&name=garage', { method: 'DELETE' })).data.room, []);
  assert.equal((await call(`/api/bags/${code}`)).data.bag.location, 'House, Garage');
  await call(`/api/bags/${code}`, { method: 'DELETE' });
});

test('badge colors', async () => {
  const colorOf = (data, kind, name) => data.colors.find((c) => c.kind === kind && c.name === name)?.color;
  const add = async (name) => (await send('/api/choices', 'POST', { kind: 'contents', name })).data;
  await add('Shoes');
  const data = await add('Hats');
  assert.ok(colorOf(data, 'contents', 'Shoes'));
  assert.notEqual(colorOf(data, 'contents', 'Shoes'), colorOf(data, 'contents', 'Hats')); // new names get an unused color

  const put = (json) => send('/api/colors', 'PUT', json);
  assert.equal(colorOf((await put({ kind: 'contents', name: 'shoes', color: 'pink' })).data, 'contents', 'Shoes'), 'pink');
  assert.equal(colorOf((await put({ kind: 'tag', name: 'pink flowers', color: 'red' })).data, 'tag', 'pink flowers'), 'red');
  assert.equal((await put({ kind: 'tag', name: 'tote', color: 'url(x)' })).res.status, 400);
  assert.equal((await put({ kind: 'nope', name: 'tote', color: 'red' })).res.status, 400);
});

test('bulk edit', async () => {
  const make = async (json) => (await send('/api/bags', 'POST', json)).data.bag.id;
  const a = await make({ name: 'A', location: 'House', room: 'Attic', contents: 'Pens', tags: ['tote', 'red'] });
  const b = await make({ name: 'B', location: 'Cabin', status: 'Moving', contents: 'Gym' });
  const c = await make({ name: 'C', location: 'House', room: 'Attic' });
  const bulk = (json) => send('/api/bulk', 'POST', json);

  const { data } = await bulk({
    codes: [a, b.toLowerCase(), 'ZZZZZZ'],
    set: { location: 'Cabin', room: '' },
    add: { status: ['moving', 'Sell'], tags: ['Blue'] },
    remove: { contents: ['pens'], tags: ['red'] },
  });
  assert.equal(data.bags.length, 2);
  const bag = async (id) => (await call(`/api/bags/${id}`)).data.bag;
  const [x, y, z] = await Promise.all([a, b, c].map(bag));
  assert.deepEqual([x.location, x.room, x.status, x.contents, x.tags], ['Cabin', '', 'moving, Sell', '', ['blue', 'tote']]);
  assert.deepEqual([y.location, y.room, y.status, y.contents, y.tags], ['Cabin', '', 'Moving, Sell', 'Gym', ['blue']]);
  assert.deepEqual([z.location, z.room, z.status, z.tags], ['House', 'Attic', '', []]); // not picked

  assert.deepEqual((await call('/api/search?q=sell')).data.bags.map((r) => r.id).sort(), [a, b].sort());
  assert.equal((await bulk({ codes: [] })).res.status, 400);
  assert.equal((await bulk({ codes: ['ZZZZZZ'] })).res.status, 404);
  for (const id of [a, b, c]) await call(`/api/bags/${id}`, { method: 'DELETE' });
});

test('activities', async () => {
  const [a, b, c] = [await newBag('Alpha'), await newBag('Beta'), await newBag('Gamma')];
  const made = await send('/api/plans', 'POST', { name: ' Beach ', codes: [b, a.toLowerCase(), 'ZZZZZZ'] });
  assert.equal(made.res.status, 201);
  const { id } = made.data.plan;
  const ticks = (plan) => plan.bags.map((x) => [x.id, x.ready]);
  assert.deepEqual([made.data.plan.name, ticks(made.data.plan)], ['Beach', [[a, false], [b, false]]]);
  assert.equal((await send('/api/plans', 'POST', { name: 'x', codes: [] })).res.status, 400);
  assert.equal((await send('/api/plans', 'POST', { name: ' ', codes: [a] })).res.status, 400);
  const move = (await send('/api/plans', 'POST', { name: 'New house', codes: [c] })).data.plan.id;

  assert.equal((await send(`/api/plans/${id}/bags/${a}`, 'PUT', { ready: true })).data.ready, true);
  assert.equal((await send(`/api/plans/${id}/bags/${c}`, 'PUT', { ready: true })).res.status, 404); // on the other checklist only
  const list = async () => (await call('/api/plans')).data.plans.map((p) => [p.id, p.ready, p.total]);
  assert.deepEqual(await list(), [[move, 0, 1], [id, 1, 2]]);

  // Changing the bags keeps the ticks of those that stay.
  const changed = (await send(`/api/plans/${id}`, 'PUT', { name: 'Lake', codes: [a, c] })).data.plan;
  assert.deepEqual([changed.name, ticks(changed)], ['Lake', [[a, true], [c, false]]]);
  assert.equal((await send('/api/plans/9999', 'PUT', { name: 'x', codes: [a] })).res.status, 404);

  // A merged bag's place is taken by the bag it went into; a deleted bag drops off.
  await send(`/api/bags/${a}/merge`, 'POST', { into: b });
  assert.deepEqual(ticks((await call(`/api/plans/${id}`)).data.plan), [[b, true], [c, false]]);
  assert.equal((await call(`/api/bags/${c}`, { method: 'DELETE' })).res.status, 200);
  assert.deepEqual(await list(), [[move, 0, 0], [id, 1, 1]]);

  for (const p of [id, move]) await call(`/api/plans/${p}`, { method: 'DELETE' });
  assert.equal((await call(`/api/plans/${id}`)).res.status, 404);
  assert.equal((await call(`/api/bags/${b}`)).res.status, 200); // the bags stay
  await call(`/api/bags/${b}`, { method: 'DELETE' });
});

test('reminders', async () => {
  const [a, b] = [await newBag('Remind A'), await newBag('Remind B')];
  const of = async (id) => (await call(`/api/bags/${id}`)).data.bag.reminder;
  const put = (id, json) => send(`/api/bags/${id}/reminder`, 'PUT', json);
  assert.equal(await of(a), null);
  await put(a, { note: ' Fix zipper ', date: '2027-01-31' });
  assert.deepEqual(await of(a), { note: 'Fix zipper', date: '2027-01-31' });
  const { bags } = (await call('/api/bags')).data;
  assert.equal(bags.find((x) => x.id === a).reminder.note, 'Fix zipper');
  assert.equal(bags.find((x) => x.id === b).reminder, null);
  assert.equal((await put(a, { date: 'soon' })).res.status, 400);
  assert.equal((await put('ZZZZZZ', {})).res.status, 404);

  // Merging keeps both notes and the earlier date.
  await put(b, { note: 'Empty it', date: '2027-01-02' });
  await send(`/api/bags/${a}/merge`, 'POST', { into: b });
  assert.deepEqual(await of(b), { note: 'Empty it\nFix zipper', date: '2027-01-02' });
  await call(`/api/bags/${b}/reminder`, { method: 'DELETE' });
  assert.equal(await of(b), null);
  await put(b, {});
  assert.equal((await call(`/api/bags/${b}`, { method: 'DELETE' })).res.status, 200); // with a reminder set
});

test('empty bags and plans for what goes in', async () => {
  const a = await newBag('Pouch');
  const b = await newBag('Other');
  const bag = async (id) => (await call(`/api/bags/${id}`)).data.bag;
  const put = async (id, json) => (await send(`/api/bags/${id}`, 'PUT', json)).data.bag;
  const bulk = async (json) => (await send('/api/bulk', 'POST', { codes: [a], ...json })).data.bags[0];
  const find = async (q) => (await call(`/api/search?q=${q}`)).data.bags.map((x) => x.id);
  // As the bag page, the gallery and search each see it.
  const empty = async (id) => {
    const seen = [(await bag(id)).empty, (await call('/api/bags')).data.bags.find((x) => x.id === id).empty, (await find('empty')).includes(id)];
    assert.equal(new Set(seen).size, 1, `they disagree: ${seen}`);
    return seen[0];
  };

  // Empty follows from what is in the bag, and can't be set.
  assert.equal(await empty(a), true);
  assert.equal((await put(a, { contents: 'Gym', empty: true })).empty, false);
  assert.equal(await empty(a), false);
  assert.equal((await put(a, { contents: '' })).empty, true);
  assert.equal((await bulk({ add: { contents: 'Pens' } })).empty, false);
  assert.equal((await bulk({ remove: { contents: 'Pens' } })).empty, true);
  const item = (await send(`/api/bags/${a}/items`, 'POST', { name: 'Pen' })).data.item.id;
  assert.equal(await empty(a), false);
  await send(`/api/items/${item}`, 'PUT', { bag_id: b });
  assert.deepEqual([await empty(a), await empty(b)], [true, false]);

  // A plan doesn't fill the bag.
  const planned = await put(a, { will_hold: ' my pens ' });
  assert.deepEqual([planned.will_hold, planned.empty, planned.activity[0].text], ['my pens', true, 'Planned to hold: my pens']);
  assert.ok((await find('pens')).includes(a));
  assert.equal((await put(a, { name: 'Pen pouch' })).will_hold, 'my pens');

  // Merging keeps both plans.
  await put(b, { will_hold: 'paint' });
  const merged = (await send(`/api/bags/${b}/merge`, 'POST', { into: a })).data.bag;
  assert.deepEqual([merged.empty, merged.will_hold, merged.items.length], [false, 'my pens, paint', 1]);
  await call(`/api/items/${item}`, { method: 'DELETE' });
  assert.equal(await empty(a), true);
  assert.equal((await put(a, { will_hold: '' })).activity[0].text, 'Plan removed: my pens, paint');
  await call(`/api/bags/${a}`, { method: 'DELETE' });
});

// Bags from before rooms existed keep every name, in the right group.
test('migration splits locations into location and room', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bag-mig-'));
  const db = new DatabaseSync(join(dir, 'x.db'));
  const files = readdirSync('migrations').sort();
  const run = (names) => { for (const f of names) db.exec(readFileSync(join('migrations', f), 'utf8')); };
  run(files.filter((f) => f < '0005'));
  db.exec(`INSERT INTO choices VALUES ('location', 'Lake house'), ('location', 'Garage'), ('contents', 'Pens');
    INSERT INTO bags (id, name, location, updated_at) VALUES ('A', 'a', 'garage, Lake house', 'then'), ('B', 'b', 'Attic,Garage', 'then'), ('C', 'c', '', 'then'), ('D', 'd', 'Shelf', 'then')`);
  run(files.filter((f) => f >= '0005'));
  const rows = db.prepare('SELECT id, location, room, updated_at FROM bags ORDER BY id').all().map((r) => Object.values(r));
  assert.deepEqual(rows, [['A', 'Lake house', 'Garage', 'then'], ['B', '', 'Attic, Garage', 'then'], ['C', '', '', 'then'], ['D', 'Shelf', '', 'then']]);
  assert.deepEqual(db.prepare("SELECT name FROM choices WHERE kind = 'room'").all().map((r) => r.name), ['Garage']);
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test('activity log', async () => {
  const log = async (id) => (await call(`/api/bags/${id}`)).data.bag.activity.map((a) => a.text);
  // Runs the change, then returns only the lines it added, oldest first.
  const added = async (id, change) => {
    const before = (await log(id)).length;
    await change();
    const now = await log(id);
    return now.slice(0, now.length - before).reverse();
  };
  const a = (await send('/api/bags', 'POST', { name: 'Tote', location: 'Home', tags: 'pink' })).data.bag.id;
  const b = await newBag('Duffel');
  assert.deepEqual(await log(a), ['Bag added']);

  const put = (json) => () => send(`/api/bags/${a}`, 'PUT', json);
  assert.deepEqual(await added(a, put({ name: 'Beach tote', location: 'Lake house, Car', tags: 'pink, tote' })), [
    'Renamed from "Tote" to "Beach tote"', 'Location: added Lake house, Car, removed Home', 'Tags: added tote',
  ]);
  assert.deepEqual(await added(a, put({ name: 'Beach tote', location: 'car, lake house', tags: 'tote, pink' })), []); // nothing really changed

  // Only bags that a bulk edit changes get a line.
  const bulk = () => send('/api/bulk', 'POST', { codes: [a, b], add: { status: 'Moving', tags: ['tote'] }, remove: { tags: ['pink'] } });
  assert.deepEqual(await added(a, bulk), ['Status: added Moving', 'Tags: removed pink']);
  assert.deepEqual(await log(b), ['Tags: added tote', 'Status: added Moving', 'Bag added']);
  assert.deepEqual(await added(b, bulk), []);

  let item;
  assert.deepEqual(await added(a, async () => { item = (await send(`/api/bags/${a}/items`, 'POST', { name: 'Towel', quantity: 2 })).data.item; }), ['Added Towel (2)']);
  const edit = (json) => () => send(`/api/items/${item.id}`, 'PUT', json);
  assert.deepEqual(await added(a, edit({ name: 'Big towel', quantity: 1, notes: 'blue' })), [
    'Renamed Towel to Big towel', 'Big towel: quantity changed from 2 to 1', 'Big towel: notes changed to "blue"',
  ]);
  assert.deepEqual(await added(b, edit({ bag_id: b })), ['Moved Big towel here from Beach tote']);
  assert.equal((await log(a))[0], 'Moved Big towel to Duffel');
  assert.deepEqual(await added(b, () => call(`/api/items/${item.id}`, { method: 'DELETE' })), ['Removed Big towel']);

  let key;
  assert.deepEqual(await added(b, async () => { key = (await call(`/api/bags/${b}/photos`, image('blue'))).data.photo.key; }), ['Photo added']);
  assert.deepEqual(await added(a, () => send(`/api/photos/${key}`, 'PUT', { bag_id: a })), ['Photo moved here from Duffel']);
  assert.deepEqual(await added(a, () => call(`/api/photos/${key}`, { method: 'DELETE' })), ['Photo deleted']);

  // Merging brings the lines about items and photos along.
  await send(`/api/bags/${b}/merge`, 'POST', { into: a });
  const merged = await log(a);
  assert.equal(merged[0], `Combined with "Duffel" (${b})`);
  assert.ok(merged.includes('Removed Big towel'));
  assert.equal(merged.filter((t) => t === 'Bag added').length, 1);
  await call(`/api/bags/${a}`, { method: 'DELETE' });
});

test('lists of bags', async () => {
  const [a, b, c] = await Promise.all(['Tote', 'Duffel', 'Pouch'].map(newBag));
  const all = async () => (await call('/api/lists')).data.lists;
  const made = await send('/api/lists', 'POST', { name: ' Beach ', codes: [a, b.toLowerCase(), 'NOSUCH'] });
  assert.equal(made.res.status, 201);
  const beach = made.data.list;
  assert.equal(beach.name, 'Beach');
  assert.deepEqual(beach.bags.toSorted(), [a, b].toSorted());
  const gym = (await send('/api/lists', 'POST', { name: 'Gym' })).data.list; // may start empty
  assert.deepEqual((await all()).map((l) => [l.name, l.bags.length]), [['Beach', 2], ['Gym', 0]]);
  assert.equal((await send('/api/lists', 'POST', { name: ' ' })).res.status, 400);

  // Only the name, then the bags too.
  assert.equal((await send(`/api/lists/${beach.id}`, 'PUT', { name: 'Lake' })).data.list.bags.length, 2);
  assert.deepEqual((await send(`/api/lists/${beach.id}`, 'PUT', { name: 'Lake', codes: [a, c] })).data.list.bags.toSorted(), [a, c].toSorted());
  assert.equal((await send('/api/lists/9999', 'PUT', { name: 'x' })).res.status, 404);

  const put = (list, bag, on) => send(`/api/lists/${list}/bags/${bag}`, 'PUT', { on });
  await put(gym.id, c, true);
  await put(gym.id, c, true); // twice is fine
  assert.deepEqual((await all())[1].bags, [c]);
  assert.equal((await put(gym.id, 'NOSUCH', true)).res.status, 404);
  assert.equal((await put(9999, c, true)).res.status, 404);

  // Combining keeps the lists of both; deleting a bag takes it off.
  await send(`/api/bags/${c}/merge`, 'POST', { into: b });
  assert.deepEqual((await all()).map((l) => l.bags.toSorted()), [[a, b].toSorted(), [b]]);
  await put(gym.id, b, false);
  await call(`/api/bags/${a}`, { method: 'DELETE' });
  assert.deepEqual((await all()).map((l) => l.bags), [[b], []]);

  // Deleting a list leaves its bags.
  await call(`/api/lists/${beach.id}`, { method: 'DELETE' });
  await call(`/api/lists/${gym.id}`, { method: 'DELETE' });
  assert.deepEqual(await all(), []);
  assert.equal((await call(`/api/bags/${b}`)).res.status, 200);
  await call(`/api/bags/${b}`, { method: 'DELETE' });
});

test('active lists of an activity', async () => {
  const [a, b, c, d] = [await newBag('Alpha'), await newBag('Beta'), await newBag('Gamma'), await newBag('Delta')];
  const newList = async (name, codes) => (await send('/api/lists', 'POST', { name, codes })).data.list.id;
  const [beach, gym] = [await newList('Beach', [a, b]), await newList('Gym', [b])];
  const { plan } = (await send('/api/plans', 'POST', { name: 'Weekend', codes: [a, b, d], lists: [beach, 9999] })).data;
  assert.deepEqual(plan.lists, [{ id: beach, name: 'Beach' }]);
  const url = `/api/plans/${plan.id}`;
  const on = async () => (await call(url)).data.plan.bags.map((x) => [x.name, x.ready]);
  const put = (codes, lists) => send(url, 'PUT', { name: 'Weekend', codes, lists });
  const inList = (list, bag, yes) => send(`/api/lists/${list}/bags/${bag}`, 'PUT', { on: yes });
  const tick = (bag) => send(`${url}/bags/${bag}`, 'PUT', { ready: true });
  assert.deepEqual(await on(), [['Alpha', false], ['Beta', false], ['Delta', false]]);

  // The checklist follows its active lists, and bags that joined that way can be ticked.
  assert.equal((await tick(c)).res.status, 404);
  await inList(beach, c, true);
  assert.equal((await tick(c)).data.ready, true);
  await inList(beach, a, false);
  assert.deepEqual(await on(), [['Beta', false], ['Delta', false], ['Gamma', true]]);
  const [row] = (await call('/api/plans')).data.plans;
  assert.deepEqual([row.ready, row.total, row.lists], [1, 3, [{ id: beach, name: 'Beach' }]]);

  // An unticked bag is left out although its list is active, until it is ticked again. Ticks of the others stay.
  await put([c, d], [beach, gym]);
  assert.deepEqual(await on(), [['Delta', false], ['Gamma', true]]);
  assert.equal((await tick(b)).res.status, 404);
  await put([c, d]); // lists not sent: unchanged
  assert.deepEqual((await call(url)).data.plan.lists.map((l) => l.name), ['Beach', 'Gym']);
  await put([b, c, d], [beach, gym]);
  assert.deepEqual(await on(), [['Beta', false], ['Delta', false], ['Gamma', true]]);

  // Without the list, only what is ticked stays. A checklist needs a bag or a list.
  await put([c, d], []);
  assert.deepEqual(await on(), [['Delta', false], ['Gamma', true]]);
  assert.equal((await put([], [])).res.status, 400);
  assert.equal((await put([d], ['x'])).res.status, 400);
  assert.equal((await put([], [gym])).res.status, 200);
  assert.deepEqual(await on(), []); // its only bag was unticked

  // Combining: on the checklist if either bag was, also when the one that stays was left out.
  await put([c], [beach]); // Beta left out, Gamma on
  await send(`/api/bags/${c}/merge`, 'POST', { into: b });
  assert.deepEqual((await on()).map(([name]) => name), ['Beta']);
  await inList(beach, a, true);
  await put([a], [beach]); // Beta left out, Alpha on
  await send(`/api/bags/${b}/merge`, 'POST', { into: a });
  assert.deepEqual((await on()).map(([name]) => name), ['Alpha']);

  // Deleting a list takes its bags off.
  await call(`/api/lists/${beach}`, { method: 'DELETE' });
  assert.deepEqual((await call(url)).data.plan.lists, []);
  assert.deepEqual(await on(), []);
  await call(url, { method: 'DELETE' });
  await call(`/api/lists/${gym}`, { method: 'DELETE' });
  for (const x of [a, d]) await call(`/api/bags/${x}`, { method: 'DELETE' });
});

test('archiving, restoring and deleting', async () => {
  const [a, b] = [await newBag('Old satchel', ['velvet']), await newBag('Daily tote')];
  await send(`/api/bags/${a}/items`, 'POST', { name: 'Ticket stub' });
  await call(`/api/bags/${a}/photos`, { method: 'POST', headers: { 'Content-Type': 'image/jpeg' }, body: 'jpeg|red' });
  const list = (await send('/api/lists', 'POST', { name: 'Trips', codes: [a, b] })).data.list.id;
  const plan = (await send('/api/plans', 'POST', { name: 'Lake', codes: [a, b] })).data.plan.id;
  await send(`/api/plans/${plan}/bags/${a}`, 'PUT', { ready: true });
  const archive = (code, archived) => send(`/api/bags/${code}/archived`, 'PUT', { archived });
  // Of these two bags; other tests may leave some behind.
  const ids = async (path) => (await call(path)).data.bags.map((x) => x.id).filter((x) => [a, b].includes(x));
  const totals = async () => (await call('/api/plans')).data.plans.map((p) => [p.ready, p.total]);

  const put = await archive(a, true);
  assert.ok(put.data.bag.archived_at);
  assert.equal((await archive(a, true)).data.bag.archived_at, put.data.bag.archived_at); // twice is fine
  assert.equal((await archive('NOSUCH', true)).res.status, 404);
  assert.deepEqual(await ids('/api/bags'), [b]);
  assert.equal((await call('/api/bags')).data.archived, 1);
  assert.deepEqual(await ids('/api/bags?archived=1'), [a]);

  // Search and checklists leave it out; its code and a photo of it still find it.
  assert.deepEqual(await ids('/api/search?q=velvet'), []);
  assert.equal((await call('/api/search?q=ticket')).data.items.length, 0);
  assert.deepEqual(await ids(`/api/search?q=${a}`), [a]);
  assert.equal((await identify('red')).data.match.id, a);
  assert.deepEqual(await totals(), [[0, 1]]);
  assert.deepEqual((await call(`/api/plans/${plan}`)).data.plan.bags.map((x) => x.id), [b]);

  // Editing a list or checklist meanwhile doesn't drop it, and restoring brings all of it back.
  await send(`/api/lists/${list}`, 'PUT', { name: 'Trips', codes: [b] });
  await send(`/api/plans/${plan}`, 'PUT', { name: 'Lake', codes: [b] });
  const { bag } = (await archive(a, false)).data;
  assert.equal(bag.archived_at, null);
  assert.deepEqual([bag.items.length, bag.photos.length, bag.tags], [1, 1, ['velvet']]);
  assert.deepEqual(bag.activity.slice(0, 2).map((x) => x.text), ['Restored from the archive', 'Archived']);
  assert.deepEqual((await call('/api/lists')).data.lists[0].bags.toSorted(), [a, b].toSorted());
  assert.deepEqual(await totals(), [[1, 2]]);
  assert.equal((await ids('/api/bags')).length, 2);

  // An archived bag can be deleted, photos included.
  await archive(a, true);
  assert.equal((await call(`/api/bags/${a}`, { method: 'DELETE' })).res.status, 200);
  assert.equal((await fetch(`${BASE}/photos/${bag.photos[0].key}`)).status, 404);
  assert.deepEqual(await ids('/api/bags?archived=1'), []);
  await call(`/api/plans/${plan}`, { method: 'DELETE' });
  await call(`/api/lists/${list}`, { method: 'DELETE' });
  await call(`/api/bags/${b}`, { method: 'DELETE' });
});

test('bags held for review', async () => {
  // The vision model says when a photo shows no bag.
  assert.deepEqual((await identify('blur')).data.suggestion, { kind: 'bag', name: '', description: '', tags: [], unclear: true });

  const [good, held] = [await newBag('Plaid tote', ['wool']), (await send('/api/bags', 'POST', { name: 'Unnamed bag', tags: ['wool'], review: 'Blurry photo' })).data.bag];
  assert.equal(held.review, 'Blurry photo');
  assert.equal(held.activity[0].text, 'Bag added and held for review: Blurry photo');
  await send(`/api/bags/${held.id}/items`, 'POST', { name: 'Thimble' });
  await call(`/api/bags/${held.id}/photos`, image('red'));
  const plan = (await send('/api/plans', 'POST', { name: 'Fair', codes: [good, held.id] })).data.plan.id;
  const ids = async (path) => (await call(path)).data.bags.map((x) => x.id).filter((x) => [good, held.id].includes(x));

  // It only shows on the review list: not in the gallery, search, checklists or photo matching.
  assert.deepEqual(await ids('/api/bags'), [good]);
  assert.deepEqual(await ids('/api/bags?review=1'), [held.id]);
  assert.equal((await call('/api/bags')).data.review, 1);
  assert.deepEqual(await ids('/api/search?q=wool'), [good]);
  assert.equal((await call('/api/search?q=thimble')).data.items.length, 0);
  assert.deepEqual(await ids(`/api/search?q=${held.id}`), [held.id]);
  assert.deepEqual((await call(`/api/plans/${plan}`)).data.plan.bags.map((x) => x.id), [good]);
  assert.equal((await identify('red2')).data.match, null);
  assert.deepEqual((await call('/api/scan', image('red2'))).data, { match: null, rejected: null });

  // Keeping it puts it with the others.
  const kept = (await send(`/api/bags/${held.id}/review`, 'PUT', { review: '' })).data.bag;
  assert.equal(kept.review, '');
  assert.equal(kept.activity[0].text, 'Kept after review');
  assert.deepEqual((await ids('/api/bags')).sort(), [good, held.id].sort());
  assert.equal((await call('/api/bags')).data.review, 0);
  assert.equal((await identify('red2')).data.match.id, held.id);
  assert.equal((await send('/api/bags/NOSUCH/review', 'PUT', { review: '' })).res.status, 404);

  await call(`/api/plans/${plan}`, { method: 'DELETE' });
  for (const id of [good, held.id]) await call(`/api/bags/${id}`, { method: 'DELETE' });
});

test('migration holds unnamed bags for review', () => {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync('migrations').sort();
  const upTo = files.indexOf('0013_review.sql');
  for (const f of files.slice(0, upTo)) db.exec(readFileSync(join('migrations', f), 'utf8'));
  db.exec(`INSERT INTO bags (id, name, contents) VALUES ('AAAAAA', 'Unnamed bag', ''), ('BBBBBB', 'Unnamed bag', ''), ('CCCCCC', 'Unnamed bag', 'Pens'), ('DDDDDD', 'Red tote', '');
    INSERT INTO items (bag_id, name) VALUES ('BBBBBB', 'Comb')`);
  db.exec(readFileSync(join('migrations', files[upTo]), 'utf8'));
  assert.deepEqual(db.prepare("SELECT id FROM bags WHERE review <> ''").all().map((r) => r.id), ['AAAAAA']);
});

test('AI analysis: possible duplicates and photos to turn', async () => {
  const [a, b, c, d] = [await newBag('Red tote'), await newBag('Red tote again'), await newBag('Rose tote'), await newBag('Blue bag')];
  const photo = async (code, tag) => (await call(`/api/bags/${code}/photos`, image(tag))).data.photo.key;
  const keys = { a: await photo(a, 'red'), b: await photo(b, 'red2'), c: await photo(c, 'rose'), d: await photo(d, 'sideways') };
  const mine = (r) => ({
    duplicates: r.duplicates.filter((f) => [a, b, c, d].includes(f.keep.id)).map((f) => [f.keep.id, f.extra.id, f.keep.cover, f.extra.cover]),
    rotations: r.rotations.filter((f) => [a, b, c, d].includes(f.bag.id)).map((f) => [f.bag.id, f.photo, f.turn]),
  });

  // Nothing is looked at until asked. Each step does a little; the page repeats it until nothing is left.
  let report = (await call('/api/analysis')).data;
  assert.deepEqual(mine(report), { duplicates: [], rotations: [] });
  assert.ok(report.left.bags >= 4 && report.left.photos >= 4);
  for (let i = 0; i < 50 && (report.left.bags || report.left.photos); i++) {
    const step = await call('/api/analysis/step', { method: 'POST' });
    assert.equal(step.res.status, 200);
    report = step.data;
  }
  assert.deepEqual(report.left, { bags: 0, photos: 0 });

  // red and red2 are one bag: the first added is kept. rose only looks alike. The sideways photo needs a quarter turn.
  assert.deepEqual(mine(report), { duplicates: [[a, b, keys.a, keys.b]], rotations: [[d, keys.d, 90]] });
  const [pair] = report.duplicates.filter((f) => f.keep.id === a);
  const [turn] = report.rotations.filter((f) => f.bag.id === d);

  // A turned copy takes the photo's place, and is not asked about again.
  const turned = await call(`/api/photos/${keys.d}/image`, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: 'jpeg|sideways' });
  assert.equal(turned.res.status, 200);
  assert.notEqual(turned.data.photo.key, keys.d);
  assert.equal((await fetch(`${BASE}/photos/${keys.d}`)).status, 404);
  const bag = (await call(`/api/bags/${d}`)).data.bag;
  assert.deepEqual(bag.photos.map((p) => p.key), [turned.data.photo.key]);
  assert.equal(bag.activity[0].text, 'Photo turned');
  assert.equal((await call('/api/photos/nosuch.jpg/image', { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: 'jpeg|x' })).res.status, 404);
  report = (await call('/api/analysis')).data;
  assert.deepEqual([mine(report).rotations, report.left], [[], { bags: 0, photos: 0 }]);
  assert.ok(turn.id);

  // "Different bags" takes a suggestion away for good; a new bag is only compared with pairs not yet checked.
  assert.equal((await call(`/api/analysis/${pair.id}`, { method: 'DELETE' })).res.status, 200);
  const e = await newBag('Red tote, third time');
  await photo(e, 'red2');
  assert.equal((await call('/api/analysis')).data.left.bags, 1);
  report = (await call('/api/analysis/step', { method: 'POST' })).data;
  assert.deepEqual(report.duplicates.filter((f) => [a, b].includes(f.keep.id)).map((f) => [f.keep.id, f.extra.id]).toSorted(), [[a, e], [b, e]].toSorted());

  // Combining, marking by hand or archiving settles a suggestion.
  await send(`/api/bags/${e}/merge`, 'POST', { into: a });
  await send(`/api/bags/${e}/duplicate`, 'PUT', { of: b });
  assert.deepEqual((await call('/api/analysis')).data.duplicates.filter((f) => [a, b].includes(f.keep.id)), []);

  // A bag held for review is not one of the bags yet, so it is not compared or checked.
  const held = (await send('/api/bags', 'POST', { name: 'Unnamed bag', review: 'Blurry photo' })).data.bag.id;
  await photo(held, 'red2');
  assert.deepEqual((await call('/api/analysis/step', { method: 'POST' })).data.left, { bags: 0, photos: 0 }); // the third tote's photo
  await call(`/api/bags/${held}`, { method: 'DELETE' });

  // Workers AI down: says so, and the photo is checked another time.
  await photo(c, 'down');
  const down = await call('/api/analysis/step', { method: 'POST' });
  assert.equal(down.res.status, 503);
  assert.equal((await call('/api/analysis')).data.left.photos, 1);
  for (const id of [a, b, c, d]) await call(`/api/bags/${id}`, { method: 'DELETE' });
});

test('the newest photo is the cover, and comes first on the bag page', async () => {
  const code = await newBag('Canvas tote');
  const first = (await call(`/api/bags/${code}/photos`, image('other'))).data.photo.key;
  await new Promise((r) => setTimeout(r, 5));
  const second = (await call(`/api/bags/${code}/photos`, image('other'))).data.photo.key;
  assert.equal((await call('/api/bags')).data.bags.find((b) => b.id === code).cover, second);
  assert.deepEqual((await call(`/api/bags/${code}`)).data.bag.photos.map((p) => p.key), [second, first]);
  await call(`/api/bags/${code}`, { method: 'DELETE' });
});

test('items that stand on their own, and bags that hold them', async () => {
  // A photo of something that is not a bag is named as an item.
  assert.deepEqual((await identify('lamp')).data.suggestion, { kind: 'item', name: 'Brass desk lamp', description: 'A brass lamp.', tags: ['lamp'], unclear: false });

  const lamp = (await send('/api/bags', 'POST', { name: 'Brass desk lamp', kind: 'item', location: 'Attic' })).data.bag;
  assert.deepEqual([lamp.kind, lamp.empty, lamp.inside, lamp.activity[0].text], ['item', false, null, 'Item added']);
  const [box, crate] = [await newBag('Moving box'), await newBag('Crate')];
  const get = async (code) => (await call(`/api/bags/${code}`)).data.bag;
  const card = async (code) => (await call('/api/bags')).data.bags.find((b) => b.id === code);
  assert.deepEqual([(await get(box)).kind, (await card(box)).empty], ['bag', true]); // what was saved before is a bag

  // It has everything a bag has: photos that find it again, and a place.
  await call(`/api/bags/${lamp.id}/photos`, image('blue'));
  assert.equal((await identify('blue')).data.match.id, lamp.id);

  // Into a bag: both pages say so, the bag is no longer empty, and it counts as one of its items.
  const put = (code, inside) => send(`/api/bags/${code}`, 'PUT', { inside });
  const inBox = (await put(lamp.id, box)).data.bag;
  assert.deepEqual([inBox.inside, inBox.container, inBox.activity[0].text], [box, { id: box, name: 'Moving box' }, `Put in "Moving box" (${box})`]);
  const full = await get(box);
  assert.deepEqual([full.holds.map((h) => h.id), full.empty, full.activity[0].text], [[lamp.id], false, `"Brass desk lamp" (${lamp.id}) put in`]);
  assert.deepEqual([(await card(box)).item_count, (await card(box)).empty, (await card(lamp.id)).container], [1, false, { id: box, name: 'Moving box' }]);
  assert.equal((await call('/api/search?q=empty')).data.bags.some((b) => [box, lamp.id].includes(b.id)), false);

  // Nothing goes in an item, a bag can't go in itself or in a bag that is inside it, and a bag with things in it stays a bag.
  assert.equal((await put(crate, lamp.id)).res.status, 400);
  assert.equal((await put(box, box)).res.status, 400);
  assert.equal((await put(box, crate)).res.status, 200);
  assert.equal((await put(crate, box)).res.status, 400);
  assert.equal((await put(lamp.id, 'NOSUCH')).res.status, 404);
  assert.equal((await send(`/api/bags/${box}`, 'PUT', { kind: 'item' })).res.status, 400);

  // Moving to another bag and taking out.
  assert.equal((await put(lamp.id, crate)).data.bag.activity[0].text, `Put in "Crate" (${crate})`);
  assert.deepEqual((await get(box)).holds, []);
  assert.deepEqual([(await put(lamp.id, '')).data.bag.inside, (await get(crate)).holds.map((h) => h.id)], [null, [box]]);

  // An empty bag can become an item and back. Combining bags keeps what was inside; deleting a bag keeps it too.
  await put(box, '');
  assert.equal((await send(`/api/bags/${crate}`, 'PUT', { kind: 'item' })).data.bag.kind, 'item');
  assert.equal((await send(`/api/bags/${crate}`, 'PUT', { kind: 'bag' })).data.bag.kind, 'bag');
  await put(lamp.id, box);
  assert.deepEqual((await send(`/api/bags/${box}/merge`, 'POST', { into: crate })).data.bag.holds.map((h) => h.id), [lamp.id]);
  await call(`/api/bags/${crate}`, { method: 'DELETE' });
  assert.equal((await get(lamp.id)).inside, null);
  await call(`/api/bags/${lamp.id}`, { method: 'DELETE' });
});

test('a listed item gets its own page', async () => {
  const box = await newBag('Gear box');
  const get = async (code) => (await call(`/api/bags/${code}`)).data.bag;
  // A line with a photo, notes and search words; the photo is what finds the item again.
  const line = (await call(`/api/bags/${box}/items/photo`, image('blue'))).data.items[0];
  await send(`/api/items/${line.id}`, 'PUT', { notes: 'Spare batteries inside' });
  const made = await call(`/api/items/${line.id}/page`, { method: 'POST' });
  assert.equal(made.res.status, 201);
  const item = made.data.bag;
  assert.deepEqual([item.kind, item.name, item.description, item.inside, item.container, item.tags, item.photos.length],
    ['item', 'Black blue', 'Spare batteries inside', box, { id: box, name: 'Gear box' }, ['blue gear', 'camping'], 1]);
  assert.equal(item.activity[0].text, `Item added from the list of "Gear box" (${box})`);
  assert.equal((await call(`/photos/${item.photos[0].key}`)).data, 'jpeg|blue');
  assert.equal((await call(`/photos/${line.photo}`)).res.status, 404); // the line's own copy is gone with the line
  assert.equal((await identify('blue')).data.match.id, item.id);
  const after = await get(box);
  assert.deepEqual([after.items, after.holds.map((h) => h.id), after.empty, after.activity[0].text], [[], [item.id], false, `"Black blue" (${item.id}) given its own page`]);

  // Of several, one gets the page and the rest stay on the list. A line without a photo works too.
  const ropes = (await send(`/api/bags/${box}/items`, 'POST', { name: 'Rope', quantity: 3 })).data.item;
  const rope = (await call(`/api/items/${ropes.id}/page`, { method: 'POST' })).data.bag;
  assert.deepEqual([rope.name, rope.photos, rope.inside], ['Rope', [], box]);
  assert.deepEqual((await get(box)).items.map((i) => [i.name, i.quantity]), [['Rope', 2]]);
  assert.equal((await call('/api/items/999999/page', { method: 'POST' })).res.status, 404);
  for (const code of [item.id, rope.id, box]) await call(`/api/bags/${code}`, { method: 'DELETE' });
});

test('migration keeps every saved bag a bag', () => {
  const db = new DatabaseSync(':memory:');
  const files = readdirSync('migrations').sort();
  const upTo = files.indexOf('0016_kinds.sql');
  for (const f of files.slice(0, upTo)) db.exec(readFileSync(join('migrations', f), 'utf8'));
  db.exec(`INSERT INTO bags (id, name, location, review) VALUES ('AAAAAA', 'Red tote', 'Attic', ''), ('BBBBBB', 'Unnamed bag', '', 'No bag in the photo'), ('CCCCCC', 'Unnamed bag', '', 'Blurry photo');
    INSERT INTO items (bag_id, name) VALUES ('AAAAAA', 'Comb');
    INSERT INTO photos (key, bag_id) VALUES ('AAAAAA-1.jpg', 'AAAAAA')`);
  db.exec(readFileSync(join('migrations', files[upTo]), 'utf8'));
  assert.deepEqual(db.prepare('SELECT id, name, location, kind, inside, review FROM bags ORDER BY id').all().map((r) => ({ ...r })), [
    { id: 'AAAAAA', name: 'Red tote', location: 'Attic', kind: 'bag', inside: null, review: '' },
    { id: 'BBBBBB', name: 'Unnamed bag', location: '', kind: 'item', inside: null, review: 'Not a bag' },
    { id: 'CCCCCC', name: 'Unnamed bag', location: '', kind: 'bag', inside: null, review: 'Blurry photo' },
  ]);
  assert.deepEqual([db.prepare('SELECT COUNT(*) AS n FROM items').get().n, db.prepare('SELECT COUNT(*) AS n FROM photos').get().n], [1, 1]);
});
