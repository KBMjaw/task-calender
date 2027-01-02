const test = require('node:test'), assert = require('node:assert'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const Logic = require('../docs/logic');
const createBackend = require('../dev/gas-mock');
const { bundle } = require('../dev/build');

const settings = { weeklyOff: [0], holidays: {} };
const ok = r => { assert.ok(r.ok, r.error); return r.data; };

function office() {
  const b = createBackend();
  b.setNow('2026-12-01T05:00:00Z'); // Tuesday 10:30 in India
  b.context.setup();
  const password = b.logs[0].match(/Password: (\S+)/)[1];
  const admin = ok(b.call('login', { username: 'admin', password })).token;
  for (const username of ['priya', 'ravi']) ok(b.call('createUser', { name: username, username, password: 'secret1' }, admin));
  const users = ok(b.call('state', {}, admin)).users;
  const priya = ok(b.call('login', { username: 'Priya ', password: 'secret1' })).token;
  const ravi = ok(b.call('login', { username: 'ravi', password: 'secret1' })).token;
  const add = (title, type) => {
    ok(b.call('addTask', { title, type, userIds: [users[0].id] }, admin));
    return ok(b.call('state', {}, admin)).tasks.at(-1).id;
  };
  const tick = (taskId, period, token = priya, done = true) => b.call('tick', { taskId, period, done }, token);
  return { b, admin, priya, ravi, users, add, tick };
}

test('apps-script/Code.gs is up to date', () => {
  assert.equal(fs.readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8'), bundle());
});

test('every week belongs to exactly one month', () => {
  const weeks = [];
  for (let m = '2024-01'; m < '2032-01'; m = Logic.addMonths(m, 1)) {
    const w = Logic.weeksOfMonth(m);
    assert.ok(w.length === 4 || w.length === 5);
    weeks.push(...w);
  }
  weeks.slice(1).forEach((w, i) => assert.equal(w, Logic.addDays(weeks[i], 7)));
});

test('status: grace day, lock, leave and stopped tasks', () => {
  const t = { type: 'daily', start: '2026-12-01', end: '' };
  const s = (p, today, set = settings) => Logic.status(t, p, false, today, set);
  assert.equal(s('2026-12-02', '2026-12-02'), 'pending');
  assert.equal(s('2026-12-02', '2026-12-03'), 'late');
  assert.equal(s('2026-12-02', '2026-12-04'), 'missed');
  assert.equal(s('2026-12-06', '2026-12-10'), 'off');
  assert.equal(s('2026-12-08', '2026-12-10', { ...settings, holidays: { '2026-12-08': 'x' } }), 'off');
  assert.equal(s('2026-11-30', '2026-12-10'), 'none');
  assert.equal(Logic.status({ ...t, end: '2026-12-02' }, '2026-12-03', false, '2026-12-05', settings), 'none');
});

test('reminders chase weekly and monthly work only at the end', () => {
  const w = [{ id: 'w', type: 'weekly', start: '2026-12-01', end: '' }];
  const m = [{ id: 'm', type: 'monthly', start: '2026-12-01', end: '' }];
  assert.equal(Logic.reminders(w, {}, '2026-12-11', settings).weekly, 0);
  assert.equal(Logic.reminders(w, {}, '2026-12-12', settings).weekly, 1); // Saturday
  assert.equal(Logic.reminders(w, {}, '2026-12-14', settings).late, 1); // Monday grace
  assert.equal(Logic.reminders(w, { 'w|2026-12-07': 1 }, '2026-12-12', settings).weekly, 0);
  assert.equal(Logic.reminders(m, {}, '2026-12-30', settings).monthly, 0);
  assert.equal(Logic.reminders(m, {}, '2026-12-31', settings).monthly, 1);
  assert.equal(Logic.reminders(m, {}, '2027-01-01', settings).late, 1);
});

test('employee can tick today and yesterday; older days need the admin', () => {
  const { b, admin, priya, add, tick } = office();
  const id = add('Open shop', 'daily');
  ok(tick(id, '2026-12-01'));
  ok(tick(id, '2026-12-01')); // repeat is harmless
  assert.equal(b.sheets['Done 2026-12'].data.length, 2);
  assert.equal(tick(id, '2026-12-02').ok, false, 'future');
  b.setNow('2026-12-02T05:00:00Z');
  ok(tick(id, '2026-12-01', priya, false));
  ok(tick(id, '2026-12-01'));
  b.setNow('2026-12-04T05:00:00Z');
  assert.match(tick(id, '2026-12-02').error, /locked/);
  ok(tick(id, '2026-12-02', admin));
  assert.deepEqual(ok(b.call('state', {}, priya)).done.sort(), [`${id}|2026-12-01`, `${id}|2026-12-02`]);
});

test('a week across two months stays ticked in both', () => {
  const { b, priya, add, tick } = office();
  const id = add('Stock count', 'weekly');
  b.setNow('2026-12-30T05:00:00Z');
  ok(tick(id, '2026-12-28'));
  assert.equal(tick(id, '2026-12-29').ok, false, 'not a Monday');
  b.setNow('2027-01-02T05:00:00Z');
  assert.deepEqual(ok(b.call('state', {}, priya)).done, [`${id}|2026-12-28`]);
});

test('employees cannot see or change anything that is not theirs', () => {
  const { b, ravi, users, add, tick } = office();
  const id = add('Private task', 'daily');
  assert.equal(tick(id, '2026-12-01', ravi).ok, false);
  const s = ok(b.call('state', {}, ravi));
  assert.deepEqual([s.tasks, s.users], [[], []]);
  for (const a of ['createUser', 'resetPassword', 'setActive', 'addTask', 'renameTask', 'stopTask', 'saveSettings', 'addHoliday', 'removeHoliday']) {
    assert.equal(b.call(a, { userId: users[0].id, taskId: id }, ravi).error, 'Admin only', a);
  }
  assert.equal(b.call('state').code, 'auth');
  assert.equal(b.call('constructor').error, 'Unknown action');
});

test('logins: lockout, reset, deactivate, expiry', () => {
  const { b, admin, priya, ravi, users, add } = office();
  const id = add('Open shop', 'daily');
  for (let i = 0; i < 5; i++) assert.match(b.call('login', { username: 'ravi', password: 'x' }).error, /Wrong/);
  assert.match(b.call('login', { username: 'ravi', password: 'secret1' }).error, /Too many/);
  ok(b.call('resetPassword', { userId: users[1].id, password: 'another1' }, admin));
  assert.equal(b.call('state', {}, ravi).code, 'auth');
  ok(b.call('setActive', { userId: users[0].id, active: false }, admin));
  assert.equal(b.call('state', {}, priya).code, 'auth');
  assert.equal(b.call('login', { username: 'priya', password: 'secret1' }).ok, false);
  assert.equal(ok(b.call('state', {}, admin)).tasks.find(t => t.id === id).end, '2026-11-30');
  b.setNow('2027-03-01T05:00:00Z');
  assert.equal(b.call('state', {}, admin).code, 'auth');
});

test('changing a password keeps this device logged in only', () => {
  const { b, priya } = office();
  assert.equal(b.call('changePassword', { current: 'no', password: 'newpass1' }, priya).ok, false);
  const { token } = ok(b.call('changePassword', { current: 'secret1', password: 'newpass1' }, priya));
  ok(b.call('state', {}, token));
  assert.equal(b.call('state', {}, priya).code, 'auth');
});

test('anyone can change their own name and nothing else', () => {
  const { b, admin, priya, users } = office();
  ok(b.call('changeName', { name: ' Priya  S ', userId: users[1].id, role: 'admin' }, priya));
  assert.deepEqual(ok(b.call('state', {}, admin)).users.map(u => u.name), ['Priya S', 'ravi']);
  assert.equal(ok(b.call('state', {}, priya)).me.role, 'employee');
  assert.equal(b.call('changeName', { name: ' ' }, priya).ok, false);
  ok(b.call('login', { username: 'priya', password: 'secret1' }));
});

test('profile photo: saved, checked and removable, also in an older sheet', () => {
  const { b, priya } = office();
  b.sheets.Users.data.forEach(row => row.splice(7)); // as made before photos
  const photo = 'data:image/jpeg;base64,/9j/4AAQ';
  assert.equal(ok(b.call('state', {}, priya)).me.photo, '');
  ok(b.call('changePhoto', { photo }, priya));
  assert.equal(ok(b.call('state', {}, priya)).me.photo, photo);
  assert.equal(b.sheets.Users.data[0][7], 'photo');
  ok(b.call('login', { username: 'priya', password: 'secret1' }));
  for (const bad of ['data:image/svg+xml;base64,AAAA', 'https://x.example/a.jpg', 'data:image/jpeg;base64,A"onerror="', photo + 'A'.repeat(40000)]) {
    assert.equal(b.call('changePhoto', { photo: bad }, priya).ok, false);
  }
  ok(b.call('changePhoto', { photo: '' }, priya));
  assert.equal(ok(b.call('state', {}, priya)).me.photo, '');
});

test('employees get the time of their own ticks only', () => {
  const { b, admin, priya, ravi, add, tick } = office();
  const id = add('Open shop', 'daily');
  ok(tick(id, '2026-12-01'));
  assert.deepEqual(ok(b.call('state', {}, priya)).times, { [`${id}|2026-12-01`]: '2026-12-01 10:30' });
  assert.deepEqual(ok(b.call('state', {}, ravi)).times, {});
  assert.deepEqual(ok(b.call('state', {}, admin)).times, {});
});

test('saved copies never show old data', () => {
  const { b, admin, priya, users, add, tick } = office();
  const id = add('Open shop', 'daily');
  const doneNow = () => ok(b.call('state', {}, priya)).done.length;
  assert.equal(doneNow(), 0);
  ok(tick(id, '2026-12-01'));
  assert.equal(doneNow(), 1);
  ok(tick(id, '2026-12-01', priya, false));
  assert.equal(doneNow(), 0);
  ok(b.call('renameTask', { taskId: id, title: 'New name' }, admin));
  assert.equal(ok(b.call('state', {}, priya)).tasks[0].title, 'New name');
  // Typed straight into the Google Sheet.
  b.sheets.Tasks.data[1][2] = 'By hand';
  b.context.onEdit({ range: { getSheet: () => ({ getName: () => 'Tasks' }) } });
  assert.equal(ok(b.call('state', {}, priya)).tasks[0].title, 'By hand');
  ok(b.call('setActive', { userId: users[0].id, active: false }, admin));
  assert.equal(b.call('state', {}, priya).code, 'auth');
});

test('a row deleted by hand never shows another person\'s photo', () => {
  const { b, priya, ravi } = office();
  const photo = 'data:image/jpeg;base64,AAAA';
  ok(b.call('changePhoto', { photo }, ravi));
  ok(b.call('state', {}, priya));
  Object.keys(b.cache).filter(k => k.startsWith('photo:')).forEach(k => delete b.cache[k]);
  const rows = b.sheets.Users.data, at = rows.findIndex(r => r.includes('priya'));
  rows.splice(at, 1);
  assert.equal(ok(b.call('state', {}, priya)).me.photo, '');
});

test('works the same when the cache is empty or the data is too big for it', () => {
  const { b, admin, priya, users, add, tick } = office();
  const id = add('Open shop', 'daily');
  ok(tick(id, '2026-12-01'));
  const before = ok(b.call('state', {}, priya));
  Object.keys(b.cache).forEach(k => delete b.cache[k]);
  assert.deepEqual(ok(b.call('state', {}, priya)), before);
  for (let i = 0; i < 950; i++) b.sheets.Tasks.data.push(['x' + i, users[1].id, 'Filler '.repeat(20), 'daily', '2026-12-01', '']);
  b.context.onEdit({ range: { getSheet: () => ({ getName: () => 'Tasks' }) } });
  assert.equal(ok(b.call('state', {}, admin)).tasks.length, 951);
  assert.deepEqual(ok(b.call('state', {}, priya)), before);
});

test('saving can return the refreshed data in the same answer', () => {
  const { b, admin, users } = office();
  const login = b.call('login', { username: 'priya', password: 'secret1', withState: true });
  assert.equal(login.state.me.username, 'priya');
  assert.deepEqual(login.state, ok(b.call('state', {}, login.data.token)));
  const added = b.call('addTask', { title: 'Open shop', type: 'daily', userIds: [users[0].id], withState: true }, admin);
  assert.deepEqual(added.state.tasks.map(t => t.title), ['Open shop']);
  assert.equal(b.call('login', { username: 'priya', password: 'no', withState: true }).state, undefined);
});

test('sheet formulas cannot be typed in; setup can be repeated', () => {
  const { b, admin, add } = office();
  add('=IMPORTXML("x")', 'daily');
  assert.equal(b.sheets.Tasks.data[1][2], 'IMPORTXML("x")');
  b.context.setup();
  assert.equal(b.sheets.Users.data.length, 4);
  assert.equal(b.triggers.length, 1);
  ok(b.call('state', {}, admin));
});

test('admins hear when an employee reaches 25, 50 and 100 percent', () => {
  const { b, admin, priya, ravi, add, tick } = office();
  const ids = ['A', 'B', 'C', 'D', 'E'].map(t => add(t, 'daily')), week = add('W', 'weekly');
  const endpoint = 'https://fcm.googleapis.com/fcm/send/admin', day = '2026-12-01';
  ok(b.call('subscribe', { endpoint }, admin));
  ok(b.call('subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/ravi' }, ravi));
  assert.deepEqual(ok(b.call('pending', { endpoint })), { progress: [] });
  const sent = ids.map(id => { ok(tick(id, day)); return b.pushes.length; });
  assert.deepEqual(sent, [0, 1, 2, 2, 3]); // 20, 40, 60, 80, 100 %
  assert.ok(b.pushes.every(p => p.url === endpoint), 'admins only');
  const { progress } = ok(b.call('pending', { endpoint }));
  assert.deepEqual(progress.map(p => [p.name, p.level, p.done, p.total]), [['priya', 100, 5, 5]]);
  ok(tick(ids[0], day, priya, false));
  ok(tick(ids[0], day));
  ok(tick(week, '2026-11-30'));
  assert.equal(b.pushes.length, 3, 'once a day each, daily tasks only');

  b.setNow('2026-12-02T05:00:00Z');
  assert.deepEqual(ok(b.call('pending', { endpoint })).progress, []);
  ids.forEach(id => ok(tick(id, '2026-12-02', admin)));
  assert.equal(b.pushes.length, 3, 'silent when the admin ticks');
  b.setNow('2026-12-03T05:00:00Z');
  b.setPushStatus(410);
  ids.forEach(id => ok(tick(id, '2026-12-03')));
  assert.equal(b.pushes.length, 4);
  assert.equal(ok(b.call('pending', { endpoint })), null, 'dead subscription removed');
  assert.deepEqual(b.errors, []);
});

const edit = (u, more) => ({ userId: u.id, name: u.name, username: u.username, role: 'employee', active: true, ...more });

test('edit employee: details are saved, checked and shown to admins only', () => {
  const { b, admin, priya, users } = office();
  delete b.sheets.Details; // an office set up before this existed
  const [p, r] = users, full = { name: 'Priya S', username: 'priya.s', email: 'priya@company.com', phone: '+91 98765 43210', employeeId: 'EMP-001', department: 'Engineering', designation: 'Project Engineer', joined: '2026-01-01', buddy: false };
  ok(b.call('saveUser', edit(p, full), admin));
  const saved = ok(b.call('state', {}, admin)).users.find(u => u.id === p.id);
  for (const k in full) assert.equal(saved[k], full[k], k);
  const me = ok(b.call('state', {}, priya));
  assert.equal(me.me.buddy, false);
  assert.deepEqual(me.users, []);
  ok(b.call('login', { username: 'priya.s', password: 'secret1' }));
  for (const wrong of [{ name: '' }, { username: 'a b' }, { username: 'ravi' }, { username: 'admin' }, { email: 'x' }, { email: '=a@b.co' }, { phone: 'abc' }, { phone: '=1+1111' }, { joined: '2026-13-01' }, { role: 'boss' }, { password: '123' }]) {
    const before = JSON.stringify([b.sheets.Users.data, b.sheets.Details.data]);
    assert.equal(b.call('saveUser', edit(p, { ...full, ...wrong }), admin).ok, false, JSON.stringify(wrong));
    assert.equal(JSON.stringify([b.sheets.Users.data, b.sheets.Details.data]), before);
  }
  assert.equal(b.call('saveUser', edit(r, { employeeId: 'emp-001' }), admin).ok, false, 'same employee ID');
  assert.equal(b.call('saveUser', edit(p), priya).ok, false, 'admins only');
});

test('roles: managers look after tasks, only admins change logins, nobody locks themselves out', () => {
  const { b, admin, ravi, users, add, tick } = office();
  const [p, r] = users, id = add('Open shop', 'daily');
  ok(b.call('addTask', { title: 'Ravi job', type: 'daily', userIds: [r.id] }, admin));
  ok(b.call('saveUser', edit(r, { role: 'manager', email: 'r@x.in' }), admin));
  const seen = ok(b.call('state', {}, ravi));
  assert.deepEqual(seen.users, [{ id: p.id, name: 'priya', username: 'priya', role: 'employee', active: true }]);
  assert.equal(seen.tasks.find(t => t.title === 'Ravi job').end, '2026-11-30', 'own tasks stop');
  ok(b.call('addTask', { title: 'By manager', type: 'daily', userIds: [p.id] }, ravi));
  ok(tick(id, '2026-12-01', ravi));
  for (const [action, args] of [['saveUser', edit(p)], ['createUser', { name: 'X', username: 'xxx', password: 'secret1' }], ['resetPassword', { userId: p.id, password: 'secret2' }], ['setActive', { userId: p.id }],
    ['archiveUser', { userId: p.id, archived: true }], ['logOutUser', { userId: p.id }], ['userInfo', { userId: p.id }], ['saveSettings', { weeklyOff: [], reminderHour: 1 }], ['addHoliday', { date: '2026-12-25' }]]) {
    assert.equal(b.call(action, args, ravi).ok, false, action);
  }
  assert.equal(b.call('addTask', { title: 'x', type: 'daily', userIds: [r.id] }, admin).ok, false, 'managers have no tasks');
  const me = ok(b.call('state', {}, admin)).me;
  for (const action of ['saveUser', 'setActive', 'archiveUser', 'resetPassword']) assert.equal(b.call(action, { ...edit(me, { role: 'employee', active: false }), archived: true, password: 'secret9' }, admin).ok, false, action);
  ok(b.call('saveUser', edit(r, { role: 'admin' }), admin));
  assert.ok(ok(b.call('state', {}, ravi)).users.some(u => u.role === 'admin'));
  ok(b.call('saveUser', edit(r), admin));
  assert.deepEqual(ok(b.call('state', {}, ravi)).users, []);
});

test('archive, restore, log out, password and switches in edit employee', () => {
  const { b, admin, priya, users, add, tick } = office();
  const [p] = users, id = add('Open shop', 'daily'), person = () => ok(b.call('state', {}, admin)).users.find(u => u.id === p.id);
  ok(b.call('subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/admin' }, admin));
  ok(b.call('subscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/priya' }, priya));
  ok(b.call('saveUser', edit(p, { remind: false, progress: false }), admin));
  b.setNow('2026-12-01T12:40:00Z');
  b.context.sendReminders();
  ok(tick(id, '2026-12-01'));
  assert.equal(b.pushes.length, 0, 'both switched off');
  const info = ok(b.call('userInfo', { userId: p.id }, admin));
  assert.deepEqual([info.devices, info.alerts, info.lastLogin, info.recent.map(x => [x.title, x.at])], [1, 1, '2026-12-01 10:30', [['Open shop', '2026-12-01 18:10']]]);
  ok(b.call('logOutUser', { userId: p.id }, admin));
  assert.equal(b.call('state', {}, priya).code, 'auth');
  ok(b.call('saveUser', edit(p, { password: 'newsecret' }), admin));
  assert.equal(b.call('login', { username: 'priya', password: 'secret1' }).ok, false);
  const again = ok(b.call('login', { username: 'priya', password: 'newsecret' })).token;
  ok(b.call('archiveUser', { userId: p.id, archived: true }, admin));
  assert.deepEqual([person().archived, person().active, b.call('state', {}, again).code], [true, false, 'auth']);
  assert.equal(b.sheets['Done 2026-12'].data.length, 2, 'marks stay');
  ok(b.call('archiveUser', { userId: p.id, archived: false }, admin));
  assert.deepEqual([person().archived, person().active], [false, true]);
});

