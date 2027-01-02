// The tap-to-pick groups, and the colored badges that show them.
import { api, esc } from './util.js';
import { icon, iconFor } from './icons.js';

export const GROUPS = {
  location: { title: 'Location', add: 'New location' },
  room: { title: 'Room', add: 'New room' },
  status: { title: 'Status', add: 'New status' },
  contents: { title: 'Contents', add: 'New kind of contents' },
};
export const KINDS = Object.keys(GROUPS);
export const COLORS = ['red', 'orange', 'amber', 'green', 'teal', 'blue', 'indigo', 'purple', 'pink', 'brown', 'gray'];

export const splitPicks = (s) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);
export const sameName = (a) => (b) => a.toLowerCase() === b.toLowerCase();

// ---------- lists and colors, as saved ----------

export const lists = { location: [], room: [], status: [], contents: [] };
const saved = new Map(); // "kind:name" -> color
const key = (kind, name) => `${kind}:${name.toLowerCase()}`;

function keep({ colors = [], ...names }) {
  Object.assign(lists, names);
  saved.clear();
  for (const c of colors) saved.set(key(c.kind, c.name), c.color);
}

let loading = null;
// Badges fall back to default colors if this fails.
export const loadLists = (fresh = false) => {
  if (!loading || fresh) loading = api('/api/choices').then(keep).catch(() => { loading = null; });
  return loading;
};
export const addName = async (kind, name) => keep(await api('/api/choices', { method: 'POST', json: { kind, name } }));
export const removeName = async (kind, name) => keep(await api(`/api/choices?kind=${kind}&name=${encodeURIComponent(name)}`, { method: 'DELETE' }));
const setColor = async (kind, name, color) => keep(await api('/api/colors', { method: 'PUT', json: { kind, name, color } }));

// "pink flowers" starts out pink. Anything else gets a color that stays the same for that name.
const WORDS = {
  red: 'red|burgundy|maroon|crimson|cherry', orange: 'orange|peach|rust', amber: 'yellow|gold|mustard|cream|beige', green: 'green|olive|lime|sage',
  teal: 'teal|turquoise|aqua|mint', blue: 'blue|denim', indigo: 'navy|indigo', purple: 'purple|lavender|violet|plum|lilac',
  pink: 'pink|coral|magenta|fuchsia', brown: 'brown|tan|chocolate|khaki', gray: 'gr[ae]y|black|white|silver|charcoal',
};
const WORD_RE = Object.entries(WORDS).map(([color, words]) => [color, new RegExp(`\\b(${words})\\b`, 'i')]);

export function colorOf(kind, name) {
  const own = saved.get(key(kind, name));
  if (own) return own;
  if (kind === 'tag') {
    const hits = WORD_RE.map(([color, re]) => [name.search(re), color]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0]);
    if (hits.length) return hits[0][1];
  }
  let hash = 0;
  for (const ch of name.toLowerCase()) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return COLORS[hash % COLORS.length];
}

// ---------- badges ----------

export function label(kind, name) {
  const i = iconFor(kind, name);
  return `${i ? icon(i) : ''}<span>${esc(name)}</span>`;
}
export const badge = (kind, name, extra = '') => `<span class="tag c-${colorOf(kind, name)}">${label(kind, name)}${extra}</span>`;
export const badges = (bag, kinds = KINDS) => (bag.container ? `<span class="tag c-gray">${icon('purse')}<span>In ${esc(bag.container.name)}</span></span>` : '')
  + kinds.flatMap((k) => splitPicks(bag[k]).map((n) => badge(k, n))).join('')
  + (kinds.includes('contents') ? fillBadges(bag) : '');
// Whether a bag is empty, and what it is meant to hold.
const fillBadges = (bag) => (bag.empty ? `<span class="tag c-gray">${icon('tray')}<span>Empty</span></span>` : '')
  + (bag.will_hold ? `<span class="tag planned">${icon('tray-arrow-down')}<span>For ${esc(bag.will_hold)}</span></span>` : '');

// ---------- dialogs ----------

// Resolves to the dialog's return value, then removes it. read(dlg) can pick something else.
export function ask(html, { setup = () => {}, read = (dlg) => dlg.returnValue } = {}) {
  const dlg = document.createElement('dialog');
  dlg.innerHTML = html;
  document.body.append(dlg);
  setup(dlg);
  dlg.showModal();
  return new Promise((resolve) => dlg.addEventListener('close', () => { const v = read(dlg); dlg.remove(); resolve(v); }));
}

