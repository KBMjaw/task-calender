'use strict';
const $ = s => document.querySelector(s);
const esc = v => String(v).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const TYPES = ['daily', 'weekly', 'monthly'];
const NAMES = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };
const STATES = { done: 'Done', pending: 'Pending', late: 'Overdue, mark today', missed: 'Missed', off: 'Leave', future: 'Not yet' };
const MARKS = { done: '✓', late: '!', missed: '✕' };
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const store = {
  get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
};
let token = store.get('token');
let data = null, done = {};
const ui = { tab: '', month: '', day: '', person: '', push: 'off' };

/* ---------- Server ---------- */

async function api(action, args = {}) {
  let res;
  try {
    // A plain string body keeps this a "simple" request, which Apps Script needs.
    res = await (await fetch(API_URL, { method: 'POST', body: JSON.stringify({ ...args, action, token }) })).json();
  } catch { throw new Error('No connection. Check your internet and try again.'); }
  if (res.ok) return res.data;
  if (res.code === 'auth' && token) signedOut();
  throw new Error(res.error);
}
function signedOut() {
  token = null; data = null;
  localStorage.clear();
  Object.assign(ui, { tab: '', month: '', day: '', person: '' });
  $('#dialog').close();
  render();
}
function useData(d) {
  data = d;
  done = Object.fromEntries(d.done.map(k => [k, true]));
  ui.month = d.month;
  if (!ui.tab) ui.tab = isAdmin() ? 'team' : 'today';
  if (!ui.day.startsWith(d.month)) ui.day = d.today.startsWith(d.month) ? d.today : d.month + '-01';
}
let loadId = 0, loadedAt = 0, saving = 0, stale = false, tickQueue = Promise.resolve();
async function load(month = ui.month) {
  const id = ++loadId, user = token;
  const d = await api('state', { month });
  if (user !== token) return;
  // An answer older than a newer request or tick is dropped; ticks reload after.
  if (id !== loadId) { stale = saving > 0; return; }
  loadedAt = Date.now();
  store.set('state', d);
  useData(d);
  render();
}
const isAdmin = () => data.me.role === 'admin';

/* ---------- Shared pieces ---------- */

const show = (date, options) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
const longDate = d => show(d, { weekday: 'short', day: 'numeric', month: 'short' });
const monthName = m => show(m + '-01', { month: 'long', year: 'numeric' });
const tasksOf = userId => data.tasks.filter(t => t.userId === userId);
const statusOf = (t, p) => Logic.status(t, p, !!done[Logic.key(t.id, p)], data.today, data.settings);
const canTick = (t, p) => Logic.canTick(t, p, data.today, data.settings, isAdmin());
const percent = ([a, b]) => (b ? Math.round(a / b * 100) + '%' : '–');
const title = (text, side = '') => `<div class="title"><h2>${text}</h2><span>${side}</span></div>`;
const empty = text => `<p class="empty">${text}</p>`;

function tickRow(t, period, note = '') {
  const s = statusOf(t, period);
  return `<li><button class="tick s-${s}" data-act="tick" data-task="${esc(t.id)}" data-period="${period}"
    aria-pressed="${s === 'done'}" ${canTick(t, period) ? '' : 'disabled'}>
    <span class="box" aria-hidden="true">${MARKS[s] || ''}</span>
    <span class="name">${esc(t.title)}${note ? `<small>${note}</small>` : ''}</span>
    <span class="state">${STATES[s]}</span></button></li>`;
}

/* ---------- Employee: today ---------- */