test('push reminder: right people, once, validly signed', () => {
  const { b, admin, priya, ravi, add, tick } = office();
  const id = add('Open shop', 'daily');
  const endpoint = 'https://fcm.googleapis.com/fcm/send/abc';
  assert.equal(b.call('subscribe', { endpoint: 'https://evil.example/fcm.googleapis.com/' }, priya).ok, false);
  ok(b.call('subscribe', { endpoint }, priya));
  ok(b.call('subscribe', { endpoint: 'https://web.push.apple.com/xyz' }, ravi)); // nothing pending
  b.context.sendReminders();
  assert.equal(b.pushes.length, 0, 'not the reminder hour');
  b.setNow('2026-12-01T12:40:00Z'); // 18:10 in India
  b.context.sendReminders();
  b.context.sendReminders();
  assert.equal(b.pushes.length, 1);
  assert.deepEqual(b.errors, []);

  const [, h, p, sig, k] = b.pushes[0].options.headers.Authorization.match(/^vapid t=(.+)\.(.+)\.(.+), k=(.+)$/);
  const pub = Buffer.from(k, 'base64url');
  assert.equal(k, ok(b.call('state', {}, priya)).pushKey);
  const key = crypto.createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') } });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${p}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
  assert.equal(JSON.parse(Buffer.from(p, 'base64url')).aud, 'https://fcm.googleapis.com');

  assert.equal(ok(b.call('pending', { endpoint })).daily, 1);
  ok(tick(id, '2026-12-01'));
  assert.equal(ok(b.call('pending', { endpoint })).daily, 0);

  b.setNow('2026-12-06T12:40:00Z'); // Sunday
  b.context.sendReminders();
  assert.equal(b.pushes.length, 1, 'no reminder on leave days');
  b.setPushStatus(410);
  b.setNow('2026-12-07T12:40:00Z');
  b.context.sendReminders();
  assert.equal(ok(b.call('pending', { endpoint })), null, 'dead subscription removed');
  assert.equal(b.call('state', {}, admin).ok, true);
});

