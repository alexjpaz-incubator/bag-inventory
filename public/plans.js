// Activities, such as traveling or moving: each is a checklist of bags to get ready. Also the reminders to come back to a bag.
import { api, esc, toast } from './util.js';
import { icon } from './icons.js';
import { ask, badges, loadLists } from './tags.js';
import { bagPicker, thumb } from './bag-picker.js';
import { getLists, listsSaved } from './bag-lists.js';

// An activity is only a name; the icon follows from it.
const ICONS = [[/\b(mov(e|ing)|hous(e|es|ing)|apartment)\b/i, 'truck'], [/\b(travel(ing|ling)?|trips?|vacation|holiday|flight|flying)\b/i, 'airplane']];
const iconOf = (plan) => ICONS.find(([re]) => re.test(plan.name))?.[1] ?? 'bag-personal';

const failed = (app, e) => { app.innerHTML = `<div class="panel center"><h2>${esc(e.message)}</h2><a class="btn" href="/" data-link>Back to all bags</a></div>`; };
const loading = (app) => { app.innerHTML = '<div class="spinner" role="status" aria-label="Loading"></div>'; };

// ---------- reminders ----------

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, in local time
const isDue = ({ date }) => !date || date <= today();
const when = ({ date }) => (date ? new Date(`${date}T00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
const describe = (r) => [r.note, when(r)].filter(Boolean).join(' · ') || 'Come back to this bag';
const reminderLine = (b) => (b.reminder ? `<span class="sub reminder">${icon('bell', 14)}<span>${esc(describe(b.reminder))}</span></span>` : '');

// The badge on a bag card.
export const bell = (b) => (b.reminder ? `<span class="tag c-amber" title="${esc(describe(b.reminder))}">${icon('bell')}<span>Reminder</span></span>` : '');

// Sets, changes or removes a bag's reminder. Resolves to true if it changed.
async function editReminder(bag) {
  const now = bag.reminder;
  const result = await ask(`<form method="dialog" class="edit-reminder"><h2>Come back to ${esc(bag.name)}</h2>
    <label for="r-note">Why? (optional)</label><textarea id="r-note" maxlength="500" placeholder="Check if the zipper is fixed">${esc(now?.note)}</textarea>
    <label for="r-date">Remind me from (optional)</label><input id="r-date" type="date" value="${esc(now?.date)}">
    <p class="muted">Without a date, it shows on the home page right away.</p>
    <div class="row"><button class="btn btn-primary" value="save">Save</button><button class="btn" value="" formnovalidate>Cancel</button>
    ${now ? '<span class="spacer"></span><button class="btn btn-danger" value="remove" formnovalidate>Remove</button>' : ''}</div></form>`,
  { read: (dlg) => (dlg.returnValue === 'save' ? { note: dlg.querySelector('#r-note').value, date: dlg.querySelector('#r-date').value } : dlg.returnValue) });
  if (!result) return false;
  try {
    if (result === 'remove') await clearReminder(bag);
    else bag.reminder = (await api(`/api/bags/${bag.id}/reminder`, { method: 'PUT', json: result })).reminder;
    return true;
  } catch (err) { toast(`Not saved: ${err.message}`); return false; }
}

async function clearReminder(bag) {
  await api(`/api/bags/${bag.id}/reminder`, { method: 'DELETE' });
  bag.reminder = null;
}

// On the bag page.
export function setupReminder(el, bag) {
  const draw = () => {
    const r = bag.reminder;
    el.innerHTML = r
      ? `<div class="notice" style="margin-top:12px"><p class="reminder">${icon('bell', 20)}<span><strong>${isDue(r) ? 'Reminder' : `Reminder for ${esc(when(r))}`}</strong><br>${esc(r.note || 'Come back to this bag')}</span></p>
          <div class="row"><button type="button" class="btn" data-act="done">Done</button><button type="button" class="btn" data-act="edit">Change</button></div></div>`
      : `<div class="row" style="margin-top:8px"><button type="button" class="btn" data-act="edit">${icon('bell', 20)}Remind me to come back</button></div>`;
  };
  el.addEventListener('click', async (e) => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (!act) return;
    try {
      if (act === 'done') await clearReminder(bag);
      else if (!(await editReminder(bag))) return;
      draw();
    } catch (err) { toast(err.message); }
  });
  draw();
}

// ---------- home page ----------

// Activities in progress, and reminders that are due.
export async function homePlans(el, bags) {
  if (!bags.length) { el.innerHTML = ''; return; }
  await saving;
  const { plans } = await api('/api/plans').catch(() => ({ plans: [] }));
  if (!el.isConnected || new URLSearchParams(location.search).get('q')) return;
  const draw = () => {
    const due = bags.filter((b) => b.reminder && isDue(b.reminder));
    el.innerHTML = `
      ${plans.length ? `<ul class="list plan-list">${plans.map((p) => `<li><a class="grow plan-link" href="/plans/${p.id}" data-link>${icon(iconOf(p), 24)}
        <span class="grow"><strong>${esc(p.name)}</strong><span class="sub">${esc([`${p.ready} of ${p.total} ready`, ...p.lists.map((l) => l.name)].join(' · '))}</span></span></a></li>`).join('')}</ul>` : ''}
      ${due.length ? `<h2>Come back to</h2><ul class="list">${due.map((b) => `<li class="match">${thumb(b)}
        <a class="grow" href="/b/${esc(b.id)}" data-link><strong>${esc(b.name)}</strong>${reminderLine(b)}</a>
        <button type="button" class="btn" data-done="${esc(b.id)}" aria-label="Done with ${esc(b.name)}">Done</button></li>`).join('')}</ul>` : ''}`;
  };
  el.onclick = async (e) => {
    const bag = bags.find((b) => b.id === e.target.closest('[data-done]')?.dataset.done);
    if (!bag) return;
    try { await clearReminder(bag); draw(); }
    catch (err) { toast(err.message); }
  };
  draw();
}

// ---------- choosing the bags ----------

// A new activity, or with an id the name, lists and bags of an existing one.
export async function viewPlanForm(app, id, navigate) {
  loading(app);
  await saving;
  let bags;
  let plan;
  let lists;
  try { [{ bags }, { plan }, lists] = await Promise.all([api('/api/bags'), id ? api(`/api/plans/${id}`) : { plan: null }, getLists(), loadLists()]); }
  catch (e) { failed(app, e); return; }
  const picked = new Set(plan?.bags.map((b) => b.id));
  document.title = `${plan?.name ?? 'New activity'} · Bag Inventory`;
  bagPicker(app, {
    title: plan ? 'Change activity' : 'New activity',
    nameRequired: true,
    name: plan?.name,
    hint: 'Traveling, moving, gym day',
    pick: 'Which bags do you need?',
    bags,
    picked,
    // Archived bags aren't counted, or ticked.
    lists: lists.map((l) => ({ ...l, bags: l.bags.filter((code) => bags.some((b) => b.id === code)) })),
    active: new Set(plan?.lists.map((l) => l.id)),
    extra: reminderLine,
    button: plan ? 'Save activity' : 'Start activity',
    needsBags: true,
    save: async ({ name, codes, lists: activeLists }) => {
      const form = app.querySelector('form');
      const saved = await api(plan ? `/api/plans/${id}` : '/api/plans', { method: plan ? 'PUT' : 'POST', json: { name, codes, lists: activeLists } });
      if (form.isConnected) navigate(`/plans/${saved.plan.id}`, true);
    },
  });
}

// ---------- the checklist ----------

// Ticks save by themselves, one at a time; views wait for them before they load.
let saving = Promise.resolve();

export async function viewPlan(app, id, navigate) {
  loading(app);
  await Promise.all([saving, listsSaved()]);
  let plan;
  try { [{ plan }] = await Promise.all([api(`/api/plans/${id}`), loadLists()]); }
  catch (e) { failed(app, e); return; }
  document.title = `${plan.name} · Bag Inventory`;
  app.innerHTML = `
    <h1 class="plan-title">${icon(iconOf(plan), 26)}<span>${esc(plan.name)}</span></h1>
    ${plan.lists.length ? `<p class="tags" aria-label="Active lists">${plan.lists.map((l) => `<a class="tag" href="/?list=${l.id}" data-link>${esc(l.name)}</a>`).join('')}</p>` : ''}
    <p id="progress" class="muted" role="status"></p>
    <progress></progress>
    <ul class="list tick-list"></ul>
    <div class="row" style="margin-top:16px"><a class="btn" href="/plans/${plan.id}/edit" data-link>Change lists or bags</a><span class="spacer"></span><button type="button" class="btn btn-danger" id="delete-plan">Delete activity</button></div>`;
  const list = app.querySelector('.tick-list');
  const progress = () => {
    const ready = plan.bags.filter((b) => b.ready).length;
    const total = plan.bags.length;
    app.querySelector('#progress').textContent = !total ? 'No bags in this activity.' : ready === total ? 'Every bag is ready.' : `${ready} of ${total} ready`;
    const bar = app.querySelector('progress');
    bar.max = total || 1;
    bar.value = ready;
  };
  const row = (b) => `<label><input type="checkbox" value="${esc(b.id)}" aria-label="${esc(b.name)} is ready" ${b.ready ? 'checked' : ''}></label>${thumb(b)}
    <a class="grow" href="/b/${esc(b.id)}" data-link><strong>${esc(b.name)}</strong><span class="tags">${badges(b, ['location', 'room'])}</span>${reminderLine(b)}</a>
    <button type="button" class="icon-btn" data-remind="${esc(b.id)}" aria-label="${b.reminder ? 'Change the reminder for' : 'Remind me to come back to'} ${esc(b.name)}">${icon(b.reminder ? 'bell' : 'bell-outline', 24)}</button>`;
  list.innerHTML = plan.bags.map((b) => `<li class="match" data-bag="${esc(b.id)}">${row(b)}</li>`).join('');
  list.hidden = !plan.bags.length;
  progress();

  list.addEventListener('change', (e) => {
    const box = e.target;
    const bag = plan.bags.find((b) => b.id === box.value);
    const ready = box.checked;
    bag.ready = ready;
    progress();
    saving = saving.then(() => api(`/api/plans/${id}/bags/${bag.id}`, { method: 'PUT', json: { ready } })).catch((err) => {
      toast(`Not saved: ${err.message}`);
      if (bag.ready !== ready) return; // tapped again since
      bag.ready = !ready;
      const now = list.querySelector(`input[value="${bag.id}"]`);
      now.checked = !ready;
      if (list.isConnected) progress();
    });
  });
  list.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-remind]');
    if (!btn) return;
    const bag = plan.bags.find((b) => b.id === btn.dataset.remind);
    if (await editReminder(bag)) list.querySelector(`[data-bag="${bag.id}"]`).innerHTML = row(bag);
  });
  app.querySelector('#delete-plan').addEventListener('click', async () => {
    if (!confirm(`Delete the activity "${plan.name}"? The bags stay.`)) return;
    try { await saving; await api(`/api/plans/${id}`, { method: 'DELETE' }); toast('Activity deleted'); navigate('/', true); }
    catch (err) { toast(err.message); }
  });
}
