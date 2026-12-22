/* FDP core (CAAM CAD 1901 Iss 01 Rev 01): pure functions, no DOM. Tested by tests/fdp-core.test.js. */
var FDPCore = (function () {
  'use strict';
  var SOURCE = 'CAAM CAD 1901 Flight Time Limitations, Issue 01 Rev 01 (15 Nov 2021)';
  var BANDS = [
    { key: '0600-0759', lo: 360, hi: 479 },
    { key: '0800-1259', lo: 480, hi: 779 },
    { key: '1300-1759', lo: 780, hi: 1079 },
    { key: '1800-2159', lo: 1080, hi: 1319 },
    { key: '2200-0559', lo: 1320, hi: 359 }
  ];
  // Table A (2.10): two or more flight crew, acclimatised. Columns: 1..7 sectors, 8 or more. Hours.
  var TABLE_A = {
    '0600-0759': [13, 12.25, 11.5, 10.75, 10, 9.5, 9, 9],
    '0800-1259': [14, 13.25, 12.5, 11.75, 11, 10.5, 10, 9.5],
    '1300-1759': [13, 12.25, 11.5, 10.75, 10, 9.5, 9, 9],
    '1800-2159': [12, 11.25, 10.5, 9.75, 9, 9, 9, 9],
    '2200-0559': [11, 10.25, 9.5, 9, 9, 9, 9, 9]
  };
  // Table B (2.10): two or more flight crew, not acclimatised. Columns: 1..6 sectors, 7 or more. Hours.
  var TABLE_B = {
    'Up to 18 or over 30': [13, 12.25, 11.5, 10.75, 10, 9.25, 9],
    'Between 18 and 30': [11.5, 11, 10.5, 9.75, 9, 9, 9]
  };
  var DAY = 1440;

  function mod(n, m) { return ((n % m) + m) % m; }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function bandOf(min) {
    var m = mod(Math.floor(min), DAY);
    for (var i = 0; i < BANDS.length; i++) {
      var b = BANDS[i];
      if (b.lo <= b.hi ? (m >= b.lo && m <= b.hi) : (m >= b.lo || m <= b.hi)) return b.key;
    }
    return null;
  }

  function tableA(band, sectors) {
    var col = Math.min(sectors, 8);
    return { min: Math.round(TABLE_A[band][col - 1] * 60), row: band, col: col === 8 ? '8 or more' : String(col), colIndex: col - 1 };
  }

  function restRowB(restMin) { return (restMin > 1080 && restMin <= 1800) ? 'Between 18 and 30' : 'Up to 18 or over 30'; }

  function tableB(restMin, sectors) {
    var row = restRowB(restMin);
    var col = Math.min(sectors, 7);
    return { min: Math.round(TABLE_B[row][col - 1] * 60), row: row, col: col === 7 ? '7 or more' : String(col), colIndex: col - 1 };
  }

  // 2.11.1: sectors counted for a single sector longer than 7 h, two-pilot crew only.
  function longSectorCount(lenMin, acclimatised) {
    if (!(lenMin > 420)) return null;
    if (lenMin <= 540) return acclimatised ? 2 : 4;
    if (lenMin <= 660) return acclimatised ? 3 : 4;
    return acclimatised ? 4 : 'NA';
  }

  // Parse a duration: "7:45", "07:45", "7.75", "7", "7h45". Returns minutes or null.
  function parseDur(s) {
    if (s === null || s === undefined) return null;
    s = String(s).trim().toLowerCase().replace(/\s+/g, '');
    if (s === '') return null;
    var m = s.match(/^(\d{1,3})[:h](\d{1,2})m?$/);
    if (m) { var mm = +m[2]; if (mm > 59) return NaN; return (+m[1]) * 60 + mm; }
    if (/^\d{1,3}(\.\d+)?$/.test(s)) return Math.round(parseFloat(s) * 60);
    return NaN;
  }

  function parseClock(s) {
    var m = String(s || '').match(/^(\d{1,2}):(\d{2})/);
    if (!m) return null;
    var h = +m[1], mi = +m[2];
    if (h > 23 || mi > 59) return null;
    return h * 60 + mi;
  }

  function fmtHM(min) {
    if (min === null || min === undefined || isNaN(min)) return '–';
    var neg = min < 0; min = Math.abs(Math.round(min));
    return (neg ? '−' : '') + Math.floor(min / 60) + ':' + pad(min % 60);
  }

  function fmtClock(abs) {
    var d = Math.floor(abs / DAY), m = mod(Math.round(abs), DAY);
    return { hhmm: pad(Math.floor(m / 60)) + pad(m % 60), hm: pad(Math.floor(m / 60)) + ':' + pad(m % 60), day: d };
  }

  function overlaps(a0, a1, w0, w1) { return a0 < w1 && a1 > w0; }

  function anyWindow(a0, a1, w0, w1) {
    for (var d = Math.floor(a0 / DAY) - 1; d <= Math.floor(a1 / DAY) + 1; d++) {
      if (overlaps(a0, a1, d * DAY + w0, d * DAY + w1)) return true;
    }
    return false;
  }

  /*
   inp: {
     reportMin (0-1439, actual report, local), delayed, originalReportMin,
     acclimatised, precedingRestMin, sectors, longestSectorMin, additionalPilot,
     extension ('none'|'bunk'|'seat'|'split'), inflightRestMin, splitBreakMin, splitAllowanceMin,
     reducedRestBefore, postFlightMin, lastSectorBlockMin
   }
   All absolute times returned are minutes from 00:00 local on the report date.
  */
  function compute(inp) {
    var r = { ok: false, errors: [], warnings: [], notes: [], steps: [] };
    var sectors = inp.sectors;
    if (inp.reportMin === null || inp.reportMin === undefined || isNaN(inp.reportMin)) r.errors.push('Enter a report time.');
    if (!(sectors >= 1) || Math.floor(sectors) !== sectors) r.errors.push('Enter a whole number of sectors, 1 or more.');
    if (!inp.acclimatised && !(inp.precedingRestMin >= 0)) r.errors.push('Enter the preceding rest (needed for Table B).');
    var ext = inp.extension || 'none';
    var post = inp.postFlightMin === null || inp.postFlightMin === undefined || isNaN(inp.postFlightMin) ? 30 : inp.postFlightMin;
    if (post < 0) r.errors.push('Post-flight duty cannot be negative.');
    if (r.errors.length) return r;

    // 2.7.1 delayed reporting
    var reportAbs = inp.reportMin;
    var bandMins = [reportAbs];
    var fdpStart = reportAbs;
    var delayMode = null;
    if (inp.delayed) {
      if (inp.originalReportMin === null || inp.originalReportMin === undefined || isNaN(inp.originalReportMin)) {
        r.errors.push('Enter the original report time.'); return r;
      }
      var orig = inp.originalReportMin;
      if (orig > reportAbs) orig -= DAY; // original was on the previous day
      var delay = reportAbs - orig;
      if (delay <= 0) { r.errors.push('The delayed report time must be later than the original one.'); return r; }
      if (delay < 240) {
        delayMode = 'short';
        bandMins = [orig];
        fdpStart = reportAbs;
        r.steps.push({ ref: '2.7.1', text: 'Delay of ' + fmtHM(delay) + ' is under 4 h, so the limit comes from the original report time (' + fmtClock(orig).hm + ') and the FDP starts at the actual report time.' });
      } else {
        delayMode = 'long';
        bandMins = [orig, reportAbs];
        fdpStart = orig + 240;
        r.steps.push({ ref: '2.7.1', text: 'Delay of ' + fmtHM(delay) + ' is 4 h or more, so the more limiting of the original and actual time bands applies, and the FDP starts 4 h after the original report time, at ' + fmtClock(fdpStart).hm + '.' });
      }
      if (delay >= 600) r.notes.push({ ref: '2.7.2', text: 'If you were told of the delay 10 h or more ahead and left undisturbed until an agreed hour, that time counts as rest and the FDP is worked from the new report time instead.' });
    }

    // 2.11 long sectors, two pilots only
    var counted = sectors;
    var augmented = !!inp.additionalPilot || ext === 'bunk' || ext === 'seat';
    var L = inp.longestSectorMin;
    if (L !== null && L !== undefined && !isNaN(L) && L > 420) {
      if (augmented) {
        r.steps.push({ ref: '2.11.2', text: 'Longest sector is ' + fmtHM(L) + ', but with an additional type-rated pilot the long-sector rule does not apply; the actual ' + sectors + ' sector(s) are used.' });
      } else {
        var eq = longSectorCount(L, !!inp.acclimatised);
        if (eq === 'NA') {
          r.errors.push('A sector over 11 h with two pilots who are not acclimatised is marked "Not applicable" in CAD 1901 2.11.1, so no FDP can be planned this way. An augmented crew is needed; check your OM-A.');
          return r;
        }
        counted = (sectors - 1) + eq;
        r.steps.push({ ref: '2.11.1', text: 'Longest sector ' + fmtHM(L) + ' with two pilots counts as ' + eq + ' sectors' + (sectors > 1 ? ', plus ' + (sectors - 1) + ' other sector(s), giving ' + counted + '.' : '.') });
        if (sectors > 1) r.notes.push({ ref: '2.11.1', text: 'CAD 1901 does not say how a long sector combines with other sectors in one FDP. This page adds them, which is the cautious reading. Check your OM-A.' });
      }
    }

    // 2.10 table lookup
    var base, look, lookups = [];
    if (inp.acclimatised) {
      for (var i = 0; i < bandMins.length; i++) lookups.push(tableA(bandOf(bandMins[i]), counted));
      look = lookups[0];
      for (var j = 1; j < lookups.length; j++) if (lookups[j].min < look.min) look = lookups[j];
      base = look.min;
      look.table = 'A';
      r.steps.push({ ref: '2.10 Table A', text: 'Acclimatised, start ' + look.row + ', ' + look.col + ' sector(s): ' + fmtHM(base) + '.' + (lookups.length > 1 ? ' (Other band ' + (lookups[0] === look ? lookups[1].row : lookups[0].row) + ' gives ' + fmtHM(lookups[0] === look ? lookups[1].min : lookups[0].min) + '.)' : '') });
    } else {
      look = tableB(inp.precedingRestMin, counted);
      look.table = 'B';
      base = look.min;
      r.steps.push({ ref: '2.10 Table B', text: 'Not acclimatised, preceding rest ' + fmtHM(inp.precedingRestMin) + ' (' + look.row.toLowerCase() + ' h), ' + look.col + ' sector(s): ' + fmtHM(base) + '.' });
      if (inp.precedingRestMin === 1080 || inp.precedingRestMin === 1800) r.notes.push({ ref: '2.10 Table B', text: 'Rest of exactly 18 h is taken as "up to 18" and exactly 30 h as "between 18 and 30". The table does not say which row a boundary falls in; check your OM-A.' });
      r.notes.push({ ref: '2.10 Table B', text: 'Inserting a short duty into a rest of 18 to 30 h to get the longer Table B figure is not permitted.' });
    }
    r.table = look;

    // Extensions
    var extMin = 0, cap = null;
    if (ext === 'bunk' || ext === 'seat') {
      var ir = inp.inflightRestMin;
      if (!(ir >= 0)) { r.errors.push('Enter the total in-flight rest.'); return r; }
      if (ir < 180) {
        r.steps.push({ ref: '2.12.3', text: 'In-flight rest of ' + fmtHM(ir) + ' is under 3 h, so no extension.' });
      } else {
        extMin = Math.floor(ext === 'bunk' ? ir / 2 : ir / 3);
        cap = ext === 'bunk' ? 1080 : 900;
        r.steps.push({ ref: '2.12.3', text: 'In-flight rest in a ' + ext + ' of ' + fmtHM(ir) + ' adds ' + (ext === 'bunk' ? 'one half' : 'one third') + ': +' + fmtHM(extMin) + ', up to a maximum FDP of ' + fmtHM(cap) + '.' });
      }
      r.notes.push({ ref: '2.12.1', text: 'The relieving crew member must hold equal or better qualifications, and the rest facility must be screened from the flight deck and passengers (2.12.2).' });
    } else if (ext === 'split') {
      if (inp.reducedRestBefore) {
        r.errors.push('Split duty cannot follow a reduced rest (2.13.4).'); return r;
      }
      var br = inp.splitBreakMin;
      if (!(br >= 0)) { r.errors.push('Enter the ground time between sectors.'); return r; }
      if (sectors < 2) { r.errors.push('Split duty needs two or more sectors (2.13.1).'); return r; }
      var allow = inp.splitAllowanceMin;
      if (!(allow >= 30)) {
        r.warnings.push({ ref: '2.13.2', text: 'Pre- and post-flight duties inside the break must be at least 30 min in total; 30 min was used.' });
        allow = 30;
      }
      var cr = br - allow;
      if (cr < 180) {
        r.steps.push({ ref: '2.13.1', text: 'Consecutive rest of ' + fmtHM(Math.max(cr, 0)) + ' (break ' + fmtHM(br) + ' less ' + allow + ' min duties) is under 3 h, so no extension.' });
      } else {
        var credit = Math.min(cr, 600);
        extMin = Math.floor(credit / 2);
        r.steps.push({ ref: '2.13.1', text: 'Consecutive rest of ' + fmtHM(cr) + ' (break ' + fmtHM(br) + ' less ' + allow + ' min duties) adds one half: +' + fmtHM(extMin) + '.' });
        if (cr > 600) r.warnings.push({ ref: '2.13.1', text: 'The split-duty table stops at 10 h of rest, so the extension was held at 5:00. A break this long may count as a rest period; check your OM-A.' });
        r.notes.push({ ref: '2.13.2', text: cr > 360 ? 'Rest over 6 h needs suitable accommodation provided by the operator.' : 'Rest of 6 h or less needs a quiet, comfortable place not open to the public.' });
      }
    }

    var maxFdp = base + extMin;
    if (cap !== null && maxFdp > cap) {
      r.steps.push({ ref: '2.12.3', text: 'Capped at the in-flight relief maximum of ' + fmtHM(cap) + '.' });
      maxFdp = cap;
    }
    r.baseMin = base; r.extMin = maxFdp - base; r.maxFdpMin = maxFdp;
    r.fdpStartAbs = fdpStart; r.reportAbs = reportAbs; r.delayMode = delayMode;
    r.latestOnChocksAbs = fdpStart + maxFdp;
    r.steps.push({ ref: '2.3', text: 'Maximum FDP ' + fmtHM(maxFdp) + ' from ' + fmtClock(fdpStart).hm + ' gives latest on-chocks at ' + fmtClock(r.latestOnChocksAbs).hm + (r.latestOnChocksAbs >= DAY ? ' (+' + Math.floor(r.latestOnChocksAbs / DAY) + ' day)' : '') + '.' });

    if (inp.lastSectorBlockMin > 0) {
      r.latestOffBlocksAbs = r.latestOnChocksAbs - inp.lastSectorBlockMin;
      r.steps.push({ ref: 'FDP end', text: 'Less the last sector block time of ' + fmtHM(inp.lastSectorBlockMin) + ': latest off-blocks ' + fmtClock(r.latestOffBlocksAbs).hm + '.' });
    } else r.latestOffBlocksAbs = null;

    r.postFlightMin = post;
    r.dutyEndAbs = r.latestOnChocksAbs + post;
    r.dutyMin = r.dutyEndAbs - fdpStart;
    if (post < 30) r.warnings.push({ ref: '2.10.1', text: 'CAD 1901 sets 30 min post-flight as the minimum for major operators (15 min for others).' });
    r.steps.push({ ref: '2.10.1', text: 'Post-flight duty ' + post + ' min: duty ends ' + fmtClock(r.dutyEndAbs).hm + ', a duty of ' + fmtHM(r.dutyMin) + '.' });

    // 2.14.2 minimum rest
    r.minRestMin = Math.max(r.dutyMin, 720);
    r.nextReportAbs = r.dutyEndAbs + r.minRestMin;
    r.steps.push({ ref: '2.14.2', text: 'Minimum rest is the longer of the duty (' + fmtHM(r.dutyMin) + ') and 12:00: ' + fmtHM(r.minRestMin) + '. Earliest next report ' + fmtClock(r.nextReportAbs).hm + '.' });
    if (r.dutyMin > 1080) r.warnings.push({ ref: '2.14.5', text: 'Duty over 18 h: the rest after it must include a local night (8 h between 22:00 and 08:00).' });
    r.notes.push({ ref: '2.14.3–2.16.1', text: 'Rest may be reduced only as the CAD allows: away from base a 12 h rest to 11 h with accommodation (2.14.3); at home base by up to 1 h but not below 12 h (2.14.4); by the pilot-in-command, exceptionally, not below 10 h at accommodation (2.16.1).' });

    // 2.15 discretion: shown, never added
    r.notes.push({ ref: '2.15', text: 'Pilot-in-command\u2019s discretion can extend the FDP by up to 3 h (to ' + fmtClock(r.latestOnChocksAbs + 180).hm + ' on-chocks), limited to 2 h before the first and middle sectors' + (inp.reducedRestBefore ? '. After a reduced rest it is allowed only for unforeseen events on the last sector (2.15.3)' : '') + '. It is not for planning, and an extension over 2 h is reported to CAAM within 14 days.' });

    // 2.4 additional limits, acclimatised only
    var a0 = fdpStart, a1 = r.dutyEndAbs, rep = mod(reportAbs, DAY), endM = mod(r.dutyEndAbs, DAY);
    r.flags = { early: false, night: false, late: false, window0100: false };
    if (inp.acclimatised) {
      if (rep >= 300 && rep < 420) { r.flags.early = true; r.warnings.push({ ref: '2.2', text: 'Early start: report between 05:00 and 06:59.' }); }
      if (anyWindow(a0, a1, 120, 300)) { r.flags.night = true; r.warnings.push({ ref: '2.2, 2.4.1.3', text: 'Night duty: part of the duty falls between 02:00 and 04:59. For 2 or 3 such nights in a row, you must be free of duty by 21:00 before the block (or the operator option in 2.4.1.4–2.4.1.6).' }); }
      if (endM >= 60 && endM < 120) { r.flags.late = true; r.warnings.push({ ref: '2.2', text: 'Late finish: duty ends between 01:00 and 01:59.' }); }
      if (anyWindow(a0, a1, 60, 420)) { r.flags.window0100 = true; r.warnings.push({ ref: '2.4.1.1', text: 'Duty touches 01:00–06:59: no more than 3 such duties in a row and 4 in any 7 days, and a run ends only with 34 h free of them.' }); }
    } else {
      r.notes.push({ ref: '2.4.1.1', text: 'The early, late and night duty limits in 2.4 apply only to acclimatised crew.' });
    }
    if (inp.reducedRestBefore) r.notes.push({ ref: '2.14.6', text: 'After a reduced rest followed by an extended FDP, the next rest cannot be reduced.' });

    r.ok = true;
    return r;
  }

  // 2.18, 2.19 running totals. All minutes; null = not given.
  function cumulative(c, dutyMin, flightMin) {
    var rows = [];
    function add(label, ref, limit, before, plus, soft) {
      if (before === null || before === undefined || isNaN(before)) return;
      var after = before + (plus || 0), st;
      if (soft && after > limit && after <= soft) st = 'caution';
      else st = after > (soft || limit) ? 'over' : (after > limit ? 'over' : 'ok');
      rows.push({ label: label, ref: ref, limit: limit, before: before, after: after, status: st });
    }
    add('Duty 7 days, 55 h', '2.19.1(a)', 3300, c.d7, dutyMin, 3600);
    add('Duty 14 days, 95 h', '2.19.1(b)', 5700, c.d14, dutyMin);
    add('Duty 28 days, 190 h', '2.19.1(c)', 11400, c.d28, dutyMin);
    if (c.f28 !== null && c.f28 !== undefined && !isNaN(c.f28)) {
      var after = c.f28 + (flightMin || 0);
      rows.push({ label: 'Flight time 28 days, 100 h', ref: '2.18.1(a)', limit: 6000, before: c.f28, after: after, status: c.f28 > 6000 ? 'over' : (after > 6000 ? 'caution' : 'ok') });
    }
    if (c.f12 !== null && c.f12 !== undefined && !isNaN(c.f12)) {
      rows.push({ label: 'Flight time 12 months, 900 h', ref: '2.18.1(b)', limit: 54000, before: c.f12, after: c.f12, status: c.f12 > 54000 ? 'over' : 'ok' });
    }
    return rows;
  }

  return { SOURCE: SOURCE, TABLE_A: TABLE_A, TABLE_B: TABLE_B, BANDS: BANDS, bandOf: bandOf, tableA: tableA, tableB: tableB,
    restRowB: restRowB, longSectorCount: longSectorCount, parseDur: parseDur, parseClock: parseClock, fmtHM: fmtHM, fmtClock: fmtClock,
    compute: compute, cumulative: cumulative };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = FDPCore;
