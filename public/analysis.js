// AI Analysis: a page of suggestions (possible duplicates, photos to turn). Nothing changes until a button is tapped.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';

// ---------- turning a photo ----------

// Draws the photo turned by 90, 180 or 270 degrees clockwise and saves it in place of the old one. Resolves to the new key.
export async function turnPhoto(key, turn) {
  const res = await fetch(`/photos/${key}`, { credentials: 'same-origin' });
  if (!res.ok) throw new Error("Can't load the photo");
  const bitmap = await createImageBitmap(await res.blob());
  const swap = turn % 180 !== 0;
  const canvas = document.createElement('canvas');
  canvas.width = swap ? bitmap.height : bitmap.width;
  canvas.height = swap ? bitmap.width : bitmap.height;
  const c = canvas.getContext('2d');
  c.translate(canvas.width / 2, canvas.height / 2);
  c.rotate((turn * Math.PI) / 180);
  c.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (!blob) throw new Error("Can't turn the photo");
  const { photo } = await api(`/api/photos/${key}/image`, { method: 'PUT', body: blob, headers: { 'Content-Type': 'image/jpeg' } });
  return photo.key;
}

// ---------- the page ----------

const count = (n, what) => `${n} ${what}${n === 1 ? '' : 's'}`;

const side = (b, note) => `<a class="pair-bag" href="/b/${esc(b.id)}" data-link>
  ${b.cover ? `<img src="/photos/${esc(b.cover)}" alt="" loading="lazy">` : `<div class="placeholder">${icon('purse', 40)}</div>`}
  <strong>${esc(b.name)}</strong><span class="sub">${note} · <span class="code">${esc(b.id)}</span></span></a>`;

const duplicateCard = (f) => `<li class="finding" data-finding="${f.id}">
  <div class="pair">${side(f.keep, 'Added first')}${side(f.extra, 'Added later')}</div>
  <div class="row"><button type="button" class="btn btn-primary" data-act="combine">Combine them</button><button type="button" class="btn" data-act="dismiss">Different bags</button></div></li>`;

const rotationCard = (f) => `<li class="finding" data-finding="${f.id}" data-turn="${f.turn}">
  <div class="turn-row"><div class="turn-box"><img src="/photos/${esc(f.photo)}" alt="How the photo would look" style="transform:rotate(${f.turn}deg)" loading="lazy"></div>
  <div class="grow"><a href="/b/${esc(f.bag.id)}" data-link><strong>${esc(f.bag.name)}</strong></a><div class="sub">This is how it would look turned.</div>
    <button type="button" class="link-btn" data-act="more">${icon('rotate-right', 18)} Turn it further</button></div></div>
  <div class="row"><button type="button" class="btn btn-primary" data-act="turn">Save it this way</button><button type="button" class="btn" data-act="dismiss">It was fine</button></div></li>`;

