// Run: node tests/fdp-core.test.js
// Loads fdp-core.js (used by fdp.html and index.html) and checks it against
// worked examples taken from CAAM CAD 1901 Issue 01 Rev 01.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'fdp-core.js'), 'utf8');
const ctx = { module: undefined };
vm.createContext(ctx);
vm.runInContext(code + '\nthis.FDPCore = FDPCore;', ctx);
const C = ctx.FDPCore;

let pass = 0, fail = 0;
const failures = [];
function eq(name, got, want) {
  const ok = got === want;
  if (ok) pass++; else { fail++; failures.push(name + ': expected ' + want + ', got ' + got); }
}
const hm = s => { const [h, mm] = s.split(':').map(Number); return h * 60 + mm; };
const base = o => Object.assign({ reportMin: hm('09:00'), acclimatised: true, sectors: 1, extension: 'none', postFlightMin: 30 }, o);
const run = o => C.compute(base(o));
const clock = abs => C.fmtClock(abs).hm + (abs >= 1440 ? '+' + Math.floor(abs / 1440) : '');

// 1. Table A transcribed independently (CAD 1901 p.2-10). h:mm, columns 1..7, 8 or more.
const A = {
  '0600-0759': ['13:00','12:15','11:30','10:45','10:00','9:30','9:00','9:00'],
  '0800-1259': ['14:00','13:15','12:30','11:45','11:00','10:30','10:00','9:30'],
  '1300-1759': ['13:00','12:15','11:30','10:45','10:00','9:30','9:00','9:00'],
  '1800-2159': ['12:00','11:15','10:30','9:45','9:00','9:00','9:00','9:00'],
  '2200-0559': ['11:00','10:15','9:30','9:00','9:00','9:00','9:00','9:00']
};
// Band edges: every report time on either side of every boundary.
const edges = { '05:59':'2200-0559','06:00':'0600-0759','07:59':'0600-0759','08:00':'0800-1259','12:59':'0800-1259',
  '13:00':'1300-1759','17:59':'1300-1759','18:00':'1800-2159','21:59':'1800-2159','22:00':'2200-0559','00:00':'2200-0559','23:59':'2200-0559' };
for (const [t, band] of Object.entries(edges)) {
  eq('band ' + t, C.bandOf(hm(t)), band);
  for (let s = 1; s <= 10; s++) {
    const r = run({ reportMin: hm(t), sectors: s });
    eq('Table A ' + t + ' ' + s + ' sectors', C.fmtHM(r.maxFdpMin), A[band][Math.min(s, 8) - 1]);
  }
}

// 2. Table B (not acclimatised) with rest boundaries.
const B1 = ['13:00','12:15','11:30','10:45','10:00','9:15','9:00'];   // up to 18 or over 30
const B2 = ['11:30','11:00','10:30','9:45','9:00','9:00','9:00'];    // between 18 and 30
const restCases = [['12:00', B1], ['18:00', B1], ['18:01', B2], ['24:00', B2], ['30:00', B2], ['30:01', B1], ['48:00', B1]];
for (const [rest, row] of restCases) for (let s = 1; s <= 9; s++) {
  const r = run({ acclimatised: false, precedingRestMin: hm(rest), sectors: s });
  eq('Table B rest ' + rest + ' ' + s + ' sectors', C.fmtHM(r.maxFdpMin), row[Math.min(s, 7) - 1]);
}
eq('Table B needs rest input', run({ acclimatised: false }).ok, false);

// 3. 2.11 two-pilot long sectors (report 09:00, band 0800-1259).
eq('2.11 7:00 single sector = 1 sector', C.fmtHM(run({ longestSectorMin: hm('7:00') }).maxFdpMin), '14:00');
eq('2.11 7:01 = 2 sectors', C.fmtHM(run({ longestSectorMin: hm('7:01') }).maxFdpMin), '13:15');
eq('2.11 9:00 = 2 sectors', C.fmtHM(run({ longestSectorMin: hm('9:00') }).maxFdpMin), '13:15');
eq('2.11 9:01 = 3 sectors', C.fmtHM(run({ longestSectorMin: hm('9:01') }).maxFdpMin), '12:30');
eq('2.11 11:00 = 3 sectors', C.fmtHM(run({ longestSectorMin: hm('11:00') }).maxFdpMin), '12:30');
eq('2.11 11:01 = 4 sectors', C.fmtHM(run({ longestSectorMin: hm('11:01') }).maxFdpMin), '11:45');
eq('2.11 not accl 8:00 = 4 sectors Table B', C.fmtHM(run({ acclimatised: false, precedingRestMin: hm('12:00'), longestSectorMin: hm('8:00') }).maxFdpMin), '10:45');
eq('2.11 not accl 10:00 = 4 sectors', C.fmtHM(run({ acclimatised: false, precedingRestMin: hm('24:00'), longestSectorMin: hm('10:00') }).maxFdpMin), '9:45');
eq('2.11 not accl over 11 h not applicable', run({ acclimatised: false, precedingRestMin: hm('12:00'), longestSectorMin: hm('11:30') }).ok, false);
eq('2.11.2 additional pilot: no modification', C.fmtHM(run({ longestSectorMin: hm('10:00'), additionalPilot: true }).maxFdpMin), '14:00');
eq('2.11 long sector plus one more (cautious sum)', C.fmtHM(run({ sectors: 2, longestSectorMin: hm('8:00') }).maxFdpMin), '12:30');

