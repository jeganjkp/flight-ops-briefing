// Duty, FDP and FTL logic shared by the briefing page (index.html, loaded as a
// classic script) and the next-duty Supabase function (imported for its side
// effect). Everything is exposed on globalThis.DutyCore.
//
// The next-duty function deploys a copy of this file next to its index.ts:
// redeploy it whenever this file changes.
(function () {
// Standard (non-DST) offsets. tzOffset() adds +1 for daylight saving:
// SYD/MEL/ADL first Sun Oct - first Sun Apr; AKL last Sun Sep - first Sun Apr;
// LHR/CDG/FRA/AMS/ZRH/MUC last Sun Mar - last Sun Oct.
const TZ_OFFSETS = {
  KUL:8, KCH:8, CAN:8, PVG:8, PEK:8, PKX:8, CTU:8, XIY:8, HKG:8, TPE:8, PER:8,
  SYD:10, MEL:10, BNE:10,
  ADL:9.5,
  KIX:9, NRT:9, HND:9, NGO:9, ICN:9,
  BKK:7, CGK:7,
  DPS:8,
  DEL:5.5, BOM:5.5, NMI:5.5,
  AKL:12,
  DXB:4, DOH:3, JED:3,
  LHR:0, CDG:1, FRA:1, AMS:1, ZRH:1, MUC:1,
};
const AU_DST = new Set(['SYD','MEL','ADL']);
const NZ_DST = new Set(['AKL']);
const EU_DST = new Set(['LHR','CDG','FRA','AMS','ZRH','MUC']);
// Day of month of the first (n=1) or last (n=-1) Sunday of a 0-based month.
function sundayOf(y, m, n){
  if(n > 0) return 1 + (7 - new Date(Date.UTC(y,m,1)).getUTCDay()) % 7;
  const last = new Date(Date.UTC(y,m+1,0));
  return last.getUTCDate() - last.getUTCDay();
}
// UTC offset in hours for a station at a given instant (ms). Transition-hour precision is not needed.
function tzOffset(station, ms){
  const base = TZ_OFFSETS[station];
  const y = new Date(ms).getUTCFullYear();
  if(AU_DST.has(station)){
    return base + ((ms >= Date.UTC(y,9,sundayOf(y,9,1)) || ms < Date.UTC(y,3,sundayOf(y,3,1))) ? 1 : 0);
  }
  if(NZ_DST.has(station)){
    return base + ((ms >= Date.UTC(y,8,sundayOf(y,8,-1)) || ms < Date.UTC(y,3,sundayOf(y,3,1))) ? 1 : 0);
  }
  if(EU_DST.has(station)){
    return base + ((ms >= Date.UTC(y,2,sundayOf(y,2,-1),1) && ms < Date.UTC(y,9,sundayOf(y,9,-1),1)) ? 1 : 0);
  }
  return base;
}

const REPORT_BUFFER_MIN_HOME = 75;
const REPORT_BUFFER_MIN_AWAY = 60;
const DEBRIEF_BUFFER_MIN = 45;
function reportBufferMin(depAirport){ return depAirport === 'KUL' ? REPORT_BUFFER_MIN_HOME : REPORT_BUFFER_MIN_AWAY; }

function toUTC(dateStr, timeStr, station){
  const [y,m,d] = dateStr.split('-').map(Number);
  const [hh,mi] = timeStr.split(':').map(Number);
  const localMs = Date.UTC(y,m-1,d,hh,mi);
  return new Date(localMs - tzOffset(station, localMs)*3600000);
}

function computeLegs(roster){
  const legs = roster.legs.map(leg => {
    const depUTC = toUTC(leg.dep_date, leg.dep_time, leg.dep_airport);
    const arrUTC = toUTC(leg.arr_date, leg.arr_time, leg.arr_airport);
    const block = arrUTC - depUTC;
    const reportUTC = new Date(depUTC.getTime() - reportBufferMin(leg.dep_airport)*60000);
    const releaseUTC = new Date(arrUTC.getTime() + DEBRIEF_BUFFER_MIN*60000);
    const duty = releaseUTC - reportUTC;
    return {...leg, depUTC, arrUTC, block, reportUTC, releaseUTC, duty, deadhead: isDeadhead(leg), logsFT: logsFlightTime(leg)};
  });
  return legs;
}

// Positioning (deadhead, work type PS): duty time, but not flight time or an FDP sector.
function isDeadhead(leg){ return leg.deadhead === true || leg.work_type === 'PS' || /^DH\s?\d/i.test(leg.flight || ''); }
// Flight time is logged only at the controls: not when positioning, and not as
// safety pilot (work type SFP), which is still a working FDP sector.
function logsFlightTime(leg){ return !isDeadhead(leg) && leg.work_type !== 'SFP' && leg.logs_flight_time !== false; }

// Legs separated by less than this ground time belong to one duty period (turnarounds,
// multi-sector days). Any genuine rest period is far longer.
const MAX_SAME_DUTY_GROUND_MIN = 6*60;

function computeDuties(legs){
  const sorted = [...legs].sort((a,b)=> a.depUTC - b.depUTC);
  const duties = [];
  for(const l of sorted){
    const cur = duties[duties.length-1];
    if(cur && l.depUTC - cur.legs[cur.legs.length-1].arrUTC <= MAX_SAME_DUTY_GROUND_MIN*60000) cur.legs.push(l);
    else duties.push({legs:[l]});
  }
  for(const d of duties){
    const first = d.legs[0], last = d.legs[d.legs.length-1];
    const operating = d.legs.filter(l => !l.deadhead);
    d.dep_date = first.dep_date;
    d.flight = d.legs.map(l => l.flight).join(' / ');
    d.route = [first.dep_airport, ...d.legs.map(l => l.arr_airport)].join(' → ');
    d.reportUTC = first.reportUTC;
    d.releaseUTC = last.releaseUTC;
    d.report_airport = first.dep_airport;
    d.release_airport = last.arr_airport;
    d.duty = d.releaseUTC - d.reportUTC;
    d.block = operating.filter(l => l.logsFT).reduce((t,l) => t + l.block, 0);
    d.deadheadBlock = d.legs.filter(l => l.deadhead).reduce((t,l) => t + l.block, 0);
    d.noFtBlock = operating.filter(l => !l.logsFT).reduce((t,l) => t + l.block, 0);
    d.sectors = operating.length;
    // FDP ends at release after the last operating sector; positioning after it is duty only.
    d.fdp = operating.length ? operating[operating.length-1].releaseUTC - d.reportUTC : 0;
  }
  for(let i=0;i<duties.length;i++){
    duties[i].restAfter = i < duties.length-1 ? duties[i+1].reportUTC - duties[i].releaseUTC : null;
  }
  return duties;
}

function tagLabel(cls){
  return cls === 'alert' ? 'Alert' : (cls === 'watch' ? 'Watch' : 'OK');
}

const FDP_TABLE_A_HOURS = [
  {label:'0600-0759', test:m=> m>=360 && m<=479,  limits:[13,12.25,11.5,10.75,10,9.5,9,9]},
  {label:'0800-1259', test:m=> m>=480 && m<=779,  limits:[14,13.25,12.5,11.75,11,10.5,10,9.5]},
  {label:'1300-1759', test:m=> m>=780 && m<=1079, limits:[13,12.25,11.5,10.75,10,9.5,9,9]},
  {label:'1800-2159', test:m=> m>=1080 && m<=1319,limits:[12,11.25,10.5,9.75,9,9,9,9]},
  {label:'2200-0559', test:m=> m>=1320 || m<360,  limits:[11,10.25,9.5,9,9,9,9,9]},
];
function localMinutesOfDay(dtUTC, station){
  const local = new Date(dtUTC.getTime() + tzOffset(station, dtUTC.getTime())*3600000);
  return local.getUTCHours()*60 + local.getUTCMinutes();
}
function getFDPLimitMs(reportLocalMin, sectors){
  const bracket = FDP_TABLE_A_HOURS.find(b => b.test(reportLocalMin));
  const idx = Math.min(Math.max(sectors,1),8) - 1;
  return {bracket: bracket.label, limitMs: bracket.limits[idx] * 3600000};
}
function pctTag(valueMs, limitMs){
  const pct = Math.round(valueMs/limitMs*100);
  const cls = valueMs > limitMs ? 'alert' : (pct >= 85 ? 'watch' : 'ok');
  return {pct, cls, label: tagLabel(cls)};
}

// Display time zone of each station, for consumers that show local times.
const IANA_TZ = {
  KUL:'Asia/Kuala_Lumpur', KCH:'Asia/Kuching', CAN:'Asia/Shanghai', PVG:'Asia/Shanghai',
  PEK:'Asia/Shanghai', PKX:'Asia/Shanghai', CTU:'Asia/Shanghai', XIY:'Asia/Shanghai',
  HKG:'Asia/Hong_Kong', TPE:'Asia/Taipei', PER:'Australia/Perth', SYD:'Australia/Sydney',
  MEL:'Australia/Melbourne', BNE:'Australia/Brisbane', ADL:'Australia/Adelaide',
  KIX:'Asia/Tokyo', NRT:'Asia/Tokyo', HND:'Asia/Tokyo', NGO:'Asia/Tokyo', ICN:'Asia/Seoul',
  BKK:'Asia/Bangkok', CGK:'Asia/Jakarta', DPS:'Asia/Makassar',
  DEL:'Asia/Kolkata', BOM:'Asia/Kolkata', NMI:'Asia/Kolkata', AKL:'Pacific/Auckland',
  DXB:'Asia/Dubai', DOH:'Asia/Qatar', JED:'Asia/Riyadh',
  LHR:'Europe/London', CDG:'Europe/Paris', FRA:'Europe/Berlin', AMS:'Europe/Amsterdam',
  ZRH:'Europe/Zurich', MUC:'Europe/Berlin',
};

// FDP check for one duty, as the page's FDP table shows it.
function fdpStatus(duty){
  if(!duty.sectors) return {fdp: null, limitMs: null, status: 'Positioning'};
  const {limitMs} = getFDPLimitMs(localMinutesOfDay(duty.reportUTC, duty.report_airport), duty.sectors);
  return {fdp: duty.fdp, limitMs, status: pctTag(duty.fdp, limitMs).label};
}

// Compact next-duty summary: the first flight or standby duty not yet released,
// the two after it, and the planned rest before it. Days off are not duties.
// Times are UTC ISO 8601; *_tz give each end's display time zone.
function buildNextDuty(roster, nowMs){
  const iso = d => (d instanceof Date && Number.isFinite(d.getTime())) ? d.toISOString().replace(/\.\d{3}Z$/, 'Z') : null;
  const minutes = ms => ms == null ? null : Math.round(ms / 60000);
  const flightDuties = computeDuties(computeLegs(roster).filter(l => Number.isFinite(l.depUTC.getTime()) && Number.isFinite(l.arrUTC.getTime())))
    .map(d => {
      const first = d.legs[0], last = d.legs[d.legs.length-1], f = fdpStatus(d);
      return {
        start: d.reportUTC, end: d.releaseUTC,
        out: {
          type: 'flight',
          flight: d.legs.map(l => l.flight).join('/'),
          route: {origin: first.dep_airport, destination: last.arr_airport},
          origin_tz: IANA_TZ[first.dep_airport] || null,
          destination_tz: IANA_TZ[last.arr_airport] || null,
          report: iso(d.reportUTC), std: iso(first.depUTC), sta: iso(last.arrUTC), release: iso(d.releaseUTC),
          sectors: d.sectors,
          fdp_minutes: minutes(f.fdp), max_fdp_minutes: minutes(f.limitMs), ftl_status: f.status,
        },
      };
    });
  const standbys = (roster.standby || []).flatMap(sb => (sb.dates || []).map(date => {
    const start = toUTC(date, sb.report, sb.location);
    let end = toUTC(date, sb.release, sb.location);
    if(end <= start) end = new Date(end.getTime() + 86400000);   // release after midnight
    return {
      start, end,
      out: {
        type: 'standby', flight: sb.code,
        route: {origin: sb.location, destination: sb.location},
        origin_tz: IANA_TZ[sb.location] || null, destination_tz: IANA_TZ[sb.location] || null,
        report: iso(start), std: null, sta: null, release: iso(end),
        sectors: 0, fdp_minutes: null, max_fdp_minutes: null, ftl_status: null,
      },
    };
  })).filter(x => Number.isFinite(x.start.getTime()) && Number.isFinite(x.end.getTime()));
  const timeline = [...flightDuties, ...standbys].sort((a, b) => a.start - b.start);
  const upcoming = timeline.filter(x => x.end.getTime() > nowMs);
  const next = upcoming[0] || null;
  const prev = next ? timeline.filter(x => x.end <= next.start).pop() : null;
  return {
    generated_at: iso(new Date(nowMs)),
    next: next ? next.out : null,
    after: upcoming.slice(1, 3).map(x => x.out),
    rest_before_next: prev ? Math.round((next.start - prev.end) / 360000) / 10 : null,
  };
}

globalThis.DutyCore = {
  TZ_OFFSETS, IANA_TZ, tzOffset, toUTC, reportBufferMin, DEBRIEF_BUFFER_MIN,
  isDeadhead, logsFlightTime, computeLegs, computeDuties,
  FDP_TABLE_A_HOURS, localMinutesOfDay, getFDPLimitMs, pctTag, tagLabel, fdpStatus,
  buildNextDuty,
};
})();
