// Bag Inventory front end: a small single-page app with no build step.

import { api, downscale, esc, toast } from './util.js';
import { icon } from './icons.js';
import { GROUPS, KINDS, badges, ask, chipPicker, colorOf, editName, label, lists, loadLists, splitPicks } from './tags.js';
import { viewBulkEdit } from './bulk-edit.js';
import { bell, homePlans, setupReminder, viewPlan, viewPlanForm } from './plans.js';
import { getLists, setupBagLists, setupPages, viewListForm } from './bag-lists.js';
import { allBags, setupArchive, viewArchive } from './archive.js';
import { duplicateBadge, setupDuplicate } from './duplicates.js';
import { reviewBadge, reviewLink, reviewSection, setupReview } from './review.js';
import { turnPhoto, viewAnalysis } from './analysis.js';
import { bagMenu, editItems, photoAndLocation } from './bag-actions.js';
import { openCamera } from './camera.js';
import { queuePhotos, setupPhotoQueue } from './photo-queue.js';
import { itemThumb, setupItemStatus, viewItemAdd } from './item-add.js';
import * as capture from './capture.js?v=5'; // see index.html

const app = document.getElementById('app');
const offlineBanner = document.getElementById('offline-banner');

// ---------- utilities ----------


function timeAgo(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  const units = [[60, 'minute'], [3600, 'hour'], [86400, 'day'], [2592000, 'month'], [31536000, 'year']];
  let [div, name] = units[0];
  for (const u of units) if (s >= u[0]) [div, name] = u;
  const n = Math.floor(s / div);
  return `${n} ${name}${n === 1 ? '' : 's'} ago`;
}

// The latest few lines of a bag's activity log, with a button for the rest. The same line several
// times in a row, such as after adding five photos, shows once with a count.
const RECENT = 5;
const LOG_ICONS = { name: 'pencil', location: 'map-marker', room: 'door', status: 'dots-circle', contents: 'package-variant', tags: 'palette', item: 'package-variant', photo: 'camera', duplicate: 'content-copy', archive: 'archive', review: 'eye' };