function todayPage() {
  const tasks = tasksOf(data.me.id), today = data.today, yesterday = Logic.addDays(today, -1);
  const late = [];
  tasks.forEach(t => {
    const prev = Logic.periodOf(t.type, yesterday);
    if (prev === Logic.periodOf(t.type, today)) return;
    const wasLate = Logic.status(t, prev, false, today, data.settings) === 'late';
    if (wasLate && (!done[Logic.key(t.id, prev)] || ui.ticked?.has(Logic.key(t.id, prev)))) late.push([t, prev]);
  });
  const open = late.filter(([t, p]) => statusOf(t, p) === 'late').length;
  const parts = TYPES.map(type => {
    const period = Logic.periodOf(type, today);
    const list = tasks.filter(t => t.type === type && Logic.applies(t, period));
    const off = !Logic.lastWorkingDay(type, period, data.settings);
    const count = list.filter(t => statusOf(t, period) === 'done').length;
    const due = type === 'daily' ? '' : `Finish by ${longDate(Logic.lastWorkingDay(type, period, data.settings) || Logic.periodEnd(type, period))}`;
    return `<section>${title(NAMES[type], list.length && !off ? `${count} of ${list.length} done` : '')}
      ${off ? empty(type === 'daily' ? `Leave today${data.settings.holidays[today] ? ': ' + esc(data.settings.holidays[today]) : ''}.` : 'On leave for this whole period.')
        : list.length ? `<ul class="rows">${list.map(t => tickRow(t, period, due)).join('')}</ul>` : empty(`No ${type} tasks given.`)}</section>`;
  }).join('');
  return `${open ? `<p class="note"><b>${open} overdue.</b> Today is the last day to mark ${open === 1 ? 'it' : 'them'}.</p>` : ''}
    ${late.length ? `<section>${title('Overdue')}<ul class="rows">${late.map(([t, p]) =>
      tickRow(t, p, t.type === 'daily' ? longDate(p) : `${NAMES[t.type]}, ended ${longDate(yesterday)}`)).join('')}</ul></section>` : ''}${parts}`;
}

/* ---------- Tracker ---------- */

const C = 500, OUTER = 497, BAND = 44, INNER = 150;
function point(r, a) { return `${(C + r * Math.sin(a)).toFixed(2)} ${(C - r * Math.cos(a)).toFixed(2)}`; }
function sector(r1, r2, a1, a2) {
  return `M${point(r2, a1)}A${r2} ${r2} 0 0 1 ${point(r2, a2)}L${point(r1, a2)}A${r1} ${r1} 0 0 0 ${point(r1, a1)}Z`;
}

function wheel(tasks, days, score) {
  const rings = Math.max(10, tasks.length), edge = OUTER - BAND, step = (edge - INNER) / rings;
  const size = Math.min(24, step * 0.78), limit = Math.floor(440 / (size * 0.53));
  const turn = Math.PI * 1.5 / days.length;
  let names = '';
  for (let i = 0; i < rings; i++) {
    const y = C - edge + step * i, t = tasks[i];
    names += `<line class="line" x1="4" x2="${C}" y1="${y + step}" y2="${y + step}"/>
      <text x="8" y="${y + step * 0.74}" font-size="${size}"><tspan font-weight="700">${i + 1}</tspan>${t
        ? `<tspan x="46">${esc(t.title.length > limit ? t.title.slice(0, limit - 1) + '…' : t.title)}</tspan><title>${esc(t.title)}</title>` : ''}</text>`;
  }
  const wedges = days.map((d, i) => {
    const a1 = turn * i, a2 = a1 + turn, mid = (a1 + a2) / 2, r = OUTER - BAND / 2;
    let cells = '', count = 0, due = 0;
    for (let j = 0; j < rings; j++) {
      const s = tasks[j] ? statusOf(tasks[j], d) : Logic.isOff(d, data.settings) ? 'off' : 'none';
      if (tasks[j] && s !== 'none' && s !== 'off') { due++; if (s === 'done') count++; }
      cells += `<path class="cell c-${s}" d="${sector(edge - step * (j + 1), edge - step * j, a1, a2)}"/>`;
    }
    const [x, y] = point(r, mid).split(' ');
    return `<g class="day${d === ui.day ? ' sel' : ''}" data-act="day" data-day="${d}" role="button" tabindex="0"
      aria-pressed="${d === ui.day}" aria-label="${longDate(d)}${d === data.today ? ', today' : ''}: ${due ? `${count} of ${due} done` : 'nothing due'}">
      <path class="band" d="${sector(edge, OUTER, a1, a2)}"/>${cells}
      <text class="label${d === data.today ? ' today' : ''}" x="${x}" y="${y}">${i + 1}</text></g>`;
  }).join('');
  return `<svg class="wheel" viewBox="0 0 1000 1000" role="group" aria-label="Daily tasks, one ring per task and one slice per day">
    <rect class="band" x="4" y="${C - OUTER}" width="${C - 4}" height="${BAND}"/>${names}${wedges}
    <text x="20" y="428" font-size="70" style="font-family:Playball,cursive">Daily</text>
    <rect x="8" y="452" width="322" height="8" fill="#ffd51c"/>
    <text x="${C}" y="${C - 4}" text-anchor="middle" font-size="68" font-weight="700">${percent(score.daily)}</text>
    <text x="${C}" y="${C + 36}" text-anchor="middle" font-size="25" fill="#64605a">daily done</text></svg>`;
}

