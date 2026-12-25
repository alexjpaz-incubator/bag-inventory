// Shared by the other modules.

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove('show'), 2600);
}

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function api(path, { method = 'GET', json, body, headers = {} } = {}) {
  if (method !== 'GET' && !navigator.onLine) throw new ApiError(0, "You're offline");
  // With this header, Cloudflare Access answers 401 when signed out instead of redirecting to its login page.
  const init = { method, headers: { ...headers, 'X-Requested-With': 'XMLHttpRequest' }, credentials: 'same-origin' };
  if (json !== undefined) { init.body = JSON.stringify(json); init.headers['Content-Type'] = 'application/json'; }
  else if (body !== undefined) init.body = body;
  let res;
  try { res = await fetch(path, init); }
  catch { throw new ApiError(0, "Can't reach the server"); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    // The Cloudflare Access session ran out. Loading a page brings up the sign-in; do that by itself
    // only when nothing unsaved could be lost, and never twice in a row.
    if (method === 'GET' && Date.now() - (sessionStorage.signInAt || 0) > 30_000) {
      sessionStorage.signInAt = Date.now();
      location.reload();
    }
    throw new ApiError(401, 'Signed out. Reload the page to sign in.');
  }
  if (!res.ok) throw new ApiError(res.status, data.error || `Request failed (${res.status})`);
  return data;
}

// How sharp a grayscale picture is: the variance of its Laplacian. gray holds width * height values of 0 to 255.
// At 128px a photo of a bag scores 1,000 and up, and one that is all blur or one flat color under 50.
export function sharpness(gray, width, height) {
  let sum = 0;
  let squares = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = 4 * gray[i] - gray[i - 1] - gray[i + 1] - gray[i - width] - gray[i + width];
      sum += v;
      squares += v * v;
      n++;
    }
  }
  return n ? squares / n - (sum / n) ** 2 : 0;
}

const BLUR_EDGE = 128; // the photo is looked at this small, so that noise and JPEG blocks don't count as detail
const BLURRY_BELOW = 80;

// Nothing in the photo is in focus. A photo this browser can't read is not called blurry.
export async function isBlurry(file) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bitmap) return false;
  const scale = Math.min(1, BLUR_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  const w = canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  const h = canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  if (w < 16 || h < 16) return false;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
  return sharpness(gray, w, h) < BLURRY_BELOW;
}

// Downscale a camera photo in the browser before upload (long edge 1600px, JPEG).
export async function downscale(file, maxEdge = 1600) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b || file), 'image/jpeg', 0.85));
}