// 4. 2.12.3 in-flight relief.
eq('2.12 bunk 2:59 no extension', C.fmtHM(run({ extension: 'bunk', inflightRestMin: hm('2:59') }).maxFdpMin), '14:00');
eq('2.12 bunk 3:00 +1:30', C.fmtHM(run({ extension: 'bunk', inflightRestMin: hm('3:00') }).maxFdpMin), '15:30');
eq('2.12 bunk 8:00 at 09:00 = 18:00', C.fmtHM(run({ extension: 'bunk', inflightRestMin: hm('8:00') }).maxFdpMin), '18:00');
eq('2.12 bunk 9:00 capped at 18:00', C.fmtHM(run({ extension: 'bunk', inflightRestMin: hm('9:00') }).maxFdpMin), '18:00');
eq('2.12 seat 3:00 +1:00', C.fmtHM(run({ extension: 'seat', inflightRestMin: hm('3:00') }).maxFdpMin), '15:00');
eq('2.12 seat 3:00 at 22:00 1 sector = 12:00', C.fmtHM(run({ reportMin: hm('22:00'), extension: 'seat', inflightRestMin: hm('3:00') }).maxFdpMin), '12:00');
eq('2.12 seat 6:00 capped at 15:00', C.fmtHM(run({ extension: 'seat', inflightRestMin: hm('6:00') }).maxFdpMin), '15:00');
eq('2.12 bunk with long sector skips 2.11', C.fmtHM(run({ extension: 'bunk', inflightRestMin: hm('4:00'), longestSectorMin: hm('12:00') }).maxFdpMin), '16:00');

// 5. 2.13 split duty (2 sectors at 09:00 = 13:15 base).
eq('2.13 break 3:29 less 0:30 = 2:59 nil', C.fmtHM(run({ sectors: 2, extension: 'split', splitBreakMin: hm('3:29'), splitAllowanceMin: 30 }).maxFdpMin), '13:15');
eq('2.13 break 3:30 = 3:00 rest +1:30', C.fmtHM(run({ sectors: 2, extension: 'split', splitBreakMin: hm('3:30'), splitAllowanceMin: 30 }).maxFdpMin), '14:45');
eq('2.13 break 10:30 = 10:00 rest +5:00', C.fmtHM(run({ sectors: 2, extension: 'split', splitBreakMin: hm('10:30'), splitAllowanceMin: 30 }).maxFdpMin), '18:15');
eq('2.13 allowance below 30 raised to 30', C.fmtHM(run({ sectors: 2, extension: 'split', splitBreakMin: hm('5:00'), splitAllowanceMin: 10 }).maxFdpMin), '15:30');
eq('2.13.4 not after reduced rest', run({ sectors: 2, extension: 'split', splitBreakMin: hm('5:00'), splitAllowanceMin: 30, reducedRestBefore: true }).ok, false);
eq('2.13 needs 2 sectors', run({ sectors: 1, extension: 'split', splitBreakMin: hm('5:00'), splitAllowanceMin: 30 }).ok, false);

// 6. 2.7.1 delayed reporting (1 sector).
let r = run({ delayed: true, originalReportMin: hm('06:00'), reportMin: hm('07:30') });
eq('2.7.1 <4h: original band 13:00', C.fmtHM(r.maxFdpMin), '13:00');
eq('2.7.1 <4h: on-chocks 20:30', clock(r.latestOnChocksAbs), '20:30');
r = run({ delayed: true, originalReportMin: hm('07:00'), reportMin: hm('08:30') });
eq('2.7.1 <4h into better band keeps original 13:00', C.fmtHM(r.maxFdpMin), '13:00');
eq('2.7.1 <4h on-chocks 21:30', clock(r.latestOnChocksAbs), '21:30');
r = run({ delayed: true, originalReportMin: hm('05:00'), reportMin: hm('09:00') });
eq('2.7.1 =4h: more limiting band 11:00', C.fmtHM(r.maxFdpMin), '11:00');
eq('2.7.1 =4h: FDP starts 09:00', clock(r.fdpStartAbs), '09:00');
eq('2.7.1 =4h: on-chocks 20:00', clock(r.latestOnChocksAbs), '20:00');
r = run({ delayed: true, originalReportMin: hm('06:30'), reportMin: hm('11:30') });
eq('2.7.1 5h: limiting 13:00', C.fmtHM(r.maxFdpMin), '13:00');
eq('2.7.1 5h: FDP starts 10:30', clock(r.fdpStartAbs), '10:30');
eq('2.7.1 5h: on-chocks 23:30', clock(r.latestOnChocksAbs), '23:30');
r = run({ delayed: true, originalReportMin: hm('23:00'), reportMin: hm('01:00') });
eq('2.7.1 across midnight 2h: band 2200 11:00', C.fmtHM(r.maxFdpMin), '11:00');

