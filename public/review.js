// Bags held for review: a new bag whose photo was too blurry, or showed no bag. They stay out of the
// gallery, search, lists and checklists until they are kept or deleted.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';

// The link on the home page, when anything is waiting.
export const reviewLink = (n) => (n
  ? `<a class="notice review-link" href="/review" data-link>${icon('eye', 22)}<span><strong>${n} ${n === 1 ? 'photo needs' : 'photos need'} a look</strong><span class="sub">Too blurry, or no bag in it. Not in your bags yet.</span></span></a>`
  : '');

export const reviewBadge = (b) => (b.review ? `<span class="tag c-orange">${icon('eye')}<span>${esc(b.review)}</span></span>` : '');

// ---------- bag page ----------

// banner: at the top, says why the bag is held. Deleting is the page's own "Delete bag".
export function setupReview(banner, bag, { reload }) {
  if (!bag.review) return;
  banner.innerHTML = `<div class="notice"><p class="reminder">${icon('eye', 20)}<span><strong>Held for review: ${esc(bag.review)}</strong>
It stays out of your bags until you keep it. If it is no use, delete it and take the photo again.</span></p>
    <div class="row"><button type="button" class="btn btn-primary" data-review="keep">Keep it</button><button type="button" class="btn btn-danger" data-review="delete">${icon('delete', 20)}Delete</button></div></div>`;
  banner.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-review]');
    if (!btn) return;
    if (btn.dataset.review === 'delete') return document.querySelector('#archive-actions [data-act=delete]').click();
    btn.disabled = true;
    try {
      await api(`/api/bags/${bag.id}/review`, { method: 'PUT', json: { review: '' } });
      toast(`Kept ${bag.name}`);
      await reload();
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
    }
  });
}

// ---------- the list of held bags ----------

// Draws the held bags into el; card makes a bag's card. Returns how many there are.
export async function reviewSection(el, card) {
  const { bags } = await api('/api/bags?review=1');
  el.innerHTML = `<p class="muted">${bags.length
    ? 'New bags whose photo was too blurry, or showed no bag. Open one to keep or delete it.'
    : 'Nothing to look at. A photo that is too blurry, or shows no bag, waits here instead of joining your bags.'}</p>
    <div class="gallery">${bags.map(card).join('')}</div>`;
  return bags.length;
}

export async function viewReview(app, card) {
  document.title = 'Needs a look · Bag Inventory';
  app.innerHTML = '<h1>Needs a look</h1><div id="review-list"><div class="spinner" role="status" aria-label="Loading"></div></div>';
  const el = document.getElementById('review-list');
  try { await reviewSection(el, card); }
  catch (e) { el.innerHTML = `<div class="panel center"><h2>${esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all bags</a></div>`; }
}