function periodGrid(type, tasks) {
  const periods = Logic.periodsIn(type, ui.month);
  if (!tasks.length) return empty(`No ${type} tasks this month.`);
  const head = type === 'weekly' ? `<thead><tr><td style="border:0;width:auto"></td>${periods.map((p, i) =>
    `<th scope="col" title="From ${longDate(p)}">W${i + 1}</th>`).join('')}</tr></thead>` : '';
  return `<table class="grid">${head}<tbody>${tasks.map(t => `<tr><th scope="row">${esc(t.title)}</th>${periods.map((p, i) => {
    const s = statusOf(t, p);
    return `<td class="c-${s}"><button data-act="tick" data-task="${esc(t.id)}" data-period="${p}" ${canTick(t, p) ? '' : 'disabled'}
      aria-pressed="${s === 'done'}" aria-label="${esc(t.title)}, ${type === 'weekly' ? `week ${i + 1}` : monthName(ui.month)}: ${STATES[s] || 'Not given'}">${MARKS[s] || ''}</button></td>`;
  }).join('')}</tr>`).join('')}</tbody></table>`;
}

function tracker(userId) {
  const all = tasksOf(userId), days = Logic.daysOfMonth(ui.month);
  const inMonth = type => all.filter(t => t.type === type &&
    Logic.periodsIn(type, ui.month).some(p => Logic.applies(t, p) || done[Logic.key(t.id, p)]));
  const daily = inMonth('daily'), score = Logic.score(all, done, ui.month, data.today, data.settings);
  const due = daily.filter(t => Logic.applies(t, ui.day));
  const holiday = data.settings.holidays[ui.day];
  return `<div class="month"><button class="btn small" data-act="month" data-step="-1" aria-label="Previous month">‹</button>
      <b>${monthName(ui.month)}</b>
      <button class="btn small" data-act="month" data-step="1" aria-label="Next month">›</button></div>
    <p class="hint" style="text-align:center">Overall <b>${percent(score.all)}</b>, ${score.all[0]} of ${score.all[1]} done</p>
    <div class="sheet"><div class="wheel-box">${wheel(daily, days, score)}
      <p class="key">${[['done', 'Done'], ['pending', 'Pending'], ['missed', 'Overdue or missed'], ['off', 'Leave']].map(([c, n]) =>
        `<span><i style="background:var(--${c})"></i>${n}</span>`).join('')}</p>
      <section style="margin-top:24px">${title(longDate(ui.day), holiday ? esc(holiday) : Logic.isOff(ui.day, data.settings) ? 'Leave' : '')}
        ${due.length ? `<ul class="rows">${due.map(t => tickRow(t, ui.day)).join('')}</ul>` : empty('No daily tasks on this day.')}</section></div>
      <section>${title('Weekly', percent(score.weekly))}${periodGrid('weekly', inMonth('weekly'))}</section>
      <section>${title('Monthly', percent(score.monthly))}${periodGrid('monthly', inMonth('monthly'))}</section></div>`;
}

/* ---------- Admin ---------- */

const activeUsers = () => data.users.filter(u => u.active).sort((a, b) => a.name.localeCompare(b.name));

function teamPage() {
  if (ui.person) {
    const u = data.users.find(x => x.id === ui.person);
    return `<div class="month"><button class="btn small" data-act="back">‹ Team</button><b>${esc(u.name)}</b><span></span></div>${tracker(u.id)}`;
  }
  const month = data.today.slice(0, 7), users = activeUsers();
  return `<section>${title('Team', monthName(month))}
    ${users.length ? `<ul class="rows">${users.map(u => {
      const tasks = tasksOf(u.id), s = Logic.score(tasks, done, month, data.today, data.settings);
      const today = tasks.filter(t => t.type === 'daily').map(t => statusOf(t, data.today)).filter(x => x === 'done' || x === 'pending');
      const count = today.filter(x => x === 'done').length;
      return `<li><button class="row" data-act="person" data-id="${esc(u.id)}"><span>${esc(u.name)}
        <small>${today.length ? `Today ${count} of ${today.length} done` : 'Nothing due today'}</small></span>
        <span class="num"><b>${percent(s.all)}</b><small class="${s.missed ? 'red' : ''}">${s.missed} missed</small></span></button></li>`;
    }).join('')}</ul>` : empty('No employees yet. Create their logins in Settings.')}</section>`;
}

