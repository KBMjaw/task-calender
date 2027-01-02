'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const TYPES = ['daily', 'weekly', 'monthly'];
const NAMES = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
const STATES = { done: 'Done', pending: 'In progress', late: 'Overdue', missed: 'Missed', off: 'Leave', future: 'Not yet' };
const MARKS = { done: '✓', late: '!', missed: '✕' };
const TRACK = { ...MARKS, pending: '~' }; // the tracker also marks work in progress
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const store = {
  get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
let token = store.get('token');
let data = null, done = {};
const ui = { tab: '', month: '', day: '', person: '', push: 'off', type: 'daily', search: '', show: 'all', filter: false, section: 'account' };
const prefs = { view: 'grid', sort: 'az', ...store.get('prefs') };

/* ---------- Server ---------- */

async function api(action, args) { return (await request(action, args)).data; }
async function request(action, args = {}) {
  let res;
  try {
    // A plain string body keeps this a "simple" request, which Apps Script needs.
    res = await (await fetch(API_URL, { method: 'POST', body: JSON.stringify({ ...args, action, token }) })).json();
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  if (res.ok) return res;
  if (res.code === 'auth' && token) signedOut();
  throw new Error(res.error === 'Unknown action' ? 'The Apps Script code is old. Ask your admin to update it.' : res.error);
}
function signedOut() {
  token = null; data = null; months = {};
  ['token', 'state'].forEach(k => localStorage.removeItem(k)); // the theme stays
  Object.assign(ui, { tab: '', month: '', day: '', person: '', type: 'daily', search: '', show: 'all', filter: false, section: 'account' });
  $('#dialog').close();
  render();
}
function useData(d) {
  data = d;
  Object.values(unsavedOrders).forEach(putInOrder);
  done = Object.fromEntries(d.done.map(k => [k, true]));
  ui.month = d.month;
  months[d.month] = d;
  if (!tabsOf()[ui.tab]) { ui.tab = isStaff() ? 'team' : 'today'; ui.person = ''; } // also after a change of role
  if (!ui.day.startsWith(d.month)) ui.day = d.today.startsWith(d.month) ? d.today : d.month + '-01';
}
const tabsOf = () => isStaff() ? { team: 'Team', tasks: 'Tasks', profile: 'Profile', ...(isAdmin() && { settings: 'Settings' }) }
  : { today: 'Today', mine: 'My tasks', tracker: 'Tracker', profile: 'Profile' };
let loadId = 0, loadedAt = 0, saving = 0, stale = false, tickQueue = Promise.resolve();
const unsavedOrders = {}; // task order on its way to the sheet, by person and type
let months = {}; // months already seen, so going back to one is instant
async function load(month = ui.month) {
  const id = ++loadId, user = token;
  const d = await api('state', { month });
  if (user === token) accept(d, id);
}
// Saves something and shows the refreshed data that comes back with it.
async function change(action, args) {
  const id = ++loadId, user = token;
  const res = await request(action, { ...args, withState: true, month: ui.month });
  if (user !== token) return;
  months = {};
  if (res.state) accept(res.state, id); else await load(); // older Apps Script code
}
function accept(d, id) {
  // An answer older than a newer request or tick is dropped; ticks reload after.
  if (id !== loadId) { stale = saving > 0; return; }
  loadedAt = Date.now();
  store.set('state', d);
  useData(d);
  render();
  if (isStaff()) Buddy.emit('team', teamAchievements());
}
const isAdmin = () => data.me.role === 'admin';
const isStaff = () => isAdmin() || data.me.role === 'manager'; // looks after the team

/* ---------- Task Buddy ---------- */

const unsaved = new Set(); // ticks shown on screen that the server has not confirmed yet
// Where a person stands in the current day, week or month, counting saved ticks only.
function goal(userId, type) {
  const period = Logic.periodOf(type, data.today);
  const states = tasksOf(userId).filter(t => t.type === type)
    .map(t => unsaved.has(Logic.key(t.id, period)) && done[Logic.key(t.id, period)] ? 'pending' : statusOf(t, period)).filter(s => s === 'done' || s === 'pending');
  return { type, period, total: states.length, done: states.filter(s => s === 'done').length };
}
function teamAchievements() {
  return TYPES.flatMap(type => {
    const people = activeUsers().map(u => ({ u, ...goal(u.id, type) })).filter(g => g.total), ready = people.filter(g => g.done === g.total);
    return [...ready.map(g => ({ key: `${type}|${g.period}|${g.u.id}|${g.total}`, type, name: g.u.name })),
      ...(people.length > 1 && ready.length === people.length ? [{ key: `${type}|${people[0].period}|everyone|${people.map(g => g.total)}`, type, everyone: true }] : [])];
  });
}
function updateBuddy() {
  if (!token || !data || data.me.buddy === false) return Buddy.update(null);
  const today = isStaff() ? activeUsers().map(u => goal(u.id, 'daily')).reduce((a, g) => ({ done: a.done + g.done, total: a.total + g.total }), { done: 0, total: 0 }) : goal(data.me.id, 'daily');
  const home = ui.tab === (isStaff() ? 'team' : 'today');
  Buddy.update({ id: data.me.id, name: data.me.name, admin: isStaff() }, { today, home, open: isStaff() ? 0 : openCount(), late: isStaff() ? 0 : lateOpen(),
    busy: () => saving > 0 || $('#dialog').open || !!document.activeElement?.matches('input, select, textarea') });
  if (home) Buddy.emit('open');
}
// Runs once the sheet has the tick, never for one that failed or was undone.
function reward(d) {
  const task = data.tasks.find(t => t.id === d.task);
  if (!task) return;
  for (const el of document.querySelectorAll(`#app [data-task="${CSS.escape(d.task)}"][data-period="${d.period}"]`)) (el.querySelector('.box, .cell') || el).classList.add('just-done');
  document.querySelector('.stat.progress .meter i')?.classList.add('just-grew');
  if (isStaff()) return Buddy.emit('team', teamAchievements());
  Buddy.emit('task-done', { ...goal(data.me.id, task.type), key: Logic.key(d.task, d.period), current: d.period === Logic.periodOf(task.type, data.today) });
}
// One button for the character and its chocolate celebrations.
function buddyButton() {
  if (data.me.buddy === false) return '';
  const on = Buddy.settings.on;
  return `<button class="round cheer" data-act="cheer" role="switch" aria-checked="${on}" aria-label="Task Buddy and chocolate celebrations" title="Task Buddy and chocolate: ${on ? 'on' : 'off'}">${ICONS.chocolate}</button>`;
}
function buddyPanel() {
  if (data.me.buddy === false) return '';
  const s = Buddy.settings;
  const row = (key, label, hint) => `<li><label><span>${label}<small>${hint}</small></span><input type="checkbox" role="switch" name="buddy" value="${key}" ${s[key] ? 'checked' : ''} ${key !== 'on' && (!s.on || (key === 'chocolate' && !s.party)) ? 'disabled' : ''}></label></li>`;
  return `<section class="panel" id="buddy-settings">${panelHead(ICONS.gift, 'Reward Companion', 'Task Buddy cheers when tasks are done')}
    <ul class="switches">${row('on', 'Character', 'Show Task Buddy in the corner')}${row('party', 'Celebrations', 'Jumping, stars and confetti')}${row('chocolate', 'Chocolate showers', 'Falling chocolate bars')}${row('sound', 'Sound effects', 'A short chime with each celebration')}</ul>
    <fieldset><legend>Animation intensity</legend><div class="checks choice">${[['minimal', 'Minimal'], ['normal', 'Normal'], ['expressive', 'Expressive']].map(([v, n]) =>
      `<label><input type="radio" name="buddy-level" value="${v}" ${v === s.level ? 'checked' : ''} ${s.on ? '' : 'disabled'}>${n}</label>`).join('')}</div></fieldset>
    <button class="btn" data-act="buddy-preview" ${s.on ? '' : 'disabled'}>Show me</button>
    <p class="hint">Saved for your login on this device.</p></section>`;
}

/* ---------- Shared pieces ---------- */

const show = (date, options) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
const longDate = d => show(d, { weekday: 'short', day: 'numeric', month: 'short' });
const monthName = m => show(m + '-01', { month: 'long', year: 'numeric' });
const tasksOf = userId => data.tasks.filter(t => t.userId === userId);
const statusOf = (t, p) => Logic.status(t, p, !!done[Logic.key(t.id, p)], data.today, data.settings);
const canTick = (t, p) => Logic.canTick(t, p, data.today, data.settings, isStaff());
const percent = ([a, b]) => (b ? Math.round(a / b * 100) + '%' : '–');
const title = (text, side = '') => `<div class="title"><h2>${text}</h2><span>${side}</span></div>`;
const pageHead = (text, sub = '', side = '') => `<header class="page-head"><div><h1>${text}</h1>${sub ? `<p>${sub}</p>` : ''}</div>${side}</header>`;
const panelHead = (icon, text, sub, button = '') => `<header class="panel-head"><i>${icon}</i><div><h2>${text}</h2><p>${sub}</p></div>${button}</header>`;
const icon = path => `<svg viewBox="0 0 24 24" aria-hidden="true">${path}</svg>`;
const ICONS = {
  today: icon('<circle cx="12" cy="12" r="9"/><path d="m8 12.3 2.8 2.7L16 9.5"/>'),
  tracker: icon('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 2.8V7M16 2.8V7M3.5 10.5h17"/>'),
  team: icon('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18.2 14.6A6.5 6.5 0 0 1 21.5 20"/>'),
  tasks: icon('<path d="M9.5 6H21M9.5 12H21M9.5 18H21M3 6l1.4 1.4L7 4.8M3 12l1.4 1.4L7 10.8M3 18l1.4 1.4L7 16.8"/>'),
  settings: icon(`<path d="M${Array.from({ length: 32 }, (_, i) => {
    const a = Math.PI / 4 * Math.floor(i / 4) + [-.27, -.17, .17, .27][i % 4], r = i % 4 % 3 ? 9.6 : 7.1;
    return `${(12 + r * Math.sin(a)).toFixed(2)} ${(12 - r * Math.cos(a)).toFixed(2)}`;
  }).join('L')}Z"/><circle cx="12" cy="12" r="3"/>`),
  sliders: icon('<path d="M3 7h9M18 7h3M3 17h3M12 17h9"/><circle cx="15" cy="7" r="2.6"/><circle cx="9" cy="17" r="2.6"/>'),
  palette: icon('<path d="M12 3a9 9 0 1 0 0 18c1.6 0 2.2-1.1 1.8-2.3-.5-1.5.4-2.7 2-2.7H18a3 3 0 0 0 3-3c0-5.500-4-10-9-10z"/><path d="M7.500 11h.01M10 7h.01M15 7.200h.01M17.500 11h.01" stroke-width="2.600"/>'),
  sun: icon('<circle cx="12" cy="12" r="4"/><path d="M12 2.500v2M12 19.500v2M2.500 12h2M19.500 12h2M5.300 5.300l1.400 1.400M17.300 17.300l1.400 1.400M5.300 18.700l1.400-1.400M17.300 6.700l1.400-1.400"/>'),
  moon: icon('<path d="M20 14.500A8.500 8.500 0 0 1 9.500 4 8.500 8.500 0 1 0 20 14.500z"/>'),
  screen: icon('<rect x="3" y="4.500" width="18" height="12" rx="2"/><path d="M12 16.500V20M8.500 20h7"/>'),
  camera: icon('<path d="M4 8h3.500L9 5.500h6L16.500 8H20v11H4z"/><circle cx="12" cy="13" r="3.200"/>'),
  shield: icon('<path d="M12 3l7.500 2.800V11c0 4.800-3 8.300-7.500 10-4.500-1.700-7.500-5.200-7.500-10V5.800zM9 11.800l2.200 2.200 4-4"/>'),
  logout: icon('<path d="M10 4H5v16h5M9.500 12H20M16 8l4 4-4 4"/>'),
  home: icon('<path d="M3.5 11 12 4l8.500 7M5.500 9.500V20h4.500v-5.500h4V20h4.500V9.500"/>'),
  layers: icon('<path d="m12 3.500 9 4.700-9 4.700-9-4.700zM3 12.200l9 4.700 9-4.700M3 16.200l9 4.700 9-4.700"/>'),
  bell: icon('<path d="M6 10a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 15 6 10M10 20a2.2 2.2 0 0 0 4 0"/>'),
  info: icon('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  check: icon('<path d="m5 12.5 4.5 4.5L19 7.5"/>'),
  trash: icon('<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.8 12.5h9.4L17.5 7M10.2 11v5M13.8 11v5"/>'),
  profile: icon('<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>'),
  back: icon('<path d="m14.5 5-7 7 7 7"/>'),
  search: icon('<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>'),
  filter: icon('<path d="M4 5h16l-6.2 7.4V19l-3.6-2v-4.6z"/>'),
  chocolate: icon('<rect x="6.500" y="2.500" width="11" height="19" rx="2"/><path d="M12 2.500v10M6.500 7.500h11M6.500 12.500l2.200-1.500 2.200 1.500 2.200-1.500 2.200 1.500 2.200-1.500"/>'),
  close: icon('<path d="M6 6l12 12M18 6 6 18"/>'),
  at: icon('<circle cx="12" cy="12" r="3.800"/><path d="M15.800 8.200v5.300c0 3 4.700 2.500 4.700-1.800a8.500 8.500 0 1 0-3.500 7"/>'),
  mail: icon('<rect x="3" y="5.500" width="18" height="13" rx="2"/><path d="m3.500 7 8.500 6 8.500-6"/>'),
  phone: icon('<path d="M5 3.500h3.500l1.700 4.600-2.200 1.500a12 12 0 0 0 6.400 6.400l1.500-2.200 4.600 1.700V19a1.700 1.700 0 0 1-1.900 1.700C10.700 20 4 13.300 3.300 5.400A1.700 1.700 0 0 1 5 3.500z"/>'),
  card: icon('<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.500" cy="10.500" r="1.800"/><path d="M5.800 15.500c.4-2 5-2 5.400 0M14 10h4M14 14h4"/>'),
  building: icon('<path d="M4 20.500V5l9-1.500v17M13 9h6.500v11.500M2.500 20.500h19M7.500 8.500h2M7.500 12h2M7.500 15.500h2M16 12.500h.5M16 16h.5"/>'),
  bag: icon('<rect x="3" y="7.500" width="18" height="12" rx="2"/><path d="M8.500 7.500V5h7v2.500M3 12.500h18M12 11.500v2"/>'),
  lock: icon('<rect x="5" y="10.500" width="14" height="10" rx="2"/><path d="M8 10.500V7.500a4 4 0 0 1 8 0v3"/>'),
  history: icon('<path d="M4 5v4.500h4.500M4.300 9.500a8.500 8.500 0 1 1-.6 4.500M12 7.500V12l3 2"/>'),
  archive: icon('<rect x="3" y="4.500" width="18" height="4.500" rx="1"/><path d="M5 9v10.500h14V9M10 13h4"/>'),
  off: icon('<circle cx="10" cy="8" r="4"/><path d="M3 20c.5-4 3.500-6 7-6 1.300 0 2.500.3 3.500.8M16.500 16.500l4 4M20.500 16.500l-4 4"/>'),
  gift: icon('<path d="M4 11h16v9H4zM3 7.500h18V11H3zM12 7.500V20M12 7.500C9 7.500 7 6.500 7 5s3-2 5 2.500C14 3 17 3.500 17 5s-2 2.500-5 2.500z"/>'),
  minus: icon('<path d="M5 12h14"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'),
  edit: icon('<path d="m4 20 .9-4.1L16.2 4.6a1.9 1.9 0 0 1 2.7 0l.5.5a1.9 1.9 0 0 1 0 2.7L8.1 19.1zM14 6.8l3.2 3.2"/>'),
  grip: icon('<path d="M9 5.500h.01M15 5.500h.01M9 12h.01M15 12h.01M9 18.500h.01M15 18.500h.01" stroke-width="2.800"/>'),
  grid: icon('<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>'),
  list: icon('<path d="M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>'),
  next: icon('<path d="m9.5 5 7 7-7 7"/>'),
};
const empty = text => `<p class="empty">${text}</p>`;

function tickRow(t, period, note = '', marks = MARKS) {
  const s = statusOf(t, period);
  return `<li><button class="tick s-${s}" data-act="tick" data-task="${esc(t.id)}" data-period="${period}"
    aria-pressed="${s === 'done'}" ${canTick(t, period) ? '' : 'disabled'}>
    <span class="box" aria-hidden="true">${marks[s] || ''}</span>
    <span class="name">${esc(t.title)}${note ? `<small>${note}</small>` : ''}</span>
    <span class="state">${stateName(s, t.type, period)}</span></button></li>`;
}

/* ---------- Employee: today ---------- */

const greeting = () => { const h = new Date().getHours(); return h >= 5 && h < 12 ? 'Good morning' : h >= 12 && h < 17 ? 'Good afternoon' : 'Good evening'; };
const clock = time => `${time.slice(0, 2) % 12 || 12}:${time.slice(3)} ${time < '12' ? 'AM' : 'PM'}`;

// "Completed at 11:52 AM", or the date when it was ticked on another day.
function completed(t, period) {
  const at = data.times?.[Logic.key(t.id, period)] || '';
  if (!/^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(at)) return 'Completed';
  return at.startsWith(data.today) ? `Completed at <b>${clock(at.slice(11))}</b>` : `Completed on <b>${longDate(at.slice(0, 10))}</b>`;
}
function dueText(t, period) {
  return `Finish by ${longDate(Logic.lastWorkingDay(t.type, period, data.settings) || Logic.periodEnd(t.type, period))}`;
}
// One task the employee can tick, with a short line under its name.
function myRow(t, period, sub) {
  const s = statusOf(t, period);
  return tickRow(t, period, s === 'done' ? `${NAMES[t.type]} · ${completed(t, period)}` : sub);
}
const myTasks = () => tasksOf(data.me.id).map(t => [t, Logic.periodOf(t.type, data.today)]).filter(([t, p]) => Logic.applies(t, p));
function lateTasks() {
  const yesterday = Logic.addDays(data.today, -1);
  return tasksOf(data.me.id).map(t => [t, Logic.periodOf(t.type, yesterday)]).filter(([t, p]) => {
    if (p === Logic.periodOf(t.type, data.today)) return false;
    const key = Logic.key(t.id, p);
    return Logic.status(t, p, false, data.today, data.settings) === 'late' && (!done[key] || ui.ticked?.has(key));
  });
}
const lateOpen = () => lateTasks().filter(([t, p]) => statusOf(t, p) === 'late').length;
const openCount = () => lateOpen() + myTasks().filter(([t, p]) => statusOf(t, p) === 'pending').length;

function todayPage() {
  const today = data.today, late = lateTasks(), lateLeft = lateOpen();
  const by = Object.fromEntries(TYPES.map(type => {
    const list = myTasks().filter(([t]) => t.type === type);
    return [type, { list, off: !Logic.lastWorkingDay(type, Logic.periodOf(type, today), data.settings),
      done: list.filter(([t, p]) => statusOf(t, p) === 'done').length }];
  }));
  const month = Logic.score(tasksOf(data.me.id), done, today.slice(0, 7), today, data.settings);
  const badge = ({ list, off, done: n }, type) => !list.length ? 'No tasks' : off && !n ? (type === 'daily' ? offName(today) : 'Leave') : n === list.length ? 'Completed' : '';
  const card = (type, pic) => { const b = badge(by[type], type); return `<div class="stat ${type}"><i>${pic}</i>${b ? `<em>${b}</em>` : ''}
    <b>${by[type].list.length ? `${by[type].done} / ${by[type].list.length}` : 0}</b><span>${NAMES[type]} tasks</span></div>`; };
  const progress = by.daily.list.length && !(by.daily.off && !by.daily.done) ? Math.round(by.daily.done / by.daily.list.length * 100) : null;
  const holiday = data.settings.holidays[today];
  const panel = (type, name, pic) => {
    const { list, off, done: n } = by[type];
    const none = (head, text) => `<div class="nothing">${ICONS.tracker}<b>${head}</b><p>${text}</p></div>`;
    return `<section class="panel"><header class="panel-head"><i>${pic}</i><div><h2>${name}</h2></div>${list.length && !off ? `<span class="count">${n} of ${list.length} done</span>` : ''}</header>
      ${off ? none(type !== 'daily' ? 'On leave' : holiday ? 'Leave today' : offName(today), holiday && type === 'daily' ? esc(holiday) : 'Nothing to do.')
        : list.length ? `<ul class="todo">${list.map(([t, p]) => myRow(t, p, type === 'daily' ? 'Daily' : dueText(t, p))).join('')}</ul>`
        : none(`No ${type} tasks given`, 'You are all caught up.')}</section>`;
  };
  const alerts = openCount(), dark = document.documentElement.dataset.theme === 'dark';
  return `<svg class="waves top-waves" viewBox="0 0 800 160" preserveAspectRatio="none" aria-hidden="true"><path d="M0 160C160 150 230 40 400 34S600 95 800 20V0H620C540 60 440 20 330 60S130 150 0 160Z"/><path d="M420 160C520 130 600 40 700 0H800V110C700 90 560 140 420 160Z"/></svg>
    <header class="page-head hello"><div><h1><span id="greeting">${greeting()}</span>, <span class="me-name">${esc(data.me.name)}</span> <span aria-hidden="true">👋</span></h1>
        <p>Here is your task progress for today.</p></div>
      <div class="top-tools"><span class="chip">${ICONS.tracker}${longDate(today)}</span>
        <button class="round" data-act="alerts" aria-label="Notifications${alerts ? `, ${alerts} open` : ''}">${ICONS.bell}${alerts ? '<i></i>' : ''}</button>${buddyButton()}
        <button class="switch" data-act="flip-theme" role="switch" aria-checked="${dark}" aria-label="Dark mode">${ICONS.sun}${ICONS.moon}</button></div></header>
    <div class="stats-row">${card('daily', ICONS.today)}${card('weekly', ICONS.tracker)}${card('monthly', ICONS.layers)}
      <div class="stat progress"><i class="mini-ring" style="--p:${progress ?? 0}"></i><b>${progress === null ? '–' : progress + '%'}</b><span>Today's progress</span>
        <span class="meter" aria-hidden="true"><i style="width:${progress ?? 0}%"></i></span><small>This month ${percent(month.all)}</small></div></div>
    ${late.length ? `<section class="panel overdue"><header class="panel-head"><i>${ICONS.info}</i><div><h2>Overdue</h2></div>${lateLeft ? '<span class="count">Last day to mark</span>' : ''}</header>
      <ul class="todo">${late.map(([t, p]) => myRow(t, p, t.type === 'daily' ? longDate(p) : `${NAMES[t.type]}, ended ${longDate(Logic.addDays(today, -1))}`)).join('')}</ul></section>` : ''}
    <div class="today-cols">${panel('daily', "Today's tasks", ICONS.tasks)}<div>${panel('weekly', 'This week', ICONS.tracker)}${panel('monthly', 'This month', ICONS.layers)}</div></div>`;
}

/* ---------- Employee: my tasks ---------- */

function myResults() {
  const find = ui.search.trim().toLowerCase();
  const all = myTasks().filter(([t]) => t.type === ui.type);
  const list = all.filter(([t, p]) => t.title.toLowerCase().includes(find) && (ui.show === 'all' || (statusOf(t, p) === 'done') === (ui.show === 'done')));
  return list.length ? `<ul class="todo cards">${list.map(([t, p]) => myRow(t, p, t.type === 'daily' ? 'Daily' : dueText(t, p))).join('')}</ul>`
    : empty(all.length ? 'No tasks match.' : `No ${ui.type} tasks given.`);
}
function minePage() {
  const open = openCount();
  return taskFrame('My tasks', open ? `${open} still open` : 'All done for now', myTasks().map(([t]) => t), '', myResults());
}

/* ---------- Tracker ---------- */

// Weekly off days go by their own name ("Sunday"); only added holidays are leave.
const dayName = date => show(date, { weekday: 'long' });
const offName = date => date in data.settings.holidays ? 'Leave' : dayName(date);
const stateName = (s, type, period) => s === 'off' && type === 'daily' ? offName(period) : STATES[s] || 'Not given';
function offKey(days) {
  const off = [...new Set(days.filter(d => Logic.isOff(d, data.settings)).map(offName))];
  const names = off.filter(n => n !== 'Leave').sort();
  return [names.join(', '), off.includes('Leave') ? 'Leave' : ''].filter(Boolean).join(' / ');
}

const C = 500, OUTER = 498, BAND = 50, INNER = 152;
function point(r, a) { return `${(C + r * Math.sin(a)).toFixed(2)} ${(C - r * Math.cos(a)).toFixed(2)}`; }
function sector(r1, r2, a1, a2) {
  return `M${point(r2, a1)}A${r2} ${r2} 0 0 1 ${point(r2, a2)}L${point(r1, a2)}A${r1} ${r1} 0 0 0 ${point(r1, a1)}Z`;
}

function wheel(tasks, days, score) {
  const rings = Math.max(5, tasks.length), edge = OUTER - BAND, step = (edge - INNER) / rings;
  const size = Math.min(33, step * 0.78), limit = Math.floor(465 / (size * 0.5));
  const turn = Math.PI * 1.5 / days.length;
  let names = '';
  tasks.forEach((t, i) => {
    const y = C - edge + step * i;
    names += `<line class="line" x1="0" x2="${C - 14}" y1="${y + step}" y2="${y + step}"/>
      <text class="task" x="0" y="${y + step / 2}" font-size="${size}">${esc(t.title.length > limit ? t.title.slice(0, limit - 1) + '…' : t.title)}<title>${esc(t.title)}</title></text>`;
  });
  const wedges = days.map((d, i) => {
    const a1 = turn * i, a2 = a1 + turn, mid = (a1 + a2) / 2, r = OUTER - BAND / 2;
    let cells = '', buttons = '', count = 0, due = 0;
    for (let j = 0; j < rings; j++) {
      let s = tasks[j] ? statusOf(tasks[j], d) : 'none';
      if (s === 'none' && Logic.isOff(d, data.settings)) s = 'off';
      if (tasks[j] && s !== 'none' && s !== 'off') { due++; if (s === 'done') count++; }
      const t = tasks[j], middle = edge - step * (j + 0.5), font = Math.min(34, step * 0.62, middle * turn * 0.72);
      const [mx, my] = point(middle, mid).split(' ');
      const cell = `<path class="cell c-${s}" d="${sector(edge - step * (j + 1), edge - step * j, a1, a2)}"/>${
        t && TRACK[s] && font > 8 ? `<text class="mark m-${s}" x="${mx}" y="${my}" font-size="${(s === 'pending' ? font * 1.5 : font).toFixed(1)}">${TRACK[s]}</text>` : ''}`;
      // An admin can change any past day, so there the day must be chosen first.
      if (t && canTick(t, d) && (!isStaff() || d === data.today || d === ui.day)) {
        buttons += `<g class="tap" data-act="cell" data-task="${esc(t.id)}" data-period="${d}" role="button" tabindex="0"
          aria-pressed="${s === 'done'}" aria-label="${esc(t.title)}, ${longDate(d)}: ${stateName(s, 'daily', d)}">${cell}<title>${esc(t.title)}: ${stateName(s, 'daily', d)}</title></g>`;
      } else cells += cell;
    }
    const [x, y] = point(r, mid).split(' ');
    return `<g class="day${d === ui.day ? ' sel' : ''}" data-act="day" data-day="${d}" role="button" tabindex="0"
      aria-pressed="${d === ui.day}" aria-label="${longDate(d)}${d === data.today ? ', today' : ''}: ${due ? `${count} of ${due} done` : Logic.isOff(d, data.settings) ? offName(d) : 'nothing due'}">
      <path class="band" d="${sector(edge, OUTER, a1, a2)}"/>${cells}
      <text class="label${d === data.today ? ' today' : ''}" x="${x}" y="${y}">${i + 1}</text></g>${buttons}`;
  }).join('');
  return `<svg class="wheel" viewBox="0 0 1000 1000" role="group" aria-label="Daily tasks, one ring per task and one slice per day">
    ${names}${wedges}
    <text class="big" x="${C}" y="${C + 6}">${percent(score.daily)}</text>
    <text class="small" x="${C}" y="${C + 44}">daily done</text></svg>`;
}

function periodGrid(type, tasks) {
  const periods = Logic.periodsIn(type, ui.month);
  if (!tasks.length) return empty(`No ${type} tasks this month.`);
  const head = type === 'weekly' ? `<thead><tr><td></td>${periods.map((p, i) =>
    `<th scope="col" title="From ${longDate(p)}">W${i + 1}</th>`).join('')}</tr></thead>` : '';
  return `<table class="grid">${head}<tbody>${tasks.map(t => `<tr><th scope="row">${esc(t.title)}</th>${periods.map((p, i) => {
    const s = statusOf(t, p);
    return `<td class="c-${s}"><button data-act="tick" data-task="${esc(t.id)}" data-period="${p}" ${canTick(t, p) ? '' : 'disabled'}
      aria-pressed="${s === 'done'}" aria-label="${esc(t.title)}, ${type === 'weekly' ? `week ${i + 1}` : monthName(ui.month)}: ${stateName(s, type, p)}">${TRACK[s] || ''}</button></td>`;
  }).join('')}</tr>`).join('')}</tbody></table>`;
}

function tracker(userId, name = '') {
  const all = tasksOf(userId), days = Logic.daysOfMonth(ui.month);
  const inMonth = type => all.filter(t => t.type === type &&
    Logic.periodsIn(type, ui.month).some(p => Logic.applies(t, p) || done[Logic.key(t.id, p)]));
  const daily = inMonth('daily'), score = Logic.score(all, done, ui.month, data.today, data.settings);
  const due = daily.filter(t => Logic.applies(t, ui.day));
  const holiday = data.settings.holidays[ui.day];
  const stat = (label, value) => `<div><dt>${label}</dt><dd>${percent(value)}</dd></div>`;
  return `${pageHead(name ? esc(name) : 'Tracker', `${score.all[0]} of ${score.all[1]} done`, `<div class="month">
      <button class="icon-btn" data-act="month" data-step="-1" aria-label="Previous month">${ICONS.back}</button>
      <b>${show(ui.month + '-01', { month: 'short', year: 'numeric' })}</b>
      <button class="icon-btn" data-act="month" data-step="1" aria-label="Next month">${ICONS.next}</button></div>`)}
    <dl class="stats">${stat('Overall', score.all)}${TYPES.map(t => stat(NAMES[t], score[t])).join('')}</dl>
    <div class="cols sheet"><section class="panel">${daily.length ? '' : empty('No daily tasks this month.')}${wheel(daily, days, score)}
      <p class="key">${[['done', 'Done'], ['pending', 'In progress'], ['missed', 'Not completed'], ['off', offKey(days)]].filter(([, n]) => n).map(([c, n]) =>
        `<span><i class="m-${c}" style="background:var(--cell-${c})">${TRACK[c] || ''}</i>${n}</span>`).join('')}</p>${daily.some(t => canTick(t, data.today)) && ui.month === data.today.slice(0, 7) ? '<p class="hint tap-hint">Tap a box of today to mark it done. Tap again to undo.</p>' : ''}</section>
      <div><section>${title(longDate(ui.day), holiday ? esc(holiday) : Logic.isOff(ui.day, data.settings) ? dayName(ui.day) : 'Selected day')}
        ${due.length ? `<ul class="rows">${due.map(t => tickRow(t, ui.day, '', TRACK)).join('')}</ul>` : empty('No daily tasks on this day.')}</section>
      <section>${title('Weekly')}${periodGrid('weekly', inMonth('weekly'))}</section>
      <section>${title('Monthly')}${periodGrid('monthly', inMonth('monthly'))}</section></div></div>`;
}

/* ---------- Admin ---------- */

const roleOf = u => u.role || 'employee';
const activeUsers = () => data.users.filter(u => u.active && roleOf(u) === 'employee').sort((a, b) => a.name.localeCompare(b.name));

// Today's daily tasks of each employee, most complete first.
function todayProgress() {
  return activeUsers().map(u => {
    const list = tasksOf(u.id).filter(t => t.type === 'daily').map(t => statusOf(t, data.today)).filter(s => s === 'done' || s === 'pending');
    const count = list.filter(s => s === 'done').length;
    return { u, count, total: list.length, share: list.length ? Math.floor(count / list.length * 100) : 0 };
  }).filter(p => p.total).sort((a, b) => b.share - a.share);
}
// Steps reached today (25, 50, 100). The bell shows a dot when one is new.
const stepsToday = () => todayProgress().map(p => [p.u.id, [100, 50, 25].find(s => p.share >= s) || 0]).filter(([, s]) => s);
function newSteps() {
  const seen = store.get('seenSteps') || {};
  return stepsToday().some(([id, s]) => s > (seen.day === data.today && seen[id] || 0));
}
function progressDialog() {
  const list = todayProgress();
  store.set('seenSteps', { day: data.today, ...Object.fromEntries(stepsToday()) });
  render();
  $('#dialog').innerHTML = `<h2>Today's progress</h2>
    ${list.length ? `<ul class="items">${list.map(p => `<li><i class="avatar ${p.share === 100 ? 'good' : 'a0'}">${p.share}%</i><span>${esc(p.u.name)}<small>${p.count} of ${p.total} daily tasks done</small></span></li>`).join('')}</ul>` : empty('No daily tasks today.')}
    <section class="push-box"><h3>Phone notifications</h3>${pushControl()}</section>
    <div class="btns"><button class="btn" data-act="close">Close</button></div>`;
  $('#dialog').showModal();
}

function teamPage() {
  if (ui.person) {
    const u = data.users.find(x => x.id === ui.person);
    return `<button class="back" data-act="back">${ICONS.back}Team</button>${tracker(u.id, u.name)}`;
  }
  const month = data.today.slice(0, 7), users = activeUsers();
  const fresh = newSteps();
  return `${pageHead('Team', monthName(month), `<div class="top-tools"><button class="round" data-act="alerts" aria-label="Today's progress${fresh ? ', new' : ''}">${ICONS.bell}${fresh ? '<i></i>' : ''}</button>${buddyButton()}</div>`)}
    ${users.length ? `<div class="people">${users.map(u => {
      const tasks = tasksOf(u.id), s = Logic.score(tasks, done, month, data.today, data.settings);
      const today = tasks.filter(t => t.type === 'daily').map(t => statusOf(t, data.today)).filter(x => x === 'done' || x === 'pending');
      const count = today.filter(x => x === 'done').length;
      return `<button class="card" data-act="person" data-id="${esc(u.id)}">
        <span class="card-head">${ICONS.profile}<b>${esc(u.name)}</b>${ICONS.next}</span>
        <span class="card-body"><span class="figures"><span><b>${percent(s.all)}</b> this month</span>
          <span class="${s.missed ? 'red' : ''}">${s.missed} missed</span></span>
          <span class="meter" aria-hidden="true"><i style="width:${today.length ? count / today.length * 100 : 0}%"></i></span>
          <small>${today.length ? `Today ${count} of ${today.length} done` : 'Nothing due today'}</small></span></button>`;
    }).join('')}</div>` : empty(isAdmin() ? 'No employees yet. Create their logins in Settings.' : 'No employees yet. Your admin creates their logins.')}`;
}

const SORTS = { az: 'Name (A-Z)', za: 'Name (Z-A)', most: 'Most tasks', pending: 'Most pending' };
const sortOptions = () => Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === prefs.sort ? 'selected' : ''}>${v}</option>`).join('');
const openTasks = () => { const ids = new Set(activeUsers().map(u => u.id)); return data.tasks.filter(t => !t.end && ids.has(t.userId)); };

function taskRow(t, user, sub, movable) {
  const period = Logic.periodOf(t.type, data.today), s = statusOf(t, period);
  return `<li class="task s-${s}" data-id="${esc(t.id)}" data-user="${esc(user.id)}">${movable ? `<button class="grip" data-act="grip" data-id="${esc(t.id)}" aria-label="Move ${esc(t.title)}, ${esc(user.name)}. Use the up and down arrow keys" title="Drag to change the order">${ICONS.grip}</button>` : ''}<button class="check" data-act="tick" data-task="${esc(t.id)}" data-period="${period}"
      aria-pressed="${s === 'done'}" aria-label="${esc(t.title)}, ${esc(user.name)}: ${stateName(s, t.type, period)}" ${canTick(t, period) ? '' : 'disabled'}>
      <span class="box" aria-hidden="true">${MARKS[s] || ''}</span></button>
    <span class="name">${esc(t.title)}<small>${sub}${s === 'done' ? ', done' : s === 'off' ? `, ${t.type === 'daily' && !(period in data.settings.holidays) ? dayName(period) : 'leave'}` : ''}</small></span>
    <button class="btn quiet" data-act="edit-task" data-id="${esc(t.id)}" aria-label="Edit ${esc(t.title)}, ${esc(user.name)}">${ICONS.edit}Edit</button></li>`;
}

// Everything below the period tabs. Redrawn alone while typing in the search box.
function taskResults() {
  const find = ui.search.trim().toLowerCase(), narrowed = find || ui.show !== 'all';
  const isDone = t => statusOf(t, Logic.periodOf(t.type, data.today)) === 'done';
  const all = openTasks().filter(t => t.type === ui.type);
  const people = activeUsers().map(user => {
    const mine = all.filter(t => t.userId === user.id);
    return { user, pending: mine.filter(t => !isDone(t)).length, list: mine.filter(t =>
      (user.name.toLowerCase().includes(find) || t.title.toLowerCase().includes(find)) &&
      (ui.show === 'all' || isDone(t) === (ui.show === 'done'))) };
  }).filter(p => p.list.length || !narrowed);
  if (prefs.sort === 'za') people.reverse();
  if (prefs.sort === 'most') people.sort((a, b) => b.list.length - a.list.length);
  if (prefs.sort === 'pending') people.sort((a, b) => b.pending - a.pending);
  const rows = people.flatMap(p => p.list.map(t => taskRow(t, p.user, esc(p.user.name), p.list.length > 1)));
  return `<div class="bar"><h2>${ICONS.team}People (${people.length})</h2>
      <div class="segment" role="group" aria-label="View">${['grid', 'list'].map(v =>
        `<button data-act="view" data-view="${v}" aria-pressed="${prefs.view === v}" aria-label="${v === 'grid' ? 'Cards' : 'List'}">${ICONS[v]}</button>`).join('')}</div>
      <label class="sort"><span>Sort:</span><select name="sort">${sortOptions()}</select></label></div>
    ${!people.length ? empty('No tasks match.')
      : prefs.view === 'list' ? (rows.length ? `<ul class="rows">${rows.join('')}</ul>` : empty(`No ${ui.type} tasks given.`))
      : `<div class="people">${people.map(({ user, list }) => `<section class="card">
          <div class="card-head">${ICONS.profile}<h3>${esc(user.name)}</h3><span class="pill">${list.length} ${list.length === 1 ? 'task' : 'tasks'}</span></div>
          ${list.length ? `<ul class="rows">${list.map(t => taskRow(t, user, NAMES[t.type], list.length > 1)).join('')}</ul>` : `<p class="none">No ${ui.type} tasks</p>`}</section>`).join('')}</div>`}`;
}

function tasksPage() {
  if (!activeUsers().length) return pageHead('Tasks') + empty(isAdmin() ? 'Create an employee login in Settings first.' : 'No employees yet. Your admin creates their logins.');
  return taskFrame('Tasks', 'Manage and track all tasks by time period', openTasks(),
    `<button class="btn main" data-act="new-task">${ICONS.plus}Add task</button>`, taskResults());
}

// Title, search, filter and period tabs, shared by admin and employee.
function taskFrame(name, sub, all, button, results) {
  return `${pageHead(name, sub, `<div class="tools">
      <label class="search">${ICONS.search}<input id="task-search" type="search" placeholder="Search tasks…" aria-label="Search tasks${isStaff() ? ' or people' : ''}" value="${esc(ui.search)}" autocomplete="off"></label>
      <button class="btn filter" data-act="filter" aria-expanded="${ui.filter}" aria-label="Filter">${ICONS.filter}${ui.show === 'all' ? '' : '<i></i>'}</button>${button}</div>`)}
    ${ui.filter ? `<fieldset class="filters"><legend class="sr">Show</legend><div class="checks">${[['all', 'All'], ['pending', 'Not done'], ['done', 'Done']].map(([v, n]) =>
      `<label><input type="radio" name="show" value="${v}" ${v === ui.show ? 'checked' : ''}>${n}</label>`).join('')}</div></fieldset>` : ''}
    <div class="periods">${TYPES.map(type => { const n = all.filter(t => t.type === type).length;
      return `<button data-act="type" data-type="${type}" aria-pressed="${type === ui.type}"><i>${ICONS.tracker}</i><span><b>${NAMES[type]}</b>${n} ${n === 1 ? 'task' : 'tasks'}</span></button>`; }).join('')}</div>
    <div id="task-results">${results}</div>`;
}

/* ---------- Edit employee ---------- */

const initial = name => esc([...name][0].toUpperCase());
const ROLES = { employee: ['Employee', ICONS.profile], manager: ['Manager', ICONS.team], admin: ['Administrator', ICONS.shield] };
const CAN = [['Tick their own tasks', 'e'], ['See their own tracker', 'e'], ['See the whole team', 'ma'], ['Add, rename and stop tasks', 'ma'], ['Change marks of any past day', 'ma'],
  ['Get progress notifications', 'ma'], ['Create and edit logins', 'a'], ['Set off days and holidays', 'a']];

function employeeEditor(u) {
  const field = (label, name, pic, attrs = '') => `<label class="field">${label}${attrs.includes('required') ? ' <span class="must" aria-hidden="true">*</span>' : ''}<span class="boxed">${ICONS[pic]}<input name="${name}" value="${esc(u[name] || '')}" ${attrs}></span></label>`;
  const toggle = (name, label, hint, on = u[name] !== false) => `<li><label><span>${label}<small>${hint}</small></span><input type="checkbox" role="switch" name="${name}" ${on ? 'checked' : ''}></label></li>`;
  const plain = 'autocomplete="off" autocapitalize="none" spellcheck="false"', worker = roleOf(u) === 'employee';
  const panels = {
    general: ['General', 'profile', 'General information', 'Update employee details and account role', `<div class="two-cols">
      ${field('Full name', 'name', 'profile', 'maxlength="60" required autocomplete="off"')}${field('Username', 'username', 'at', `maxlength="30" required ${plain}`)}
      ${field('Email address', 'email', 'mail', `type="email" maxlength="100" ${plain}`)}${field('Phone number', 'phone', 'phone', 'type="tel" maxlength="20" autocomplete="off"')}
      ${field('Employee ID', 'employeeId', 'card', 'maxlength="30" autocomplete="off" placeholder="EMP-001"')}${field('Department', 'department', 'building', 'maxlength="60" autocomplete="off"')}
      ${field('Designation', 'designation', 'bag', 'maxlength="60" autocomplete="off"')}${field('Joining date', 'joined', 'tracker', 'type="date"')}</div>
      <fieldset><legend>Account role</legend><div class="checks choice">${Object.entries(ROLES).map(([v, [n, pic]]) =>
        `<label><input type="radio" name="role" value="${v}" ${v === roleOf(u) ? 'checked' : ''}>${pic}${v === 'admin' ? 'Admin' : n}</label>`).join('')}</div>
        ${worker ? '<p class="hint" id="role-note" hidden>Their open tasks will stop, as managers and admins have no tasks of their own. Past marks stay.</p>' : ''}</fieldset>
      <h4>Account status</h4><ul class="switches">${toggle('active', 'Enable employee login', 'Turning it off also stops their tasks. Past marks stay.', u.active)}
      ${toggle('buddy', 'Chocolate celebration with Task Buddy', 'Cheers this person when tasks are done')}</ul>`],
    security: ['Security', 'lock', 'Security', 'Password and devices', `
      <label class="field">New password<span class="boxed">${ICONS.lock}<input name="password" minlength="6" maxlength="100" placeholder="Leave empty to keep the old one" ${plain}></span></label>
      <p class="hint">A new password logs the person out on all devices.</p>
      <h4>Logged in</h4><div data-info="devices"><p class="empty">Loading…</p></div>`],
    permissions: ['Permissions', 'layers', 'Permissions', 'What each role can do. Change the role under General', `
      <table class="can" data-role="${roleOf(u)}"><thead><tr><td></td><th scope="col">Employee</th><th scope="col">Manager</th><th scope="col">Admin</th></tr></thead>
      <tbody>${CAN.map(([what, who]) => `<tr><th scope="row">${what}</th>${['e', 'm', 'a'].map(r => `<td>${who.includes(r) ? `${ICONS.check}<span class="sr">Yes</span>` : '<span class="sr">No</span>'}</td>`).join('')}</tr>`).join('')}</tbody></table>`],
    notifications: ['Notifications', 'bell', 'Notifications', 'Messages about this employee’s tasks', `<ul class="switches">
      ${toggle('remind', 'Pending task reminder', 'Once a day to this employee, at the hour set in Settings')}${toggle('progress', 'Progress to admins and managers', 'When this employee reaches 25%, 50% and 100%')}</ul>
      <div data-info="alerts"></div>`],
    activity: ['Activity', 'history', 'Activity', 'Recent work of this employee', '<div data-info="activity"><p class="empty">Loading…</p></div>'],
  };
  return `<form class="editor" data-form="saveUser" data-user="${esc(u.id)}">${hidden('userId', u.id)}
    <header><i>${ICONS.team}</i><h2>Edit employee</h2><button type="button" class="icon-btn" data-act="close" aria-label="Close">${ICONS.close}</button></header>
    <aside><div class="person"><i class="avatar a0" aria-hidden="true">${initial(u.name)}</i><b>${esc(u.name)}</b><span>${esc(u.username)}</span>
        <em class="status ${u.active ? 'on' : ''}">${u.archived ? 'Archived' : u.active ? 'Active' : 'Login off'}</em></div>
      <div class="editor-tabs" role="group" aria-label="Sections">${Object.entries(panels).map(([k, [n, pic]], i) =>
        `<button type="button" data-act="editor-tab" data-panel="${k}" aria-pressed="${!i}">${ICONS[pic]}${n}</button>`).join('')}</div></aside>
    <div class="editor-body">${Object.entries(panels).map(([k, [, , head, sub, body]], i) => `<section data-part="${k}" ${i ? 'hidden' : ''}><h3>${head}</h3><p class="sub">${sub}</p>${body}</section>`).join('')}</div>
    <footer><p class="error" role="alert"></p><div class="ask" hidden></div>
      <div class="btns">${u.archived ? `<button type="button" class="btn" data-act="archive-user" data-id="${esc(u.id)}" data-on="">${ICONS.archive}Restore</button>`
        : `${u.active ? `<button type="button" class="btn red" data-act="editor-ask" data-ask="off">${ICONS.off}Deactivate</button>` : `<button type="button" class="btn" data-act="set-active" data-id="${esc(u.id)}" data-on="1">${ICONS.check}Activate</button>`}
      <button type="button" class="btn" data-act="editor-ask" data-ask="archive">${ICONS.archive}Archive</button>`}
      <span></span><button type="button" class="btn" data-act="close">Cancel</button><button class="btn main">${ICONS.check}Save changes</button></div></footer></form>`;
}
function showPart(name) {
  document.querySelectorAll('.editor [data-part]').forEach(el => { el.hidden = el.dataset.part !== name; });
  document.querySelectorAll('.editor-tabs button').forEach(el => { el.setAttribute('aria-pressed', el.dataset.panel === name); if (el.dataset.panel === name) el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); });
  $('.editor-body').scrollTop = 0;
}
// Logins and recent ticks, fetched when the window opens.
async function fillEditor(u) {
  const put = (name, html) => { const el = $(`.editor[data-user="${CSS.escape(u.id)}"] [data-info=${name}]`); if (el) el.innerHTML = html; };
  const when = at => `${longDate(at.slice(0, 10))}, ${clock(at.slice(11))}`;
  let info;
  try { info = await api('userInfo', { userId: u.id }); }
  catch (e) { ['devices', 'activity'].forEach(k => put(k, empty(esc(e.message)))); return; }
  put('devices', `<ul class="items"><li><i class="avatar a0">${info.devices}</i><span>${info.devices === 1 ? 'Device' : 'Devices'}<small>${info.lastLogin ? `Last login ${when(info.lastLogin)}` : 'Not logged in now'}</small></span>
    ${info.devices ? `<button type="button" class="btn quiet" data-act="log-out-user" data-id="${esc(u.id)}">Log out all</button>` : ''}</li></ul>`);
  put('alerts', `<p class="hint with-icon">${ICONS.info}${info.alerts ? `Notifications are on for ${info.alerts} ${info.alerts === 1 ? 'device' : 'devices'}.` : 'This person has not turned on notifications on any device yet.'}</p>`);
  const score = Logic.score(tasksOf(u.id), done, data.today.slice(0, 7), data.today, data.settings);
  put('activity', `<dl class="stats">${[['This month', percent(score.all)], ['Done', score.all[0]], ['Missed', score.missed]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
    ${info.recent.length ? `<ul class="items">${info.recent.map(r => `<li><i class="avatar good">${ICONS.check}</i><span>${esc(r.title)}<small>${NAMES[r.type]} · ${/\d:\d\d$/.test(r.at) ? when(r.at) : longDate(r.period)}${r.by && r.by !== u.username ? ` · by ${esc(r.by)}` : ''}</small></span></li>`).join('')}</ul>` : empty('No tasks ticked this month or last month.')}`);
}

function settingsPage() {
  const row = (u, i) => `<li class="${u.active ? '' : 'inactive'}"><i class="avatar a${i % 3}" aria-hidden="true">${initial(u.name)}</i>
        <span>${esc(u.name)}${roleOf(u) === 'employee' ? '' : ` <em class="tag">${ROLES[u.role][0]}</em>`}<small>${[esc(u.username), esc(u.designation || ''), u.archived ? 'archived' : u.active ? '' : 'login off'].filter(Boolean).join(', ')}</small></span>
        <button class="icon-btn edged" data-act="edit-user" data-id="${esc(u.id)}" aria-label="Edit ${esc(u.name)}" title="Edit">${ICONS.edit}</button></li>`;
  const archived = data.users.filter(u => u.archived);
  const s = data.settings, users = data.users.filter(u => !u.archived).sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));
  const holidays = Object.keys(s.holidays).sort().filter(d => d >= data.today.slice(0, 4));
  const hour = h => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
  return `<div class="gear" aria-hidden="true">${ICONS.settings}</div>
    <p class="crumb" aria-hidden="true">${ICONS.team}Settings</p>${pageHead('Settings', 'Manage team, schedule and holidays')}
    <div class="settings"><section class="panel">
      ${panelHead(ICONS.team, `Employees (${users.length})`, 'Manage team members and their access', `<button class="btn soft" data-act="new-user">${ICONS.plus}Create login</button>`)}
      ${users.length ? `<ul class="items">${users.map(row).join('')}</ul>` : empty('No employees yet.')}
      ${archived.length ? `<details class="archived"><summary>Archived (${archived.length})</summary><ul class="items">${archived.map(row).join('')}</ul></details>` : ''}</section>
    <div><section class="panel">
      ${panelHead(ICONS.tracker, 'Working days', 'Set weekly off days and reminder time')}
      <form data-form="saveSettings"><fieldset><legend>Weekly off days</legend><div class="checks days">${DAYS.map((d, i) =>
        `<label><input type="checkbox" name="weeklyOff" value="${i}" ${s.weeklyOff.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div></fieldset>
        <label class="field"><span class="with-icon">${ICONS.bell}Send reminder at</span><select name="reminderHour">${Array.from({ length: 24 }, (_, h) =>
          `<option value="${h}" ${h === s.reminderHour ? 'selected' : ''}>${hour(h)}</option>`).join('')}</select></label>
        <p class="hint with-icon">${ICONS.info}Changing the off days also changes how past days are counted.</p>
        <p class="error" role="alert"></p><button class="btn main">${ICONS.check}Save changes</button></form></section>
    <section class="panel">
      ${panelHead(ICONS.tracker, 'Holidays', 'Manage company holidays', `<button class="btn soft" data-act="new-holiday">${ICONS.plus}Add holiday</button>`)}
      ${holidays.length ? `<ul class="items">${holidays.map(d => `<li><i class="avatar a0" aria-hidden="true">${ICONS.tracker}</i>
        <span>${esc(s.holidays[d])}<small>${show(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</small></span>
        <button class="icon-btn danger" data-act="remove-holiday" data-date="${d}" aria-label="Remove ${esc(s.holidays[d])}" title="Remove">${ICONS.trash}</button></li>`).join('')}</ul>` : empty('No holidays added.')}</section>${buddyPanel()}</div></div>`;
}

/* ---------- Profile and login ---------- */

// Says whether notifications are on for this device, with the button to change it.
function pushControl() {
  return {
    on: `<p class="hint">Notifications are on for this device.</p><button class="btn" data-act="push-off">Turn off notifications</button>`,
    off: `<p class="hint">${isStaff() ? 'Know when an employee finishes 25%, 50% and 100% of the daily tasks.' : 'Get a message when tasks are still pending.'}</p><button class="btn main" data-act="push-on">Turn on notifications</button>`,
    blocked: '<p class="hint">Notifications are blocked. Allow them for this site in your browser settings, then reopen the app.</p>',
    none: '<p class="hint">Notifications need the installed app. On iPhone: open in Safari, tap Share, then Add to Home Screen, and open it from there.</p>',
  }[ui.push];
}

function profilePage() {
  const push = pushControl();
  const theme = Theme.get();
  const item = (label, value, act = '') => `<li><span><b>${label}</b>${value}</span>${act ? `<button class="btn quiet" data-act="${act}">Change<span class="sr"> ${label.toLowerCase()}</span></button>` : ''}</li>`;
  const radios = (name, list, now) => list.map(([v, n, pic]) =>
    `<label><input type="radio" name="${name}" value="${v}" ${v === now ? 'checked' : ''}>${ICONS[pic]}${n}</label>`).join('');
  const account = `<section class="panel">${panelHead(ICONS.profile, 'Account details', 'Your basic account information')}
    <ul class="items details">${item('Name', esc(data.me.name), 'edit-name')}${item('Username', esc(data.me.username))}${item('Password', '<span aria-hidden="true">••••••••</span>', 'edit-password')}</ul></section>`;
  const appearance = `<section class="panel">${panelHead(ICONS.palette, 'Appearance', 'Choose a theme')}
    <div class="checks choice" role="radiogroup" aria-label="Theme">${radios('theme', [['light', 'Light', 'sun'], ['dark', 'Dark', 'moon'], ['system', 'Auto', 'screen']], theme)}</div>
    <p class="hint">Auto follows your phone or computer.</p></section>`;
  const notify = `<section class="panel">${isStaff() ? panelHead(ICONS.bell, 'Team progress', 'A message as employees finish their daily tasks') : panelHead(ICONS.bell, 'Reminders', 'A message when tasks are still pending')}${push}</section>`;
  const preferences = isStaff() ? `${notify}${buddyPanel()}<section class="panel">${panelHead(ICONS.tasks, 'Tasks page', 'How the Tasks page opens on this device')}
      <fieldset><legend>View</legend><div class="checks choice two">${radios('view', [['grid', 'Cards', 'grid'], ['list', 'List', 'list']], prefs.view)}</div></fieldset>
      <label class="field">Sort people by<select name="sort">${sortOptions()}</select></label></section>`
    : notify + buddyPanel();
  const tabs = { account: ['Account', ICONS.profile, account + appearance], appearance: ['Appearance', ICONS.palette, appearance], preferences: ['Preferences', ICONS.sliders, preferences] };
  return `${pageHead('Profile', 'Manage your account, appearance and preferences')}
    <section class="banner"><svg class="waves" viewBox="0 0 800 160" preserveAspectRatio="none" aria-hidden="true">
        <path d="M0 160C90 130 150 85 215 92S300 125 370 95 480 25 540 34 620 95 680 85 760 66 800 72V160Z"/><path d="M110 160C200 130 270 105 330 116S430 150 500 142 610 105 680 120 770 145 800 150V160Z"/></svg>
      <div class="photo">${face()}<label title="Change photo">${ICONS.camera}<input type="file" id="photo-input" class="photo-input" accept="image/*" aria-label="Change photo"></label></div>
      <div class="who"><h2>${esc(data.me.name)}</h2><p>${esc(data.me.username)}</p><span class="role">${ROLES[data.me.role][1]}${ROLES[data.me.role][0]}</span></div>
      <button class="btn" data-act="edit-name">${ICONS.edit}Edit profile</button></section>
    <div class="tabs" role="group" aria-label="Profile sections">${Object.entries(tabs).map(([k, [n, pic]]) =>
      `<button data-act="section" data-section="${k}" aria-pressed="${k === ui.section}">${pic}${n}</button>`).join('')}</div>
    <div class="profile-cols">${tabs[ui.section][2]}</div>
    <button class="btn logout" data-act="logout">${ICONS.logout}Log out</button>`;
}
const face = () => data.me.photo ? `<img src="${esc(data.me.photo)}" alt="">` : ICONS.profile;

/* ---------- Photo: move and zoom inside a circle ---------- */

const MAX_ZOOM = 4, PHOTO_SIZE = 256;
let crop = null; // { canvas, zoom, x, y }: x and y move the picture, as a share of the frame

async function openPhoto(file) {
  let picture;
  try { picture = await createImageBitmap(file); } catch { throw new Error('This photo could not be opened. Try a JPG or PNG.'); }
  // A smaller copy keeps moving and zooming smooth on phones.
  const shrink = Math.min(1, 1400 / Math.min(picture.width, picture.height), 4000 / Math.max(picture.width, picture.height)), canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(picture.width * shrink)); canvas.height = Math.max(1, Math.round(picture.height * shrink));
  const pen = canvas.getContext('2d');
  pen.fillStyle = '#fff';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  picture.close();
  crop = { canvas, zoom: 1, x: 0, y: 0 };
  if ($('#dialog').open) $('#dialog').close();
  openForm('Adjust photo', 'changePhoto', `<div class="cropper" id="cropper" tabindex="0" role="group" aria-label="Photo position. Arrow keys move it, plus and minus zoom."></div>
    <p class="hint">Drag to move. Pinch or use the slider to zoom.</p>
    <div class="zoom"><button type="button" class="icon-btn" data-act="zoom" data-by="-0.25" aria-label="Zoom out">${ICONS.minus}</button>
      <input type="range" id="zoom" min="1" max="${MAX_ZOOM}" step="0.01" value="1" aria-label="Zoom">
      <button type="button" class="icon-btn" data-act="zoom" data-by="0.25" aria-label="Zoom in">${ICONS.plus}</button></div>`, 'Save photo',
    '<label class="btn other-photo">Other photo<input type="file" class="photo-input" accept="image/*" aria-label="Choose another photo"></label>');
  $('#cropper').append(canvas);
  watchFingers($('#cropper'));
  placePhoto();
}
// Size of the picture when the frame is 1 wide.
function cropSize() {
  const { canvas: { width, height }, zoom } = crop, scale = zoom / Math.min(width, height);
  return [width * scale, height * scale];
}
function placePhoto() {
  const [w, h] = cropSize(), keep = (v, size) => Math.max(-(size - 1) / 2, Math.min((size - 1) / 2, v));
  crop.x = keep(crop.x, w); crop.y = keep(crop.y, h); // the frame is always filled
  const style = crop.canvas.style;
  style.width = `${w * 100}%`; style.height = `${h * 100}%`;
  style.left = `${(0.5 + crop.x - w / 2) * 100}%`; style.top = `${(0.5 + crop.y - h / 2) * 100}%`;
  $('#zoom').value = crop.zoom;
}
// Zooms while the spot at (px, py), measured from the centre, stays in place.
function zoomTo(zoom, px = 0, py = 0) {
  zoom = Math.max(1, Math.min(MAX_ZOOM, zoom));
  const by = zoom / crop.zoom;
  crop.x = px - (px - crop.x) * by; crop.y = py - (py - crop.y) * by; crop.zoom = zoom;
  placePhoto();
}
function watchFingers(frame) {
  const fingers = new Map();
  const spot = e => { const r = frame.getBoundingClientRect(); return [(e.clientX - r.left) / r.width - 0.5, (e.clientY - r.top) / r.height - 0.5]; };
  const middle = () => { const all = [...fingers.values()]; return [0, 1].map(i => all.reduce((sum, p) => sum + p[i], 0) / all.length); };
  const spread = () => { const [a, b] = [...fingers.values()]; return b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 0; };
  frame.addEventListener('pointerdown', e => {
    if (e.button || fingers.size === 2) return;
    frame.setPointerCapture(e.pointerId); fingers.set(e.pointerId, spot(e));
  });
  frame.addEventListener('pointermove', e => {
    if (!fingers.has(e.pointerId)) return;
    const [x, y] = middle(), wide = spread();
    fingers.set(e.pointerId, spot(e));
    const [nx, ny] = middle();
    crop.x += nx - x; crop.y += ny - y;
    zoomTo(wide ? crop.zoom * spread() / wide : crop.zoom, nx, ny);
  });
  for (const end of ['pointerup', 'pointercancel']) frame.addEventListener(end, e => fingers.delete(e.pointerId));
  frame.addEventListener('wheel', e => { e.preventDefault(); zoomTo(crop.zoom * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) / 400), ...spot(e)); }, { passive: false });
  frame.addEventListener('keydown', e => {
    const step = { ArrowLeft: [-.03, 0], ArrowRight: [.03, 0], ArrowUp: [0, -.03], ArrowDown: [0, .03] }[e.key];
    if (step) { crop.x += step[0]; crop.y += step[1]; placePhoto(); }
    else if (e.key === '+' || e.key === '=') zoomTo(crop.zoom + .1);
    else if (e.key === '-') zoomTo(crop.zoom - .1);
    else return;
    e.preventDefault();
  });
}
// The part inside the frame, small enough for one cell of the sheet.
function croppedPhoto() {
  const canvas = document.createElement('canvas'), [w, h] = cropSize().map(v => v * PHOTO_SIZE);
  canvas.width = canvas.height = PHOTO_SIZE;
  const pen = canvas.getContext('2d');
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(crop.canvas, (0.5 + crop.x) * PHOTO_SIZE - w / 2, (0.5 + crop.y) * PHOTO_SIZE - h / 2, w, h);
  for (let quality = .85; ; quality -= .1) {
    const photo = canvas.toDataURL('image/jpeg', quality);
    if (photo.length <= 40000 || quality < .2) return photo;
  }
}

const BRAND = '<p class="brand"><img src="icons/192.png" alt="" width="32" height="32">Task Tracker</p>';

function loginPage() {
  return `<main class="login">${BRAND}${API_URL ? `<form class="panel" data-form="login"><h1>Log in</h1>
    <label class="field">Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
    <label class="field">Password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><button class="btn main">Log in</button></form>
    <p class="hint">No login or forgot your password? Ask your admin.</p>`
    : `<div class="panel"><h1>Almost ready</h1><p>Add your Apps Script address to <code>docs/config.js</code>. The steps are in the README.</p></div>`}</main>`;
}

function render() { draw(); updateBuddy(); }
function draw() {
  if (drag && token) { drag.late = true; return; } // drawn after the drop
  drag = null;
  if (!token) { $('#app').innerHTML = loginPage(); return; }
  if (!data) { $('#app').innerHTML = `<main class="login">${BRAND}<p class="empty busy">Loading your tasks…</p></main>`; return; }
  const tabs = tabsOf();
  const pics = { ...ICONS, today: ICONS.home, mine: ICONS.tasks }, badge = isStaff() ? 0 : openCount();
  const page = { today: todayPage, mine: minePage, tracker: () => tracker(data.me.id), team: teamPage, tasks: tasksPage, settings: settingsPage, profile: profilePage }[ui.tab];
  const focus = document.activeElement?.closest?.('#app [data-act]');
  const selector = focus && '[data-act]' + Object.entries(focus.dataset).map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`).join('');
  const active = document.activeElement, caret = [active?.selectionStart, active?.selectionEnd];
  const field = active?.id === 'task-search' ? '#task-search' : active?.name === 'sort' ? '[name=sort]'
    : active?.name === 'show' ? '[name=show]:checked' : '';
  $('#app').innerHTML = `<div class="shell"><nav aria-label="Main">${BRAND}${Object.entries(tabs).map(([k, v]) =>
      `<button data-act="tab" data-tab="${k}" ${k === ui.tab ? 'aria-current="page"' : ''}>${pics[k]}<span>${v}</span>${k === 'mine' && badge ? `<em aria-label="${badge} open">${badge}</em>` : ''}</button>`).join('')}
      <button class="me" data-act="tab" data-tab="profile" title="Open profile"><i>${face()}</i><span><b>${esc(data.me.name)}</b>${isStaff() ? longDate(data.today) : 'Employee'}</span>${ICONS.next}</button></nav>
    <main class="${ui.tab === 'tasks' || ['settings', 'profile', 'today', 'mine'].includes(ui.tab) || (ui.tab === 'team' && !ui.person) ? 'wide' : ''}">${page()}</main></div>`;
  if (field) {
    const again = $(field);
    again?.focus({ preventScroll: true });
    if (again?.id === 'task-search') again.setSelectionRange(...caret);
  }
  if (selector) $(selector)?.focus({ preventScroll: true });
}

/* ---------- Dialogs ---------- */

function openForm(heading, action, body, button, extra = '') {
  $('#dialog').innerHTML = `<h2>${heading}</h2><form data-form="${action}">${body}<p class="error" role="alert"></p>
    <div class="btns"><button class="btn main">${button}</button><button type="button" class="btn" data-act="close">Cancel</button>${extra}</div></form>`;
  $('#dialog').showModal();
}
const input = (label, name, attrs = '') => `<label class="field">${label}<input name="${name}" ${attrs}></label>`;
const hidden = (name, value) => `<input type="hidden" name="${name}" value="${esc(value)}">`;

let toastTimer;
function toast(text) {
  $('#toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').textContent = ''; }, 3500);
}

/* ---------- Actions ---------- */

function showMonth(month) {
  if (months[month]) { useData(months[month]); render(); }
  return load(month);
}
const thisMonth = () => { if (ui.month !== data.today.slice(0, 7)) return showMonth(data.today.slice(0, 7)); };

const ACTS = {
  tab(d) { ui.tab = d.tab; ui.person = ''; render(); scrollTo(0, 0); return thisMonth(); },
  day(d) { ui.day = d.day; render(); },
  month(d) { return showMonth(Logic.addMonths(ui.month, Number(d.step))); },
  person(d) { ui.person = d.id; render(); scrollTo(0, 0); },
  back() { ui.person = ''; render(); return thisMonth(); },
  close() { $('#dialog').close(); },

  async tick(d) {
    const key = Logic.key(d.task, d.period), next = !done[key];
    const stamp = next ? `${data.today} ${new Date().toTimeString().slice(0, 5)}` : data.times?.[key] || '';
    const apply = on => { if (on) done[key] = true; else delete done[key]; data.done = Object.keys(done); (data.times ??= {})[key] = on ? stamp : ''; months = { [data.month]: data }; store.set('state', data); render(); };
    (ui.ticked ??= new Set()).add(key); // keeps an overdue row visible so it can be undone
    loadId++; saving++; unsaved.add(key);
    const user = token;
    apply(next);
    // One at a time, so quick repeated taps reach the sheet in order.
    const sent = tickQueue.then(() => api('tick', { taskId: d.task, period: d.period, done: next }));
    tickQueue = sent.catch(() => {});
    try {
      await sent;
      unsaved.delete(key);
      if (user === token && next && done[key]) reward(d);
    }
    catch (e) { unsaved.delete(key); if (data) apply(!next); throw e; }
    finally { if (!--saving && stale && token) { stale = false; load().catch(() => {}); } }
  },

  // A box in the tracker wheel.
  cell(d) {
    ui.day = d.period;
    const name = data.tasks.find(t => t.id === d.task).title;
    toast(`${name}: ${done[Logic.key(d.task, d.period)] ? 'not done' : 'done'}`);
    return ACTS.tick(d);
  },
  grip() {}, // moved by dragging or with the arrow keys, see below
  cheer() {
    const on = !Buddy.settings.on;
    Buddy.turn(on); render();
    toast(on ? 'Task Buddy and chocolate are on' : 'Task Buddy and chocolate are off');
  },
  'buddy-preview'() { Buddy.preview(); },
  type(d) { ui.type = d.type; render(); },
  'flip-theme'() { Theme.set(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'); render(); },
  alerts() {
    if (isStaff()) return progressDialog();
    const late = lateOpen(), open = myTasks().filter(([t, p]) => statusOf(t, p) === 'pending');
    const lines = TYPES.map(type => [open.filter(([t]) => t.type === type).length, type]).filter(([n]) => n);
    $('#dialog').innerHTML = `<h2>Notifications</h2>
      ${late || lines.length ? `<ul class="items">${late ? `<li><i class="avatar bad">${late}</i><span>Overdue<small>Today is the last day to mark ${late === 1 ? 'it' : 'them'}</small></span></li>` : ''}
        ${lines.map(([n, type]) => `<li><i class="avatar a0">${n}</i><span>${NAMES[type]} ${n === 1 ? 'task' : 'tasks'} open<small>${
          type === 'daily' ? 'Finish today' : dueText(...open.find(([t]) => t.type === type))}</small></span></li>`).join('')}</ul>` : empty('Nothing open. You are all caught up.')}
      <div class="btns"><button class="btn main" data-act="close">Close</button><button class="btn" data-act="reminder-settings">Reminder settings</button></div>`;
    $('#dialog').showModal();
  },
  'reminder-settings'() { $('#dialog').close(); ui.section = 'preferences'; return ACTS.tab({ tab: 'profile' }); },
  section(d) { ui.section = d.section; render(); },
  view(d) { prefs.view = d.view; store.set('prefs', prefs); render(); },
  filter() { ui.filter = !ui.filter; render(); },

  'new-task'() {
    openForm('Add task', 'addTask', `${input('Task name', 'title', 'maxlength="80" required')}
      <fieldset><legend>Repeat</legend><div class="checks">${TYPES.map(t =>
        `<label><input type="radio" name="type" value="${t}" ${t === ui.type ? 'checked' : ''}>${NAMES[t]}</label>`).join('')}</div></fieldset>
      <fieldset><legend>Give to</legend><div class="checks">${activeUsers().map(u =>
        `<label><input type="checkbox" name="userIds" value="${esc(u.id)}">${esc(u.name)}</label>`).join('')}</div></fieldset>`, 'Add task');
  },
  'edit-task'(d) {
    const t = data.tasks.find(x => x.id === d.id);
    openForm('Edit task', 'renameTask', hidden('taskId', t.id) + input('Task name', 'title', `maxlength="80" required value="${esc(t.title)}"`) +
      '<p class="hint">Stopping a task keeps its past marks.</p>', 'Save',
      `<button type="button" class="btn red" data-act="stop-task" data-id="${esc(t.id)}">Stop task</button>`);
  },
  async 'stop-task'(d) { await change('stopTask', { taskId: d.id }); $('#dialog').close(); toast('Task stopped'); },

  'new-user'() {
    openForm('Create login', 'createUser', input('Name', 'name', 'maxlength="60" required autocomplete="off"') +
      input('Username', 'username', 'maxlength="30" required autocomplete="off" autocapitalize="none" spellcheck="false"') +
      input('Password', 'password', 'minlength="6" required autocomplete="off" autocapitalize="none" spellcheck="false"') +
      '<p class="hint">Share the username and password with the employee. They can change the password in Profile.</p>', 'Create login');
  },
  'edit-user'(d) {
    const u = data.users.find(x => x.id === d.id);
    $('#dialog').innerHTML = employeeEditor(u);
    $('#dialog').showModal();
    fillEditor(u); // not waited for, so the window opens at once
  },
  'editor-tab'(d) { showPart(d.panel); },
  'editor-ask'(d) {
    const id = esc($('.editor').dataset.user), off = d.ask === 'off', box = $('.editor .ask');
    box.innerHTML = `<p><b>${off ? 'Deactivate this login?' : 'Archive this employee?'}</b> Their open tasks stop and they are logged out.${off ? '' : ' They move to the Archived list.'} Past marks stay.</p>
      <button type="button" class="btn red" data-act="${off ? 'set-active' : 'archive-user'}" data-id="${id}" data-on="${off ? '' : '1'}">Yes, ${off ? 'deactivate' : 'archive'}</button><button type="button" class="btn" data-act="editor-keep">No</button>`;
    box.hidden = false;
    box.querySelector('.btn:not(.red)').focus();
  },
  'editor-keep'() { $('.editor .ask').hidden = true; },
  async 'archive-user'(d) {
    await change('archiveUser', { userId: d.id, archived: !!d.on });
    $('#dialog').close(); toast(d.on ? 'Employee archived' : 'Employee restored. Login is on');
  },
  async 'log-out-user'(d) {
    await api('logOutUser', { userId: d.id });
    await fillEditor(data.users.find(u => u.id === d.id));
  },
  async 'set-active'(d) {
    await change('setActive', { userId: d.id, active: !!d.on });
    $('#dialog').close(); toast(d.on ? 'Login is on' : 'Login is off');
  },
  'edit-name'() {
    openForm('Edit profile', 'changeName', input('Name', 'name', `maxlength="60" required autocomplete="name" value="${esc(data.me.name)}"`), 'Save',
      data.me.photo ? '<button type="button" class="btn red" data-act="remove-photo">Remove photo</button>' : '');
  },
  zoom(d) { zoomTo(crop.zoom + Number(d.by)); },
  async 'remove-photo'() { await change('changePhoto', { photo: '' }); $('#dialog').close(); toast('Photo removed'); },
  'edit-password'() {
    openForm('Change password', 'changePassword', `<input type="text" name="username" value="${esc(data.me.username)}" autocomplete="username" hidden>` +
      input('Current password', 'current', 'type="password" autocomplete="current-password" required') +
      input('New password', 'password', 'type="password" autocomplete="new-password" minlength="6" required') +
      '<p class="hint">Your other devices will be logged out.</p>', 'Change password');
  },
  'new-holiday'() {
    openForm('Add holiday', 'addHoliday', input('Date', 'date', 'type="date" required') + input('Name', 'name', 'maxlength="40" required placeholder="Pongal"'), 'Add holiday');
  },
  async 'remove-holiday'(d) { await change('removeHoliday', { date: d.date }); },

  async 'push-on'() {
    if (await Notification.requestPermission() !== 'granted') { $('#dialog').close(); await checkPush(); toast('Notifications are not allowed in this browser.'); return; }
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(data.pushKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const old = await reg.pushManager.getSubscription();
    if (old) await old.unsubscribe();
    let sub;
    try { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); }
    catch { throw new Error('This browser could not turn on notifications.'); }
    try { await api('subscribe', { endpoint: sub.endpoint }); }
    catch (e) { await sub.unsubscribe(); throw e; }
    $('#dialog').close(); await checkPush(); toast('Notifications are on');
  },
  async 'push-off'() {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (sub) { await api('unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    $('#dialog').close(); await checkPush(); toast('Notifications are off');
  },
  async logout() {
    let sub = null;
    if ('PushManager' in window) sub = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription();
    await api('logout', { endpoint: sub?.endpoint });
    await sub?.unsubscribe();
    ui.push = ui.push === 'on' ? 'off' : ui.push;
    signedOut();
  },
};

const SAVED = { addTask: 'Task added', renameTask: 'Task saved', createUser: 'Login created', saveUser: 'Employee saved', changePassword: 'Password changed', changeName: 'Name changed', changePhoto: 'Photo saved', saveSettings: 'Settings saved', addHoliday: 'Holiday added' };
async function submit(form) {
  const action = form.dataset.form, f = new FormData(form), args = Object.fromEntries(f);
  for (const many of ['userIds', 'weeklyOff']) if (form.querySelector(`[name=${many}]`)) args[many] = f.getAll(many);
  if (action === 'login') {
    const res = await request(action, { ...args, withState: true });
    token = res.data.token; store.set('token', token);
    if (res.state) accept(res.state, ++loadId); else { render(); await load(''); }
    return checkPush();
  }
  if (action === 'saveUser') ['active', 'buddy', 'remind', 'progress'].forEach(k => { args[k] = form.elements[k].checked; });
  if (action === 'changePhoto') args.photo = croppedPhoto();
  if (action === 'changePassword') { token = (await api(action, args)).token; store.set('token', token); }
  else await change(action, args);
  $('#dialog').close();
  toast(SAVED[action]);
}

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const quick = ['tick', 'cell', 'tab', 'day', 'person', 'back', 'close', 'type', 'view', 'filter', 'section', 'alerts', 'flip-theme', 'zoom', 'buddy-preview', 'cheer', 'grip', 'editor-tab', 'editor-ask', 'editor-keep'].includes(el.dataset.act);
  if (!quick) el.disabled = true;
  try { await ACTS[el.dataset.act]({ ...el.dataset }); }
  catch (err) {
    const error = $('#dialog').open && $('#dialog .error'); // a toast would be hidden behind the window
    if (error) error.textContent = err.message; else toast(err.message);
  }
  finally { if (!quick) el.disabled = false; }
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('g[data-act]')) {
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
});

/* ---------- Order of the tasks ---------- */

// Puts these tasks in this order, in the places they already take in the list.
function putInOrder(ids) {
  const by = new Map(data.tasks.map(t => [t.id, t])), next = ids.filter(id => by.has(id)), moving = new Set(next);
  let i = 0;
  data.tasks = data.tasks.map(t => moving.has(t.id) ? by.get(next[i++]) : t);
}
async function moveTask(id, steps, shown) {
  const task = data.tasks.find(t => t.id === id), from = shown.indexOf(id), moved = shown.filter(x => x !== id);
  moved.splice(from + steps, 0, id);
  const before = data.tasks.filter(t => !t.end && t.userId === task.userId && t.type === task.type).map(t => t.id);
  let i = 0;
  const ids = before.map(x => shown.includes(x) ? moved[i++] : x); // tasks hidden by a search keep their place
  const key = task.userId + task.type, user = token;
  const apply = order => { putInOrder(order); months = { [data.month]: data }; store.set('state', data); render(); };
  unsavedOrders[key] = ids; loadId++; saving++;
  apply(ids);
  const sent = tickQueue.then(() => api('reorderTasks', { userId: task.userId, type: task.type, taskIds: ids }));
  tickQueue = sent.catch(() => {});
  try { await sent; if (unsavedOrders[key] === ids) delete unsavedOrders[key]; }
  catch (e) {
    if (unsavedOrders[key] === ids) { delete unsavedOrders[key]; if (data && user === token) apply(before); }
    stale = true; // show what the sheet really has
    throw e;
  }
  finally { if (!--saving && stale && token) { stale = false; load().catch(() => {}); } }
}

// By the dots with a finger, by the whole row with a mouse.
let drag = null;
document.addEventListener('pointerdown', e => {
  const row = e.target.closest?.('.task:has(.grip)');
  if (!row || drag || e.button || !e.isPrimary) return;
  if (!e.target.closest('.grip') && (e.pointerType !== 'mouse' || e.target.closest('button'))) return;
  const rows = [...row.parentNode.children].filter(r => r.dataset.user === row.dataset.user), from = rows.indexOf(row);
  drag = { row, rows, from, to: from, pointer: e.pointerId, y: e.clientY, start: e.clientY + scrollY, moving: false,
    boxes: rows.map(r => { const b = r.getBoundingClientRect(); return { top: b.top + scrollY, height: b.height }; }) };
});
document.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.pointer) return;
  drag.y = e.clientY;
  if (!drag.moving) {
    if (Math.abs(drag.y + scrollY - drag.start) < 5) return;
    drag.moving = true;
    drag.row.classList.add('dragging');
    drag.row.parentNode.classList.add('sorting');
    drag.row.setPointerCapture(e.pointerId);
    requestAnimationFrame(scrollWhileDragging);
  }
  placeDragged();
});
function placeDragged() {
  const { rows, boxes, from } = drag, me = boxes[from], last = boxes.at(-1);
  const top = Math.max(boxes[0].top, Math.min(last.top + last.height - me.height, me.top + drag.y + scrollY - drag.start));
  const middle = b => b.top + b.height / 2;
  let to = from;
  while (to < rows.length - 1 && top + me.height > middle(boxes[to + 1])) to++;
  while (to > 0 && top < middle(boxes[to - 1])) to--;
  drag.to = to;
  rows.forEach((r, i) => {
    const by = i === from ? top - me.top : i > from && i <= to ? -me.height : i < from && i >= to ? me.height : 0;
    r.style.transform = by ? `translateY(${by}px)` : '';
  });
}
// Near the top or bottom edge the page moves along, for long lists.
function scrollWhileDragging() {
  if (!drag?.moving) return;
  const edge = 90, below = drag.y - (innerHeight - edge), above = edge - drag.y, before = scrollY;
  if (below > 0 || above > 0) scrollBy(0, below > 0 ? Math.min(14, below / 5) : -Math.min(14, above / 5));
  if (scrollY !== before) placeDragged();
  requestAnimationFrame(scrollWhileDragging);
}
function endDrag(keep) {
  const { row, rows, from, to, moving, late } = drag;
  drag = null;
  if (!moving) return late ? render() : undefined;
  rows.forEach(r => { r.style.transform = ''; });
  row.classList.remove('dragging'); row.parentNode.classList.remove('sorting');
  if (keep && to !== from) moveTask(row.dataset.id, to - from, rows.map(r => r.dataset.id)).catch(err => toast(err.message));
  else if (late) render();
}
document.addEventListener('pointerup', e => { if (e.pointerId === drag?.pointer) endDrag(true); });
document.addEventListener('pointercancel', e => { if (e.pointerId === drag?.pointer) endDrag(false); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && drag) return endDrag(false);
  const steps = { ArrowUp: -1, ArrowDown: 1 }[e.key], row = steps && !drag && e.target.closest?.('.grip')?.closest('.task');
  if (!row) return;
  e.preventDefault();
  const shown = [...row.parentNode.children].filter(r => r.dataset.user === row.dataset.user).map(r => r.dataset.id), place = shown.indexOf(row.dataset.id) + steps;
  if (place < 0 || place >= shown.length) return;
  moveTask(row.dataset.id, steps, shown).catch(err => toast(err.message));
  toast(`Place ${place + 1} of ${shown.length}`);
});
document.addEventListener('change', e => {
  const { name, value } = e.target;
  if (name === 'theme') Theme.set(value);
  if (name === 'role') {
    $('.editor .can').dataset.role = value;
    if ($('#role-note')) $('#role-note').hidden = value === 'employee';
  }
  if (name === 'buddy' && e.target.closest('#buddy-settings')) { Buddy.set(value, e.target.checked); $('#buddy-settings').outerHTML = buddyPanel(); $(`[name=buddy][value=${value}]`).focus(); }
  if (name === 'buddy-level') Buddy.set('level', value);
  if (name === 'sort') { prefs.sort = value; store.set('prefs', prefs); render(); }
  if (name === 'view') { prefs.view = value; store.set('prefs', prefs); }
  if (e.target.matches('.photo-input') && e.target.files[0]) {
    const badge = e.target.closest('label'), error = e.target.closest('form')?.querySelector('.error');
    badge.classList.add('saving');
    openPhoto(e.target.files[0]).catch(err => { if (error) error.textContent = err.message; else toast(err.message); }).finally(() => badge.classList.remove('saving'));
    e.target.value = '';
  }
  if (name === 'show') { ui.show = value; render(); }
});
document.addEventListener('input', e => {
  if (e.target.id === 'zoom') zoomTo(Number(e.target.value));
  if (e.target.id !== 'task-search') return;
  ui.search = e.target.value;
  $('#task-results').innerHTML = isStaff() ? taskResults() : myResults();
});
// A field with a mistake may be in a part that is not open.
document.addEventListener('invalid', e => {
  const part = e.target.closest('.editor [data-part]');
  if (part?.hidden && e.target === part.closest('form').querySelector(':invalid:not(fieldset)')) showPart(part.dataset.part);
}, true);
document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, button = form.querySelector('.btn:not([type=button])'), error = form.querySelector('.error');
  button.disabled = true; button.classList.add('busy'); error.textContent = '';
  try { await submit(form); }
  catch (err) { if (error.isConnected) error.textContent = err.message; else toast(err.message); }
  finally { button.disabled = false; button.classList.remove('busy'); }
});
// Fresh data (and the new date) when the app is opened again.
document.addEventListener('visibilitychange', () => {
  const typing = $('#dialog').open || document.activeElement?.matches('input, select');
  if (!document.hidden && token && !saving && !typing && Date.now() - loadedAt > 60000) load().catch(() => {});
});

// The greeting follows the clock while the app stays open.
setInterval(() => { const el = $('#greeting'); if (el && el.textContent !== greeting()) el.textContent = greeting(); }, 30000);

async function checkPush() {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) ui.push = 'none';
  else if (Notification.permission === 'denied') ui.push = 'blocked';
  else ui.push = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ? 'on' : 'off';
  if (data && ui.tab === 'profile') render();
}

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // A new version was saved in the background: switch now if nothing is in progress.
  navigator.serviceWorker.addEventListener('message', e => {
    if (e.data === 'progress' && token && !saving && !$('#dialog').open && !document.activeElement?.matches('input, select')) return load().catch(() => {});
    if (e.data !== 'updated') return;
    if (saving || $('#dialog').open || document.activeElement?.matches('input, select, textarea')) toast('New version ready. Reopen the app to use it.');
    else location.reload();
  });
}
if (token) {
  const saved = store.get('state');
  if (saved) useData(saved);
  load('').catch(err => { if (token) { toast(err.message); if (!data) $('main').innerHTML = `${empty(esc(err.message))}<button class="btn" onclick="location.reload()">Try again</button>`; } });
}
render();
checkPush();

// PASSWORD_VISIBILITY_V1
(function () {
  const eye = `<svg viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.7"
    stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true">
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/>
    <circle cx="12" cy="12" r="3"/>
  </svg>`;

  const eyeOff = `<svg viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="1.7"
    stroke-linecap="round" stroke-linejoin="round"
    aria-hidden="true">
    <path d="M3 3l18 18"/>
    <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/>
    <path d="M9.9 5.2A11 11 0 0 1 12 5c6.5 0 10 7 10 7a17 17 0 0 1-2 3"/>
    <path d="M6.5 6.5C3.6 8.5 2 12 2 12s3.5 7 10 7a10 10 0 0 0 5.5-1.5"/>
  </svg>`;

  function enhancePasswords() {
    document.querySelectorAll("input[type=password]").forEach(input => {
      if (input.closest(".password-control")) return;

      const wrapper = document.createElement("span");
      wrapper.className = "password-control";

      input.parentNode.insertBefore(wrapper, input);
      wrapper.appendChild(input);

      const toggle = document.createElement("button");
      toggle.type = "button";
      toggle.className = "password-toggle";
      toggle.setAttribute("aria-label", "Show password");
      toggle.setAttribute("aria-pressed", "false");
      toggle.title = "Show password";
      toggle.innerHTML = eye;

      toggle.addEventListener("click", () => {
        const visible = input.type === "password";
        input.type = visible ? "text" : "password";

        const label = visible ? "Hide password" : "Show password";

        toggle.setAttribute("aria-label", label);
        toggle.setAttribute("aria-pressed", String(visible));
        toggle.title = label;
        toggle.innerHTML = visible ? eyeOff : eye;
      });

      wrapper.appendChild(toggle);

      if (input.form) {
        input.form.addEventListener("reset", () => {
          input.type = "password";
          toggle.innerHTML = eye;
          toggle.title = "Show password";
          toggle.setAttribute("aria-label", "Show password");
          toggle.setAttribute("aria-pressed", "false");
        });
      }
    });
  }

  const observer = new MutationObserver(enhancePasswords);

  observer.observe(document.body, {
    childList: true,
    subtree: true
  });

  enhancePasswords();
})();
// END_PASSWORD_VISIBILITY_V1
