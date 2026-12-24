// A page with a name and a list of bags to tick. Checklists and lists both use it.
import { esc, toast } from './util.js';
import { icon } from './icons.js';
import { badges } from './tags.js';

export const thumb = (b) => (b.cover ? `<img src="/photos/${esc(b.cover)}" alt="" loading="lazy">` : `<div class="placeholder">${icon('purse', 28)}</div>`);

// picked: codes ticked at the start. extra(bag): more to show under a bag. below: HTML after the bags.
// lists: [{ id, name, bags }] that can be active, which ticks their bags; active: ids of those that are.
// save({ name, codes, lists }) runs on submit; if it throws, the page stays as it is.
export function bagPicker(app, { title, nameRequired = false, name = '', hint, pick, bags, picked, lists = [], active = new Set(), extra = () => '', below = '', button, needsBags = false, save }) {
  app.innerHTML = `
    <h1>${title}</h1>
    <form>
      <label for="p-name">Name</label>
      <input id="p-name" maxlength="200" value="${esc(name)}" placeholder="${hint}" autocomplete="off" ${nameRequired ? 'required' : ''}>
      ${lists.length ? `<h2>Which lists are active?</h2>
      <div class="chips">${lists.map((l) => `<button type="button" class="chip" data-list="${l.id}" aria-pressed="${active.has(l.id)}">${esc(l.name)}<span class="count">${l.bags.length}</span></button>`).join('')}</div>
      <p class="muted">Bags on an active list are ticked below. Bags you add to the list later join by themselves.</p>` : ''}
      <h2>${pick}</h2>
      ${bags.length ? `<input type="search" id="p-filter" placeholder="Show only, e.g. attic" autocomplete="off" aria-label="Show only bags with">
      <div class="row"><span id="p-count" class="muted" role="status"></span><span class="spacer"></span><button type="button" class="link-btn" data-all="1">Select all</button><button type="button" class="link-btn" data-all="">None</button></div>
      <ul class="list tick-list">${bags.map((b) => `<li data-bag="${esc(b.id)}"><label class="match"><input type="checkbox" value="${esc(b.id)}" ${picked.has(b.id) ? 'checked' : ''}>${thumb(b)}
        <span class="grow"><strong>${esc(b.name)}</strong><span class="tags">${badges(b)}</span>${extra(b)}</span></label></li>`).join('')}</ul>` : '<p class="muted">No bags yet. Photograph one first.</p>'}
      ${below}
      <div class="apply"><button class="btn btn-primary" type="submit">${button}</button></div>
    </form>`;
  const form = app.querySelector('form');
  const submit = form.querySelector('[type=submit]');
  const boxes = [...form.querySelectorAll('.tick-list input')];
  const count = () => {
    const n = boxes.filter((b) => b.checked).length;
    submit.disabled = needsBags && !n && !active.size;
    if (bags.length) form.querySelector('#p-count').textContent = `${n} of ${bags.length} selected`;
  };
  const textOf = new Map(bags.map((b) => [b.id, [b.name, b.id, b.location, b.room, b.status, b.contents, b.empty ? 'empty' : '', b.will_hold, ...b.tags].join(' ').toLowerCase()]));
  form.addEventListener('input', (e) => {
    if (e.target.id === 'p-filter') {
      const term = e.target.value.trim().toLowerCase();
      for (const li of form.querySelectorAll('[data-bag]')) li.hidden = !textOf.get(li.dataset.bag).includes(term);
    }
    count();
  });
  form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.id === 'p-filter') e.preventDefault(); });
  form.addEventListener('click', (e) => { // Select all and None only touch the bags that are showing
    const b = e.target.closest('[data-all]');
    if (!b) return;
    for (const box of boxes) if (!box.closest('li').hidden) box.checked = !!b.dataset.all;
    count();
  });
  form.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-list]');
    if (!chip) return;
    const list = lists.find((l) => String(l.id) === chip.dataset.list);
    const on = !active.has(list.id);
    const tick = (which, checked) => { for (const box of boxes) if (which(box.value)) box.checked = checked; };
    if (on) {
      active.add(list.id);
      tick((code) => list.bags.includes(code), true);
    } else {
      active.delete(list.id);
      const kept = new Set(lists.filter((l) => active.has(l.id)).flatMap((l) => l.bags));
      tick((code) => list.bags.includes(code) && !kept.has(code), false);
    }
    chip.setAttribute('aria-pressed', on);
    count();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      await save({ name: form.querySelector('#p-name').value.trim(), codes: boxes.filter((b) => b.checked).map((b) => b.value), lists: [...active] });
    } catch (err) { toast(err.message); submit.disabled = false; }
  });
  count();
}
