// The photo queue, with a stand-in for the server.
import { test } from 'node:test';
import assert from 'node:assert/strict';

Object.defineProperty(globalThis, 'navigator', { value: { onLine: true }, configurable: true });
globalThis.createImageBitmap = async () => { throw new Error('no images here'); }; // photos are sent as they are

let match = null;
let uploadFails = false;
let calls = [];
let suggestion = { name: 'Red tote' };
let sent = null; // what the last new bag was made from
globalThis.fetch = async (path, init) => {
  calls.push(path);
  if (path === '/api/bags') sent = JSON.parse(init.body);
  if (path.endsWith('/photos') && uploadFails) return Response.json({ error: 'Upload failed' }, { status: 500 });
  if (path.startsWith('/api/identify')) return Response.json({ match, similar: [], checked: true, suggestion });
  if (path === '/api/bags') return Response.json({ bag: { id: 'NEW111', name: sent.name, review: sent.review } });
  return Response.json({ photo: { key: 'k' } });
};

const capture = await import('../public/capture.js');
const photo = () => new Blob(['x'], { type: 'image/jpeg' });
const settled = async (job) => { while (['waiting', 'working'].includes(job.status)) await new Promise((r) => setTimeout(r, 1)); };
const add = async (single) => { calls = []; const job = capture.addJob([photo()], {}, { single }); await settled(job); return job; };

test('a photo with no match makes a new bag; a retry does not make another', async () => {
  uploadFails = true;
  const job = await add(true);
  assert.equal(job.status, 'failed');
  assert.ok(capture.hasUnsaved());
  uploadFails = false;
  calls = [];
  capture.retryJob(job);
  await settled(job);
  assert.equal(job.status, 'new');
  assert.deepEqual(calls, ['/api/bags/NEW111/photos']);
  assert.ok(!capture.hasUnsaved());
});

test('a match gets the photo from bulk add, but not from the camera button', async () => {
  match = { id: 'OLD111', name: 'Blue tote' };
  const single = await add(true);
  assert.equal(single.status, 'added');
  assert.deepEqual(calls, ['/api/identify']);
  assert.equal(single.blobs.length, 1); // kept for "Add photo"
  await add(false);
  assert.deepEqual(calls, ['/api/identify', '/api/bags/OLD111/photos']);
});

test('multi shot photos are one bag, and all are added to a match', async () => {
  match = { id: 'OLD111', name: 'Blue tote' };
  calls = [];
  const job = capture.addJob([photo(), photo(), photo()], {}, { single: true, keep: true });
  await settled(job);
  assert.equal(job.status, 'added');
  assert.deepEqual(calls, ['/api/identify', ...Array(3).fill('/api/bags/OLD111/photos')]);
  assert.equal(job.keys.length, 3); // for "Not this bag"
});

test('camera photos go ahead of waiting bulk ones, and clearing the bulk list keeps them', async () => {
  const order = [];
  capture.onJobsChange(() => { for (const j of capture.jobs) if (j.status === 'added' && !order.includes(j)) order.push(j); });
  capture.clearFinished();
  order.length = 0;
  const bulk = [1, 2].map(() => capture.addJob([photo()], {}));
  const single = capture.addJob([photo()], {}, { single: true });
  await settled(bulk[1]);
  assert.ok(order.indexOf(single) < order.indexOf(bulk[1]));
  capture.clearFinished();
  assert.ok(capture.jobs.includes(single));
  assert.ok(!capture.jobs.includes(bulk[0]));
});

test('a photo with no bag in it, or only blur, makes a bag held for review', async () => {
  match = null;
  assert.equal((await add(true)).bag.review, '');

  suggestion = { name: '', unclear: true };
  const job = await add(true);
  assert.equal(job.status, 'new');
  assert.deepEqual([sent.name, sent.review], ['Unnamed bag', "Can't tell what it is"]);
  assert.equal(job.bag.review, "Can't tell what it is");
  suggestion = { name: 'Red tote' };

  // Blur is measured in the browser. Here every photo is a flat gray, or half black and half white.
  const flat = photo();
  const flats = new Set([flat]); // the flat photo, and the smaller copies made of it
  globalThis.createImageBitmap = async (file) => ({ width: 64, height: 64, flat: flats.has(file) });
  globalThis.document = { createElement: () => {
    const canvas = {
      getContext: () => ({
        drawImage(bitmap) { canvas.flat = bitmap.flat; },
        getImageData: (x, y, w, h) => ({ data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, n) => (canvas.flat || (n >> 2) % w < w / 2 ? 90 : 255)) }),
      }),
      toBlob(done) { const copy = photo(); if (canvas.flat) flats.add(copy); done(copy); },
    };
    return canvas;
  } };
  const blurry = async (files) => { const j = capture.addJob(files, {}); await settled(j); return j.bag.review; };
  assert.equal(await blurry([flat]), 'Blurry photo');
  assert.equal(await blurry([flat, photo()]), ''); // one sharp photo of the bag is enough
  delete globalThis.document;
  globalThis.createImageBitmap = async () => { throw new Error('no images here'); };
});

test('sharpness tells blur from detail', async () => {
  const { sharpness } = await import('../public/util.js');
  const picture = (fn) => Float32Array.from({ length: 64 * 64 }, (_, i) => fn(i % 64, Math.floor(i / 64)));
  assert.equal(sharpness(picture(() => 120), 64, 64), 0);
  assert.ok(sharpness(picture((x, y) => 60 + x + y), 64, 64) < 1); // a smooth gradient, like the blurred photos
  assert.ok(sharpness(picture((x, y) => ((x >> 3) + (y >> 3)) % 2 * 200), 64, 64) > 1000); // a checked print
});
