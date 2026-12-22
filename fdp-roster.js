/* FDP per rostered duty, from CAAM CAD 1901 Issue 01 Rev 01 (via fdp-core.js).
 * Reads the briefing page's duty objects (from computeDuties) and adds d.cad to each.
 * Pure: the caller passes tzOffset(station, ms). Planning reference only; MAB OM-A governs.
 */
var FDPRoster = (function () {
  'use strict';
  var Core = (typeof FDPCore !== 'undefined') ? FDPCore : (typeof require === 'function' ? require('./fdp-core.js') : null);
  var MIN = 60000, H12 = 720;

  // "YYYY-MM-DD HH:MM" local at station -> Date (UTC), or null.
  function stampToUTC(s, station, tzOffset) {
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(String(s || '').trim());
    if (!m) return null;
    var local = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    return new Date(local - tzOffset(station, local) * 3600000);
  }

  function localMinutes(dt, station, tzOffset) {
    var l = new Date(dt.getTime() + tzOffset(station, dt.getTime()) * 3600000);
    return l.getUTCHours() * 60 + l.getUTCMinutes();
  }

  // Local nights (2.2: 8 h between 22:00 and 08:00) wholly inside a ground period at one station.
  function localNights(startUTC, endUTC, station, tzOffset) {
    if (!startUTC || !endUTC || endUTC <= startUTC) return 0;
    var n = 0, off = tzOffset(station, startUTC.getTime()) * 3600000;
    var l0 = new Date(startUTC.getTime() + off);
    var day = Date.UTC(l0.getUTCFullYear(), l0.getUTCMonth(), l0.getUTCDate()) - 86400000;
    for (; day < endUTC.getTime() + off + 86400000; day += 86400000) {
      var w0 = day + 22 * 3600000 - tzOffset(station, day) * 3600000;
      var w1 = w0 + 10 * 3600000;
      var o = Math.min(w1, endUTC.getTime()) - Math.max(w0, startUTC.getTime());
      if (o >= 8 * 3600000) n++;
    }
    return n;
  }

  /*
   duties: the page's duty objects, each with legs[] (depUTC, arrUTC, dep_airport, arr_airport,
           deadhead, duty_report?, duty_debrief?), reportUTC, releaseUTC.
   opts: { tzOffset(station, ms), debriefMin (default 45), base (default 'KUL'),
           extraPilot(duty) -> true when an additional type-rated pilot is on board (2.11.2) }
  */
  function annotate(duties, opts) {
    var tz = opts.tzOffset, debrief = opts.debriefMin == null ? 45 : opts.debriefMin, base = opts.base || 'KUL';
    var list = duties.slice().sort(function (a, b) { return a.reportUTC - b.reportUTC; });
    var accl = true, prev = null;
    for (var i = 0; i < list.length; i++) {
      var d = list[i], first = d.legs[0], last = d.legs[d.legs.length - 1];
      var rep = stampToUTC(first.duty_report, first.dep_airport, tz) || d.reportUTC;
      var end = stampToUTC(last.duty_debrief, last.arr_airport, tz) || d.releaseUTC;
      var c = { reportUTC: rep, endUTC: end, reportFromRoster: !!stampToUTC(first.duty_report, first.dep_airport, tz),
        reportStation: first.dep_airport, endStation: last.arr_airport };

      // Acclimatisation estimate (2.2): lost when a duty ends where local time differs by more than
      // 2 h from where it started; regained after 3 consecutive local nights on the ground in one zone.
      var restMin = prev ? Math.round((rep - prev.cad.endUTC) / MIN) : null;
      if (prev && !accl && localNights(prev.cad.endUTC, rep, prev.cad.endStation, tz) >= 3) accl = true;
      c.acclimatised = accl;
      c.precedingRestMin = restMin;

      var op = d.legs.filter(function (l) { return !l.deadhead; });
      c.extraPilot = !!(opts.extraPilot && opts.extraPilot(d));
      if (!op.length) {
        c.positioningOnly = true;
      } else {
        var lastOp = op[op.length - 1];
        var longest = 0;
        op.forEach(function (l) { longest = Math.max(longest, Math.round((l.arrUTC - l.depUTC) / MIN)); });
        var lastBlock = Math.round((lastOp.arrUTC - lastOp.depUTC) / MIN);
        var post = Math.max(0, Math.round((end - lastOp.arrUTC) / MIN));
        var r = Core.compute({
          reportMin: localMinutes(rep, first.dep_airport, tz),
          acclimatised: accl,
          precedingRestMin: restMin == null ? 0 : restMin,
          sectors: op.length,
          longestSectorMin: longest,
          additionalPilot: c.extraPilot,
          extension: 'none',
          postFlightMin: post,
          lastSectorBlockMin: lastBlock
        });
        c.result = r;
        c.sectors = op.length;
        c.longestSectorMin = longest;
        c.plannedFdpMin = Math.round((lastOp.arrUTC - rep) / MIN);
        c.plannedOnChocksUTC = lastOp.arrUTC;
        c.lastStation = lastOp.arr_airport;
        if (r.ok) {
          c.maxFdpMin = r.maxFdpMin;
          c.latestOnChocksUTC = new Date(rep.getTime() + r.maxFdpMin * MIN);
          c.latestOffBlocksUTC = new Date(c.latestOnChocksUTC.getTime() - lastBlock * MIN);
          c.marginMin = Math.round((c.latestOnChocksUTC - lastOp.arrUTC) / MIN);
          c.basis = (r.table.table === 'A' ? 'Table A ' + r.table.row : 'Table B, rest ' + Core.fmtHM(restMin)) +
            ' · ' + r.table.col + ' sect' + (r.table.col === '1' ? '' : 's');
          c.longSector = r.steps.some(function (s) { return s.ref === '2.11.1'; });
          c.flags = r.flags;
        }
      }
      c.plannedDutyMin = Math.round((end - rep) / MIN);
      c.minRestMin = Math.max(c.plannedDutyMin, H12);
      c.needsLocalNight = c.plannedDutyMin > 1080;
      d.cad = c;

      // After the duty: does it end more than 2 h away (in local time) from where it started?
      var offStart = tz(first.dep_airport, rep.getTime()), offEnd = tz(last.arr_airport, end.getTime());
      if (Math.abs(offEnd - offStart) > 2) accl = false;
      prev = d;
    }
    // Rest after each duty against the minimum (2.14.2); 2.14.3 allows 11 h away from base.
    for (var j = 0; j < list.length; j++) {
      var cj = list[j].cad, nx = list[j + 1];
      cj.restAfterMin = nx ? Math.round((nx.cad.reportUTC - cj.endUTC) / MIN) : null;
      if (cj.restAfterMin == null) cj.restStatus = null;
      else if (cj.restAfterMin >= cj.minRestMin) cj.restStatus = 'ok';
      else if (cj.minRestMin === H12 && cj.restAfterMin >= 660 && cj.endStation !== base) cj.restStatus = 'reduced';
      else cj.restStatus = 'short';
    }
    return duties;
  }

  return { annotate: annotate, localNights: localNights, stampToUTC: stampToUTC };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = FDPRoster;