function tasksPage() {
  const users = activeUsers();
  return `<section>${title('Tasks')}
      ${users.length ? '<div class="btns"><button class="btn main" data-act="new-task">Add task</button></div>' : empty('Create an employee login in Settings first.')}</section>
    ${users.map(u => {
      const list = tasksOf(u.id).filter(t => !t.end).sort((a, b) => TYPES.indexOf(a.type) - TYPES.indexOf(b.type));
      return `<section>${title(esc(u.name), `${list.length} tasks`)}${list.length ? `<ul class="rows">${list.map(t =>
        `<li class="row"><span>${esc(t.title)}<small>${NAMES[t.type]}</small></span>
          <button class="btn small" data-act="edit-task" data-id="${esc(t.id)}" aria-label="Edit ${esc(t.title)}">Edit</button></li>`).join('')}</ul>` : empty('No tasks given.')}</section>`;
    }).join('')}`;
}

function settingsPage() {
  const s = data.settings, users = data.users.slice().sort((a, b) => b.active - a.active || a.name.localeCompare(b.name));
  const holidays = Object.keys(s.holidays).sort().filter(d => d >= data.today.slice(0, 4));
  const hour = h => `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`;
  return `<section>${title('Employees')}
      ${users.length ? `<ul class="rows">${users.map(u => `<li class="row"><span>${esc(u.name)}<small>${esc(u.username)}${u.active ? '' : ', login off'}</small></span>
        <button class="btn small" data-act="edit-user" data-id="${esc(u.id)}" aria-label="Edit ${esc(u.name)}">Edit</button></li>`).join('')}</ul>` : empty('No employees yet.')}
      <div class="btns"><button class="btn main" data-act="new-user">Create login</button></div></section>
    <section>${title('Working days')}
      <form data-form="saveSettings"><fieldset><legend>Weekly leave</legend><div class="checks">${DAYS.map((d, i) =>
        `<label><input type="checkbox" name="weeklyOff" value="${i}" ${s.weeklyOff.includes(i) ? 'checked' : ''}>${d}</label>`).join('')}</div></fieldset>
        <label class="field">Send reminder at<select name="reminderHour">${Array.from({ length: 24 }, (_, h) =>
          `<option value="${h}" ${h === s.reminderHour ? 'selected' : ''}>${hour(h)}</option>`).join('')}</select></label>
        <p class="hint">Changing weekly leave also changes how past days are counted.</p>
        <p class="error" role="alert"></p><button class="btn main">Save</button></form></section>
    <section>${title('Holidays')}
      ${holidays.length ? `<ul class="rows">${holidays.map(d => `<li class="row"><span>${esc(s.holidays[d])}<small>${show(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</small></span>
        <button class="btn small" data-act="remove-holiday" data-date="${d}" aria-label="Remove ${esc(s.holidays[d])}">Remove</button></li>`).join('')}</ul>` : empty('No holidays added.')}
      <div class="btns"><button class="btn" data-act="new-holiday">Add holiday</button></div></section>`;
}

/* ---------- Profile and login ---------- */

function profilePage() {
  const push = {
    on: '<p class="hint">Reminders are on for this phone.</p><button class="btn" data-act="push-off">Turn off reminders</button>',
    off: '<p class="hint">Get a message when tasks are still pending.</p><button class="btn main" data-act="push-on">Turn on reminders</button>',
    blocked: '<p class="hint">Notifications are blocked. Allow them for this site in your browser settings, then reopen the app.</p>',
    none: '<p class="hint">Reminders need the installed app. On iPhone: open in Safari, tap Share, then Add to Home Screen, and open it from there.</p>',
  }[ui.push];
  return `<section>${title(esc(data.me.name))}<p class="hint">Username: ${esc(data.me.username)}</p></section>
    ${isAdmin() ? '' : `<section>${title('Reminders')}${push}</section>`}
    <section>${title('Password')}<form data-form="changePassword">
      <input type="text" name="username" value="${esc(data.me.username)}" autocomplete="username" hidden>
      <label class="field">Current password<input type="password" name="current" autocomplete="current-password" required></label>
      <label class="field">New password<input type="password" name="password" autocomplete="new-password" minlength="6" required></label>
      <p class="error" role="alert"></p><button class="btn">Change password</button></form></section>
    <button class="btn" data-act="logout">Log out</button>`;
}

const mast = side => `<header class="mast"><div class="mast-in"><h1>Task Tracker</h1><p>${side}</p></div></header>`;

