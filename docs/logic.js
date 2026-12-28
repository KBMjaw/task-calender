/*
 * Calendar rules shared by the app and the Google Apps Script backend.
 * Dates are 'YYYY-MM-DD' strings. A "period" is named by its first day:
 * the day itself, the Monday of the week, or the 1st of the month.
 */
var Logic = (function () {
  var DAY = 86400000;

  function ms(date) { return Date.parse(date + 'T00:00:00Z'); }
  function fromMs(t) { return new Date(t).toISOString().slice(0, 10); }
  function addDays(date, n) { return fromMs(ms(date) + n * DAY); }
  function weekday(date) { return new Date(ms(date)).getUTCDay(); } // 0 = Sunday
  function weekStart(date) { return addDays(date, -((weekday(date) + 6) % 7)); }

  function isDate(s) {
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(ms(s)) && fromMs(ms(s)) === s;
  }
  function isMonth(s) { return /^\d{4}-\d{2}$/.test(s) && isDate(s + '-01'); }

  function addMonths(month, n) {
    var y = Number(month.slice(0, 4)), m = Number(month.slice(5, 7)) - 1 + n;
    return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
  }
  function monthEnd(month) { return addDays(addMonths(month, 1) + '-01', -1); }

  function daysOfMonth(month) {
    var out = [], end = monthEnd(month);
    for (var d = month + '-01'; d <= end; d = addDays(d, 1)) out.push(d);
    return out;
  }
  // A week belongs to the month holding its Thursday, so every week is in
  // exactly one month and a month has 4 or 5 weeks.
  function weeksOfMonth(month) {
    var out = [], w = weekStart(month + '-01');
    if (bucket('weekly', w) < month) w = addDays(w, 7);
    for (; bucket('weekly', w) === month; w = addDays(w, 7)) out.push(w);
    return out;
  }

  function periodOf(type, date) {
    if (type === 'weekly') return weekStart(date);
    if (type === 'monthly') return date.slice(0, 7) + '-01';
    return date;
  }
  function periodEnd(type, period) {
    if (type === 'weekly') return addDays(period, 6);
    if (type === 'monthly') return monthEnd(period.slice(0, 7));
    return period;
  }
  function periodsIn(type, month) {
    if (type === 'weekly') return weeksOfMonth(month);
    if (type === 'monthly') return [month + '-01'];
    return daysOfMonth(month);
  }
  // The month a period is counted (and stored) under.
  function bucket(type, period) {
    return (type === 'weekly' ? addDays(period, 3) : period).slice(0, 7);
  }

  function isOff(date, settings) {
    return settings.weeklyOff.indexOf(weekday(date)) >= 0 || date in settings.holidays;
  }
  // Last working day of a period, or '' when the whole period is leave.
  function lastWorkingDay(type, period, settings) {
    for (var d = periodEnd(type, period); d >= period; d = addDays(d, -1)) {
      if (!isOff(d, settings)) return d;
    }
    return '';
  }

  function applies(task, period) {
    var end = periodEnd(task.type, period);
    return task.start <= end && (!task.end || task.end >= end);
  }

  // none | done | off | future | pending | late (1-day grace) | missed
  function status(task, period, isDone, today, settings) {
    if (!applies(task, period)) return 'none';
    if (isDone) return 'done';
    if (!lastWorkingDay(task.type, period, settings)) return 'off';
    if (period > today) return 'future';
    var end = periodEnd(task.type, period);
    if (end >= today) return 'pending';
    return addDays(end, 1) === today ? 'late' : 'missed';
  }

  function canTick(task, period, today, settings, isAdmin) {
    if (!applies(task, period) || period > today) return false;
    if (isAdmin) return true;
    return !!lastWorkingDay(task.type, period, settings) &&
      today <= addDays(periodEnd(task.type, period), 1);
  }

  function key(taskId, period) { return taskId + '|' + period; }

  // Work still open today counts only once it is done, so a score never
  // drops just because the day has begun.
  function score(tasks, done, month, today, settings) {
    var out = { daily: [0, 0], weekly: [0, 0], monthly: [0, 0], all: [0, 0], missed: 0 };
    tasks.forEach(function (t) {
      periodsIn(t.type, month).forEach(function (p) {
        var s = status(t, p, !!done[key(t.id, p)], today, settings);
        if (s !== 'done' && s !== 'late' && s !== 'missed') return;
        out[t.type][1]++; out.all[1]++;
        if (s === 'done') { out[t.type][0]++; out.all[0]++; } else out.missed++;
      });
    });
    return out;
  }

  // What to remind about today. Weekly and monthly work is only chased from
  // the last working day of its period.
  function reminders(tasks, done, today, settings) {
    var out = { daily: 0, weekly: 0, monthly: 0, late: 0 };
    tasks.forEach(function (t) {
      var now = periodOf(t.type, today), prev = periodOf(t.type, addDays(today, -1));
      if (status(t, now, !!done[key(t.id, now)], today, settings) === 'pending' &&
          today >= lastWorkingDay(t.type, now, settings)) out[t.type]++;
      if (prev !== now &&
          status(t, prev, !!done[key(t.id, prev)], today, settings) === 'late') out.late++;
    });
    return out;
  }

  return {
    addDays: addDays, addMonths: addMonths, weekday: weekday, isDate: isDate, isMonth: isMonth,
    daysOfMonth: daysOfMonth, weeksOfMonth: weeksOfMonth, periodOf: periodOf, periodEnd: periodEnd,
    bucket: bucket, isOff: isOff, lastWorkingDay: lastWorkingDay, applies: applies,
    periodsIn: periodsIn, status: status, canTick: canTick, key: key, score: score, reminders: reminders
  };
})();
if (typeof module !== 'undefined') module.exports = Logic;