function drawActivity(el, activity) {
  const lines = [];
  for (const a of activity) {
    const last = lines.at(-1);
    if (last?.text === a.text && new Date(last.created_at) - new Date(a.created_at) < 3600_000) last.n++;
    else lines.push({ ...a, n: 1 });
  }
  const show = (all) => {
    el.dataset.all = all;
    el.innerHTML = `<ul class="list">${(all ? lines : lines.slice(0, RECENT)).map((a) => `
      <li>${icon(LOG_ICONS[a.kind] ?? 'purse', 20)}
        <div class="grow"><div class="log-text">${esc(a.text)}${a.n > 1 ? ` <span class="muted">×${a.n}</span>` : ''}</div>
        <time class="sub" datetime="${esc(a.created_at)}">${new Date(a.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</time></div>
      </li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul>
      ${!all && lines.length > RECENT ? `<button type="button" class="link-btn">Show all ${lines.length}</button>` : ''}`;
    el.querySelector('button')?.addEventListener('click', () => show(true));
  };
  show(el.dataset.all === 'true');
}

function bagCard(b) {
  const cover = b.cover
    ? `<img class="cover" src="/photos/${esc(b.cover)}" alt="" loading="lazy">`
    : `<div class="cover placeholder">${icon('purse', 48)}</div>`;
  return `<a class="card" href="/b/${esc(b.id)}" data-link>
    ${cover}
    <div class="body">
      <div class="title">${esc(b.name)}</div>
      <div class="tags">${badges(b) || '<span class="meta">No location</span>'}${duplicateBadge(b)}${reviewBadge(b)}${b.archived_at ? `<span class="tag c-gray">${icon('archive')}<span>Archived</span></span>` : ''}${bell(b)}</div>
      <div class="meta">${b.item_count ? `${b.item_count} item${b.item_count === 1 ? '' : 's'} · ` : ''}<span class="code">${esc(b.id)}</span></div>
    </div>
  </a>`;
}

const place = (location, room) => [location, room].filter(Boolean).join(' · ') || 'No location';

// ---------- views ----------

let refreshHome = () => {}; // draws the gallery again, if it is showing

async function viewHome() {
  document.title = 'Bag Inventory';
  const q = new URLSearchParams(location.search).get('q') || '';
  app.innerHTML = `
    <div class="search-row">
      <input class="search" type="search" id="q" placeholder="Search, e.g. headlamp or pink flowers" value="${esc(q)}" autocomplete="off" aria-label="Search">
      <button type="button" class="btn" id="filter-btn" aria-expanded="false" aria-controls="filters" hidden>${icon('filter-variant', 22)}Filter</button>
    </div>
    <div id="filters" hidden></div>
    <nav id="list-tabs" aria-label="Lists" hidden></nav>
    <div id="pager"><section aria-label="Everything">
      <div id="plans"></div>
      <div id="review-link"></div>
      <div id="results"></div>
    </section></div>`;
  const input = document.getElementById('q');
  const results = document.getElementById('results');
  const filters = document.getElementById('filters');
  const filterBtn = document.getElementById('filter-btn');
  const showLists = setupPages(document.getElementById('list-tabs'), document.getElementById('pager'), bagCard);
  let seq = 0;

  async function render() {
    const term = input.value.trim();
    const my = ++seq;
    if (term) history.replaceState(null, '', `/?q=${encodeURIComponent(term)}`);
    else if (new URLSearchParams(location.search).has('q')) history.replaceState(null, '', '/');
    try {
      await saving;
      if (!term) {
        const [{ bags, archived, review }, bagLists] = await Promise.all([api('/api/bags'), getLists().catch(() => []), loadLists()]);
        if (my !== seq) return;
        document.getElementById('review-link').innerHTML = reviewLink(review);
        renderFilters(bags, archived);
        homePlans(document.getElementById('plans'), bags);
        results.innerHTML = bags.length
          ? `<div class="gallery">${bags.map(bagCard).join('')}</div>`
          : `<div class="panel center" style="margin-top:24px"><h2>No bags yet</h2><p class="muted">Tap the camera button to photograph your first bag. It gets a name and tags, and next time a photo will find it again.</p></div>`;
        showLists(bags.length ? bagLists : null, bags);
        return;
      }
      document.getElementById('plans').innerHTML = '';
      document.getElementById('review-link').innerHTML = '';
      showLists(null); // a search looks through every bag
      if (!filters.innerHTML) Promise.all([api('/api/bags'), loadLists()]).then(([{ bags, archived }]) => renderFilters(bags, archived)).catch(() => {});
      const [{ items, bags }] = await Promise.all([api('/api/search?q=' + encodeURIComponent(term)), loadLists()]);
      if (my !== seq) return;
      results.innerHTML = `
        <h2>Items</h2>
        ${items.length ? `<ul class="list">${items.map((i) => `
          <li><a class="grow match" href="/b/${esc(i.bag_id)}" data-link>
            ${i.photo ?? i.bag_cover ? `<img src="/photos/${esc(i.photo ?? i.bag_cover)}" alt="" loading="lazy">` : `<div class="placeholder">${icon('package-variant', 28)}</div>`}
            <div class="grow"><div><strong>${esc(i.name)}</strong>${i.quantity !== 1 ? ` <span class="muted">×${i.quantity}</span>` : ''}</div>
            <div class="sub">In <strong>${esc(i.bag_name)}</strong> · ${esc(place(i.bag_location, i.bag_room))}</div></div>
          </a></li>`).join('')}</ul>` : '<p class="muted">No matching items.</p>'}
        <h2>Bags</h2>
        ${bags.length ? `<div class="gallery">${bags.map(bagCard).join('')}</div>` : '<p class="muted">No matching bags.</p>'}`;
    } catch (e) {
      if (my === seq) results.innerHTML = `<p class="muted center">${esc(e.message)}</p>`;
    }
  }
  // Behind the Filter button. Locations come first, apart from everything else.
  function renderFilters(bags, archived) {
    const row = (kinds, max) => {
      const counts = new Map();
      for (const b of bags) {
        for (const kind of kinds) {
          for (const name of kind === 'tag' ? b.tags : splitPicks(b[kind])) {
            const k = `${kind}:${name.toLowerCase()}`;
            counts.set(k, { kind, name, n: (counts.get(k)?.n || 0) + 1 });
          }
        }
      }
      const top = [...counts.values()].sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)).slice(0, max);
      return top.map(({ kind, name, n }) => `<button type="button" class="tag c-${colorOf(kind, name)}" data-tag="${esc(name)}">${label(kind, name)}<span class="count">${n}</span></button>`).join('');
    };
    const locations = row(['location'], 30);
    const empty = bags.filter((b) => b.empty).length;
    const rest = (empty ? `<button type="button" class="tag c-gray" data-tag="Empty">${icon('tray')}<span>Empty</span><span class="count">${empty}</span></button>` : '')
      + row(['status', 'room', 'contents'], 15) + row(['tag'], 15);
    filterBtn.hidden = !bags.length && !archived;
    filters.innerHTML = !filterBtn.hidden ? `
      ${locations ? `<div class="tags filters" role="group" aria-label="Locations">${locations}</div>` : ''}
      <div class="tags filters" role="group" aria-label="Tags">${rest}<a class="tag" href="/tags" data-link>${icon('palette')}Colors</a>${archived ? `<a class="tag" href="/archive" data-link>${icon('archive')}Archived<span class="count">${archived}</span></a>` : ''}</div>` : '';
  }
  const openFilters = (open) => {
    filters.hidden = !open;
    filterBtn.setAttribute('aria-expanded', open);
  };
  filterBtn.addEventListener('click', () => openFilters(filters.hidden));
  filters.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tag]');
    if (!btn) return;
    openFilters(false);
    input.value = btn.dataset.tag;
    render();
  });
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(render, 200); });
  refreshHome = () => { if (results.isConnected) render(); };
  await render();
}

const picker = (el, kind, value, onChange) => chipPicker(el, kind, value, onChange, (err) => toast(err.message));

// Every name in use, to change its color.
async function viewTags() {
  document.title = 'Tag colors · Bag Inventory';
  app.innerHTML = '<div class="spinner" role="status" aria-label="Loading"></div>';
  let bags;
  try { [bags] = await Promise.all([allBags(), loadLists(true)]); }
  catch (e) { app.innerHTML = `<p class="center">${esc(e.message)}</p>`; return; }
  const inUse = (kind) => bags.flatMap((b) => (kind === 'tag' ? b.tags : splitPicks(b[kind])));
  app.innerHTML = '<h1>Tag colors</h1><p class="muted">Tap a tag to change its color.</p><div id="all-tags"></div>';
  const el = document.getElementById('all-tags');
  const draw = () => {
    el.innerHTML = [...KINDS, 'tag'].map((kind) => {
      const names = [...new Map([...inUse(kind), ...(lists[kind] ?? [])].map((n) => [n.toLowerCase(), n])).values()].sort((a, b) => a.localeCompare(b));
      return names.length ? `<h2>${GROUPS[kind]?.title ?? 'Tags'}</h2><div class="chips">${names.map((n) =>
        `<button type="button" class="chip c-${colorOf(kind, n)}" data-kind="${kind}" data-name="${esc(n)}">${label(kind, n)}</button>`).join('')}</div>` : '';
    }).join('');
  };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-name]');
    if (!b) return;
    try { if (await editName(b.dataset.kind, b.dataset.name)) draw(); }
    catch (err) { toast(err.message); }
  });
  draw();
}

function bagForm(bag = {}) {
  return `
    <label for="f-name">Name</label>
    <input id="f-name" name="name" required maxlength="200" value="${esc(bag.name)}" placeholder="Camping duffel">
    <label for="f-tags">Tags, separated by commas</label>
    <input id="f-tags" name="tags" value="${esc((bag.tags || []).join(', '))}" placeholder="pink flowers, tote" autocapitalize="none">`;
}

// ---------- one-tap photo: find the matching bag, or create a tagged entry, in the background ----------

// Shown once on the bag page that a photo led to, so a wrong guess is easy to undo.
// { code, kind: 'match' | 'new', blob, suggestion, similar, checked, kept }
// kept: the job, when its photos were already added to the bag it matched
let notice = null;

function openPhotoResult(job) {
  const { bag, isNew, blobs, suggestion, similar, checked } = job;
  notice = { code: bag.id, kind: isNew ? 'new' : 'match', blob: blobs[0], suggestion, similar, checked, kept: !isNew && job.keep ? job : null };
  navigate(`/b/${bag.id}`);
}

function noticeHtml(bag) {
  if (notice?.code !== bag.id || bag.review) return ''; // a held bag has its own banner
  if (notice.kept) {
    const n = notice.kept.keys.length;
    return `<div class="notice" id="notice"><p>This looks like the bag in your photos. ${n === 1 ? 'The photo was' : `The ${n} photos were`} added to it.</p>
      <div class="row"><button type="button" class="btn" data-notice="split">Not this bag</button></div></div>`;
  }
  if (notice.kind === 'match') {
    return `<div class="notice" id="notice"><p>This looks like the bag in your photo.</p>
      <div class="row"><button type="button" class="btn" data-notice="add">Add photo</button><button type="button" class="btn" data-notice="split">Not this bag</button></div></div>`;
  }
  return `<div class="notice" id="notice"><p>${notice.checked ? `New ${bag.kind === 'item' ? 'item' : 'bag'} added.` : `New ${bag.kind === 'item' ? 'item' : 'bag'} added. I couldn't check whether you already have it.`}</p>
    <div class="row"><button type="button" class="btn" data-notice="merge">Already have it?</button></div></div>`;
}

function setupNotice(bag) {
  document.getElementById('notice')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-notice]');
    if (!btn) return;
    const { blob, suggestion, similar, kept } = notice;
    btn.disabled = true;
    try {
      if (btn.dataset.notice === 'add') {
        await capture.uploadPhoto(bag.id, blob);
        notice = null;
        toast('Photo added');
        await viewBag(bag.id);
      } else if (btn.dataset.notice === 'split' && kept) {
        await capture.splitJob(kept);
        notice = { code: kept.bag.id, kind: 'new', checked: true, similar: [bag, ...similar] };
        navigate(`/b/${kept.bag.id}`, true);
      } else if (btn.dataset.notice === 'split') {
        // An automatic match comes without a name, so ask for one now.
        const created = await capture.createBag(suggestion ?? (await capture.identify([blob])).suggestion);
        await capture.uploadPhoto(created.id, blob);
        notice = { code: created.id, kind: 'new', checked: true, similar: [bag, ...similar] };
        navigate(`/b/${created.id}`, true);
      } else {
        const into = await pickBag(bag.id, similar);
        if (into) {
          await api(`/api/bags/${bag.id}/merge`, { method: 'POST', json: { into } });
          notice = null;
          toast('Photo moved to the existing bag');
          navigate(`/b/${into}`, true);
        }
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  });
}

// Asks which existing bag this is; similar bags come first. Resolves to a code, or null.
async function pickBag(exclude, similar = [], { title = 'Which bag is it?', only = () => true } = {}) {
  const { bags } = await api('/api/bags');
  const first = similar.map((s) => bags.find((b) => b.id === s.id)).filter(Boolean);
  const list = [...new Set([...first, ...bags])].filter((b) => b.id !== exclude && only(b));
  const dlg = document.createElement('dialog');
  dlg.innerHTML = `<form method="dialog"><h2 style="margin-top:0">${title}</h2>
    ${list.length > 6 ? '<input type="search" placeholder="Show only, e.g. attic" autocomplete="off" aria-label="Show only bags with" style="margin-bottom:12px">' : ''}
    ${list.length ? `<ul class="list">${list.map((b) => `<li class="match" data-text="${esc([b.name, b.id, b.location, b.room, b.status, b.contents, ...b.tags].join(' ').toLowerCase())}">
      ${b.cover ? `<img src="/photos/${esc(b.cover)}" alt="" loading="lazy">` : `<div class="placeholder">${icon('purse', 28)}</div>`}
      <div class="grow"><strong>${esc(b.name)}</strong><div class="sub">${esc(place(b.location, b.room))} · <span class="code">${esc(b.id)}</span></div></div>
      <button class="btn" value="${esc(b.id)}" aria-label="Choose ${esc(b.name)}">Choose</button></li>`).join('')}</ul>` : '<p class="muted">No other bags yet.</p>'}
    <div class="row" style="margin-top:12px"><button class="btn" value="">Cancel</button></div></form>`;
  const filter = dlg.querySelector('input');
  filter?.addEventListener('input', () => {
    const term = filter.value.trim().toLowerCase();
    for (const li of dlg.querySelectorAll('[data-text]')) li.hidden = !li.dataset.text.includes(term);
  });
  filter?.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); }); // would choose the first bag
  document.body.append(dlg);
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => { dlg.remove(); resolve(dlg.returnValue || null); }));
}

function setupCamera() {
  const camera = document.getElementById('camera-input');
  document.addEventListener('click', async (e) => {
    if (!e.target.closest('[data-take-photo]')) return;
    // On a bag's page the button is about that bag; its menu can still ask for the camera that finds bags.
    if (bagActions && /^\/b\/\w+\/?$/.test(location.pathname) && (await bagActions()) !== 'find') return;
    let shot;
    try { shot = await openCamera({ onPhotos: (photos, mode) => queuePhotos(photos, { keep: mode === 'multi' }) }); }
    catch { camera.click(); return; } // no live camera, or it is blocked: use the phone's camera app
    if (shot?.code) navigate(`/b/${shot.code}`);
    else if (shot?.match) {
      notice = { code: shot.match.id, kind: 'match', blob: shot.photo, similar: [], checked: true };
      toast(`Found ${shot.match.name}`);
      navigate(`/b/${shot.match.id}`);
    } else if (shot) queuePhotos([shot.photo]);
  });
  camera.addEventListener('change', () => {
    const file = camera.files[0];
    camera.value = ''; // so the same file can be picked again
    if (file) queuePhotos([file]);
  });
}

// ---------- bulk import ----------

const bulkExtra = { tags: '' }; // also location, room and status. Applied to every new bag; kept while the app is open

const currentExtra = () => ({ ...bulkExtra, tags: bulkExtra.tags.split(',') });

const EXTRA_KINDS = ['location', 'room', 'status'];

function jobRow(j) {
  const status = {
    waiting: 'Waiting…',
    working: '<span class="spinner small"></span> Checking…',
    failed: `Failed: ${esc(j.error)}`,
    new: j.bag?.review ? `Held for review: ${esc(j.bag.review)}` : j.checked === false ? `New ${j.bag?.kind === 'item' ? 'item' : 'bag'}. Couldn't check for a match.` : j.bag?.kind === 'item' ? 'New item' : 'New bag',
    added: `Added to this bag${j.bag ? ` (${esc(j.bag.id)})` : ''}`,
  }[j.status];
  const done = j.status === 'new' || j.status === 'added';
  return `<li class="match" data-job="${j.id}">
    <img src="${j.url}" alt="">
    <div class="grow">
      ${done ? `<a href="/b/${esc(j.bag.id)}" data-link><strong>${esc(j.bag.name)}</strong></a>` : ''}
      <div class="sub">${status}</div>
      ${j.status === 'new' ? `<div class="sub">${esc((j.bag.tags || []).join(', '))}</div>` : ''}
      ${j.status === 'new' ? '<button type="button" class="link-btn" data-act="merge">Already have it?</button>' : ''}
      ${j.status === 'added' ? '<button type="button" class="link-btn" data-act="split">Not this bag</button>' : ''}
      ${j.status === 'failed' ? '<button type="button" class="link-btn" data-act="retry">Try again</button>' : ''}
    </div></li>`;
}

function viewImport() {
  document.title = 'Bulk add · Bag Inventory';
  app.innerHTML = `
    <h1>Bulk add</h1>
    <div class="panel">
      ${EXTRA_KINDS.map((k) => `<h2>${GROUPS[k].title} for new bags</h2><div id="x-${k}"></div>`).join('')}
      <label for="x-tags">Extra tags for new bags</label>
      <input id="x-tags" name="tags" value="${esc(bulkExtra.tags)}" placeholder="Optional, separated by commas" autocapitalize="none">
    </div>
    <div class="panel" style="margin-top:12px">
      <h2 style="margin-top:12px">Take pictures</h2>
      <p class="muted">Take a few pictures of each bag, then tap Next bag.</p>
      <button type="button" class="btn btn-primary" id="start-camera">Start camera</button>
      <h2>Upload photos</h2>
      <p class="muted">Pick any number of photos. Photos of the same bag are put together.</p>
      <button type="button" class="btn btn-primary" id="start-upload">Choose photos</button>
    </div>
    <div id="jobs"></div>`;
  for (const k of EXTRA_KINDS) picker(document.getElementById(`x-${k}`), k, bulkExtra[k], (v) => { bulkExtra[k] = v; });
  document.getElementById('x-tags').addEventListener('input', (e) => { bulkExtra.tags = e.target.value; });
  document.getElementById('start-camera').addEventListener('click', openBulkCamera);
  document.getElementById('start-upload').addEventListener('click', () => document.getElementById('batch-input').click());
  const el = document.getElementById('jobs');
  el.addEventListener('click', async (e) => {
    if (e.target.closest('#clear-jobs')) return capture.clearFinished();
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const job = capture.jobs.find((j) => String(j.id) === btn.closest('[data-job]').dataset.job);
    btn.disabled = true;
    try {
      if (btn.dataset.act === 'retry') capture.retryJob(job);
      else if (btn.dataset.act === 'split') await capture.splitJob(job);
      else {
        const into = await pickBag(job.bag.id, job.similar);
        if (into) await capture.mergeJob(job, into);
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  });
  renderJobs();
}

function renderJobs() {
  const el = document.getElementById('jobs');
  if (!el) return;
  const jobs = capture.jobs.filter((j) => !j.single);
  if (!jobs.length) { el.innerHTML = ''; return; }
  const left = capture.pendingJobs();
  el.innerHTML = `<h2>${left ? `Working: ${jobs.length - left} of ${jobs.length} done` : 'Finished'}</h2>
    <p class="muted">${left ? 'Keep the app open until this finishes.' : 'Check the matches below and fix any that are wrong.'}</p>
    <ul class="list">${jobs.map(jobRow).join('')}</ul>
    ${left ? '' : '<div class="row" style="margin-top:12px"><button type="button" class="btn" id="clear-jobs">Clear list</button></div>'}`;
}

function setupBulk() {
  capture.onJobsChange(renderJobs);
  const input = document.getElementById('batch-input');
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    for (const f of files) capture.addJob([f], currentExtra());
  });
  window.addEventListener('beforeunload', (e) => { if (capture.hasUnsaved()) e.preventDefault(); });
}

async function openBulkCamera() {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } } });
  } catch { toast('Camera not available. Upload photos instead.'); return; }
  const dlg = document.getElementById('bulk-camera');
  const video = document.getElementById('bulk-video');
  const shotsEl = document.getElementById('bulk-shots');
  const status = document.getElementById('bulk-status');
  const next = document.getElementById('bulk-next');
  let shots = [];
  let bags = 0;
  let taking = Promise.resolve(); // finishes when the last picture is ready

  const show = () => {
    shotsEl.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
    shotsEl.innerHTML = shots.map((b) => `<img src="${URL.createObjectURL(b)}" alt="">`).join('');
    status.textContent = `Bag ${bags + 1}: ${shots.length} picture${shots.length === 1 ? '' : 's'}`;
    next.disabled = !shots.length;
  };
  const finishBag = async () => {
    await taking;
    if (!shots.length) return;
    capture.addJob(shots, currentExtra());
    shots = [];
    bags++;
    show();
  };
  const shoot = () => {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d').drawImage(video, 0, 0);
    taking = taking.then(() => new Promise((resolve) => canvas.toBlob((b) => { if (b) shots.push(b); show(); resolve(); }, 'image/jpeg', 0.9)));
  };

  const events = new AbortController();
  const on = (id, fn) => document.getElementById(id).addEventListener('click', fn, { signal: events.signal });
  on('bulk-shutter', shoot);
  on('bulk-next', finishBag);
  on('bulk-done', () => dlg.close());
  dlg.addEventListener('close', async () => {
    events.abort();
    stream.getTracks().forEach((t) => t.stop());
    await finishBag(); // Done, or the back button, also saves the current bag
  }, { once: true });

  video.srcObject = stream;
  show();
  dlg.showModal();
  await video.play().catch(() => {});
}

