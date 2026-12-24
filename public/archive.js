// Archiving puts a bag away without losing anything; deleting removes it for good.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';
import { ask, loadLists } from './tags.js';

// Every bag, archived ones too. Most pages only want /api/bags, which leaves those out.
export async function allBags() {
  const [{ bags }, archived] = await Promise.all([api('/api/bags'), api('/api/bags?archived=1')]);
  return [...bags, ...archived.bags];
}

const setArchived = (bag, archived) => api(`/api/bags/${bag.id}/archived`, { method: 'PUT', json: { archived } });
const day = (iso) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

// ---------- bag page ----------

// banner: at the top, says that the bag is archived. actions: the buttons at the end of the page.
export function setupArchive(banner, actions, bag, { reload, navigate }) {
  if (bag.archived_at) {
    banner.innerHTML = `<div class="notice"><p class="reminder">${icon('archive', 20)}<span><strong>Archived</strong> ${esc(day(bag.archived_at))}</span></p>
      <div class="row"><button type="button" class="btn" data-act="restore">Restore</button></div></div>`;
  }
  actions.innerHTML = `<div class="row" style="margin-top:24px">
    ${bag.archived_at ? '' : `<button type="button" class="btn" data-act="archive">${icon('archive', 20)}Archive bag</button>`}
    <button type="button" class="btn btn-danger" data-act="delete">${icon('delete', 20)}Delete bag</button></div>`;

  const run = {
    async archive() {
      await setArchived(bag, true);
      toast(`Archived ${bag.name}`);
      navigate('/');
    },
    async restore() {
      await setArchived(bag, false);
      toast(`Restored ${bag.name}`);
      await reload();
    },
    async delete() {
      const count = (n, what) => (n ? `${n} ${what}${n === 1 ? '' : 's'}` : '');
      const inside = [count(bag.items.length, 'item'), count(bag.photos.length, 'photo')].filter(Boolean).join(' and ');
      const choice = await ask(`<form method="dialog" class="edit-reminder"><h2>Delete ${esc(bag.name)}?</h2>
        <p>This removes the bag${inside ? `, its ${inside}` : ''} and its activity for good, and its label stops working. It can't be undone.</p>
        ${bag.archived_at ? '' : '<p>Archiving hides it instead, and you can bring it back.</p>'}
        <div class="row"><button class="btn" value="">Cancel</button>${bag.archived_at ? '' : '<button class="btn" value="archive">Archive instead</button>'}
        <button class="btn btn-danger" value="delete">Delete for good</button></div></form>`);
      if (choice === 'archive') await run.archive();
      if (choice !== 'delete') return;
      await api(`/api/bags/${bag.id}`, { method: 'DELETE' });
      toast(`Deleted ${bag.name}`);
      navigate(bag.archived_at ? '/archive' : '/', true);
    },
  };
  for (const el of [banner, actions]) {
    el.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      btn.disabled = true;
      try { await run[btn.dataset.act](); }
      catch (err) { toast(err.message); }
      btn.disabled = false;
    });
  }
}

// ---------- the Archive page ----------

export async function viewArchive(app, card) {
  document.title = 'Archive · Bag Inventory';
  app.innerHTML = '<div class="spinner" role="status" aria-label="Loading"></div>';
  let bags;
  try { [{ bags }] = await Promise.all([api('/api/bags?archived=1'), loadLists()]); }
  catch (e) {
    app.innerHTML = `<div class="panel center"><h2>${esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all bags</a></div>`;
    return;
  }
  app.innerHTML = `<h1>Archive</h1>
    <p class="muted">${bags.length ? 'Bags you put away. Open one to restore or delete it.' : 'No archived bags. To put one away, open it and tap Archive bag.'}</p>
    <div class="gallery">${bags.map(card).join('')}</div>`;
}
