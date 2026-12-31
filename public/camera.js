// The live camera: a target to aim at, automatic matching while it is held steady, and tap to shoot.
import { api, esc } from './util.js';

const AUTO_MS = 45_000; // automatic checks stop after this
const MAX_CONFIRMS = 6; // side-by-side checks per session; these are what cost
const NEW_SCENE_GAP = 1000; // ms between checks when the view has changed
const SAME_SCENE_GAP = 3000; // and when it hasn't (the camera may have refocused)
const STEADY = 6; // mean brightness change (0 to 255) below which the view counts as unchanged

// What a tap does, for the camera button. To add a mode, add it here and say what it does in setMode and shoot.
const MODES = [
  { id: 'default', name: 'Default', status: 'Point at a bag and hold steady, or tap' },
  { id: 'rapid', name: 'Rapid', status: 'Tap once for each bag' },
  { id: 'multi', name: 'Multi shot', status: 'Tap to take several photos of one bag' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function qrDetector() {
  if (!('BarcodeDetector' in window)) return null;
  const formats = await BarcodeDetector.getSupportedFormats().catch(() => []);
  return formats.includes('qr_code') ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
}

// The square of the video around the target, as wide as what is visible on screen.
function grab(video, maxEdge) {
  const box = video.getBoundingClientRect();
  const scale = Math.max(box.width / video.videoWidth, box.height / video.videoHeight); // object-fit: cover
  const side = Math.min(box.width / scale, box.height / scale);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.round(Math.min(maxEdge, side));
  canvas.getContext('2d', { willReadFrequently: maxEdge < 100 })
    .drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, canvas.width, canvas.height);
  return canvas;
}

const toBlob = (canvas, quality) => new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));

function sample(video) {
  const { data } = grab(video, 32).getContext('2d').getImageData(0, 0, 32, 32);
  return Uint8Array.from({ length: 1024 }, (_, i) => (data[i * 4] + data[i * 4 + 1] + data[i * 4 + 2]) / 3);
}

function difference(a, b) {
  if (!a || !b) return Infinity;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
}

