// Bulk edit: collect bags by scanning them or picking from the list, then change them all together.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';
import { allBags } from './archive.js';
import { openCamera } from './camera.js';
import { identify } from './capture.js?v=5'; // see index.html
import { GROUPS, KINDS, addName, ask, askText, badges, colorOf, label, lists, loadLists, sameName, splitPicks } from './tags.js';

// A bag has one location and one room at a time, so picking one here replaces what was there.
const REPLACE = ['location', 'room'];

// Kept while the app is open.
let bags = [];
let changes = {}; // kind -> Map(name -> 'set' | 'clear' | 'add' | 'remove')
let undo = null; // the bags as they were before the last change
let busy = false;

const namesOf = (bag, kind) => (kind === 'tag' ? bag.tags : splitPicks(bag[kind]));
const countOf = (kind, name) => bags.filter((b) => namesOf(b, kind).some(sameName(name))).length;
const changed = () => Object.values(changes).some((m) => m.size);
const plural = (n) => `${n} bag${n === 1 ? '' : 's'}`;

export async function viewBulkEdit(app) {
  document.title = 'Bulk edit · Bag Inventory';
  app.innerHTML = '<div id="bulk-edit"></div>';
  const el = app.firstElementChild;
  el.addEventListener('click', (e) => onClick(e, el));
  draw(el);
  await loadLists(true);
  draw(el);
}

function draw(el) {
  if (!el.isConnected) return;
  el.innerHTML = `
    <h1>Bulk edit</h1>
    <p class="muted">Scan bags one after another, then change them all together.</p>
    <div class="row">
      <button type="button" class="btn btn-primary" data-act="scan">${icon('qrcode-scan')}Scan bags</button>
      <button type="button" class="btn" data-act="pick">Pick from list</button>
    </div>
    ${undo ? `<div class="notice" style="margin-top:12px"><p>Updated ${plural(undo.length)}.</p><button type="button" class="btn" data-act="undo">Undo</button></div>` : ''}
    ${bags.length ? `<div class="row"><h2>${plural(bags.length)}</h2><span class="spacer"></span><button type="button" class="link-btn" data-act="clear">Clear</button></div>
      <ul class="list">${bags.map((b) => `<li class="match">
        ${b.cover ? `<img src="/photos/${esc(b.cover)}" alt="" loading="lazy">` : `<div class="placeholder">${icon('purse', 28)}</div>`}
        <div class="grow"><a href="/b/${esc(b.id)}" data-link><strong>${esc(b.name)}</strong></a><div class="tags">${badges(b) || '<span class="sub">No location</span>'}</div></div>
        <button type="button" class="icon-btn" data-drop="${esc(b.id)}" aria-label="Take ${esc(b.name)} off this list">${icon('close', 20)}</button></li>`).join('')}</ul>
      ${[...KINDS, 'tag'].map(groupHtml).join('')}
      <div class="apply"><button type="button" class="btn btn-primary" data-act="apply" ${changed() && !busy ? '' : 'disabled'}>${busy ? 'Saving…' : `Change ${plural(bags.length)}`}</button></div>` : ''}`;
}

function groupHtml(kind) {
  const picked = changes[kind] ?? new Map();
  const names = [...new Map([...(lists[kind] ?? []), ...bags.flatMap((b) => namesOf(b, kind)), ...picked.keys()].filter(Boolean)
    .map((n) => [n.toLowerCase(), n])).values()];
  const chips = names.map((n) => {
    const op = picked.get(n);
    const count = countOf(kind, n);
    const does = { set: 'will be set', add: 'will be added', remove: 'will be removed' }[op];
    return `<button type="button" class="chip c-${colorOf(kind, n)} ${op === 'remove' ? 'remove' : ''}" data-kind="${kind}" data-name="${esc(n)}" aria-pressed="${op === 'set' || op === 'add'}"
      aria-label="${esc(n)}${does ? `, ${does}` : `, on ${count} of ${bags.length}`}">${{ add: icon('plus'), remove: icon('minus'), set: icon('check') }[op] ?? ''}${label(kind, n)}${count && !op ? `<span class="count">${count}</span>` : ''}</button>`;
  });
  if (REPLACE.includes(kind)) chips.push(`<button type="button" class="chip plain" data-kind="${kind}" data-name="" aria-pressed="${picked.has('')}">None</button>`);
  chips.push(`<button type="button" class="chip plain" data-new="${kind}">${icon('plus')}Add</button>`);
  return `<h2>${GROUPS[kind]?.title ?? 'Tags'}</h2><div class="chips">${chips.join('')}</div>`;
}