// reviewSection: draws the bags held for review (review.js).
export async function viewAnalysis(app, { bagCard, reviewSection }) {
  document.title = 'AI Analysis · Bag Inventory';
  app.innerHTML = `<h1>AI Analysis</h1>
    <p class="muted">Looks through your bags and photos for things worth fixing. It only suggests: nothing changes until you tap.</p>
    <div class="panel" id="an-run"><div class="spinner" role="status" aria-label="Loading"></div></div>
    <h2 id="an-held-title">Needs a look</h2>
    <div id="an-held"></div>
    <div id="an-found"></div>`;
  const runEl = document.getElementById('an-run');
  const foundEl = document.getElementById('an-found');
  let report;
  let running = false;
  let error = '';

  const draw = () => {
    if (!app.contains(runEl)) return;
    const { bags, photos } = report.left;
    const todo = [bags && count(bags, 'bag'), photos && count(photos, 'photo')].filter(Boolean).join(' and ');
    runEl.innerHTML = `${running
      ? `<p><span class="spinner small"></span> Checking… ${esc(todo)} to go. Keep this page open.</p><div class="row"><button type="button" class="btn" data-act="stop">Stop</button></div>`
      : todo
        ? `<p><strong>${esc(todo)}</strong> not checked yet.</p><div class="row"><button type="button" class="btn btn-primary" data-act="run">${icon('creation', 20)}Check now</button></div>`
        : '<p style="margin:0">Everything is checked. Come back after adding bags or photos.</p>'}
      ${error ? `<p class="muted" style="margin:8px 0 0">${esc(error)}</p>` : ''}`;
    foundEl.innerHTML = `<h2>Possible duplicates${report.duplicates.length ? ` <span class="muted">(${report.duplicates.length})</span>` : ''}</h2>
      ${report.duplicates.length ? `<p class="muted">These look like the same bag added twice. Combining keeps the one added first and moves everything from the other into it.</p>
        <ul class="list findings">${report.duplicates.map(duplicateCard).join('')}</ul>` : '<p class="muted">None found.</p>'}
      <h2>Photos to turn${report.rotations.length ? ` <span class="muted">(${report.rotations.length})</span>` : ''}</h2>
      ${report.rotations.length ? `<p class="muted">These look sideways or upside down.</p>
        <ul class="list findings">${report.rotations.map(rotationCard).join('')}</ul>` : '<p class="muted">None found. You can turn any photo yourself on its bag page.</p>'}`;
  };

  async function run() {
    running = true;
    error = '';
    draw();
    while (running && app.contains(runEl) && (report.left.bags || report.left.photos)) {
      try { report = await api('/api/analysis/step', { method: 'POST' }); }
      catch (err) { error = err.message; break; }
      draw();
    }
    running = false;
    draw();
  }

  runEl.addEventListener('click', (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'run' && !running) run();
    if (act === 'stop') running = false;
  });

  foundEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const li = btn.closest('[data-finding]');
    const id = Number(li.dataset.finding);
    const drop = (kind) => { report[kind] = report[kind].filter((f) => f.id !== id); draw(); };
    btn.disabled = true;
    try {
      const pair = report.duplicates.find((f) => f.id === id);
      const turn = report.rotations.find((f) => f.id === id);
      if (btn.dataset.act === 'more') {
        // The suggestion can be wrong about which way; each tap is another quarter turn.
        turn.turn = (turn.turn + 90) % 360;
        li.querySelector('img').style.transform = `rotate(${turn.turn}deg)`;
      } else if (btn.dataset.act === 'dismiss') {
        await api(`/api/analysis/${id}`, { method: 'DELETE' });
        drop(pair ? 'duplicates' : 'rotations');
      } else if (btn.dataset.act === 'turn') {
        if (turn.turn) await turnPhoto(turn.photo, turn.turn);
        else await api(`/api/analysis/${id}`, { method: 'DELETE' });
        toast(turn.turn ? 'Photo turned' : 'Left as it was');
        drop('rotations');
      } else if (confirm(`Move the photos, items, tags, status and contents of "${pair.extra.name}" (${pair.extra.id}) to "${pair.keep.name}" (${pair.keep.id}) and delete the first entry? "${pair.keep.name}" keeps its name, location and room, and the label ${pair.extra.id} stops working. This can't be undone.`)) {
        await api(`/api/bags/${pair.extra.id}/merge`, { method: 'POST', json: { into: pair.keep.id } });
        toast(`Combined with ${pair.keep.name}`);
        report = await api('/api/analysis'); // other suggestions about the bag that is gone go with it
        draw();
      }
    } catch (err) { toast(err.message); }
    btn.disabled = false;
  });

  try { report = await api('/api/analysis'); }
  catch (e) {
    app.innerHTML = `<div class="panel center"><h2>${esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all bags</a></div>`;
    return;
  }
  draw();
  const held = document.getElementById('an-held');
  try {
    const n = await reviewSection(held, bagCard);
    if (n && held.isConnected) document.getElementById('an-held-title').innerHTML = `Needs a look <span class="muted">(${n})</span>`;
  } catch (e) { held.innerHTML = `<p class="muted">${esc(e.message)}</p>`; }
}