// 7. 2.14.2 rest and timeline.
r = run({ reportMin: hm('07:30'), sectors: 2, lastSectorBlockMin: hm('1:45') });
eq('Timeline: FDP 12:15', C.fmtHM(r.maxFdpMin), '12:15');
eq('Timeline: on-chocks 19:45', clock(r.latestOnChocksAbs), '19:45');
eq('Timeline: off-blocks 18:00', clock(r.latestOffBlocksAbs), '18:00');
eq('Timeline: duty end 20:15', clock(r.dutyEndAbs), '20:15');
eq('Timeline: duty 12:45', C.fmtHM(r.dutyMin), '12:45');
eq('2.14.2 rest = duty 12:45', C.fmtHM(r.minRestMin), '12:45');
eq('Next report 09:00 next day', clock(r.nextReportAbs), '09:00+1');
r = run({ reportMin: hm('22:00'), sectors: 4 });
eq('Night FDP 9:00 + 0:30 = duty 9:30', C.fmtHM(r.dutyMin), '9:30');
eq('2.14.2 short duty gives 12:00 rest', C.fmtHM(r.minRestMin), '12:00');
eq('Night duty end crosses midnight', clock(r.dutyEndAbs), '07:30+1');
r = run({ extension: 'bunk', inflightRestMin: hm('9:00') });
eq('2.14.5 duty 18:30 warns local night', r.warnings.some(w => w.ref === '2.14.5'), true);
eq('2.14.5 rest 18:30', C.fmtHM(r.minRestMin), '18:30');

// 8. 2.4 / 2.2 flags.
eq('Early start 05:30', run({ reportMin: hm('05:30') }).flags.early, true);
eq('No early start 07:00', run({ reportMin: hm('07:00') }).flags.early, false);
eq('Night duty when duty spans 02:00', run({ reportMin: hm('22:00'), sectors: 4 }).flags.night, true);
eq('No night duty on a day duty', run({ reportMin: hm('09:00') }).flags.night, false);
eq('Late finish 01:30', run({ reportMin: hm('13:30'), sectors: 3, postFlightMin: 30 }).flags.late, true); // 13:30+11:30=01:00 +0:30 = 01:30
eq('Flags not raised when not acclimatised', run({ acclimatised: false, precedingRestMin: hm('12:00'), reportMin: hm('05:30') }).flags.early, false);

// 9. Discretion is never added.
eq('2.15 discretion not added', C.fmtHM(run({}).maxFdpMin), '14:00');

// 10. Parsing.
eq('parseDur 7:45', C.parseDur('7:45'), 465);
eq('parseDur 07:45', C.parseDur('07:45'), 465);
eq('parseDur 7.75', C.parseDur('7.75'), 465);
eq('parseDur 7h45', C.parseDur('7h45'), 465);
eq('parseDur blank', C.parseDur(''), null);
eq('parseDur 7:75 invalid', Number.isNaN(C.parseDur('7:75')), true);
eq('parseClock 24:00 invalid', C.parseClock('24:00'), null);

// 11. Running totals.
const cum = C.cumulative({ d7: hm('50:00'), d14: hm('80:00'), d28: hm('150:00'), f28: hm('98:00'), f12: hm('850:00') }, hm('9:00'), hm('4:00'));
eq('2.19 7-day 59:00 is caution (60 h only if delayed)', cum[0].status, 'caution');
eq('2.19 14-day 89:00 ok', cum[1].status, 'ok');
eq('2.18 28-day 102 h after flight = caution', cum[3].status, 'caution');
eq('2.18 12-month 850 ok', cum[4].status, 'ok');
eq('2.19 7-day over 60 h', C.cumulative({ d7: hm('52:00') }, hm('9:00'), 0)[0].status, 'over');

console.log('CAD 1901 FDP calculator tests: ' + pass + ' passed, ' + fail + ' failed');
if (fail) { failures.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
