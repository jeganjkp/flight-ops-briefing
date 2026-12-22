// Run: node tests/fdp-roster.test.js
// Checks fdp-roster.js (per-duty CAD 1901 figures on the briefing page) on sample duties.
// The sample roster below is made up for testing; it is not a real roster.
'use strict';
const path = require('path');
global.FDPCore = require(path.join(__dirname, '..', 'fdp-core.js'));
const R = require(path.join(__dirname, '..', 'fdp-roster.js'));
const C = global.FDPCore;

// Same rules as the page's tzOffset: AU daylight saving first Sun Oct - first Sun Apr.
const TZ = { KUL: 8, CAN: 8, SYD: 10, KIX: 9, PER: 8 };
function sundayOf(y, m) { return 1 + (7 - new Date(Date.UTC(y, m, 1)).getUTCDay()) % 7; }
function tzOffset(st, ms) {
  const y = new Date(ms).getUTCFullYear();
  if (st === 'SYD') return 10 + ((ms >= Date.UTC(y, 9, sundayOf(y, 9)) || ms < Date.UTC(y, 3, sundayOf(y, 3))) ? 1 : 0);
  return TZ[st];
}
function utc(date, time, st) {
  const [y, m, d] = date.split('-').map(Number), [hh, mi] = time.split(':').map(Number);
  const l = Date.UTC(y, m - 1, d, hh, mi);
  return new Date(l - tzOffset(st, l) * 3600000);
}
function leg(flight, dd, dep, dt, ad, arr, at, extra) {
  return Object.assign({ flight, dep_date: dd, dep_airport: dep, dep_time: dt, arr_date: ad, arr_airport: arr, arr_time: at,
    depUTC: utc(dd, dt, dep), arrUTC: utc(ad, at, arr), deadhead: false }, extra || {});
}
// Build a duty like the page's computeDuties (report 75 min at KUL, 60 away; release +45).
function duty(legs) {
  const f = legs[0], l = legs[legs.length - 1];
  return { legs, dep_date: f.dep_date, flight: legs.map(x => x.flight).join(' / '), report_airport: f.dep_airport,
    reportUTC: new Date(f.depUTC - (f.dep_airport === 'KUL' ? 75 : 60) * 60000), releaseUTC: new Date(l.arrUTC.getTime() + 45 * 60000) };
}
const loc = (dt, st) => { const l = new Date(dt.getTime() + tzOffset(st, dt.getTime()) * 3600000); return l.toISOString().slice(5, 16).replace('T', ' '); };

let pass = 0, fail = 0; const fails = [];
const eq = (n, g, w) => { if (g === w) pass++; else { fail++; fails.push(n + ': expected ' + w + ', got ' + g); } };
const hm = m => C.fmtHM(m);

const D = [
  duty([leg('MH376', '2026-12-08', 'KUL', '09:00', '2026-12-08', 'CAN', '13:00'), leg('MH377', '2026-12-08', 'CAN', '14:30', '2026-12-08', 'KUL', '18:30')]),
  duty([leg('MH141', '2026-12-10', 'KUL', '21:00', '2026-12-11', 'SYD', '07:30')]),
  duty([leg('MH140', '2026-12-12', 'SYD', '09:30', '2026-12-12', 'KUL', '15:30')]),
  duty([leg('MH52', '2026-12-14', 'KUL', '23:30', '2026-12-15', 'KIX', '07:00')]),              // 2 local nights at KUL: still not acclimatised
  duty([leg('MH53', '2026-12-15', 'KIX', '23:00', '2026-12-16', 'KUL', '05:00')]),              // short rest at KIX
  duty([leg('DH2521', '2026-12-20', 'KUL', '10:00', '2026-12-20', 'PER', '15:30', { deadhead: true })]),
  duty([leg('MH124', '2026-12-21', 'PER', '00:30', '2026-12-21', 'KUL', '06:00', { duty_report: '2026-12-20 23:00', duty_debrief: '2026-12-21 06:40' })])
];
R.annotate(D, { tzOffset, debriefMin: 45, base: 'KUL' });
const c = D.map(d => d.cad);

// Duty 0: KUL-CAN-KUL, report 07:45 → Table A 0600-0759, 2 sectors = 12:15.
eq('d0 acclimatised', c[0].acclimatised, true);
eq('d0 basis', c[0].basis, 'Table A 0600-0759 · 2 sects');
eq('d0 max FDP', hm(c[0].maxFdpMin), '12:15');
eq('d0 planned FDP 07:45-18:30', hm(c[0].plannedFdpMin), '10:45');
eq('d0 latest on-chocks', loc(c[0].latestOnChocksUTC, 'KUL'), '12-08 20:00');
eq('d0 latest off-blocks last sector', loc(c[0].latestOffBlocksUTC, 'CAN'), '12-08 16:00');
eq('d0 margin', hm(c[0].marginMin), '1:30');
eq('d0 duty 11:30, min rest 12:00', hm(c[0].minRestMin), '12:00');
eq('d0 rest ok', c[0].restStatus, 'ok');

