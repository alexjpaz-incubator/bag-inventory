// Items with photos: the page that adds many items to a bag at once, and the queue that names them.
// A photo becomes an item named from what it shows, so that searching for it finds its bag.
import { api, downscale, esc, isBlurry, toast } from './util.js';
import { icon } from './icons.js';
import { openCamera } from './camera.js';

const EDGE = 1280; // long edge of an item photo; enough to tell small things apart
const AT_ONCE = 2; // photos being read at the same time

// ---------- queue ----------
// One job per photo, or per typed list. It lives in the open page, like the bag photo queue.

export const jobs = []; // { id, code, file, many, url, status: waiting | working | done | failed, items, named, error }
let nextId = 1;
let running = 0;
const listeners = new Set();
const changed = (job) => listeners.forEach((fn) => fn(job));
const isPending = (j) => j.status === 'waiting' || j.status === 'working';
export const pendingFor = (code) => jobs.filter((j) => j.code === code && isPending(j)).length;

export function addPhotoJob(code, file, many) {
  const job = { id: nextId++, code, file, many, url: URL.createObjectURL(file), status: 'waiting', items: [] };
  jobs.push(job);
  changed(job);
  run();
  return job;
}

export function retryJob(job) {
  job.status = 'waiting';
  changed(job);
  run();
}

function removeJob(job) {
  const i = jobs.indexOf(job);
  if (i < 0) return;
  jobs.splice(i, 1);
  if (job.url) URL.revokeObjectURL(job.url);
  changed(job);
}

async function run() {
  if (running >= AT_ONCE) return;
  const job = jobs.find((j) => j.status === 'waiting');
  if (!job) return;
  running++;
  job.status = 'working';
  changed(job);
  run(); // the next one alongside, if there is room
  try {
    job.blob ??= await downscale(job.file, EDGE);
    job.blurry ??= await isBlurry(job.blob).catch(() => false);
    const res = await api(`/api/bags/${job.code}/items/photo${job.many ? '?many=1' : ''}`, {
      method: 'POST', body: job.blob, headers: { 'Content-Type': job.blob.type || 'image/jpeg' },
    });
    Object.assign(job, { items: res.items, named: res.named, status: 'done', file: null, blob: null });
  } catch (e) {
    job.status = 'failed';
    job.error = e.message;
  }
  running--;
  changed(job);
  run();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => { if (jobs.some(isPending)) e.preventDefault(); });
}

// ---------- on the bag page ----------

// A small picture of the item, or nothing.
export const itemThumb = (item) => (item.photo
  ? `<a class="item-thumb" href="/photos/${esc(item.photo)}" target="_blank" rel="noopener"><img src="/photos/${esc(item.photo)}" alt="Photo of ${esc(item.name)}" loading="lazy"></a>`
  : '');

// Says how many photos of this bag's items are still being read, and calls onDone as each one finishes.
export function setupItemStatus(el, code, onDone) {
  const draw = () => {
    const n = pendingFor(code);
    el.innerHTML = n ? `<p class="muted"><span class="spinner small"></span> Reading ${n} item photo${n === 1 ? '' : 's'}…</p>` : '';
  };
  const listener = (job) => {
    if (!el.isConnected) return listeners.delete(listener);
    if (job.code !== code) return;
    if (job.status === 'done') onDone();
    else draw();
  };
  listeners.add(listener);
  draw();
}

// ---------- the page ----------

let many = false; // one photo shows several items; kept while the app is open

function jobRow(j) {
  const status = {
    waiting: 'Waiting…',
    working: `<span class="spinner small"></span> ${j.many ? 'Listing what is in the photo…' : 'Naming it…'}`,
    failed: `Failed: ${esc(j.error)}`,
  }[j.status];
  const thumb = j.url ? `<img src="${j.url}" alt="">` : `<div class="placeholder">${icon('pencil', 28)}</div>`;
  return `<li class="match" data-job="${j.id}">${thumb}
    <div class="grow">
      ${j.status === 'done' && j.named === false ? '<div class="sub">I couldn\'t tell what this is. Give it a name.</div>' : ''}
      ${j.items.map((i) => `<div class="item-edit" data-item="${i.id}">
        <input value="${esc(i.name)}" maxlength="200" autocomplete="off" enterkeyhint="done" aria-label="Item name">
        ${i.quantity !== 1 ? `<span class="muted">×${i.quantity}</span>` : ''}
        <button type="button" class="icon-btn" data-act="remove" aria-label="Remove ${esc(i.name)}">✕</button></div>`).join('')}
      ${j.status === 'done' && j.blurry && j.named !== false ? '<div class="sub">The photo looks blurry. Check the name.</div>' : ''}
      ${status ? `<div class="sub">${status}</div>` : ''}
      ${j.status === 'failed' ? '<button type="button" class="link-btn" data-act="retry">Try again</button><button type="button" class="link-btn" data-act="drop">Leave it out</button>' : ''}
    </div></li>`;
}