async function viewNew() {
  document.title = 'New bag · Bag Inventory';
  app.innerHTML = `
    <h1>New bag</h1>
    <form id="new-form" class="panel">
      ${bagForm()}
      ${KINDS.map((k) => `<h2>${GROUPS[k].title}</h2><div id="n-${k}"></div>`).join('')}
      <div class="row" style="margin-top:16px"><button class="btn btn-primary" type="submit">Create bag</button><a class="btn" href="/" data-link>Cancel</a></div>
    </form>`;
  const form = document.getElementById('new-form');
  const picked = {};
  for (const kind of KINDS) picker(document.getElementById(`n-${kind}`), kind, '', (v) => { picked[kind] = v; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const data = { ...Object.fromEntries(new FormData(form)), ...picked };
    try {
      const { bag } = await api('/api/bags', { method: 'POST', json: data });
      toast(`Created ${bag.name} (${bag.id})`);
      navigate(`/b/${bag.id}`);
    } catch (err) { toast(err.message); }
  });
  form.querySelector('input').focus();
}

// The name and the tap-to-pick groups save by themselves. One save at a time, so the last change wins;
// views wait for it before they load, so they never show the old value.
let saving = Promise.resolve();

function saveBag(code, json, { onSaved, onError } = {}) {
  saving = saving.then(() => api(`/api/bags/${code}`, { method: 'PUT', json }))
    .then(({ bag }) => {
      const el = document.getElementById(`activity-${code}`);
      if (el) drawActivity(el, bag.activity);
      onSaved?.(bag);
    })
    .catch((err) => { toast(`Not saved: ${err.message}`); onError?.(); });
}