function loginPage() {
  return `${mast('')}<main><div class="login">${API_URL ? `${title('Log in')}<form data-form="login">
    <label class="field">Username<input name="username" autocomplete="username" autocapitalize="none" spellcheck="false" required></label>
    <label class="field">Password<input type="password" name="password" autocomplete="current-password" required></label>
    <p class="error" role="alert"></p><button class="btn main">Log in</button></form>
    <p class="hint">No login or forgot your password? Ask your admin.</p>`
    : `${title('Almost ready')}<p>Add your Apps Script address to <code>docs/config.js</code>. The steps are in the README.</p>`}</div></main>`;
}

function render() {
  if (!token) { $('#app').innerHTML = loginPage(); return; }
  if (!data) { $('#app').innerHTML = `${mast('')}<main>${empty('Loading…')}</main>`; return; }
  const tabs = isAdmin() ? { team: 'Team', tasks: 'Tasks', settings: 'Settings', profile: 'Profile' }
    : { today: 'Today', tracker: 'Tracker', profile: 'Profile' };
  const page = { today: todayPage, tracker: () => tracker(data.me.id), team: teamPage, tasks: tasksPage, settings: settingsPage, profile: profilePage }[ui.tab];
  const wide = ui.tab === 'tracker' || (ui.tab === 'team' && ui.person);
  const focus = document.activeElement?.closest?.('#app [data-act]');
  const selector = focus && '[data-act]' + Object.entries(focus.dataset).map(([k, v]) => `[data-${k}="${CSS.escape(v)}"]`).join('');
  $('#app').innerHTML = `${mast(`<b>${esc(data.me.name)}</b>${longDate(data.today)}`)}
    <nav>${Object.entries(tabs).map(([k, v]) => `<button data-act="tab" data-tab="${k}" ${k === ui.tab ? 'aria-current="page"' : ''}>${v}</button>`).join('')}</nav>
    <main class="${wide ? '' : 'narrow'}">${page()}</main>`;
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

const ACTS = {
  tab(d) { ui.tab = d.tab; ui.person = ''; render(); scrollTo(0, 0); if (ui.month !== data.today.slice(0, 7)) return load(''); },
  day(d) { ui.day = d.day; render(); },
  month(d) { return load(Logic.addMonths(ui.month, Number(d.step))); },
  person(d) { ui.person = d.id; render(); scrollTo(0, 0); },
  back() { ui.person = ''; render(); if (ui.month !== data.today.slice(0, 7)) return load(''); },
  close() { $('#dialog').close(); },

  async tick(d) {
    const key = Logic.key(d.task, d.period), next = !done[key];
    const apply = on => { if (on) done[key] = true; else delete done[key]; data.done = Object.keys(done); store.set('state', data); render(); };
    (ui.ticked ??= new Set()).add(key); // keeps an overdue row visible so it can be undone
    loadId++; saving++;
    apply(next);
    // One at a time, so quick repeated taps reach the sheet in order.
    const sent = tickQueue.then(() => api('tick', { taskId: d.task, period: d.period, done: next }));
    tickQueue = sent.catch(() => {});
    try { await sent; }
    catch (e) { if (data) apply(!next); throw e; }
    finally { if (!--saving && stale && token) { stale = false; load().catch(() => {}); } }
  },

  'new-task'() {
    openForm('Add task', 'addTask', `${input('Task name', 'title', 'maxlength="80" required')}
      <fieldset><legend>Repeat</legend><div class="checks">${TYPES.map((t, i) =>
        `<label><input type="radio" name="type" value="${t}" ${i ? '' : 'checked'}>${NAMES[t]}</label>`).join('')}</div></fieldset>
      <fieldset><legend>Give to</legend><div class="checks">${activeUsers().map(u =>
        `<label><input type="checkbox" name="userIds" value="${esc(u.id)}">${esc(u.name)}</label>`).join('')}</div></fieldset>`, 'Add task');
  },
  'edit-task'(d) {
    const t = data.tasks.find(x => x.id === d.id);
    openForm('Edit task', 'renameTask', hidden('taskId', t.id) + input('Task name', 'title', `maxlength="80" required value="${esc(t.title)}"`) +
      '<p class="hint">Stopping a task keeps its past marks.</p>', 'Save',
      `<button type="button" class="btn red" data-act="stop-task" data-id="${esc(t.id)}">Stop task</button>`);
  },
  async 'stop-task'(d) { await api('stopTask', { taskId: d.id }); $('#dialog').close(); toast('Task stopped'); await load(); },

  'new-user'() {
    openForm('Create login', 'createUser', input('Name', 'name', 'maxlength="60" required autocomplete="off"') +
      input('Username', 'username', 'maxlength="30" required autocomplete="off" autocapitalize="none" spellcheck="false"') +
      input('Password', 'password', 'minlength="6" required autocomplete="off" autocapitalize="none" spellcheck="false"') +
      '<p class="hint">Share the username and password with the employee. They can change the password in Profile.</p>', 'Create login');
  },
  'edit-user'(d) {
    const u = data.users.find(x => x.id === d.id);
    openForm(esc(u.name), 'resetPassword', hidden('userId', u.id) + (u.active
      ? input('New password', 'password', 'minlength="6" required autocomplete="off" autocapitalize="none" spellcheck="false"') +
        '<p class="hint">Turning the login off also stops all tasks of this employee. Past marks stay.</p>'
      : input('New password', 'password', 'minlength="6" required autocomplete="off"')), 'Set password',
      `<button type="button" class="btn ${u.active ? 'red' : ''}" data-act="set-active" data-id="${esc(u.id)}" data-on="${u.active ? '' : '1'}">${u.active ? 'Turn login off' : 'Turn login on'}</button>`);
  },
  async 'set-active'(d) {
    await api('setActive', { userId: d.id, active: !!d.on });
    $('#dialog').close(); toast(d.on ? 'Login is on' : 'Login is off'); await load();
  },
  'new-holiday'() {
    openForm('Add holiday', 'addHoliday', input('Date', 'date', 'type="date" required') + input('Name', 'name', 'maxlength="40" required placeholder="Pongal"'), 'Add holiday');
  },
  async 'remove-holiday'(d) { await api('removeHoliday', { date: d.date }); await load(); },

  async 'push-on'() {
    if (await Notification.requestPermission() !== 'granted') { await checkPush(); return; }
    const reg = await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(data.pushKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    const old = await reg.pushManager.getSubscription();
    if (old) await old.unsubscribe();
    let sub;
    try { sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }); }
    catch { throw new Error('This browser could not turn on reminders.'); }
    try { await api('subscribe', { endpoint: sub.endpoint }); }
    catch (e) { await sub.unsubscribe(); throw e; }
    await checkPush(); toast('Reminders are on');
  },
  async 'push-off'() {
    const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
    if (sub) { await api('unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    await checkPush();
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

const SAVED = { addTask: 'Task added', renameTask: 'Task saved', createUser: 'Login created', resetPassword: 'Password changed', saveSettings: 'Settings saved', addHoliday: 'Holiday added' };
async function submit(form) {
  const action = form.dataset.form, f = new FormData(form), args = Object.fromEntries(f);
  for (const many of ['userIds', 'weeklyOff']) if (form.querySelector(`[name=${many}]`)) args[many] = f.getAll(many);
  const result = await api(action, args);
  if (action === 'login') { token = result.token; store.set('token', token); render(); await load(''); return checkPush(); }
  if (action === 'changePassword') { token = result.token; store.set('token', token); form.reset(); return toast('Password changed'); }
  $('#dialog').close();
  toast(SAVED[action]);
  await load();
}

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const quick = ['tick', 'tab', 'day', 'person', 'back', 'close'].includes(el.dataset.act);
  if (!quick) el.disabled = true;
  try { await ACTS[el.dataset.act]({ ...el.dataset }); }
  catch (err) { toast(err.message); }
  finally { if (!quick) el.disabled = false; }
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('g[data-act]')) {
    e.preventDefault();
    e.target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }
});
document.addEventListener('submit', async e => {
  e.preventDefault();
  const form = e.target, button = form.querySelector('.btn:not([type=button])'), error = form.querySelector('.error');
  button.disabled = true; error.textContent = '';
  try { await submit(form); }
  catch (err) { if (error.isConnected) error.textContent = err.message; else toast(err.message); }
  finally { button.disabled = false; }
});
// Fresh data (and the new date) when the app is opened again.
document.addEventListener('visibilitychange', () => {
  const typing = $('#dialog').open || document.activeElement?.matches('input, select');
  if (!document.hidden && token && !saving && !typing && Date.now() - loadedAt > 60000) load().catch(() => {});
});

async function checkPush() {
  if (!('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window)) ui.push = 'none';
  else if (Notification.permission === 'denied') ui.push = 'blocked';
  else ui.push = await (await navigator.serviceWorker.getRegistration())?.pushManager.getSubscription() ? 'on' : 'off';
  if (data && ui.tab === 'profile') render();
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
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
