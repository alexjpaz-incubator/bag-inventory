// Your own lists of bags: a page for each beside "All bags" on the home page, to swipe between.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';
import { ask, askText, loadLists as loadChoices } from './tags.js';
import { bagPicker } from './bag-picker.js';

// Taps on the bag page save by themselves, one at a time; views wait for them before they load.
let saving = Promise.resolve();

export const listsSaved = () => saving;

// [{ id, name, bags: [codes] }], oldest first
export async function getLists() {
  await saving;
  return (await api('/api/lists')).lists;
}

// ---------- home page: swiping ----------

const SETTLED = 0.02; // of a page: how close to a page counts as being on it

// pager scrolls sideways and starts out with one page, "All bags". tabs gets a link for every page.
// Returns a function that shows the given lists; with null it leaves only the first page, without tabs.
export function setupPages(tabs, pager, card) {
  const pages = [pager.firstElementChild];
  let current = 0;
  let width = 0;
  let timer;

  const position = () => {
    const at = pager.scrollLeft / (pager.clientWidth || 1);
    return Math.abs(at - Math.round(at)) < SETTLED ? Math.round(at) : at;
  };
  // As high as what is showing, so a short list doesn't scroll on as far as the longest one.
  const fit = () => {
    const at = position();
    const showing = [pages[Math.floor(at)], pages[Math.ceil(at)]].filter(Boolean);
    pager.style.height = `${Math.max(0, ...showing.map((p) => p.offsetHeight))}px`;
  };
  const go = (i, behavior = 'instant') => pager.scrollTo({ left: i * pager.clientWidth, behavior });
  const mark = () => {
    const links = [...tabs.querySelectorAll('[data-page]')];
    links.forEach((a, i) => (i === current ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    const a = links[current];
    if (a) tabs.scrollTo({ left: a.offsetLeft - (tabs.clientWidth - a.offsetWidth) / 2, behavior: 'smooth' });
  };
  const settle = () => {
    if (!pager.isConnected || position() !== current) return;
    pages.forEach((p, i) => { p.inert = i !== current; });
    // Swiped from far down one list: start at the top of the next.
    const top = pager.getBoundingClientRect().top - tabs.getBoundingClientRect().bottom;
    if (settle.page !== current && top < 0) window.scrollBy({ top, behavior: 'instant' });
    settle.page = current;
  };

  pager.addEventListener('scroll', () => {
    if (!pager.isConnected || pager.clientWidth !== width) return; // turning the phone; the observer puts it right
    fit();
    const now = Math.min(pages.length - 1, Math.round(position()));
    if (now !== current) {
      current = now;
      mark();
      const { list } = pages[current].dataset;
      history.replaceState(null, '', list ? `/?list=${list}` : '/'); // so Back returns to this list
    }
    clearTimeout(timer);
    timer = setTimeout(settle, 120);
  }, { passive: true });
  tabs.addEventListener('click', (e) => {
    const a = e.target.closest('[data-page]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    go(Number(a.dataset.page), matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth');
  });
  const resized = new ResizeObserver(() => {
    if (pager.clientWidth !== width) {
      width = pager.clientWidth;
      go(current);
    }
    fit();
  });
  resized.observe(pager);
  resized.observe(pages[0]);

  return (lists, bags = []) => {
    for (const p of pages.splice(1)) { resized.unobserve(p); p.remove(); }
    for (const l of lists ?? []) {
      const on = bags.filter((b) => l.bags.includes(b.id));
      const page = document.createElement('section');
      page.dataset.list = l.id;
      page.setAttribute('aria-label', l.name);
      page.innerHTML = `
        <div class="row list-head"><h2>${esc(l.name)}</h2><span class="muted">${on.length} bag${on.length === 1 ? '' : 's'}</span><span class="spacer"></span>
          <a class="btn" href="/lists/${l.id}/edit" data-link>${icon('pencil')}Edit list</a></div>
        ${on.length ? `<div class="gallery">${on.map(card).join('')}</div>` : '<p class="muted center">No bags on this list yet. Tap Edit list to add some.</p>'}`;
      pager.append(page);
      pages.push(page);
      resized.observe(page);
    }
    tabs.hidden = !lists;
    tabs.innerHTML = lists ? `${[{ name: 'Everything' }, ...lists].map((l, i) =>
      `<a class="tag" href="${l.id ? `/?list=${l.id}` : '/'}" data-page="${i}"><span>${esc(l.name)}</span></a>`).join('')}
      <a class="tag planned" href="/lists/new" data-link>${icon('plus')}New list</a>` : '';
    const id = new URLSearchParams(location.search).get('list');
    current = Math.max(0, pages.findIndex((p) => id && p.dataset.list === id));
    settle.page = current;
    width = pager.clientWidth;
    go(current);
    fit();
    mark();
    settle();
  };
}

// ---------- making and changing a list ----------

export async function viewListForm(app, id, navigate) {
  app.innerHTML = '<div class="spinner" role="status" aria-label="Loading"></div>';
  let bags;
  let list;
  try {
    let lists;
    [{ bags }, lists] = await Promise.all([api('/api/bags'), id ? getLists() : [], loadChoices()]);
    list = lists.find((l) => String(l.id) === id);
    if (id && !list) throw new Error('No such list');
  } catch (e) {
    app.innerHTML = `<div class="panel center"><h2>${esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all bags</a></div>`;
    return;
  }
  document.title = `${list?.name ?? 'New list'} · Bag Inventory`;
  bagPicker(app, {
    title: list ? 'Edit list' : 'New list',
    nameRequired: true,
    name: list?.name,
    hint: 'Beach bags',
    pick: 'Which bags are on it?',
    bags,
    picked: new Set(list?.bags),
    below: list ? '<div class="row" style="margin-top:16px"><button type="button" class="btn btn-danger" id="delete-list">Delete list</button></div>' : '',
    button: list ? 'Save list' : 'Make list',
    save: async (json) => {
      const form = app.querySelector('form');
      const saved = await api(list ? `/api/lists/${id}` : '/api/lists', { method: list ? 'PUT' : 'POST', json });
      if (form.isConnected) navigate(`/?list=${saved.list.id}`, true);
    },
  });
  app.querySelector('#delete-list')?.addEventListener('click', async () => {
    if (!confirm(`Delete the list "${list.name}"? The bags stay, but they leave activities where this list is active.`)) return;
    try { await api(`/api/lists/${id}`, { method: 'DELETE' }); toast('List deleted'); navigate('/', true); }
    catch (err) { toast(err.message); }
  });
}

// ---------- bag page: which lists it is on ----------

// Every list as a chip to tap. lists is changed in place.
function listChips(el, bag, lists) {
  const draw = () => {
    el.innerHTML = `<div class="chips">${lists.map((l) => `<button type="button" class="chip" data-list="${l.id}" aria-pressed="${l.bags.includes(bag.id)}">${esc(l.name)}</button>`).join('')}
      <button type="button" class="chip plain" data-new>${icon('plus')}New list</button></div>`;
  };
  const set = (l, on) => {
    l.bags = on ? [...l.bags, bag.id] : l.bags.filter((c) => c !== bag.id);
    draw();
  };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if ('new' in b.dataset) {
      const name = await askText('Name of the new list');
      if (!name) return;
      try { lists.push((await api('/api/lists', { method: 'POST', json: { name, codes: [bag.id] } })).list); draw(); }
      catch (err) { toast(err.message); }
      return;
    }
    const l = lists.find((x) => String(x.id) === b.dataset.list);
    const on = !l.bags.includes(bag.id);
    set(l, on);
    saving = saving.then(() => api(`/api/lists/${l.id}/bags/${bag.id}`, { method: 'PUT', json: { on } })).catch((err) => {
      toast(`Not saved: ${err.message}`);
      if (l.bags.includes(bag.id) === on) set(l, !on); // unless tapped again since
    });
  });
  draw();
}

// Shows the lists this bag is on; a tap opens all of them in a sheet along the bottom.
export async function setupBagLists(el, bag) {
  let lists;
  const draw = () => {
    const on = lists.filter((l) => l.bags.includes(bag.id));
    el.innerHTML = `<button type="button" class="picked" aria-label="Change lists">
      ${on.map((l) => `<span class="tag">${esc(l.name)}</span>`).join('') || '<span class="muted">None</span>'}
      <span class="picked-edit">${icon('pencil', 18)}</span></button>`;
  };
  el.addEventListener('click', async () => {
    if (!lists) return;
    await ask(`<form method="dialog"><h2>Lists</h2><div data-picker></div>
      <div class="row" style="margin-top:16px"><span class="spacer"></span><button class="btn btn-primary">Done</button></div></form>`, {
      setup: (dlg) => { dlg.classList.add('sheet'); listChips(dlg.querySelector('[data-picker]'), bag, lists); },
    });
    draw();
  });
  try { lists = await getLists(); draw(); }
  catch (err) { el.innerHTML = `<p class="muted">${esc(err.message)}</p>`; }
}
