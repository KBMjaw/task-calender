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
  publish_();
}

// Run if the admin password is lost.
function resetAdminPassword() {
  var admins = rows_('Users').filter(function (u) { return u.role === 'admin'; });
  var admin = admins.filter(function (u) { return u.active === 'yes'; })[0] || admins[0];
  admin.active = 'yes';
  var password = randomToken_().slice(0, 10);
  setPassword_(admin, password);
  publish_();
  Logger.log('Login: ' + admin.username + '   New password: ' + password);
}

/* ---------- Sheet access ---------- */

var TABLES = {
  Users: ['id', 'name', 'username', 'role', 'active', 'salt', 'hash'],
  Tasks: ['id', 'userId', 'title', 'type', 'start', 'end', 'rank'], // rank: place in the list, empty = at the end
  Settings: ['key', 'value'],
  Holidays: ['date', 'name'],
  Sessions: ['tokenHash', 'userId', 'expires'],
  Push: ['endpoint', 'userId'],
  // More about a person. The switches are on unless they say 'no'.
  Details: ['userId', 'email', 'phone', 'employeeId', 'department', 'designation', 'joined', 'remind', 'progress', 'buddy', 'archived']
};
var DONE_COLUMNS = ['taskId', 'period', 'userId', 'doneAt', 'by'];

// Photos sit in the column after the Users table, so that reading the
// employees never drags every picture along.
var PHOTO_COLUMN = TABLES.Users.length + 1;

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

// Reading a sheet is slow, so rows are also kept in the script cache. Each
// sheet has a version there: a write gives it a new one, which puts the old
// copy out of reach. Only actions that list `reads` use these copies.
var COPIES = {}, CHANGED = {}, COPY_SECONDS = 1200;

function rows_(name) { return COPIES[name] || readSheet_(name); }

function loadCopies_(names) {
  var cache = CacheService.getScriptCache();
  names = names.filter(function (n, i) { return names.indexOf(n) === i; });
  var versions = cache.getAll(names.map(function (n) { return 'v:' + n; }));
  var keys = names.map(function (n) {
    var version = versions['v:' + n];
    if (!version) cache.put('v:' + n, version = Utilities.getUuid(), 21600);
    return 'd:' + n + ':' + version;
  });
  var copies = cache.getAll(keys);
  names.forEach(function (name, i) {
    var cols = ['_row'].concat(columns_(name));
    if (copies[keys[i]]) {
      COPIES[name] = JSON.parse(copies[keys[i]]).map(function (values) {
        var row = {};
        cols.forEach(function (c, j) { row[c] = values[j]; });
        return row;
      });
      return;
    }
    COPIES[name] = readSheet_(name);
    try {
      cache.put(keys[i], JSON.stringify(COPIES[name].map(function (row) {
        return cols.map(function (c) { return row[c]; });
      })), COPY_SECONDS);
    } catch (err) { /* over the 100 KB limit: read from the sheet each time */ }
  });
}
function changed_(name) { delete COPIES[name]; CHANGED[name] = true; }
// Call after every write, once it has reached the sheet.
function publish_() {
  var names = Object.keys(CHANGED);
  if (!names.length) return;
  SpreadsheetApp.flush();
  var cache = CacheService.getScriptCache();
  names.forEach(function (n) { cache.put('v:' + n, Utilities.getUuid(), 21600); });
  CHANGED = {};
}
// Google runs this when someone edits the sheet by hand.
function onEdit(e) {
  if (!e || !e.range) return;
  changed_(e.range.getSheet().getName());
  publish_();
}

