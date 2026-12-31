// A small in-memory stand-in for the Google services the backend uses.
const vm = require('vm'), crypto = require('crypto');
const { bundle } = require('./build');

module.exports = function createBackend() {
  const sheets = {}, props = {}, cache = {}, logs = [], errors = [], pushes = [];
  let clock = null, pushStatus = 201;
  const signed = buf => [...new Int8Array(buf)];
  const raw = v => (Array.isArray(v) ? Buffer.from(Int8Array.from(v)) : Buffer.from(v));

  function sheet() {
    const data = []; let max = 1000;
    const s = {
      data, getMaxRows: () => max, getLastRow: () => data.length, setFrozenRows() {},
      insertRowsAfter(_, n) { max += n; }, deleteRow(n) { data.splice(n - 1, 1); max--; },
      getRange(r, c, nr, nc) {
        if (r + nr - 1 > max) throw new Error('Range outside sheet');
        const range = {
          setNumberFormat: () => range,
          getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => data[r - 1 + i]?.[c - 1 + j] ?? '')),
          setValues(v) { v.forEach((row, i) => { const line = (data[r - 1 + i] ??= []); row.forEach((x, j) => { line[c - 1 + j] = x; }); }); return range; }
        };
        return range;
      }
    };
    return s;
  }
  const book = { getSheetByName: n => sheets[n] || null, insertSheet: n => (sheets[n] = sheet()) };
  const triggers = [];
  const context = vm.createContext({
    console: { error: m => errors.push(String(m)) },
    Logger: { log: m => logs.push(m) },
    SpreadsheetApp: { getActiveSpreadsheet: () => book, flush() {} },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = String(v); } }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, getAll: ks => Object.fromEntries(ks.filter(k => k in cache).map(k => [k, cache[k]])), put: (k, v) => { if (String(v).length > 100000) throw new Error('Argument too large'); cache[k] = String(v); }, remove: k => { delete cache[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    ScriptApp: {
      getProjectTriggers: () => triggers.slice(), deleteTrigger: t => triggers.splice(triggers.indexOf(t), 1),
      newTrigger: f => ({ timeBased: () => ({ everyHours: () => ({ create: () => triggers.push({ getHandlerFunction: () => f }) }) }) })
    },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: t => ({ setMimeType: () => t }) },
    UrlFetchApp: { fetch: (url, options) => { pushes.push({ url, options }); return { getResponseCode: () => pushStatus }; } },
    Utilities: {
      Charset: { UTF_8: 1 }, DigestAlgorithm: { SHA_256: 1 },
      getUuid: () => crypto.randomUUID(),
      computeDigest: (_, t) => signed(crypto.createHash('sha256').update(t).digest()),
      computeHmacSha256Signature: (t, k) => signed(crypto.createHmac('sha256', k).update(t).digest()),
      base64EncodeWebSafe: v => raw(v).toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
      formatDate(d, timeZone, format) {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d).map(x => [x.type, x.value]));
        if (format === 'H') return String(Number(p.hour));
        return `${p.year}-${p.month}-${p.day}` + (format.includes('HH') ? ` ${p.hour}:${p.minute}` : '');
      }
    }
  });
  vm.runInContext(bundle(), context, { filename: 'Code.gs' });
  context.now_ = () => (clock ? new Date(clock) : new Date());

  return {
    context, sheets, props, cache, logs, errors, pushes, triggers,
    setNow: iso => { clock = iso; }, setPushStatus: c => { pushStatus = c; },
    post: body => JSON.parse(context.doPost({ postData: { contents: body } })),
    call(action, args = {}, token) { return this.post(JSON.stringify({ ...args, action, token })); }
  };
};
