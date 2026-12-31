/* ---------- Settings you may change ---------- */
var TIME_ZONE = 'Asia/Kolkata';
var SESSION_DAYS = 60;
// Contact sent to browser push services. Any valid address of yours works.
var PUSH_CONTACT = 'mailto:admin@example.com';

/* ---------- Run these from the editor ---------- */

// Run once. Safe to run again: it keeps existing data and passwords.
function setup() {
  Object.keys(TABLES).forEach(sheet_);
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('PEPPER')) props.setProperty('PEPPER', randomToken_());
  if (!props.getProperty('VAPID_PRIVATE')) {
    var pair = Vapid.newKeys(randomToken_());
    props.setProperty('VAPID_PRIVATE', pair.privateKey);
    props.setProperty('VAPID_PUBLIC', pair.publicKey);
  }
  if (!rows_('Settings').length) {
    append_('Settings', { key: 'weeklyOff', value: '0' });
    append_('Settings', { key: 'reminderHour', value: '18' });
  }
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'sendReminders') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sendReminders').timeBased().everyHours(1).create();
  if (rows_('Users').some(function (u) { return u.role === 'admin'; })) {
    Logger.log('Setup OK. Admin login already exists.');
  } else {
    var password = randomToken_().slice(0, 10);
    append_('Users', newUser_('Admin', 'admin', password, 'admin'));
    Logger.log('Setup OK. Login: admin   Password: ' + password + '   (change it in Profile)');
  }
}

// Run if the admin password is lost.
function resetAdminPassword() {
  var admin = rows_('Users').filter(function (u) { return u.role === 'admin'; })[0];
  var password = randomToken_().slice(0, 10);
  setPassword_(admin, password);
  Logger.log('Login: ' + admin.username + '   New password: ' + password);
}

/* ---------- Sheet access ---------- */

var TABLES = {
  Users: ['id', 'name', 'username', 'role', 'active', 'salt', 'hash', 'photo'],
  Tasks: ['id', 'userId', 'title', 'type', 'start', 'end'],
  Settings: ['key', 'value'],
  Holidays: ['date', 'name'],
  Sessions: ['tokenHash', 'userId', 'expires'],
  Push: ['endpoint', 'userId']
};
var DONE_COLUMNS = ['taskId', 'period', 'userId', 'doneAt', 'by'];

function columns_(name) { return TABLES[name] || DONE_COLUMNS; }

// Completions live in one sheet per month so reads stay fast as data grows.
function doneSheet_(type, period) { return 'Done ' + Logic.bucket(type, period); }

function sheet_(name) {
  var book = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = book.getSheetByName(name);
  if (sheet) return sheet;
  var cols = columns_(name);
  sheet = book.insertSheet(name);
  // Plain text, or Sheets turns dates and numeric usernames into other values.
  sheet.getRange(1, 1, sheet.getMaxRows(), cols.length).setNumberFormat('@');
  sheet.getRange(1, 1, 1, cols.length).setValues([cols]);
  sheet.setFrozenRows(1);
  return sheet;
}

function rows_(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  if (!sheet || sheet.getLastRow() < 2) return [];
  var cols = columns_(name);
  return sheet.getRange(2, 1, sheet.getLastRow() - 1, cols.length).getValues()
    .map(function (values, i) {
      var row = { _row: i + 2 };
      cols.forEach(function (c, j) {
        var v = values[j];
        row[c] = Object.prototype.toString.call(v) === '[object Date]'
          ? Utilities.formatDate(v, TIME_ZONE, 'yyyy-MM-dd') : String(v);
      });
      return row;
    })
    .filter(function (row) { return row[cols[0]] !== ''; });
}

function write_(sheet, rowNumber, name, row) {
  var cols = columns_(name);
  sheet.getRange(rowNumber, 1, 1, cols.length).setNumberFormat('@')
    .setValues([cols.map(function (c) { return row[c] === undefined ? '' : String(row[c]); })]);
}
function append_(name, row) {
  var sheet = sheet_(name);
  var next = sheet.getLastRow() + 1;
  if (next > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 200);
  write_(sheet, next, name, row);
}
function update_(name, row) { write_(sheet_(name), row._row, name, row); }