// The bag's name as a heading; tapping it turns it into a text field. Enter or tapping
// elsewhere saves, Escape cancels, and an empty name keeps the old one.
function setupName(bag) {
  const h1 = document.getElementById('bag-name');
  const show = () => {
    h1.innerHTML = `<button type="button" class="name-btn" title="Edit name">${esc(bag.name)} <span class="muted" aria-hidden="true">✎</span></button>`;
    h1.firstChild.addEventListener('click', () => edit(bag.name).focus());
    document.title = `${bag.name} · Bag Inventory`;
  };
  const edit = (value) => {
    h1.innerHTML = `<input value="${esc(value)}" maxlength="200" autocomplete="off" enterkeyhint="done" aria-label="Bag name">`;
    const input = h1.firstChild;
    input.addEventListener('keydown', (e) => {
      if (e.isComposing) return;
      if (e.key === 'Escape') input.value = bag.name;
      if (e.key === 'Escape' || e.key === 'Enter') input.blur();
    });
    input.addEventListener('blur', () => {
      const name = input.value.trim();
      const old = bag.name;
      if (name && name !== old) {
        bag.name = name;
        document.getElementById('f-name').value = name; // the form in the Details card saves the name too
        saveBag(bag.id, { name }, { onError: () => {
          if (bag.name !== name) return; // changed again since
          bag.name = old;
          if (h1.isConnected) edit(name); // keep what was typed, to try again
        } });
      }
      show();
    });
    return input;
  };
  show();
}