test('the offline copy holds every file the page loads', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '../docs', f), 'utf8');
  const shell = read('sw.js').match(/const SHELL = \[(.+)\]/)[1];
  const files = [...read('index.html').matchAll(/(?:src|href)="([\w.-]+\.(?:js|css))"/g)].map(m => m[1]);
  assert.ok(files.length > 5);
  files.forEach(f => assert.ok(shell.includes(`'${f}'`), f));
});

test('text sizes are in rem, so the app grows on large screens', () => {
  for (const f of ['styles.css', 'buddy.css']) {
    const fixed = fs.readFileSync(path.join(__dirname, '../docs', f), 'utf8').split('\n').filter(l => /font-size: (?!0)[\d.]+px/.test(l) && !l.startsWith('.wheel')); // the tracker is a drawing that scales itself
    assert.deepEqual(fixed, [], f);
  }
});

test('task order: admins and managers can change it, everyone sees it, nothing else moves', () => {
  const { b, admin, priya, users, add, tick } = office();
  const [p, r] = users, ids = ['A', 'B', 'C'].map(t => add(t, 'daily')), week = add('W', 'weekly');
  b.sheets.Tasks.data.forEach(row => row.splice(6)); // a sheet from before the order could be changed
  for (const k in b.cache) delete b.cache[k];
  const order = (token = admin, type = 'daily') => ok(b.call('state', {}, token)).tasks.filter(t => t.type === type && t.userId === p.id && !t.end).map(t => t.title).join('');
  const move = (taskIds, token = admin, more) => b.call('reorderTasks', { userId: p.id, type: 'daily', taskIds, ...more }, token);
  assert.equal(order(), 'ABC');
  ok(tick(ids[0], '2026-12-01'));
  const before = b.sheets.Tasks.data.map(x => x.slice(0, 6).join());
  ok(move([ids[2], ids[0], ids[1]]));
  assert.deepEqual([order(), order(priya), order(admin, 'weekly')], ['CAB', 'CAB', 'W']);
  assert.deepEqual(b.sheets.Tasks.data.map(x => x.slice(0, 6).join()), before, 'only the order column changed');
  assert.ok(ok(b.call('state', {}, priya)).done.includes(ids[0] + '|2026-12-01'));
  add('D', 'daily');
  assert.equal(order(), 'CABD', 'a new task goes last');
  ok(move([ids[1], ids[2], ids[0]])); // sent by an app that has not seen D yet
  assert.equal(order(), 'BCAD');
  ok(b.call('renameTask', { taskId: ids[2], title: 'X' }, admin));
  ok(b.call('stopTask', { taskId: ids[1] }, admin));
  assert.equal(order(), 'XAD');
  ok(move([ids[0], ids[1], ids[0], ids[2]])); // stopped and repeated ids are ignored
  assert.equal(order(), 'AXD');
  for (const bad of [move(ids, priya), move([]), move('x'), move([week]), move(ids, admin, { userId: r.id }), move(ids, admin, { userId: 'nobody' })]) assert.equal(bad.ok, false);
  assert.equal(order(), 'AXD');
});