export const askText = (title) => ask(`<form method="dialog"><label for="ask" style="margin-top:0">${esc(title)}</label>
  <input id="ask" maxlength="60" required autocomplete="off">
  <div class="row" style="margin-top:12px"><button class="btn btn-primary" value="ok">Add</button><button class="btn" value="" formnovalidate>Cancel</button></div></form>`,
{ read: (dlg) => (dlg.returnValue === 'ok' ? dlg.querySelector('input').value.replace(/[,\s]+/g, ' ').trim() : '') });

// Pick a color for one name, or take the name off its list. Resolves to true if something changed.
export async function editName(kind, name) {
  const now = colorOf(kind, name);
  const listed = kind !== 'tag' && lists[kind].some(sameName(name));
  const choice = await ask(`<form method="dialog" class="edit-name"><h2>${badge(kind, name)}</h2>
    <div class="swatches" role="group" aria-label="Color">${COLORS.map((c) => `<button value="color:${c}" class="swatch c-${c}" aria-label="${c}" aria-pressed="${c === now}">${c === now ? icon('check', 22) : ''}</button>`).join('')}</div>
    ${listed ? '<p class="muted">Bags that already use this name keep it if you remove it from the list.</p>' : ''}
    <div class="row"><button class="btn" value="">Cancel</button>${listed ? '<span class="spacer"></span><button class="btn btn-danger" value="remove">Remove from list</button>' : ''}</div></form>`);
  if (choice === 'remove') await removeName(kind, name);
  else if (choice.startsWith('color:') && choice.slice(6) !== now) await setColor(kind, name, choice.slice(6));
  else return false;
  return true;
}

// ---------- tap-to-pick list ----------

// Several can be on. value: "A, B". onChange gets the new value after every tap.
export async function chipPicker(el, kind, value, onChange, onError) {
  let on = splitPicks(value);
  let editing = false;
  const draw = () => {
    const names = lists[kind];
    const all = [...names, ...on.filter((n) => !names.some(sameName(n)))];
    el.innerHTML = `<div class="chips">${all.map((n) => `<button type="button" class="chip c-${colorOf(kind, n)}" ${editing
      ? `data-name="${esc(n)}" aria-label="Edit ${esc(n)}">${label(kind, n)}${icon('pencil')}`
      : `data-pick="${esc(n)}" aria-pressed="${on.some(sameName(n))}">${label(kind, n)}`}</button>`).join('')}
      ${editing ? '' : `<button type="button" class="chip plain" data-new>${icon('plus')}Add</button>`}
      ${all.length ? `<button type="button" class="chip plain" data-edit>${editing ? 'Done' : `${icon('palette')}Edit`}</button>` : ''}</div>`;
  };
  const pick = (n) => {
    on = on.some(sameName(n)) ? on.filter((x) => !sameName(n)(x)) : [...on, n];
    onChange(on.join(', '));
  };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    try {
      if (b.dataset.pick) pick(b.dataset.pick);
      else if ('edit' in b.dataset) editing = !editing;
      else if (b.dataset.name) await editName(kind, b.dataset.name);
      else {
        const name = await askText(GROUPS[kind].add);
        if (!name) return;
        await addName(kind, name);
        const added = lists[kind].find(sameName(name)) || name;
        if (!on.some(sameName(added))) pick(added);
      }
      draw();
    } catch (err) { onError(err); }
  });
  draw();
  await loadLists(true);
  draw();
}

// On a bag's page: only what is chosen shows, and a tap opens every choice in a sheet along the bottom.
export async function compactPicker(el, kind, value, onChange, onError) {
  let now = value;
  const draw = () => {
    const on = splitPicks(now);
    el.innerHTML = `<button type="button" class="picked" aria-label="Change ${esc(GROUPS[kind].title.toLowerCase())}">
      ${on.map((n) => `<span class="tag c-${colorOf(kind, n)}">${label(kind, n)}</span>`).join('') || '<span class="muted">None</span>'}
      <span class="picked-edit">${icon('pencil', 18)}</span></button>`;
  };
  el.addEventListener('click', async () => {
    await ask(`<form method="dialog"><h2>${esc(GROUPS[kind].title)}</h2><div data-picker></div>
      <div class="row" style="margin-top:16px"><span class="spacer"></span><button class="btn btn-primary">Done</button></div></form>`, {
      setup: (dlg) => {
        dlg.classList.add('sheet');
        chipPicker(dlg.querySelector('[data-picker]'), kind, now, (v) => { now = v; onChange(v); }, onError);
      },
    });
    draw();
  });
  draw();
  await loadLists();
  draw();
}