function remove_(name, test) {
  var sheet = sheet_(name);
  rows_(name).filter(test).reverse().forEach(function (row) { sheet.deleteRow(row._row); });
}

/* ---------- Helpers ---------- */

function now_() { return new Date(); }
function today_() { return Utilities.formatDate(now_(), TIME_ZONE, 'yyyy-MM-dd'); }
function randomToken_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''); }
function hex_(bytes) {
  return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}
function sha_(text) {
  return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8));
}
// Keyed with a secret kept outside the sheet, so someone who can only read
// the sheet cannot guess passwords from the hashes.
function passwordHash_(password, salt) {
  var pepper = PropertiesService.getScriptProperties().getProperty('PEPPER');
  return hex_(Utilities.computeHmacSha256Signature(salt + ':' + password, pepper, Utilities.Charset.UTF_8));
}
function fail_(message, code) {
  var e = new Error(message);
  e.expected = true;
  e.code = code || 'error';
  throw e;
}
// Leading characters that Sheets would read as a formula are dropped.
function text_(value, label, max) {
  var s = String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ').replace(/^[\s=+'@-]+/, '').trim();
  if (!s) fail_(label + ' is required');
  if (s.length > max) fail_(label + ' is too long');
  return s;
}
function password_(value) {
  if (typeof value !== 'string' || value.length < 6) fail_('Password needs at least 6 characters');
  if (value.length > 100) fail_('Password is too long');
  return value;
}
function newUser_(name, username, password, role) {
  var salt = randomToken_();
  return {
    id: 'u' + randomToken_().slice(0, 10), name: name, username: username, role: role,
    active: 'yes', salt: salt, hash: passwordHash_(password, salt)
  };
}
function setPassword_(user, password) {
  user.salt = randomToken_();
  user.hash = passwordHash_(password, user.salt);
  update_('Users', user);
  remove_('Sessions', function (s) { return s.userId === user.id; });
}
function find_(name, id, label) {
  return rows_(name).filter(function (r) { return r.id === id; })[0] || fail_(label + ' not found');
}
function employee_(id) {
  var u = find_('Users', id, 'Employee');
  if (u.role !== 'employee') fail_('Employee not found');
  return u;
}
function settings_() {
  var raw = {}, holidays = {};
  rows_('Settings').forEach(function (r) { raw[r.key] = r.value; });
  rows_('Holidays').forEach(function (h) { holidays[h.date] = h.name; });
  return {
    weeklyOff: (raw.weeklyOff || '').split(',').filter(String).map(Number),
    reminderHour: Number(raw.reminderHour || 18),
    holidays: holidays
  };
}
function newSession_(user) {
  var token = randomToken_();
  append_('Sessions', {
    tokenHash: sha_(token), userId: user.id,
    expires: now_().getTime() + SESSION_DAYS * 86400000
  });
  return token;
}

/* ---------- API ---------- */

function doGet() { return json_({ ok: true, app: 'Task Tracker' }); }

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    var name = String(req.action);
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) fail_('Unknown action');
    var action = ACTIONS[name];
    var run = function () {
      var user = action.access === 'public' ? null : authenticate_(req.token);
      if (action.access === 'admin' && user.role !== 'admin') fail_('Admin only');
      return action.run(req, user);
    };
    if (!action.writes) return json_({ ok: true, data: run() });
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) fail_('Busy, please try again');
    try {
      var data = run();
      SpreadsheetApp.flush();
      return json_({ ok: true, data: data });
    } finally { lock.releaseLock(); }
  } catch (err) {
    if (!err.expected) console.error(err.stack || err);
    return json_({
      ok: false, code: err.code || 'error',
      error: err.expected ? err.message : 'Something went wrong. Please try again.'
    });
  }
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function authenticate_(token) {
  if (typeof token === 'string' && token) {
    var hash = sha_(token);
    var session = rows_('Sessions').filter(function (s) { return s.tokenHash === hash; })[0];
    if (session && Number(session.expires) > now_().getTime()) {
      var user = rows_('Users').filter(function (u) { return u.id === session.userId; })[0];
      if (user && user.active === 'yes') return user;
    }
  }
  fail_('Please log in again', 'auth');
}

