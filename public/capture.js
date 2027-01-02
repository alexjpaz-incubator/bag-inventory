// Turning photos into inventory entries: match an existing bag, or create a tagged new one.
import { api, downscale, isBlurry } from './util.js';

const SMALL = 768; // long edge of the copies sent for matching; the saved photo is larger

// describe: also suggest a name and tags, for a new bag.
export async function identify(blobs, describe = true) {
  const form = new FormData();
  for (const b of blobs.slice(0, 3)) form.append('image', await downscale(b, SMALL), 'photo.jpg');
  return api(`/api/identify${describe ? '' : '?describe=0'}`, { method: 'POST', body: form });
}

export async function uploadPhoto(code, blob) {
  const { photo } = await api(`/api/bags/${code}/photos`, {
    method: 'POST', body: blob, headers: { 'Content-Type': blob.type || 'image/jpeg' },
  });
  return photo.key;
}

// Why a new bag or item made from these photos should wait for a look, or ''. Photos of one thing are fine if any is.
export async function reviewReason(blobs, suggestion) {
  if ((await Promise.all(blobs.map(isBlurry))).every(Boolean)) return 'Blurry photo';
  return suggestion?.unclear ? "Can't tell what it is" : '';
}

// extra: { location, room, status, tags: [], review } applied on top of the suggestion.
export async function createBag(suggestion, extra = {}) {
  const { bag } = await api('/api/bags', {
    method: 'POST',
    json: {
      name: suggestion?.name || (suggestion?.kind === 'item' ? 'Unnamed item' : 'Unnamed bag'),
      kind: suggestion?.kind,
      description: suggestion?.description || '',
      ...extra,
      tags: [...(extra.tags || []), ...(suggestion?.tags || [])],
    },
  });
  return bag;
}

// ---------- photo queue ----------
// A new bag whose photos are blurry or show no bag is saved held for review (job.bag.review says why).
// One job per bag (bulk camera) or per photo (upload, or the camera button). Jobs run one at a time, so
// a photo can match a bag that an earlier photo just created. A job from the camera button is `single`:
// it goes ahead of bulk ones, and its photo is not added to a bag it matches until the person says so,
// unless it is also `keep` (multi shot, where the photos were taken to be kept).

export const jobs = [];
let running = false;
let nextId = 1;
const listeners = [];
const onChange = () => listeners.forEach((fn) => fn());
export const onJobsChange = (fn) => { listeners.push(fn); };
const isPending = (j) => j.status === 'waiting' || j.status === 'working';
export const pendingJobs = () => jobs.filter((j) => !j.single && isPending(j)).length;
// Closing the page now would lose a photo.
export const hasUnsaved = () => jobs.some((j) => isPending(j) || (j.single && j.status === 'failed'));

export function addJob(files, extra, { single = false, keep = false } = {}) {
  // Only the first photo is kept for the thumbnail, and the rest are released once saved.
  const job = { id: nextId++, files, extra, single, keep, url: URL.createObjectURL(files[0]), status: 'waiting', keys: [] };
  jobs.push(job);
  onChange();
  run();
  return job;
}

export function retryJob(job) {
  job.status = 'waiting';
  onChange();
  run();
}

export function removeJob(job) {
  const i = jobs.indexOf(job);
  if (i < 0) return;
  jobs.splice(i, 1);
  URL.revokeObjectURL(job.url);
  onChange();
}

export function clearFinished() {
  for (let i = jobs.length - 1; i >= 0; i--) {
    if (!jobs[i].single && ['new', 'added'].includes(jobs[i].status)) URL.revokeObjectURL(jobs.splice(i, 1)[0].url);
  }
  onChange();
}

async function run() {
  if (running) return;
  running = true;
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  let job;
  const waiting = (j) => j.status === 'waiting';
  while ((job = jobs.find((j) => j.single && waiting(j)) ?? jobs.find(waiting))) {
    job.status = 'working';
    onChange();
    try {
      await process(job);
    } catch (e) {
      job.status = 'failed';
      job.error = e.message;
    }
    onChange();
  }
  lock?.release();
  running = false;
}

async function process(job) {
  job.blobs ??= await Promise.all(job.files.map((f) => downscale(f)));
  if (!job.bag) { // a retry continues with the bag it already has
    const found = await identify(job.blobs);
    job.checked = found.checked;
    job.similar = found.similar;
    job.suggestion = found.suggestion;
    job.isNew = !found.match;
    if (job.isNew) onChange();
    job.bag = found.match || await createBag(found.suggestion, { ...job.extra, review: await reviewReason(job.blobs, found.suggestion) });
  }
  if (job.isNew || !job.single || job.keep) {
    while (job.keys.length < job.blobs.length) job.keys.push(await uploadPhoto(job.bag.id, job.blobs[job.keys.length]));
  }
  job.files = null;
  if (!job.single) job.blobs = null; // a single photo can still be added, or get a bag of its own
  job.status = job.isNew ? 'new' : 'added';
}

// The job's photos were added to the wrong bag: give them a bag of their own.
export async function splitJob(job) {
  const bag = await createBag(job.suggestion, job.extra);
  for (const key of job.keys) await api(`/api/photos/${key}`, { method: 'PUT', json: { bag_id: bag.id } });
  Object.assign(job, { bag, isNew: true, status: 'new' });
  onChange();
}

// The job made a new bag for one that was already there.
export async function mergeJob(job, into) {
  const old = job.bag.id;
  const { bag } = await api(`/api/bags/${old}/merge`, { method: 'POST', json: { into } });
  for (const j of jobs) if (j.bag?.id === old) Object.assign(j, { bag, isNew: false, status: 'added' });
  onChange();
}
