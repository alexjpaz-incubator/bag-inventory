// Photos from the camera button, looked up in the background. Each one shrinks into the lower corner,
// where a toast shows how it is going and then opens the bag it led to.
import * as capture from './capture.js?v=5'; // see index.html
import { esc } from './util.js';

const SHOW_SECONDS = 15; // how long a finished toast stays; a failed one stays until it is dealt with

const tray = document.getElementById('photo-queue');
const toasts = new Map(); // job -> its element
let timer = null;

const finished = (job) => job.status === 'new' || job.status === 'added';

function content(job) {
  if (job.status === 'failed') return { title: 'Not saved. Tap to try again', sub: job.error };
  if (finished(job) && job.isNew && job.bag.review) return { title: 'Needs a look', sub: job.bag.review };
  if (finished(job)) return { title: !job.isNew ? 'Found!' : job.bag.kind === 'item' ? 'New Item!' : 'New Bag!', sub: job.bag.name };
  if (job.status === 'waiting') return { title: 'Waiting…', busy: true };
  return { title: job.isNew ? 'New one. Saving…' : 'Looking…', busy: true };
}

function draw(job, el) {
  const { title, sub, busy } = content(job);
  const key = `${title}|${sub}`;
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.classList.toggle('done', finished(job));
  el.classList.toggle('is-new', job.status === 'new');
  el.classList.toggle('failed', job.status === 'failed');
  el.querySelector('.busy').hidden = !busy;
  el.querySelector('.text').innerHTML = `<strong>${esc(title)}</strong>${sub ? `<span class="sub">${esc(sub)}</span>` : ''}`;
  el.querySelector('.open').setAttribute('aria-disabled', !!busy);
  el.querySelector('.close').hidden = busy;
}

function add(job, onOpen) {
  const el = document.createElement('div');
  el.className = 'photo-toast';
  el.innerHTML = `<button type="button" class="open"><span class="thumb"><img src="${job.url}" alt=""><span class="busy"><span class="spinner small"></span></span></span><span class="text"></span></button>
    <button type="button" class="close" aria-label="Dismiss">✕</button>`;
  el.querySelector('.open').addEventListener('click', () => {
    if (job.status === 'failed') capture.retryJob(job);
    else if (finished(job)) {
      tray.closest('dialog')?.close(); // the camera, when it is open for the next photo
      onOpen(job);
      capture.removeJob(job);
    }
  });
  el.querySelector('.close').addEventListener('click', () => capture.removeJob(job));
  toasts.set(job, el);
  tray.prepend(el); // the newest is nearest the corner
  return el;
}

// Finished toasts only count down while they can be seen, and not while the camera stays open, where they are only small pictures.
function tick() {
  const dialog = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (document.hidden || (dialog && !dialog.contains(tray)) || (dialog && dialog.dataset.mode !== 'default')) return;
  for (const job of [...toasts.keys()]) {
    if (!finished(job)) continue;
    job.shown = (job.shown ?? 0) + 1;
    if (job.shown >= SHOW_SECONDS) capture.removeJob(job);
  }
}

// onOpen(job): show the bag. onNew(): a bag was added.
export function setupPhotoQueue(onOpen, onNew) {
  capture.onJobsChange(() => {
    const jobs = capture.jobs.filter((j) => j.single);
    for (const [job, el] of toasts) if (!jobs.includes(job)) { el.remove(); toasts.delete(job); }
    for (const job of jobs) {
      draw(job, toasts.get(job) ?? add(job, onOpen));
      if (job.status === 'new' && !job.announced) { job.announced = true; onNew(); }
    }
    if (jobs.some(finished)) timer ??= setInterval(tick, 1000);
    else { clearInterval(timer); timer = null; }
  });
}

// Photos of one bag. keep: add them to the bag even if it was already saved.
export function queuePhotos(files, { keep = false } = {}) {
  const job = capture.addJob(files, {}, { single: true, keep });
  fly(job.url, toasts.get(job).querySelector('.thumb'));
}

// The photo shrinks from where the camera showed it to its thumbnail.
async function fly(url, thumb) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const img = document.createElement('img');
  img.className = 'photo-fly';
  img.src = url;
  img.alt = '';
  const side = Math.min(innerWidth, innerHeight);
  img.style.cssText = `width:${side}px;height:${side}px;left:${(innerWidth - side) / 2}px;top:${(innerHeight - side) / 2}px`;
  (tray.closest('dialog') ?? document.body).append(img); // an open dialog covers the rest of the page
  thumb.style.visibility = 'hidden';
  try {
    await img.decode();
    const from = img.getBoundingClientRect();
    const to = thumb.getBoundingClientRect();
    const scale = to.width / side;
    await img.animate([
      { transform: 'none', borderRadius: '0' },
      { transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scale})`, borderRadius: `${10 / scale}px` },
    ], { duration: 550, easing: 'cubic-bezier(.5, 0, .2, 1)', fill: 'forwards' }).finished;
  } catch { /* a photo this browser can't show still gets looked up */ }
  thumb.style.visibility = '';
  img.remove();
}
