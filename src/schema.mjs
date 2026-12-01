/**
 * Validators for the feed output. Each returns a list of error strings (empty = valid).
 */

export const SPORT_IDS = ['alpine', 'biathlon', 'skijumping', 'f1', 'f2', 'f3', 'motogp', 'moto2', 'moto3'];
export const SPORTS = [
  { id: 'alpine', name: 'Alpine skiing', available: true },
  { id: 'biathlon', name: 'Biathlon', available: false },
  { id: 'skijumping', name: 'Ski jumping', available: true },
  { id: 'f1', name: 'Formula 1', available: true },
  { id: 'f2', name: 'Formula 2', available: false },
  { id: 'f3', name: 'Formula 3', available: false },
  { id: 'motogp', name: 'MotoGP', available: false },
  { id: 'moto2', name: 'Moto2', available: false },
  { id: 'moto3', name: 'Moto3', available: false },
];

const STATUSES = ['scheduled', 'live', 'finished', 'cancelled'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(Z|[+-]\d{2}:\d{2})$/;

const isStr = (v) => typeof v === 'string' && v.length > 0;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function validRace(r, p, errs) {
  if (!isObj(r)) { errs.push(`${p}: not an object`); return; }
  if (!isStr(r.id)) errs.push(`${p}.id missing`);
  if (!isStr(r.title)) errs.push(`${p}.title missing`);
  if (!isStr(r.discipline)) errs.push(`${p}.discipline missing`);
  if (!['M', 'W', 'X'].includes(r.gender)) errs.push(`${p}.gender invalid: ${r.gender}`);
  if (!(isStr(r.start) && (DATE_RE.test(r.start) || ISO_RE.test(r.start)))) errs.push(`${p}.start invalid: ${r.start}`);
  if (r.end !== undefined) {
    if (!(isStr(r.end) && ISO_RE.test(r.end))) errs.push(`${p}.end invalid: ${r.end}`);
    else if (ISO_RE.test(r.start) && !(Date.parse(r.end) > Date.parse(r.start))) errs.push(`${p}.end must be after start`);
  }
  if (!STATUSES.includes(r.status)) errs.push(`${p}.status invalid: ${r.status}`);
  if (!(r.winner === null || isStr(r.winner))) errs.push(`${p}.winner must be string or null`);
  if (r.results !== undefined) {
    if (!Array.isArray(r.results)) errs.push(`${p}.results not an array`);
    else r.results.forEach((x, i) => {
      if (!isObj(x) || !Number.isInteger(x.rank) || !isStr(x.name)) errs.push(`${p}.results[${i}] invalid`);
    });
  }
  if (r.startList !== undefined) {
    if (!Array.isArray(r.startList)) errs.push(`${p}.startList not an array`);
    else r.startList.forEach((x, i) => { if (!isObj(x) || !isStr(x.name)) errs.push(`${p}.startList[${i}] invalid`); });
  }
}

export function validateEvent(e) {
  const errs = [];
  if (!isObj(e)) return ['event: not an object'];
  if (!isStr(e.id)) errs.push('event.id missing');
  if (!SPORT_IDS.includes(e.sport)) errs.push(`event.sport invalid: ${e.sport}`);
  if (!isStr(e.name)) errs.push('event.name missing');
  if (!isStr(e.venue)) errs.push('event.venue missing');
  if (!(isStr(e.country) && /^[A-Z]{3}$/.test(e.country))) errs.push(`event.country invalid: ${e.country}`);
  if (!isStr(e.timeZone)) errs.push('event.timeZone missing');
  if (!(isStr(e.startDate) && DATE_RE.test(e.startDate))) errs.push(`event.startDate invalid: ${e.startDate}`);
  if (!(isStr(e.endDate) && DATE_RE.test(e.endDate))) errs.push(`event.endDate invalid: ${e.endDate}`);
  if (DATE_RE.test(e.startDate) && DATE_RE.test(e.endDate) && e.startDate > e.endDate) errs.push('event.startDate after endDate');
  if (!STATUSES.includes(e.status)) errs.push(`event.status invalid: ${e.status}`);
  if (!isStr(e.sourceUrl)) errs.push('event.sourceUrl missing');
  if (!Array.isArray(e.races)) errs.push('event.races not an array');
  else e.races.forEach((r, i) => validRace(r, `event[${e.id}].races[${i}]`, errs));
  return errs.map((m) => (e.id ? `${m}` : m));
}

export function validateCalendar(c) {
  const errs = [];
  if (!isObj(c)) return ['calendar: not an object'];
  if (c.schemaVersion !== 1) errs.push('schemaVersion must be 1');
  if (!isStr(c.generatedAt)) errs.push('generatedAt missing');
  if (!Array.isArray(c.sports) || c.sports.length !== SPORT_IDS.length) errs.push('sports must list all 9 sports');
  if (!Array.isArray(c.events)) { errs.push('events not an array'); return errs; }
  const seen = new Set();
  for (const e of c.events) {
    if (seen.has(e && e.id)) errs.push(`duplicate event id ${e.id}`);
    seen.add(e && e.id);
    errs.push(...validateEvent(e));
  }
  return errs;
}