// Duty 1: KUL-SYD 7:30 block (SYD +11 in Dec) → 2.11.1 counts 2 sectors; report 19:45 → 1800-2159 = 11:15.
eq('d1 acclimatised', c[1].acclimatised, true);
eq('d1 long sector', c[1].longSector, true);
eq('d1 max FDP', hm(c[1].maxFdpMin), '11:15');
eq('d1 basis', c[1].basis, 'Table A 1800-2159 · 2 sects');

// Duty 2: ends SYD (+11) after starting KUL (+8): not acclimatised. Rest 08:15 11 Dec → 08:30 12 Dec SYD = 24:15.
eq('d2 not acclimatised', c[2].acclimatised, false);
eq('d2 preceding rest', hm(c[2].precedingRestMin), '24:15');
// SYD-KUL 9:00 block, not acclimatised → 4 sectors; Table B between 18 and 30 → 9:45.
eq('d2 basis', c[2].basis, 'Table B, rest 24:15 · 4 sects');
eq('d2 max FDP', hm(c[2].maxFdpMin), '9:45');
eq('d2 planned FDP 08:30 SYD-15:30 KUL', hm(c[2].plannedFdpMin), '10:00');
eq('d2 over max FDP (negative margin)', hm(c[2].marginMin), '−0:15');

// Duty 3: rest at KUL 16:15 12 Dec → 22:15 14 Dec covers 2 local nights: still not acclimatised.
eq('d3 local nights at KUL', R.localNights(c[2].endUTC, c[3].reportUTC, 'KUL', tzOffset), 2);
eq('d3 still not acclimatised', c[3].acclimatised, false);
eq('d3 Table B rest over 30', c[3].basis, 'Table B, rest 54:00 · 1 sect');
eq('d3 max FDP 13:00', hm(c[3].maxFdpMin), '13:00');

// Duty 3 runs 22:15 KUL to 07:45 KIX (+9): 8:30. Rest at KIX 07:45 → 22:00 15 Dec = 14:15.
eq('d3 planned duty', hm(c[3].plannedDutyMin), '8:30');
eq('d3 rest after', hm(c[3].restAfterMin), '14:15');
eq('d3 rest ok', c[3].restStatus, 'ok');

// Duty 5: positioning only.
eq('d5 positioning only', c[5].positioningOnly, true);
// Rest at KUL after duty 4 (05:45 16 Dec) to 08:45 20 Dec covers 3+ nights: acclimatised again.
eq('d5 acclimatised again', c[5].acclimatised, true);

// Duty 6: report and debrief from the roster stamps; PER rest after positioning 16:15 → 23:00 = 6:45.
eq('d6 report from roster', c[6].reportFromRoster, true);
eq('d6 report time', loc(c[6].reportUTC, 'PER'), '12-20 23:00');
eq('d6 basis 2200-0559 1 sector', c[6].basis, 'Table A 2200-0559 · 1 sect');
eq('d6 max FDP 11:00', hm(c[6].maxFdpMin), '11:00');
eq('d5 rest after positioning is short', c[5].restStatus, 'short');
eq('d6 night duty flag', c[6].flags.night, true);
eq('d6 last duty has no rest after', c[6].restAfterMin, null);

// Reduced rest away from base: 11:30 rest at CAN after a short duty.
const E = [
  duty([leg('MH376', '2026-12-08', 'KUL', '09:00', '2026-12-08', 'CAN', '13:00')]),
  duty([leg('MH377', '2026-12-09', 'CAN', '02:15', '2026-12-09', 'KUL', '06:15')])
];
R.annotate(E, { tzOffset });
eq('rest 11:30 away from base = reduced', E[0].cad.restStatus, 'reduced');
eq('rest 11:30 value', hm(E[0].cad.restAfterMin), '11:30');

// Extra pilot on the Sydney flights (2.11.2): long sectors count as one sector.
const F = [
  duty([leg('MH141', '2026-12-10', 'KUL', '21:00', '2026-12-11', 'SYD', '07:30')]),
  duty([leg('MH140', '2026-12-12', 'SYD', '09:30', '2026-12-12', 'KUL', '15:30')])
];
R.annotate(F, { tzOffset, extraPilot: d => d.legs[0].flight === 'MH140' });
eq('no extra pilot on MH141: 2 sectors', F[0].cad.basis, 'Table A 1800-2159 · 2 sects');
eq('extra pilot on MH140 flagged', F[1].cad.extraPilot, true);
eq('extra pilot on MH140: Table B 1 sector', F[1].cad.basis, 'Table B, rest 24:15 · 1 sect');
eq('extra pilot on MH140: max FDP 11:30', hm(F[1].cad.maxFdpMin), '11:30');
eq('extra pilot: no long-sector step', F[1].cad.longSector, false);

console.log('FDP roster tests: ' + pass + ' passed, ' + fail + ' failed');
if (fail) { fails.forEach(f => console.log('  FAIL ' + f)); process.exit(1); }