// Resolves to one of:
//   { photo }        the person tapped
//   { photo, match } a saved bag was recognised
//   { code }         a bag label was read
//   null             closed
// Throws if there is no camera or it is blocked.
//
// With collect, the camera stays open and gathers saved bags until Done; it never adds one. collect has:
//   chosen()      the bags so far
//   add(bag)      false if it was already chosen
//   byCode(code)  the saved bag with that code
//   find(photo)   a thorough check, after a tap
//
// With onPhotos, the person can choose a mode. The camera opens in the default one, described above. In the
// others it stays open and calls onPhotos(photos, mode) once for each bag, then resolves to null.
//
// With items as well, it photographs what goes in a bag instead: there are no modes and it looks for no
// bag. Every tap calls onPhotos([photo], 'rapid'), and the photos taken line up along the bottom.
// items: { status, label } is what to say before the first tap, and what to call the camera.
export async function openCamera({ collect = null, onPhotos = null, items = null } = {}) {
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1440 } },
  });
  const dlg = document.getElementById('camera');
  const video = document.getElementById('camera-video');
  const status = document.getElementById('camera-status');
  const events = new AbortController();
  const picked = document.getElementById('camera-picked');
  const target = document.querySelector('#camera-tap .target');
  const queue = document.getElementById('photo-queue');
  let open = true;
  let result = null;
  let mode = 'default';

  // Automatic checks: these limits start over after a tap, and after each bag that is collected.
  let started, confirms, failures, repeats;
  const rejected = new Map(); // bag code -> how often the side-by-side check said no
  const startOver = () => { started = Date.now(); confirms = failures = repeats = 0; rejected.clear(); };
  startOver();
  let checking = false;

  const finish = (r) => {
    if (!open) return;
    result = r;
    dlg.close();
  };
  const closed = new Promise((resolve) => dlg.addEventListener('close', () => {
    open = false;
    events.abort();
    stream.getTracks().forEach((t) => t.stop());
    document.body.append(queue);
    clearThumbs();
    if (onPhotos) sendShots(); // closing the camera, however it happens, never loses a photo
    resolve();
  }, { once: true }));
  const { signal } = events;
  document.getElementById('camera-tap').addEventListener('click', async () => {
    if (!video.videoWidth) return;
    if (collect) return tapToFind();
    if (mode !== 'default') return shoot();
    finish({ photo: await toBlob(grab(video, 1600), 0.88) });
  }, { signal });
  document.getElementById('camera-close').addEventListener('click', () => finish(null), { signal });
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(null); }, { signal });

  document.getElementById('camera-done').addEventListener('click', () => finish(null), { signal });
  document.getElementById('camera-tap').setAttribute('aria-label', collect ? 'Check this bag' : 'Take the picture');
  dlg.setAttribute('aria-label', items ? items.label ?? 'Photograph items' : 'Find or add a bag');

  // Rapid and multi shot
  let shots = []; // multi shot: photos of the current bag, not handed over yet
  let bags = 0;
  let taking = Promise.resolve(); // finishes when the last photo is ready
  const modes = document.getElementById('camera-modes');
  const next = document.getElementById('camera-next');
  modes.hidden = !onPhotos || !!items;
  if (onPhotos) {
    modes.innerHTML = MODES.map((m) => `<button type="button" data-mode="${m.id}">${m.name}</button>`).join('');
    modes.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-mode]');
      if (btn && btn.dataset.mode !== mode) setMode(btn.dataset.mode);
    }, { signal });
    next.addEventListener('click', sendShots, { signal });
    picked.querySelector('.shots').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-shot]');
      if (!btn) return;
      shots.splice(Number(btn.dataset.shot), 1);
      showShots();
    }, { signal });
  }

  if (!collect && !items) dlg.append(queue); // earlier photos stay in view, and can be tapped, over the camera
  setMode(items ? 'rapid' : 'default');
  video.srcObject = stream;
  dlg.showModal();
  await video.play().catch(() => {});
  watch().catch((e) => console.warn('Automatic matching stopped', e));
  await closed;
  video.srcObject = null;
  return result;

  function setMode(id) {
    if (onPhotos) sendShots();
    mode = id;
    dlg.dataset.mode = items ? 'items' : id; // styles.css lays out the bottom bar by this
    bags = 0;
    startOver();
    for (const btn of modes.children) btn.setAttribute('aria-pressed', btn.dataset.mode === id);
    picked.hidden = !collect && id === 'default';
    next.hidden = id !== 'multi';
    // In rapid mode the photos go in the bar along the bottom, so that they don't cover the view.
    if (items) queue.remove(); // put back when the camera closes
    else if (id === 'rapid') picked.prepend(queue);
    else if (onPhotos) dlg.append(queue);
    clearThumbs();
    status.textContent = items?.status ?? MODES.find((m) => m.id === id).status;
    if (collect) showPicked();
    else if (id === 'multi') showShots();
    else document.getElementById('camera-done').textContent = 'Done';
  }

  function flash() {
    navigator.vibrate?.(30);
    target.classList.add('hit');
    setTimeout(() => target.classList.remove('hit'), 250);
  }

  // Takes the picture now; the photo is ready a little later. They are handled in the order of the taps.
  function shoot() {
    const canvas = grab(video, 1600);
    const rapid = mode === 'rapid';
    flash();
    if (rapid) status.textContent = `${++bags} taken. Tap for the next ${items ? 'one' : 'bag'}`;
    taking = taking.then(async () => {
      const photo = await toBlob(canvas, 0.88);
      if (!photo) return;
      if (rapid && items && open) {
        const el = picked.querySelector('.shots');
        el.insertAdjacentHTML('beforeend', `<img src="${URL.createObjectURL(photo)}" alt="">`);
        el.scrollLeft = el.scrollWidth;
      }
      if (rapid) return onPhotos([photo], 'rapid');
      shots.push(photo);
      if (open && mode === 'multi') showShots();
    });
  }

  // Multi shot: hands over the photos of the current bag.
  function sendShots() {
    taking = taking.then(() => {
      if (!shots.length) return;
      const photos = shots;
      shots = [];
      onPhotos(photos, 'multi');
      if (!open || mode !== 'multi') return;
      showShots();
      status.textContent = 'Now take photos of the next bag';
    });
  }

  function clearThumbs() {
    const el = picked.querySelector('.shots');
    el.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
    el.innerHTML = '';
  }

  function showShots() {
    const el = picked.querySelector('.shots');
    clearThumbs();
    el.innerHTML = shots.map((b, i) => `<button type="button" data-shot="${i}" aria-label="Remove photo ${i + 1}"><img src="${URL.createObjectURL(b)}" alt=""></button>`).join('');
    el.scrollLeft = el.scrollWidth;
    next.disabled = !shots.length;
    document.getElementById('camera-done').textContent = 'Done';
    status.textContent = shots.length ? `${shots.length} photo${shots.length === 1 ? '' : 's'} of this bag` : MODES.find((m) => m.id === 'multi').status;
  }

  function showPicked() {
    const bags = collect.chosen();
    picked.querySelector('.shots').innerHTML = bags.map((b) => (b.cover ? `<img src="/photos/${esc(b.cover)}" alt="${esc(b.name)}">` : '')).reverse().join('');
    document.getElementById('camera-done').textContent = bags.length ? `Done (${bags.length})` : 'Done';
  }

  function collectBag(bag) {
    if (!collect.add(bag)) {
      status.textContent = `Already picked: ${bag.name}`;
      repeats++;
      confirms++;
      return;
    }
    startOver();
    repeats = 1;
    showPicked();
    status.textContent = `Added ${bag.name}. Next bag`;
    navigator.vibrate?.(60);
    target.classList.add('hit');
    setTimeout(() => target.classList.remove('hit'), 700);
  }

  async function tapToFind() {
    if (checking) return;
    checking = true;
    status.textContent = 'Checking…';
    try {
      const bag = await collect.find(await toBlob(grab(video, 1600), 0.88));
      if (!open) return;
      startOver();
      if (bag) collectBag(bag);
      else status.textContent = 'No saved bag matches. Try another side of it';
    } catch (err) { status.textContent = err.message; }
    finally { checking = false; }
  }

  async function watch() {
    const detector = await qrDetector();
    let lastCode = null;
    let last = null;
    let checked = { view: null, at: 0 };

    async function check(view) {
      checking = true;
      checked = { view, at: Date.now() };
      try {
        const photo = grab(video, 1600);
        const small = document.createElement('canvas');
        small.width = small.height = 512;
        small.getContext('2d').drawImage(photo, 0, 0, 512, 512);
        const skip = [...rejected].filter(([, n]) => n >= 2).map(([code]) => code).join(',');
        const res = await api(`/api/scan?skip=${skip}`, {
          method: 'POST', body: await toBlob(small, 0.85), headers: { 'Content-Type': 'image/jpeg' },
        });
        if (!open) return;
        if (mode !== 'default') { checking = false; return; } // changed while this was being checked
        if (res.match && collect) collectBag(res.match);
        else if (res.match) finish({ photo: await toBlob(photo, 0.88), match: res.match });
        if (res.rejected) {
          confirms++;
          rejected.set(res.rejected, (rejected.get(res.rejected) || 0) + 1);
        }
      } catch { failures++; }
      checking = false;
    }

    while (open) {
      await sleep(300);
      if (!open || !video.videoWidth || mode !== 'default') continue;
      if (detector) {
        const codes = await detector.detect(video).catch(() => []);
        const hit = codes.map((c) => c.rawValue.match(/\/b\/([A-Za-z0-9]+)/)).find(Boolean);
        if (mode !== 'default') continue;
        const code = hit?.[1].toUpperCase();
        if (code && !collect) return finish({ code });
        if (code && code !== lastCode) {
          lastCode = code;
          const bag = collect.byCode(code);
          if (bag) collectBag(bag);
          else status.textContent = `No saved bag has the code ${code}`;
        }
      }
      if (Date.now() - started > AUTO_MS || confirms >= MAX_CONFIRMS || failures >= 2) {
        if (!checking) status.textContent = collect ? 'Paused. Tap to check a bag' : 'No match found. Tap to add it';
        if (!detector && !collect && !onPhotos) return;
        continue; // labels are read on the phone, so keep looking for those
      }
      const view = sample(video);
      const steady = difference(view, last) < STEADY;
      last = view;
      // After a bag that was already picked, wait for a clearly different view.
      const change = difference(view, checked.view);
      if (repeats && change < STEADY * 3) continue;
      const gap = change < STEADY ? SAME_SCENE_GAP : NEW_SCENE_GAP;
      if (steady && !checking && Date.now() - checked.at >= gap) check(view);
    }
  }
}