// Whether the bag is empty, and what it is meant to hold. Returns a function that shows the bag as it was just saved.
function setupFill(bag) {
  const el = document.getElementById('fill');
  const draw = () => {
    el.innerHTML = `${bag.will_hold ? `<div class="notice" style="margin-top:12px"><p class="reminder">${icon('tray-arrow-down', 20)}<span><strong>Will hold</strong><br>${esc(bag.will_hold)}</span></p>
        <div class="row"><button type="button" class="btn" data-act="plan">Change</button></div></div>` : ''}
      <div class="row" style="margin-top:8px">
        ${bag.will_hold ? '' : `<button type="button" class="btn" data-act="plan">${icon('tray-arrow-down', 20)}Plan what goes in</button>`}</div>`;
  };
  const show = (saved) => {
    Object.assign(bag, { empty: saved.empty, will_hold: saved.will_hold, contents: saved.contents });
    if (el.isConnected) draw();
    const empty = document.getElementById('bag-empty');
    if (empty) empty.hidden = !saved.empty;
  };
  const editPlan = async () => {
    const plan = await ask(`<form method="dialog" class="edit-reminder"><h2>What will ${esc(bag.name)} hold?</h2>
      <label for="w-hold">It will hold</label><input id="w-hold" required maxlength="200" autocomplete="off" value="${esc(bag.will_hold)}" placeholder="my pens">
      <div class="row" style="margin-top:12px"><button class="btn btn-primary" value="save">Save</button><button class="btn" value="" formnovalidate>Cancel</button>
      ${bag.will_hold ? '<span class="spacer"></span><button class="btn btn-danger" value="remove" formnovalidate>Remove</button>' : ''}</div></form>`,
    { read: (dlg) => ({ save: dlg.querySelector('input').value.trim(), remove: '' })[dlg.returnValue] });
    if (plan !== undefined && plan !== bag.will_hold) saveBag(bag.id, { will_hold: plan }, { onSaved: show });
  };
  el.addEventListener('click', (e) => {
    if (e.target.closest('[data-act=plan]')) editPlan();
  });
  draw();
  return show;
}

// What the camera button does on the bag page that is showing: set by viewBag.
let bagActions = null;
let bagPlace = null; // asks which bag the one showing is in

