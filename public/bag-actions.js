// What the round camera button does on a bag's page: a short menu of things to do with this bag.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';
import { addName, ask, askText, colorOf, label, lists, loadLists, sameName, splitPicks } from './tags.js';
import { openCamera } from './camera.js';
import { uploadPhoto } from './capture.js?v=5'; // see index.html
import { itemThumb } from './item-add.js';

// A sheet along the bottom of the screen. Resolves like ask().
const sheet = (html, opts) => ask(html, { ...opts, setup: (dlg) => { dlg.classList.add('sheet'); opts?.setup?.(dlg); } });

// Resolves to 'photo', 'items', 'place', 'find' or nothing. An item holds nothing, so it offers a bag to go in instead.
export const bagMenu = (bag) => sheet(`<form method="dialog" class="bag-menu">
  <h2>${esc(bag.name)}</h2>
  <button class="menu-btn" value="photo">${icon('camera', 26)}<span><strong>Photo and location</strong><span class="sub">Take its picture, then tap where it is now</span></span></button>
  ${bag.kind === 'item'
    ? `<button class="menu-btn" value="place">${icon('purse', 26)}<span><strong>${bag.container ? 'Move to another bag' : 'Put in a bag'}</strong><span class="sub">${bag.container ? `In ${esc(bag.container.name)}` : 'Not in a bag'}</span></span></button>`
    : `<button class="menu-btn" value="items">${icon('package-variant', 26)}<span><strong>Add or remove items</strong><span class="sub">${bag.items.length ? `${bag.items.length} listed` : 'Nothing listed yet'}</span></span></button>`}
  <button class="menu-btn" value="find">${icon('qrcode-scan', 26)}<span><strong>Find or add something else</strong><span class="sub">Point the camera at a bag, an item or a label</span></span></button>
  <button class="btn" value="">Close</button></form>`);

// One picture from the live camera, or from the phone's own camera when that is blocked. Null if none was taken.
async function takePhoto() {
  let photo = null;
  try {
    await openCamera({
      items: { status: 'Tap to take this bag\'s picture', label: 'Photograph this bag' },
      onPhotos: ([p]) => { photo ??= p; document.getElementById('camera').close(); },
    });
    return photo;
  } catch {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', capture: 'environment' });
    return new Promise((resolve) => {
      input.addEventListener('change', () => resolve(input.files[0] ?? null));
      input.addEventListener('cancel', () => resolve(null));
      input.click();
    });
  }
}

// Takes the bag's picture, which becomes the one shown for it, and then asks where the bag is: one tap sets it.
// Resolves to true when anything was saved.
export async function photoAndLocation(bag) {
  const photo = await takePhoto();
  if (!photo) return false;
  const saved = uploadPhoto(bag.id, photo).catch((err) => { toast(`Photo not saved: ${err.message}`); return null; }); // saves while the person picks
  await loadLists().catch(() => {});
  const url = URL.createObjectURL(photo);
  const here = splitPicks(bag.location);
  const names = () => [...lists.location, ...here.filter((n) => !lists.location.some(sameName(n)))];
  const chips = () => `${names().map((n) => `<button class="chip c-${colorOf('location', n)}" name="at" value="${esc(n)}" aria-pressed="${here.some(sameName(n))}">${label('location', n)}</button>`).join('')}
    <button class="chip plain" value="+">${icon('plus')}Add</button>`;
  let choice = await sheet(`<form method="dialog" class="where-now">
    <div class="where-head"><img src="${url}" alt="The new photo"><div><h2>Where is it now?</h2><p class="muted">${here.length ? `It was at ${esc(here.join(', '))}.` : 'It has no location yet.'} Tap one.</p></div></div>
    <div class="chips">${chips()}</div>
    <div class="row"><button class="btn" value="">${here.length ? 'Same place' : 'Skip'}</button></div></form>`);
  URL.revokeObjectURL(url);
  if (choice === '+') {
    const name = await askText('New location');
    choice = name ? (await addName('location', name).then(() => lists.location.find(sameName(name)) ?? name).catch((err) => { toast(err.message); return ''; })) : '';
  }
  const key = await saved;
  if (choice && !(here.length === 1 && sameName(choice)(here[0]))) {
    try {
      await api(`/api/bags/${bag.id}`, { method: 'PUT', json: { location: choice } });
      toast(key ? `Photo saved. Now at ${choice}` : `Now at ${choice}`);
      return true;
    } catch (err) { toast(`Location not saved: ${err.message}`); }
  } else if (key) toast('Photo saved');
  return !!key;
}

// Add and remove this bag's items without leaving the page. Resolves to true when anything changed,
// or to 'camera' when the person wants to photograph items instead.
export async function editItems(bag) {
  let items = bag.items;
  let changed = false;
  const rows = () => (items.length ? items.map((i) => `<li data-item="${i.id}">${itemThumb(i)}<span class="qty">${i.quantity}</span>
    <div class="grow">${esc(i.name)}</div><button type="button" class="icon-btn" data-remove aria-label="Remove ${esc(i.name)}">${icon('close', 22)}</button></li>`).join('')
    : '<li class="muted">Nothing listed yet.</li>');
  const result = await sheet(`<div class="edit-items">
    <h2>Items in ${esc(bag.name)}</h2>
    <form class="add-item" id="sheet-add"><input name="name" placeholder="Add an item…" required maxlength="200" autocomplete="off" enterkeyhint="done" aria-label="Item name">
      <input name="quantity" type="number" min="0" value="1" inputmode="numeric" aria-label="Quantity"><button class="btn btn-primary">Add</button></form>
    <ul class="list" id="sheet-items">${rows()}</ul>
    <form method="dialog" class="row"><button class="btn btn-primary" value="">Done</button><button class="btn" value="camera">${icon('camera', 20)}Photograph items</button></form></div>`, {
    setup(dlg) {
      const list = dlg.querySelector('#sheet-items');
      const refresh = async () => {
        changed = true;
        ({ bag: { items } } = await api(`/api/bags/${bag.id}`));
        list.innerHTML = rows();
      };
      dlg.querySelector('#sheet-add').addEventListener('submit', async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        try {
          await api(`/api/bags/${bag.id}/items`, { method: 'POST', json: Object.fromEntries(new FormData(form)) });
          form.reset();
          await refresh();
          form.elements.name.focus();
        } catch (err) { toast(err.message); }
      });
      list.addEventListener('click', async (e) => {
        const li = e.target.closest('[data-remove]')?.closest('[data-item]');
        if (!li) return;
        try { await api(`/api/items/${li.dataset.item}`, { method: 'DELETE' }); await refresh(); }
        catch (err) { toast(err.message); }
      });
    },
  });
  return result === 'camera' ? 'camera' : changed;
}
