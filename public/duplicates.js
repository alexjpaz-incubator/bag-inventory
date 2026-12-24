// Marking a bag as a duplicate: the same bag, added twice. A mark changes nothing else until the two are combined.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';

// The badge on a bag card.
export const duplicateBadge = (b) => (b.duplicate_of ? `<span class="tag c-gray">${icon('content-copy')}<span>Duplicate</span></span>` : '');

const link = (b) => `<a href="/b/${esc(b.id)}" data-link>${esc(b.name)}</a> <span class="code muted">${esc(b.id)}</span>`;

// On the bag page. pick asks for a bag and resolves to its code, or null.
export function setupDuplicate(el, bag, { pick, reload, navigate }) {
  const { original, duplicates = [] } = bag; // a copy saved for offline may have neither
  if (original) {
    el.innerHTML = `<div class="notice" style="margin-top:12px"><p class="reminder">${icon('content-copy', 20)}<span><strong>Duplicate of</strong> ${link(original)}</span></p>
      <div class="row"><button type="button" class="btn" data-act="combine">Combine them</button><button type="button" class="btn" data-act="unmark">Not a duplicate</button></div></div>`;
  } else {
    el.innerHTML = `${duplicates.length ? `<div class="notice" style="margin-top:12px"><p class="reminder" style="margin:0">${icon('content-copy', 20)}<span><strong>Also added as</strong> ${duplicates.map(link).join(', ')}</span></p></div>` : ''}
      <div class="row" style="margin-top:8px"><button type="button" class="btn" data-act="mark">${icon('content-copy', 20)}Mark as a duplicate</button></div>`;
  }
  const actions = {
    async mark() {
      const of = await pick();
      if (!of) return;
      await api(`/api/bags/${bag.id}/duplicate`, { method: 'PUT', json: { of } });
      toast('Marked as a duplicate');
      await reload();
    },
    async unmark() {
      await api(`/api/bags/${bag.id}/duplicate`, { method: 'DELETE' });
      toast('No longer a duplicate');
      await reload();
    },
    async combine() {
      if (!confirm(`Move the photos, items, tags, status and contents to "${original.name}" and delete this entry? "${original.name}" keeps its name, location and room, and the label ${bag.id} stops working. This can't be undone.`)) return;
      await api(`/api/bags/${bag.id}/merge`, { method: 'POST', json: { into: original.id } });
      toast(`Combined with ${original.name}`);
      navigate(`/b/${original.id}`, true);
    },
  };
  el.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    btn.disabled = true;
    try { await actions[btn.dataset.act](); }
    catch (err) { toast(err.message); }
    btn.disabled = false;
  });
}