function doneMap_(sheetNames) {
  var done = {};
  sheetNames.filter(function (n, i) { return sheetNames.indexOf(n) === i; }).forEach(function (n) {
    rows_(n).forEach(function (d) { done[Logic.key(d.taskId, d.period)] = d.doneAt || 'yes'; });
  });
  return done;
}
// Sheets holding everything that can be open today, including the grace day.
function currentSheets_(today) {
  var names = [];
  ['daily', 'weekly', 'monthly'].forEach(function (type) {
    [today, Logic.addDays(today, -1)].forEach(function (d) {
      names.push(doneSheet_(type, Logic.periodOf(type, d)));
    });
  });
  return names.concat('Done ' + today.slice(0, 7));
}

var ACTIONS = {
  login: { access: 'public', writes: true, run: function (req) {
    var username = String(req.username || '').trim().toLowerCase().slice(0, 40);
    var cache = CacheService.getScriptCache(), slot = 'fail:' + sha_(username);
    var fails = Number(cache.get(slot) || 0);
    if (fails >= 5) fail_('Too many attempts. Try again after 10 minutes.');
    var user = rows_('Users').filter(function (u) { return u.username === username; })[0];
    if (!user || user.active !== 'yes' ||
        passwordHash_(String(req.password || ''), user.salt) !== user.hash) {
      cache.put(slot, String(fails + 1), 600);
      fail_('Wrong username or password');
    }
    cache.remove(slot);
    return { token: newSession_(user) };
  } },

  logout: { access: 'user', writes: true, run: function (req) {
    var hash = sha_(req.token);
    remove_('Sessions', function (s) { return s.tokenHash === hash; });
    if (req.endpoint) remove_('Push', function (p) { return p.endpoint === req.endpoint; });
  } },

  state: { access: 'user', run: function (req, me) {
    var today = today_();
    var month = Logic.isMonth(String(req.month)) ? req.month : today.slice(0, 7);
    var admin = me.role === 'admin';
    var tasks = rows_('Tasks').filter(function (t) { return admin || t.userId === me.id; });
    var mine = {};
    tasks.forEach(function (t) { mine[t.id] = true; });
    var done = doneMap_(currentSheets_(today).concat('Done ' + month)), times = {};
    if (!admin) {
      Object.keys(done).forEach(function (k) { if (mine[k.split('|')[0]]) times[k] = done[k]; });
    }
    return {
      today: today, month: month,
      me: { id: me.id, name: me.name, username: me.username, role: me.role, photo: me.photo },
      settings: settings_(),
      users: !admin ? [] : rows_('Users')
        .filter(function (u) { return u.role === 'employee'; })
        .map(function (u) {
          return { id: u.id, name: u.name, username: u.username, active: u.active === 'yes' };
        }),
      tasks: tasks.map(function (t) {
        return { id: t.id, userId: t.userId, title: t.title, type: t.type, start: t.start, end: t.end };
      }),
      done: Object.keys(done).filter(function (k) { return mine[k.split('|')[0]]; }),
      times: times, // when each was ticked, for the employee's own list
      pushKey: PropertiesService.getScriptProperties().getProperty('VAPID_PUBLIC')
    };
  } },

  tick: { access: 'user', writes: true, run: function (req, me) {
    var admin = me.role === 'admin';
    var task = find_('Tasks', req.taskId, 'Task');
    if (!admin && task.userId !== me.id) fail_('Task not found');
    var period = String(req.period);
    if (!Logic.isDate(period) || Logic.periodOf(task.type, period) !== period) fail_('Wrong date');
    if (!Logic.canTick(task, period, today_(), settings_(), admin)) fail_('This date is locked');
    var name = doneSheet_(task.type, period);
    var same = function (d) { return d.taskId === task.id && d.period === period; };
    if (!req.done) return remove_(name, same);
    if (rows_(name).some(same)) return;
    append_(name, {
      taskId: task.id, period: period, userId: task.userId,
      doneAt: Utilities.formatDate(now_(), TIME_ZONE, 'yyyy-MM-dd HH:mm'), by: me.username
    });
  } },

  changeName: { access: 'user', writes: true, run: function (req, me) {
    me.name = text_(req.name, 'Name', 60);
    update_('Users', me);
  } },

  // A small picture, kept as text in the Users sheet. Empty removes it.
  changePhoto: { access: 'user', writes: true, run: function (req, me) {
    var photo = String(req.photo || '');
    if (photo && !/^data:image\/jpeg;base64,[A-Za-z0-9+\/]+=*$/.test(photo)) fail_('Choose a photo');
    if (photo.length > 40000) fail_('This photo is too large');
    // Sheets made before photos existed have no heading for this column.
    sheet_('Users').getRange(1, 1, 1, TABLES.Users.length).setValues([TABLES.Users]);
    me.photo = photo;
    update_('Users', me);
  } },

  changePassword: { access: 'user', writes: true, run: function (req, me) {
    if (passwordHash_(String(req.current || ''), me.salt) !== me.hash) fail_('Current password is wrong');
    setPassword_(me, password_(req.password));
    return { token: newSession_(me) };
  } },

  createUser: { access: 'admin', writes: true, run: function (req) {
    var username = String(req.username || '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username)) {
      fail_('Username: 3 to 30 letters or numbers, no spaces');
    }
    if (rows_('Users').some(function (u) { return u.username === username; })) {
      fail_('This username is already used');
    }
    append_('Users', newUser_(text_(req.name, 'Name', 60), username, password_(req.password), 'employee'));
  } },

  resetPassword: { access: 'admin', writes: true, run: function (req) {
    setPassword_(employee_(req.userId), password_(req.password));
  } },

  setActive: { access: 'admin', writes: true, run: function (req) {
    var user = employee_(req.userId);
    user.active = req.active ? 'yes' : 'no';
    update_('Users', user);
    if (req.active) return;
    remove_('Sessions', function (s) { return s.userId === user.id; });
    remove_('Push', function (p) { return p.userId === user.id; });
    rows_('Tasks').forEach(function (t) { if (t.userId === user.id && !t.end) stopTask_(t); });
  } },

  addTask: { access: 'admin', writes: true, run: function (req) {
    var title = text_(req.title, 'Task name', 80);
    if (['daily', 'weekly', 'monthly'].indexOf(req.type) < 0) fail_('Choose daily, weekly or monthly');
    if (!Array.isArray(req.userIds) || !req.userIds.length) fail_('Choose at least one employee');
    var users = req.userIds.map(employee_);
    if (users.some(function (u) { return u.active !== 'yes'; })) fail_('Employee is not active');
    users.forEach(function (u) {
      append_('Tasks', {
        id: 't' + randomToken_().slice(0, 10), userId: u.id, title: title,
        type: req.type, start: today_(), end: ''
      });
    });
  } },

  renameTask: { access: 'admin', writes: true, run: function (req) {
    var task = find_('Tasks', req.taskId, 'Task');
    task.title = text_(req.title, 'Task name', 80);
    update_('Tasks', task);
  } },

  stopTask: { access: 'admin', writes: true, run: function (req) {
    stopTask_(find_('Tasks', req.taskId, 'Task'));
  } },

  saveSettings: { access: 'admin', writes: true, run: function (req) {
    var off = (Array.isArray(req.weeklyOff) ? req.weeklyOff : []).map(Number)
      .filter(function (d, i, all) { return d >= 0 && d <= 6 && d % 1 === 0 && all.indexOf(d) === i; });
    var hour = Number(req.reminderHour);
    if (off.length > 6) fail_('Keep at least one working day');
    if (!(hour >= 0 && hour <= 23 && hour % 1 === 0)) fail_('Wrong reminder time');
    var values = { weeklyOff: off.join(','), reminderHour: hour };
    remove_('Settings', function (r) { return r.key in values; });
    Object.keys(values).forEach(function (k) { append_('Settings', { key: k, value: values[k] }); });
  } },

  addHoliday: { access: 'admin', writes: true, run: function (req) {
    var date = String(req.date);
    if (!Logic.isDate(date)) fail_('Choose a date');
    var name = text_(req.name || 'Holiday', 'Holiday name', 40);
    remove_('Holidays', function (h) { return h.date === date; });
    append_('Holidays', { date: date, name: name });
  } },

  removeHoliday: { access: 'admin', writes: true, run: function (req) {
    remove_('Holidays', function (h) { return h.date === req.date; });
  } },

  subscribe: { access: 'user', writes: true, run: function (req, me) {
    var endpoint = String(req.endpoint);
    if (endpoint.length > 1000 || !PUSH_HOSTS.test(endpoint)) fail_('This browser is not supported');
    remove_('Push', function (p) { return p.endpoint === endpoint; });
    append_('Push', { endpoint: endpoint, userId: me.id });
  } },

  unsubscribe: { access: 'user', writes: true, run: function (req, me) {
    remove_('Push', function (p) { return p.endpoint === req.endpoint && p.userId === me.id; });
  } },

  // Called by the service worker when a push arrives. It has no login, but the
  // endpoint is a secret only that device holds, and only counts are returned.
  pending: { access: 'public', run: function (req) {
    var sub = rows_('Push').filter(function (p) { return p.endpoint === req.endpoint; })[0];
    if (!sub) return null;
    var today = today_();
    var tasks = rows_('Tasks').filter(function (t) { return t.userId === sub.userId; });
    return Logic.reminders(tasks, doneMap_(currentSheets_(today)), today, settings_());
  } }
};