async function viewBag(code) {
  let bag;
  if (!document.getElementById(`bag-${code}`)) app.innerHTML = '<div class="spinner" role="status" aria-label="Loading"></div>';
  await saving;
  try { [{ bag }] = await Promise.all([api(`/api/bags/${code}`), loadLists()]); }
  catch (e) {
    app.innerHTML = `<div class="panel center"><h2>${e.status === 404 ? `No bag with code <span class="code">${esc(code)}</span>` : esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all bags</a></div>`;
    return;
  }
  const total = bag.items.reduce((n, i) => n + i.quantity, 0);
  const isItem = bag.kind === 'item';
  const holds = bag.holds ?? []; // a copy saved for offline may not have it
  app.innerHTML = `
    <div id="bag-${esc(bag.id)}"></div>
    <div id="archived"></div>
    <div id="review"></div>
    ${noticeHtml(bag)}
    <h1 id="bag-name"></h1>
    <div class="tags" id="bag-tags">${bag.tags.map((t) => `<a class="tag c-${colorOf('tag', t)}" href="/?q=${encodeURIComponent(t)}" data-link>${label('tag', t)}</a>`).join('')}<span class="tag c-gray" id="bag-empty" ${bag.empty ? '' : 'hidden'}>${icon('tray')}<span>Empty</span></span></div>
    <div class="photos">
      ${bag.photos.map((p) => `<figure><a href="/photos/${esc(p.key)}" target="_blank" rel="noopener"><img src="/photos/${esc(p.key)}" alt="Photo of ${esc(bag.name)}" loading="lazy"></a><button class="del" data-del-photo="${esc(p.key)}" aria-label="Delete photo">✕</button><button class="turn" data-turn-photo="${esc(p.key)}" aria-label="Turn photo a quarter turn">${icon('rotate-right', 18)}</button></figure>`).join('')}
      <label class="add-photo" aria-label="Add photos">${icon('plus', 28)}<span id="upload-status">Add photos</span><input type="file" id="photo-input" accept="image/*" multiple hidden></label>
    </div>
    <div id="state"></div>

    <section class="panel bag-card">
      <div id="container"></div>
      ${['location', 'room'].map((k) => `<h2>${GROUPS[k].title}</h2><div id="pick-${k}"></div>`).join('')}
    </section>

    <section class="panel bag-card">
      ${isItem ? '' : `<div class="row card-head"><h2>Items <span class="muted">(${bag.items.length + holds.length} ${bag.items.length + holds.length === 1 ? 'kind' : 'kinds'}, ${total + holds.length} total)</span></h2><span class="spacer"></span>
        <a class="btn" href="/b/${esc(bag.id)}/items" data-link>${icon('camera', 20)}Add items</a></div>
      <div id="item-status"></div>
      <ul class="list" id="items">
        ${holds.map((h) => `
          <li data-held="${esc(h.id)}">
            ${h.cover ? `<a class="item-thumb" href="/b/${esc(h.id)}" data-link><img src="/photos/${esc(h.cover)}" alt="" loading="lazy"></a>` : ''}
            <a class="grow" href="/b/${esc(h.id)}" data-link><div>${esc(h.name)}</div><div class="sub">${h.kind === 'item' ? 'Item' : 'Bag'} with its own page · <span class="code">${esc(h.id)}</span></div></a>
            <button class="icon-btn" data-take-out="${esc(h.id)}" aria-label="Take ${esc(h.name)} out">✕</button>
          </li>`).join('')}
        ${bag.items.map((i) => `
          <li data-item="${i.id}">
            ${itemThumb(i)}
            <span class="qty">${i.quantity}</span>
            <div class="grow"><div>${esc(i.name)}</div>${i.notes ? `<div class="sub">${esc(i.notes)}</div>` : ''}</div>
            <button class="icon-btn" data-page-item="${i.id}" aria-label="Give ${esc(i.name)} its own page" title="Give it its own page">${icon('open-in-new', 20)}</button>
            <button class="icon-btn" data-edit-item="${i.id}" aria-label="Edit ${esc(i.name)}">✎</button>
            <button class="icon-btn" data-del-item="${i.id}" aria-label="Remove ${esc(i.name)}">✕</button>
          </li>`).join('')}
        ${bag.items.length + holds.length ? '' : '<li class="muted">Nothing listed yet. Tap the camera button to add what is inside.</li>'}
      </ul>`}
      ${KINDS.filter((k) => !['location', 'room'].includes(k) && !(isItem && k === 'contents')).map((k) => `<h2>${GROUPS[k].title}</h2><div id="pick-${k}"></div>`).join('')}
      <h2>Lists</h2><div id="bag-lists"></div>
    </section>

    <section class="panel bag-card">
      <div class="row card-head"><h2>Details</h2><span class="spacer"></span><span class="muted">Code <span class="code">${esc(bag.id)}</span></span></div>
      ${bag.description ? `<p class="muted">${esc(bag.description)}</p>` : ''}
      <div class="chips" role="group" aria-label="What it is" id="kind">
        <button type="button" class="chip" data-kind="bag" aria-pressed="${!isItem}">${icon('purse')}Bag: holds things</button>
        <button type="button" class="chip" data-kind="item" aria-pressed="${isItem}">${icon('package-variant')}Item</button>
      </div>
      <form id="edit-bag">
        ${bagForm(bag)}
        <div class="row" style="margin-top:12px"><button class="btn btn-primary" type="submit">Save</button><span class="spacer"></span><span class="muted" style="font-size:.85rem">Updated ${timeAgo(bag.updated_at)}</span></div>
      </form>
      <h2>More</h2>
      <div class="more-actions">
        <a class="btn" href="/b/${esc(bag.id)}/label" data-link>${icon('qrcode-scan', 20)}Print label</a>
        <div id="more"></div>
        <div id="archive-actions"></div>
      </div>
    </section>

    <section class="panel bag-card">
      <h2>Activity</h2>
      <div id="activity-${esc(bag.id)}"></div>
    </section>`;

  // Plans, reminders and duplicate marks: one that is set shows under the photos, the rest wait as buttons under More.
  const slot = (id, set) => document.getElementById(set ? 'state' : 'more').appendChild(Object.assign(document.createElement('div'), { id }));
  if (!isItem) slot('fill', bag.will_hold);
  slot('reminder', bag.reminder);
  slot('duplicate', bag.original || bag.duplicates?.length);

  const reload = () => viewBag(code);
  bagActions = async () => {
    const act = await bagMenu(bag);
    if (act === 'find') return 'find';
    if (act === 'place') return bagPlace?.();
    const changed = act === 'photo' ? await photoAndLocation(bag) : act === 'items' ? await editItems(bag) : false;
    if (changed === 'camera') navigate(`/b/${code}/items`);
    else if (changed && document.getElementById(`bag-${code}`)) await reload();
  };
  setupNotice(bag);
  setupName(bag);
  const showFill = isItem ? () => {} : setupFill(bag);
  setupReminder(document.getElementById('reminder'), bag);
  setupDuplicate(document.getElementById('duplicate'), bag, {
    pick: () => pickBag(bag.id, [], { title: 'Which bag is it a duplicate of?', only: (b) => !b.duplicate_of }), reload, navigate,
  });
  setupReview(document.getElementById('review'), bag, { reload });
  setupArchive(document.getElementById('archived'), document.getElementById('archive-actions'), bag, { reload, navigate });
  setupBagLists(document.getElementById('bag-lists'), bag);
  if (!isItem) setupItemStatus(document.getElementById('item-status'), code, reload);
  drawActivity(document.getElementById(`activity-${bag.id}`), bag.activity ?? []); // a copy saved for offline may not have it
  for (const kind of KINDS) {
    if (!document.getElementById(`pick-${kind}`)) continue; // an item has no contents
    picker(document.getElementById(`pick-${kind}`), kind, bag[kind], (v) => saveBag(code, { [kind]: v }, { onSaved: showFill }));
  }

  // Which bag this is in. Any bag or item can go in a bag.
  const place = async () => {
    const into = await pickBag(bag.id, [], { title: `Which bag is ${esc(bag.name)} in?`, only: (b) => b.kind !== 'item' });
    if (!into) return;
    try { await api(`/api/bags/${code}`, { method: 'PUT', json: { inside: into } }); toast('Put in the bag'); await reload(); }
    catch (err) { toast(err.message); }
  };
  const takeOut = async (id) => {
    try { await api(`/api/bags/${id}`, { method: 'PUT', json: { inside: '' } }); toast('Taken out'); await reload(); }
    catch (err) { toast(err.message); }
  };
  bagPlace = place;
  const containerEl = document.getElementById('container');
  containerEl.innerHTML = bag.container
    ? `<h2>In a bag</h2><div class="row"><a class="tag c-gray in-bag" href="/b/${esc(bag.container.id)}" data-link>${icon('purse', 18)}<span>${esc(bag.container.name)}</span></a>
        <button type="button" class="btn" data-act="place">Move</button><button type="button" class="btn" data-act="out">Take out</button></div>`
    : `<div class="row card-head"><button type="button" class="btn" data-act="place">${icon('purse', 20)}Put in a bag</button></div>`;
  containerEl.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'place') place();
    if (act === 'out') takeOut(code);
  });
  document.getElementById('kind').addEventListener('click', async (e) => {
    const kind = e.target.closest('[data-kind]')?.dataset.kind;
    if (!kind || kind === bag.kind) return;
    try { await api(`/api/bags/${code}`, { method: 'PUT', json: { kind } }); await reload(); }
    catch (err) { toast(err.message); }
  });

  document.getElementById('items')?.addEventListener('click', async (e) => {
    const out = e.target.closest('[data-take-out]');
    if (out) return takeOut(out.dataset.takeOut);
    const del = e.target.closest('[data-del-item]');
    const edit = e.target.closest('[data-edit-item]');
    const page = e.target.closest('[data-page-item]');
    if (page) {
      const item = bag.items.find((i) => String(i.id) === page.dataset.pageItem);
      const ok = await ask(`<form method="dialog"><h2 style="margin-top:0">Give ${esc(item.name)} its own page?</h2>
        <p class="muted">It gets its own code, photos, location and label, and stays in this bag.${item.quantity > 1 ? ` One of the ${item.quantity} gets the page; the rest stay on the list.` : ''}</p>
        <div class="row"><button class="btn" value="">Cancel</button><span class="spacer"></span><button class="btn btn-primary" value="yes">Give it a page</button></div></form>`);
      if (!ok) return;
      page.disabled = true;
      try { navigate(`/b/${(await api(`/api/items/${item.id}/page`, { method: 'POST' })).bag.id}`); }
      catch (err) { toast(err.message); page.disabled = false; }
      return;
    }
    if (del) {
      try { await api(`/api/items/${del.dataset.delItem}`, { method: 'DELETE' }); await reload(); }
      catch (err) { toast(err.message); }
    } else if (edit) {
      const item = bag.items.find((i) => String(i.id) === edit.dataset.editItem);
      editItemDialog(item, bag).then((changed) => changed && reload());
    }
  });

  document.querySelector('.photos').addEventListener('click', async (e) => {
    const turn = e.target.closest('[data-turn-photo]');
    if (turn) {
      turn.disabled = true;
      try { await turnPhoto(turn.dataset.turnPhoto, 90); await reload(); }
      catch (err) { toast(err.message); turn.disabled = false; }
      return;
    }
    const btn = e.target.closest('[data-del-photo]');
    if (!btn) return;
    e.preventDefault();
    if (!confirm('Delete this photo?')) return;
    try { await api(`/api/photos/${btn.dataset.delPhoto}`, { method: 'DELETE' }); await reload(); }
    catch (err) { toast(err.message); }
  });

  document.getElementById('photo-input').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    const status = document.getElementById('upload-status');
    let done = 0;
    for (const f of files) {
      status.textContent = `Uploading ${done + 1} of ${files.length}…`;
      try {
        const blob = await downscale(f);
        await capture.uploadPhoto(code, blob);
        done++;
      } catch (err) { toast(err.message); }
    }
    status.textContent = 'Add photos';
    if (done) await reload();
  });

  document.getElementById('edit-bag').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/bags/${code}`, { method: 'PUT', json: Object.fromEntries(new FormData(e.currentTarget)) });
      toast('Saved');
      await reload();
    } catch (err) { toast(err.message); }
  });
}

async function editItemDialog(item, bag) {
  const { bags } = await api('/api/bags').catch(() => ({ bags: [bag] }));
  if (!bags.some((b) => b.id === bag.id)) bags.unshift(bag); // this one is archived
  const dlg = document.createElement('dialog');
  dlg.innerHTML = `
    <form method="dialog" style="min-width:min(80vw,360px)">
      <h2 style="margin-top:0">Edit item</h2>
      <label for="ei-name">Name</label><input id="ei-name" name="name" required value="${esc(item.name)}">
      <label for="ei-qty">Quantity</label><input id="ei-qty" name="quantity" type="number" min="0" value="${item.quantity}">
      <label for="ei-notes">Notes</label><input id="ei-notes" name="notes" value="${esc(item.notes)}">
      <label for="ei-keywords">Also find it by, separated by commas</label><input id="ei-keywords" name="keywords" value="${esc(item.keywords)}" placeholder="flashlight, camping" autocapitalize="none">
      <label for="ei-photo">${item.photo ? 'Change the photo' : 'Photo'}</label>
      <div class="row">${item.photo ? `<img class="item-photo" src="/photos/${esc(item.photo)}" alt="">` : ''}<input id="ei-photo" type="file" accept="image/*" style="flex:1;min-width:0"></div>
      ${item.photo ? '<label class="check"><input type="checkbox" id="ei-nophoto"> Remove the photo</label>' : ''}
      <label for="ei-bag">In bag</label>
      <select id="ei-bag" name="bag_id">${bags.map((b) => `<option value="${esc(b.id)}" ${b.id === item.bag_id ? 'selected' : ''}>${esc(b.name)} (${esc(b.id)})</option>`).join('')}</select>
      <div class="row" style="margin-top:16px"><button class="btn btn-primary" value="save">Save</button><button class="btn" value="cancel" formnovalidate>Cancel</button></div>
    </form>`;
  document.body.append(dlg);
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', async () => {
      const data = Object.fromEntries(new FormData(dlg.querySelector('form')));
      const save = dlg.returnValue === 'save';
      const [file] = dlg.querySelector('#ei-photo').files;
      const noPhoto = dlg.querySelector('#ei-nophoto')?.checked;
      dlg.remove();
      if (!save) return resolve(false);
      try {
        await api(`/api/items/${item.id}`, { method: 'PUT', json: data });
        if (file) {
          const blob = await downscale(file, 1280);
          await api(`/api/items/${item.id}/photo`, { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type || 'image/jpeg' } });
        } else if (noPhoto) await api(`/api/items/${item.id}/photo`, { method: 'DELETE' });
        if (data.bag_id !== item.bag_id) toast(`Moved to ${data.bag_id}`);
        resolve(true);
      } catch (err) { toast(err.message); resolve(false); }
    });
  });
}

// "Add items" in the menu: asks which bag they go in.
async function viewItemBag() {
  document.title = 'Add items · Bag Inventory';
  app.innerHTML = '';
  const code = await pickBag(null, [], { title: 'Which bag do the items go in?' }).catch((e) => { toast(e.message); return null; });
  if (location.pathname === '/items') navigate(code ? `/b/${code}/items` : '/', true);
}

async function viewLabel(code) {
  let bag;
  await saving;
  try { ({ bag } = await api(`/api/bags/${code}`)); }
  catch (e) { app.innerHTML = `<p class="center">${esc(e.message)}</p>`; return; }
  document.title = `Label ${bag.id} · Bag Inventory`;
  app.innerHTML = `
    <div class="row no-print"><a class="btn" href="/b/${esc(bag.id)}" data-link>← Back</a><span class="spacer"></span><button class="btn btn-primary" id="print">Print</button></div>
    <div class="label-sheet">
      <div class="label">
        <img src="/api/bags/${esc(bag.id)}/qr.svg" alt="QR code for ${esc(bag.name)}">
        <div class="lname">${esc(bag.name)}</div>
        <div class="lcode">${esc(bag.id)}</div>
        ${bag.location || bag.room ? `<div class="lloc">${esc(place(bag.location, bag.room))}</div>` : ''}
      </div>
    </div>
    <p class="muted center no-print">Scan with any phone camera to open this bag. If the code is damaged, type <span class="code">${esc(bag.id)}</span> into the search box.</p>`;
  document.getElementById('print').addEventListener('click', () => print());
}

// ---------- router ----------

function setFab() {
  document.body.classList.toggle('no-fab', ['/import', '/edit', '/tags', '/archive', '/items', '/analysis'].includes(location.pathname) || /^\/(plans|lists)\/|^\/b\/\w+\/items/.test(location.pathname));
}

async function router() {
  if (location.pathname === '/review') history.replaceState(null, '', '/analysis'); // where held bags used to be listed
  const p = location.pathname;
  if (notice && p !== `/b/${notice.code}`) notice = null;
  bagActions = null;
  setFab();
  let m;
  if (p === '/') return viewHome();
  if (p === '/new') return viewNew();
  if (p === '/import') return viewImport();
  if (p === '/edit') return viewBulkEdit(app);
  if (p === '/tags') return viewTags();
  if (p === '/archive') return viewArchive(app, bagCard);
  if (p === '/analysis') return viewAnalysis(app, { bagCard, reviewSection });
  if (p === '/plans/new') return viewPlanForm(app, null, navigate);
  if ((m = p.match(/^\/plans\/(\d+)\/edit$/))) return viewPlanForm(app, m[1], navigate);
  if ((m = p.match(/^\/plans\/(\d+)$/))) return viewPlan(app, m[1], navigate);
  if (p === '/lists/new') return viewListForm(app, null, navigate);
  if ((m = p.match(/^\/lists\/(\d+)\/edit$/))) return viewListForm(app, m[1], navigate);
  if (p === '/items') return viewItemBag();
  if ((m = p.match(/^\/b\/([A-Za-z0-9]+)\/items\/?$/))) return viewItemAdd(app, m[1].toUpperCase());
  if ((m = p.match(/^\/b\/([A-Za-z0-9]+)\/label\/?$/))) return viewLabel(m[1].toUpperCase());
  if ((m = p.match(/^\/b\/([A-Za-z0-9]+)\/?$/))) return viewBag(m[1].toUpperCase());
  app.innerHTML = '<div class="panel center"><h2>Page not found</h2><a class="btn" href="/" data-link>Home</a></div>';
}

function navigate(path, replace = false) {
  history[replace ? 'replaceState' : 'pushState'](null, '', path);
  router();
  window.scrollTo(0, 0);
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', router);

// ---------- drawer: what isn't needed every day ----------

function setupDrawer() {
  const drawer = document.getElementById('drawer');
  const link = (l) => `<a href="${l.href}" data-link>${icon(l.icon, 24)}${l.text}</a>`;
  drawer.innerHTML = `<button type="button" class="icon-btn" popovertarget="drawer" popovertargetaction="hide" aria-label="Close menu">${icon('close', 24)}</button>
    ${[{ href: '/import', icon: 'plus', text: 'Bulk add bags' }, { href: '/items', icon: 'package-variant', text: 'Bulk add items' }, { href: '/edit', icon: 'pencil', text: 'Bulk edit' }, { href: '/analysis', icon: 'creation', text: 'AI Analysis' }].map(link).join('')}
    <hr>${link({ href: '/plans/new', icon: 'bag-personal', text: 'Start an activity' })}`;
  drawer.addEventListener('click', (e) => { if (e.target.closest('a')) drawer.hidePopover(); });
  window.addEventListener('popstate', () => drawer.hidePopover());
}

// ---------- offline state ----------

function updateOnline() {
  offlineBanner.hidden = navigator.onLine;
  document.body.classList.toggle('offline', !navigator.onLine);
}
window.addEventListener('online', () => { updateOnline(); router(); });
window.addEventListener('offline', updateOnline);
updateOnline();

// ---------- service worker ----------

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('SW registration failed', e));
}

setupDrawer();
setupCamera();
setupBulk();
setupPhotoQueue(openPhotoResult, () => refreshHome());
router();