function readSheet_(name) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name);
  var last = sheet ? sheet.getLastRow() : 0;
  if (last < 2) return [];
  var cols = columns_(name);
  return sheet.getRange(2, 1, last - 1, cols.length).getValues()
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
  changed_(name);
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
  readSheet_(name).filter(test).reverse().forEach(function (row) {
    changed_(name);
    sheet.deleteRow(row._row);
  });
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
function optional_(value, label, max) {
  return String(value === undefined || value === null ? '' : value).trim() ? text_(value, label, max) : '';
}
function username_(value, ownId) {
  var username = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,29}$/.test(username)) fail_('Username: 3 to 30 letters or numbers, no spaces');
  if (rows_('Users').some(function (u) { return u.username === username && u.id !== ownId; })) {
    fail_('This username is already used');
  }
  return username;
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
// Managers and admins look after the team; only admins change logins and settings.
function isStaff_(user) { return user.role === 'admin' || user.role === 'manager'; }
// Anyone except yourself, so there is always an admin left who can log in.
function other_(id, me) {
  if (id === me.id) fail_('Change your own login in Profile');
  return find_('Users', id, 'Employee');
}
function details_(userId) {
  return rows_('Details').filter(function (d) { return d.userId === userId; })[0] || { userId: userId };
}
function saveDetails_(row) { if (row._row) update_('Details', row); else append_('Details', row); }
function logOut_(userId) {
  remove_('Sessions', function (s) { return s.userId === userId; });
  remove_('Push', function (p) { return p.userId === userId; });
}
function stopTasksOf_(userId) {
  rows_('Tasks').forEach(function (t) { if (t.userId === userId && !t.end) stopTask_(t); });
}
function setActive_(user, active) {
  user.active = active ? 'yes' : 'no';
  update_('Users', user);
  if (active) return;
  logOut_(user.id);
  stopTasksOf_(user.id);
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
  COPIES = {};
  CHANGED = {};
  TELL_ADMINS = false;
  try {
    var req = JSON.parse(e.postData.contents), user = null;
    var name = String(req.action);
    if (!Object.prototype.hasOwnProperty.call(ACTIONS, name)) fail_('Unknown action');
    var action = ACTIONS[name];
    var run = function () {
      if (action.reads) loadCopies_(action.reads(req));
      if (action.access !== 'public') user = authenticate_(req.token);
      if (action.access === 'admin' && user.role !== 'admin') fail_('Admin only');
      if (action.access === 'staff' && !isStaff_(user)) fail_('Admin only');
      return action.run(req, user);
    };
    if (!action.writes) return json_({ ok: true, data: run() });
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(20000)) fail_('Busy, please try again');
    try {
      var data = run();
    } finally {
      publish_();
      lock.releaseLock();
    }
    if (TELL_ADMINS) tellAdmins_(); // after the lock, so nobody waits for it
    var answer = { ok: true, data: data };
    // Saves the app a second request for the refreshed data.
    if (req.withState && (user || req.me)) {
      loadCopies_(ACTIONS.state.reads(req));
      answer.state = ACTIONS.state.run(req, user || req.me);
    }
    return json_(answer);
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

var BASE_READS = ['Sessions', 'Users', 'Tasks', 'Settings', 'Holidays', 'Details'];

function photo_(user) {
  var cache = CacheService.getScriptCache(), photo = cache.get('photo:' + user.id);
  if (photo === null) {
    // The row may have moved if someone deleted a row in the sheet by hand.
    var row = sheet_('Users').getRange(user._row, 1, 1, PHOTO_COLUMN).getValues()[0];
    if (String(row[0]) !== user.id) return '';
    photo = String(row[PHOTO_COLUMN - 1]);
    cache.put('photo:' + user.id, photo || 'none', 21600);
  }
  return photo === 'none' ? '' : photo;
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
    req.me = user;
    return { token: newSession_(user) };
  } },

  logout: { access: 'user', writes: true, run: function (req) {
    var hash = sha_(req.token);
    remove_('Sessions', function (s) { return s.tokenHash === hash; });
    if (req.endpoint) remove_('Push', function (p) { return p.endpoint === req.endpoint; });
  } },

  state: { access: 'user', reads: function (req) {
    var month = Logic.isMonth(String(req.month)) ? ['Done ' + req.month] : [];
    return BASE_READS.concat(currentSheets_(today_()), month);
  }, run: function (req, me) {
    var today = today_();
    var month = Logic.isMonth(String(req.month)) ? req.month : today.slice(0, 7);
    var admin = isStaff_(me), more = {};
    if (me.role === 'admin') rows_('Details').forEach(function (d) { more[d.userId] = d; });
    var tasks = rows_('Tasks').filter(function (t) { return admin || t.userId === me.id; });
    var mine = {};
    tasks.forEach(function (t) { mine[t.id] = true; });
    var done = doneMap_(currentSheets_(today).concat('Done ' + month)), times = {};
    if (!admin) {
      Object.keys(done).forEach(function (k) { if (mine[k.split('|')[0]]) times[k] = done[k]; });
    }
    return {
      today: today, month: month,
      me: { id: me.id, name: me.name, username: me.username, role: me.role, photo: photo_(me), buddy: details_(me.id).buddy !== 'no' },
      settings: settings_(),
      users: !admin ? [] : rows_('Users')
        .filter(function (u) { return u.role === 'employee' || (me.role === 'admin' && u.id !== me.id); })
        .map(function (u) {
          var user = { id: u.id, name: u.name, username: u.username, role: u.role, active: u.active === 'yes' };
          if (me.role !== 'admin') return user; // contact details are for admins only
          var d = more[u.id] || {};
          ['email', 'phone', 'employeeId', 'department', 'designation', 'joined'].forEach(function (k) { user[k] = d[k] || ''; });
          ['remind', 'progress', 'buddy'].forEach(function (k) { user[k] = d[k] !== 'no'; });
          user.archived = d.archived === 'yes';
          return user;
        }),
      tasks: tasks.slice().sort(function (a, b) { return rank_(a) - rank_(b); }).map(function (t) {
        return { id: t.id, userId: t.userId, title: t.title, type: t.type, start: t.start, end: t.end };
      }),
      done: Object.keys(done).filter(function (k) { return mine[k.split('|')[0]]; }),
      times: times, // when each was ticked, for the employee's own list
      pushKey: PropertiesService.getScriptProperties().getProperty('VAPID_PUBLIC')
    };
  } },

  tick: { access: 'user', writes: true, reads: function () { return BASE_READS; }, run: function (req, me) {
    var admin = isStaff_(me);
    var task = find_('Tasks', req.taskId, 'Task');
    if (!admin && task.userId !== me.id) fail_('Task not found');
    var period = String(req.period);
    if (!Logic.isDate(period) || Logic.periodOf(task.type, period) !== period) fail_('Wrong date');
    if (!Logic.canTick(task, period, today_(), settings_(), admin)) fail_('This date is locked');
    var name = doneSheet_(task.type, period);
    var same = function (d) { return d.taskId === task.id && d.period === period; };
    if (!req.done) return remove_(name, same);
    var rows = rows_(name);
    if (rows.some(same)) return;
    append_(name, {
      taskId: task.id, period: period, userId: task.userId,
      doneAt: Utilities.formatDate(now_(), TIME_ZONE, 'yyyy-MM-dd HH:mm'), by: me.username
    });
    if (!admin && task.type === 'daily' && period === today_()) milestone_(me, task, rows, period);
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
    var sheet = sheet_('Users');
    sheet.getRange(1, PHOTO_COLUMN, 1, 1).setValues([['photo']]);
    sheet.getRange(me._row, PHOTO_COLUMN, 1, 1).setNumberFormat('@').setValues([[photo]]);
    CacheService.getScriptCache().put('photo:' + me.id, photo || 'none', 21600);
  } },

  changePassword: { access: 'user', writes: true, run: function (req, me) {
    if (passwordHash_(String(req.current || ''), me.salt) !== me.hash) fail_('Current password is wrong');
    setPassword_(me, password_(req.password));
    return { token: newSession_(me) };
  } },

  createUser: { access: 'admin', writes: true, run: function (req) {
    var username = username_(req.username);
    append_('Users', newUser_(text_(req.name, 'Name', 60), username, password_(req.password), 'employee'));
  } },

  resetPassword: { access: 'admin', writes: true, run: function (req, me) {
    setPassword_(other_(req.userId, me), password_(req.password));
  } },

  setActive: { access: 'admin', writes: true, run: function (req, me) {
    setActive_(other_(req.userId, me), !!req.active);
  } },

  // Everything in the Edit employee window. All checks come before the first write.
  saveUser: { access: 'admin', writes: true, run: function (req, me) {
    var user = other_(req.userId, me), more = details_(user.id);
    var was = { role: user.role, active: user.active === 'yes' };
    user.name = text_(req.name, 'Name', 60);
    user.username = username_(req.username, user.id);
    if (['employee', 'manager', 'admin'].indexOf(req.role) < 0) fail_('Choose a role');
    user.role = req.role;

    more.email = String(req.email || '').trim();
    if (more.email && (more.email.length > 100 || !/^[A-Za-z0-9][^\s@]*@[^\s@]+\.[^\s@]+$/.test(more.email))) fail_('Check the email address');
    more.phone = String(req.phone || '').trim();
    if (more.phone && !/^\+?[0-9][0-9 ()-]{5,19}$/.test(more.phone)) fail_('Check the phone number');
    more.employeeId = optional_(req.employeeId, 'Employee ID', 30);
    if (more.employeeId && rows_('Details').some(function (d) {
      return d.userId !== user.id && d.employeeId.toLowerCase() === more.employeeId.toLowerCase();
    })) fail_('This employee ID is already used');
    more.department = optional_(req.department, 'Department', 60);
    more.designation = optional_(req.designation, 'Designation', 60);
    more.joined = String(req.joined || '');
    if (more.joined && !Logic.isDate(more.joined)) fail_('Check the joining date');
    ['remind', 'progress', 'buddy'].forEach(function (k) { more[k] = req[k] === false ? 'no' : ''; });
    if (req.active) more.archived = '';
    var password = req.password ? password_(req.password) : '';

    update_('Users', user);
    saveDetails_(more);
    if (password) setPassword_(user, password);
    if (!!req.active !== was.active) setActive_(user, !!req.active);
    if (was.role === 'employee' && user.role !== 'employee') stopTasksOf_(user.id);
  } },

  // Archived people are hidden from the list. Nothing of theirs is deleted.
  archiveUser: { access: 'admin', writes: true, run: function (req, me) {
    var user = other_(req.userId, me), more = details_(user.id);
    more.archived = req.archived ? 'yes' : '';
    saveDetails_(more);
    setActive_(user, !req.archived);
  } },

  logOutUser: { access: 'admin', writes: true, run: function (req, me) {
    logOut_(other_(req.userId, me).id);
  } },

  // For the Security and Activity parts of the Edit employee window.
  userInfo: { access: 'admin', reads: function () {
    var today = today_();
    return BASE_READS.concat('Push', currentSheets_(today), 'Done ' + Logic.addMonths(today.slice(0, 7), -1));
  }, run: function (req) {
    var user = find_('Users', req.userId, 'Employee'), now = now_().getTime(), today = today_(), titles = {}, recent = [];
    var mine = function (row) { return row.userId === user.id; };
    var logins = rows_('Sessions').filter(mine).map(function (s) { return Number(s.expires); }).filter(function (t) { return t > now; });
    rows_('Tasks').filter(mine).forEach(function (t) { titles[t.id] = t; });
    currentSheets_(today).concat('Done ' + Logic.addMonths(today.slice(0, 7), -1))
      .filter(function (n, i, all) { return all.indexOf(n) === i; })
      .forEach(function (n) { recent = recent.concat(rows_(n).filter(mine)); });
    return {
      devices: logins.length, alerts: rows_('Push').filter(mine).length,
      lastLogin: logins.length ? Utilities.formatDate(new Date(Math.max.apply(null, logins) - SESSION_DAYS * 86400000), TIME_ZONE, 'yyyy-MM-dd HH:mm') : '',
      recent: recent.filter(function (d) { return titles[d.taskId]; })
        .sort(function (a, b) { return a.doneAt < b.doneAt ? 1 : a.doneAt > b.doneAt ? -1 : 0; }).slice(0, 12)
        .map(function (d) { return { title: titles[d.taskId].title, type: titles[d.taskId].type, period: d.period, at: d.doneAt, by: d.by }; })
    };
  } },

  addTask: { access: 'staff', writes: true, run: function (req) {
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

  renameTask: { access: 'staff', writes: true, run: function (req) {
    var task = find_('Tasks', req.taskId, 'Task');
    task.title = text_(req.title, 'Task name', 80);
    update_('Tasks', task);
  } },

  // The open tasks of one person and type, in their new order.
  reorderTasks: { access: 'staff', writes: true, run: function (req) {
    var user = employee_(req.userId), ids = Array.isArray(req.taskIds) ? req.taskIds.map(String) : [];
    var rows = rows_('Tasks'), place = {};
    var open = rows.filter(function (t) { return t.userId === user.id && t.type === req.type && !t.end; })
      .sort(function (a, b) { return rank_(a) - rank_(b); });
    ids = ids.filter(function (id, i) { return ids.indexOf(id) === i && open.some(function (t) { return t.id === id; }); });
    if (!ids.length) fail_('Task not found');
    // Tasks added meanwhile are not in the list yet; they stay at the end.
    open.forEach(function (t) { if (ids.indexOf(t.id) < 0) ids.push(t.id); });
    ids.forEach(function (id, i) { place[id] = String(i + 1); });
    // One write for the whole column, however many tasks moved.
    var sheet = sheet_('Tasks'), last = rows[rows.length - 1]._row, column = [];
    for (var i = 0; i < last; i++) column.push(['']);
    column[0][0] = 'rank';
    rows.forEach(function (t) { column[t._row - 1][0] = place[t.id] || t.rank || ''; });
    changed_('Tasks');
    sheet.getRange(1, TABLES.Tasks.indexOf('rank') + 1, last, 1).setNumberFormat('@').setValues(column);
  } },

  stopTask: { access: 'staff', writes: true, run: function (req) {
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
  // endpoint is a secret only that device holds. Employees get counts; admins get
  // the names and progress of today's milestones.
  pending: { access: 'public', run: function (req) {
    var sub = rows_('Push').filter(function (p) { return p.endpoint === req.endpoint; })[0];
    if (!sub) return null;
    var today = today_();
    var user = rows_('Users').filter(function (u) { return u.id === sub.userId && u.active === 'yes'; })[0];
    if (!user) return null;
    if (isStaff_(user)) {
      var people = milestones_(today).people;
      return { progress: Object.keys(people).map(function (id) { return people[id]; })
        .sort(function (a, b) { return b.at - a.at; }).slice(0, 5) };
    }
    var tasks = rows_('Tasks').filter(function (t) { return t.userId === sub.userId; });
    return Logic.reminders(tasks, doneMap_(currentSheets_(today)), today, settings_());
  } }
};

// Ends a task yesterday: past days keep their marks, today no longer asks for it.
function rank_(task) { return Number(task.rank) || 1e9; }
function stopTask_(task) {
  if (task.end) return;
  task.end = Logic.addDays(today_(), -1);
  update_('Tasks', task);
}

/* ---------- Notifications ---------- */

// Share of today's daily tasks an employee must reach for the admins to hear of it.
var MILESTONES = [25, 50, 100], TELL_ADMINS = false;

function milestones_(today) {
  var saved = JSON.parse(PropertiesService.getScriptProperties().getProperty('MILESTONES') || 'null');
  return saved && saved.date === today ? saved : { date: today, people: {} };
}
// `rows` are the marks from before this tick. Each step counts once a day, so
// removing a tick and adding it again sends nothing.
function milestone_(me, task, rows, today) {
  if (details_(me.id).progress === 'no') return;
  var mine = {}, total = 0, count = 0;
  rows_('Tasks').forEach(function (t) {
    if (t.userId === me.id && t.type === 'daily' && Logic.applies(t, today)) { mine[t.id] = true; total++; }
  });
  rows.forEach(function (d) { if (d.period === today && mine[d.taskId]) count++; });
  count++;
  var level = MILESTONES.filter(function (m) { return count / total * 100 >= m; }).pop() || 0;
  var saved = milestones_(today), before = saved.people[me.id];
  if (level <= (before ? before.level : 0)) return;
  saved.people[me.id] = { name: me.name, level: level, done: count, total: total, at: now_().getTime() };
  PropertiesService.getScriptProperties().setProperty('MILESTONES', JSON.stringify(saved));
  TELL_ADMINS = true;
}
function tellAdmins_() {
  try {
    var admins = {};
    rows_('Users').forEach(function (u) { if (isStaff_(u) && u.active === 'yes') admins[u.id] = true; });
    var gone = push_(rows_('Push').filter(function (p) { return admins[p.userId]; }));
    if (!Object.keys(gone).length) return;
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) return;
    try {
      remove_('Push', function (p) { return gone[p.endpoint]; });
    } finally {
      publish_();
      lock.releaseLock();
    }
  } catch (err) { console.error('Progress notification failed: ' + err); }
}

// Wakes these devices; the app then asks `pending` what to show. Returns the
// addresses that no longer exist.
function push_(subs) {
  var props = PropertiesService.getScriptProperties(), tokens = {}, gone = {};
  subs.forEach(function (sub) {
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
  return gone;
}

// Only real browser push services, so the script cannot be made to call other sites.
var PUSH_HOSTS = /^https:\/\/(fcm\.googleapis\.com|([a-z0-9-]+\.)+(push\.services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))\//;

// Runs every hour; sends once a day, at the reminder hour, on working days.
function sendReminders() {
  var today = today_(), settings = settings_();
  var props = PropertiesService.getScriptProperties();
  var hour = Number(Utilities.formatDate(now_(), TIME_ZONE, 'H'));
  if (hour !== settings.reminderHour || props.getProperty('REMINDED') === today) return;
  props.setProperty('REMINDED', today);

  var tasks = rows_('Tasks'), done = doneMap_(currentSheets_(today)), gone = {}, quiet = {};
  rows_('Details').forEach(function (d) { if (d.remind === 'no') quiet[d.userId] = true; });
  if (!Logic.isOff(today, settings)) {
    gone = push_(rows_('Push').filter(function (sub) {
      if (quiet[sub.userId]) return false;
      var mine = tasks.filter(function (t) { return t.userId === sub.userId; });
      var r = Logic.reminders(mine, done, today, settings);
      return r.daily + r.weekly + r.monthly + r.late;
    }));
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return;
  try {
    var time = now_().getTime();
    remove_('Push', function (p) { return gone[p.endpoint]; });
    remove_('Sessions', function (s) { return Number(s.expires) < time; });
    publish_();
  } finally { lock.releaseLock(); }
}