// Ends a task yesterday: past days keep their marks, today no longer asks for it.
function stopTask_(task) {
  if (task.end) return;
  task.end = Logic.addDays(today_(), -1);
  update_('Tasks', task);
}

/* ---------- Reminders ---------- */

// Only real browser push services, so the script cannot be made to call other sites.
var PUSH_HOSTS = /^https:\/\/(fcm\.googleapis\.com|([a-z0-9-]+\.)+(push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))\//;

// Runs every hour; sends once a day, at the reminder hour, on working days.
function sendReminders() {
  var today = today_(), settings = settings_();
  var props = PropertiesService.getScriptProperties();
  var hour = Number(Utilities.formatDate(now_(), TIME_ZONE, 'H'));
  if (hour !== settings.reminderHour || props.getProperty('REMINDED') === today) return;
  props.setProperty('REMINDED', today);

  var tasks = rows_('Tasks'), done = doneMap_(currentSheets_(today)), gone = {};
  if (!Logic.isOff(today, settings)) {
    var tokens = {};
    rows_('Push').forEach(function (sub) {
      var mine = tasks.filter(function (t) { return t.userId === sub.userId; });
      var r = Logic.reminders(mine, done, today, settings);
      if (!(r.daily + r.weekly + r.monthly + r.late)) return;
      try {
        var origin = sub.endpoint.match(/^https:\/\/[^\/]+/)[0];
        tokens[origin] = tokens[origin] || Vapid.header(origin, PUSH_CONTACT, now_().getTime(),
          props.getProperty('VAPID_PRIVATE'), props.getProperty('VAPID_PUBLIC'));
        var code = UrlFetchApp.fetch(sub.endpoint, {
          method: 'post', payload: '', muteHttpExceptions: true,
          headers: { Authorization: tokens[origin], TTL: '14400' }
        }).getResponseCode();
        if (code === 404 || code === 410) gone[sub.endpoint] = true;
        else if (code >= 300) console.error('Push failed: HTTP ' + code + ' from ' + origin);
      } catch (err) { console.error('Push failed: ' + err); }
    });
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var time = now_().getTime();
    remove_('Push', function (p) { return gone[p.endpoint]; });
    remove_('Sessions', function (s) { return Number(s.expires) < time; });
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
}