export async function viewItemAdd(app, code) {
  let bag;
  app.innerHTML = '<div class="spinner" role="status" aria-label="Loading"></div>';
  try { ({ bag } = await api(`/api/bags/${code}`)); }
  catch (e) { app.innerHTML = `<div class="panel center"><h2>${esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all bags</a></div>`; return; }
  document.title = `Add items · ${bag.name} · Bag Inventory`;
  app.innerHTML = `
    <div class="row"><a class="btn" href="/b/${esc(code)}" data-link>← ${esc(bag.name)}</a></div>
    <h1>Add items</h1>
    <p class="muted">Photograph what goes in <strong>${esc(bag.name)}</strong>. Each item gets a name from its photo, and searching for it shows this bag.</p>
    <div class="panel">
      <h2>A photo shows</h2>
      <div class="chips" role="group" aria-label="A photo shows" id="item-many">
        <button type="button" class="chip" data-many="0">One item</button>
        <button type="button" class="chip" data-many="1">Several items</button>
      </div>
      <p class="muted" id="item-many-hint"></p>
      <div class="row">
        <button type="button" class="btn btn-primary" id="item-camera">${icon('camera', 20)}Start camera</button>
        <label class="btn" style="margin:0">Choose photos<input type="file" id="item-files" accept="image/*" multiple hidden></label>
      </div>
    </div>
    <form class="panel" id="item-lines" style="margin-top:12px">
      <h2>Or type a list</h2>
      <label for="item-text">One item on each line</label>
      <textarea id="item-text" rows="5" placeholder="Headlamp&#10;2 x Tent stakes&#10;Rain jacket" required></textarea>
      <div class="row" style="margin-top:12px"><button class="btn btn-primary" type="submit">Add these</button></div>
    </form>
    <div id="item-jobs"></div>`;

  const manyEl = document.getElementById('item-many');
  const showMany = () => {
    for (const b of manyEl.children) b.setAttribute('aria-pressed', (b.dataset.many === '1') === many);
    document.getElementById('item-many-hint').textContent = many
      ? 'Lay the items out side by side and take one photo. Everything in it is listed.'
      : 'Take one photo for each item.';
  };
  manyEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-many]');
    if (!b) return;
    many = b.dataset.many === '1';
    showMany();
  });
  showMany();

  const files = document.getElementById('item-files');
  document.getElementById('item-camera').addEventListener('click', async () => {
    const status = many ? 'Fit the items in the frame and tap' : 'Tap once for each item';
    try { await openCamera({ items: { status }, onPhotos: ([photo]) => addPhotoJob(code, photo, many) }); }
    catch { files.click(); } // no live camera, or it is blocked: use the phone's own
  });
  files.addEventListener('change', () => {
    for (const f of files.files) addPhotoJob(code, f, many);
    files.value = '';
  });

  document.getElementById('item-lines').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = document.getElementById('item-text');
    const btn = e.currentTarget.querySelector('button');
    btn.disabled = true;
    try {
      const { items } = await api(`/api/bags/${code}/items/bulk`, { method: 'POST', json: { lines: box.value } });
      box.value = '';
      const job = { id: nextId++, code, status: 'done', items };
      jobs.push(job);
      changed(job);
      toast(`Added ${items.length} item${items.length === 1 ? '' : 's'}`);
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  });

  const el = document.getElementById('item-jobs');
  const mine = () => jobs.filter((j) => j.code === code);
  const draw = () => {
    const list = mine();
    const left = list.filter(isPending).length;
    const count = list.reduce((n, j) => n + j.items.length, 0);
    el.innerHTML = list.length ? `<h2>${left ? `Working: ${list.length - left} of ${list.length} done` : `Added ${count} item${count === 1 ? '' : 's'}`}</h2>
      <p class="muted">${left ? 'Keep the app open until this finishes. You can go on taking photos.' : 'Tap a name to correct it.'}</p>
      <ul class="list">${list.map(jobRow).reverse().join('')}</ul>
      ${left ? '' : `<div class="row" style="margin-top:12px"><a class="btn btn-primary" href="/b/${esc(code)}" data-link>Done</a><button type="button" class="btn" id="item-clear">Clear list</button></div>`}` : '';
  };
  const listener = (job) => {
    if (!el.isConnected) return listeners.delete(listener);
    // Typing a name is not interrupted by another photo finishing.
    if (job.code === code && !el.contains(document.activeElement?.closest?.('.item-edit') ?? null)) draw();
    else if (job.code === code) el.dataset.stale = '1';
  };
  listeners.add(listener);

  el.addEventListener('click', async (e) => {
    if (e.target.closest('#item-clear')) {
      for (const j of mine()) if (!isPending(j) && j.status !== 'failed') removeJob(j);
      return;
    }
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const job = jobs.find((j) => String(j.id) === btn.closest('[data-job]').dataset.job);
    if (btn.dataset.act === 'retry') return retryJob(job);
    if (btn.dataset.act === 'drop') return removeJob(job);
    const id = Number(btn.closest('[data-item]').dataset.item);
    btn.disabled = true;
    try {
      await api(`/api/items/${id}`, { method: 'DELETE' });
      job.items = job.items.filter((i) => i.id !== id);
      if (job.items.length) changed(job);
      else removeJob(job);
    } catch (err) { toast(err.message); btn.disabled = false; }
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.item-edit input')) e.target.blur(); });
  el.addEventListener('focusout', async (e) => {
    const input = e.target.closest('.item-edit input');
    if (input) {
      const job = jobs.find((j) => String(j.id) === input.closest('[data-job]').dataset.job);
      const item = job?.items.find((i) => i.id === Number(input.closest('[data-item]').dataset.item));
      const name = input.value.trim();
      if (item && name && name !== item.name) {
        try { Object.assign(item, (await api(`/api/items/${item.id}`, { method: 'PUT', json: { name } })).item); }
        catch (err) { toast(`Not saved: ${err.message}`); }
      }
      if (item && input.isConnected) input.value = item.name;
    }
    await new Promise((r) => setTimeout(r)); // focus may have gone to the next name
    if (el.dataset.stale && !el.contains(document.activeElement?.closest?.('.item-edit') ?? null)) { delete el.dataset.stale; draw(); }
  });
  draw();
}