// Location and room: one at a time. The rest: not changed, then add to all, then take off all.
function tap(kind, name) {
  const picked = changes[kind] ??= new Map();
  const now = picked.get(name);
  if (REPLACE.includes(kind)) {
    picked.clear();
    if (!now) picked.set(name, name ? 'set' : 'clear');
    return;
  }
  const count = countOf(kind, name);
  const next = !now ? (count < bags.length ? 'add' : 'remove') : now === 'add' && count ? 'remove' : null;
  if (next) picked.set(name, next);
  else picked.delete(name);
}

async function onClick(e, el) {
  const b = e.target.closest('button');
  if (!b || busy) return;
  const { act, kind } = b.dataset;
  try {
    if (act === 'scan') await scanBags(el);
    else if (act === 'pick') await pickBags();
    else if (act === 'clear') { bags = []; changes = {}; }
    else if (act === 'apply') await apply(el);
    else if (act === 'undo') await undoLast(el);
    else if (b.dataset.drop) bags = bags.filter((x) => x.id !== b.dataset.drop);
    else if (b.dataset.new) {
      const group = b.dataset.new;
      const name = await askText(GROUPS[group]?.add ?? 'Tag to add');
      if (!name) return;
      if (group === 'tag') (changes.tag ??= new Map()).set(name.toLowerCase(), 'add');
      else {
        await addName(group, name);
        const added = lists[group].find(sameName(name)) || name;
        if (REPLACE.includes(group)) changes[group] = new Map([[added, 'set']]);
        else (changes[group] ??= new Map()).set(added, 'add');
      }
    } else if (kind) tap(kind, b.dataset.name);
    else return;
  } catch (err) { toast(err.message); }
  draw(el);
}

function add(bag) {
  if (bags.some((b) => b.id === bag.id)) return false;
  if (!bags.length) undo = null; // a new round
  bags.push(bag);
  return true;
}

async function scanBags(el) {
  const all = await allBags();
  await openCamera({ collect: {
    chosen: () => bags,
    add,
    byCode: (code) => all.find((b) => b.id === code),
    find: async (photo) => {
      const { match, checked } = await identify([photo], false);
      if (!checked) throw new Error("Couldn't check just now. Try again");
      return match;
    },
  } }).catch(() => toast('Camera not available. Pick from the list instead.'));
  draw(el);
}

async function pickBags() {
  const all = (await api('/api/bags')).bags;
  const ids = await ask(`<form method="dialog" class="pick-bags"><h2>Pick bags</h2>
    <ul class="list">${all.map((b) => `<li><label class="match">
      <input type="checkbox" value="${esc(b.id)}" ${bags.some((x) => x.id === b.id) ? 'checked' : ''}>
      ${b.cover ? `<img src="/photos/${esc(b.cover)}" alt="" loading="lazy">` : `<div class="placeholder">${icon('purse', 28)}</div>`}
      <span class="grow"><strong>${esc(b.name)}</strong><span class="tags">${badges(b, ['location', 'room', 'status'])}</span></span></label></li>`).join('') || '<li class="muted">No bags yet.</li>'}</ul>
    <div class="row"><button class="btn btn-primary" value="ok">Done</button><button class="btn" value="">Cancel</button></div></form>`,
  { read: (dlg) => (dlg.returnValue ? [...dlg.querySelectorAll('input:checked')].map((i) => i.value) : null) });
  if (!ids) return;
  bags = bags.filter((b) => ids.includes(b.id));
  for (const b of all) if (ids.includes(b.id)) add(b);
}

async function apply(el) {
  const body = { codes: bags.map((b) => b.id), set: {}, add: {}, remove: {} };
  for (const [kind, picked] of Object.entries(changes)) {
    for (const [name, op] of picked) {
      if (op === 'set' || op === 'clear') body.set[kind] = name;
      else (body[op][kind === 'tag' ? 'tags' : kind] ??= []).push(name);
    }
  }
  busy = true;
  draw(el);
  try {
    // The bags may have changed since they were scanned, so undo goes back to how they are now.
    const before = (await allBags()).filter((b) => body.codes.includes(b.id));
    const after = (await api('/api/bulk', { method: 'POST', json: body })).bags;
    undo = before;
    bags = bags.map((b) => after.find((x) => x.id === b.id)).filter(Boolean);
    changes = {};
    toast(`Updated ${plural(after.length)}`);
    window.scrollTo(0, 0); // where Undo is
  } finally { busy = false; }
}

async function undoLast(el) {
  busy = true;
  draw(el);
  try {
    while (undo.length) {
      const b = undo[0];
      const fields = Object.fromEntries(KINDS.map((k) => [k, b[k]]));
      await api(`/api/bags/${b.id}`, { method: 'PUT', json: { ...fields, tags: b.tags } })
        .catch((err) => { if (err.status !== 404) throw err; }); // deleted since
      bags = bags.map((x) => (x.id === b.id ? { ...x, ...fields, tags: b.tags } : x));
      undo = undo.slice(1); // if one fails, Undo continues from there
    }
    undo = null;
    toast('Changes undone');
  } finally { busy = false; }
}
