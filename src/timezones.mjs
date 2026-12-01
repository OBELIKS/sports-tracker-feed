/**
 * Venue / country -> IANA time zone, and conversion of venue-local wall-clock
 * times to ISO strings with the DST-correct UTC offset.
 */

const COUNTRY_ZONE = {
  AUT: 'Europe/Vienna', SUI: 'Europe/Zurich', ITA: 'Europe/Rome', FRA: 'Europe/Paris',
  GER: 'Europe/Berlin', SLO: 'Europe/Ljubljana', NOR: 'Europe/Oslo', SWE: 'Europe/Stockholm',
  FIN: 'Europe/Helsinki', POL: 'Europe/Warsaw', CZE: 'Europe/Prague', SVK: 'Europe/Bratislava',
  AND: 'Europe/Andorra', BUL: 'Europe/Sofia', ROU: 'Europe/Bucharest', HUN: 'Europe/Budapest',
  CRO: 'Europe/Zagreb', SRB: 'Europe/Belgrade', BIH: 'Europe/Sarajevo', LIE: 'Europe/Vaduz',
  ESP: 'Europe/Madrid', GBR: 'Europe/London', BEL: 'Europe/Brussels', NED: 'Europe/Amsterdam',
  LAT: 'Europe/Riga', EST: 'Europe/Tallinn', LTU: 'Europe/Vilnius', UKR: 'Europe/Kyiv',
  TUR: 'Europe/Istanbul', KAZ: 'Asia/Almaty', JPN: 'Asia/Tokyo', CHN: 'Asia/Shanghai',
  KOR: 'Asia/Seoul', AUS: 'Australia/Sydney', NZL: 'Pacific/Auckland', ARG: 'America/Argentina/Ushuaia',
  CHI: 'America/Santiago', CAN: 'America/Toronto', USA: 'America/New_York',
};

// Multi-zone countries: venue name (lower case, prefix match) -> zone.
const VENUE_ZONE = [
  ['beaver creek', 'America/Denver'], ['aspen', 'America/Denver'], ['copper mountain', 'America/Denver'],
  ['vail', 'America/Denver'], ['sun valley', 'America/Boise'], ['park city', 'America/Denver'],
  ['lake louise', 'America/Edmonton'], ['whistler', 'America/Vancouver'], ['sapporo', 'Asia/Tokyo'],
];

/** Returns the IANA zone for a venue; throws for an unknown country (never a silent UTC). */
export function zoneFor(country, venue = '') {
  const v = String(venue).toLowerCase();
  for (const [prefix, zone] of VENUE_ZONE) if (v.startsWith(prefix)) return zone;
  const zone = COUNTRY_ZONE[country];
  if (!zone) throw new Error(`No time zone for country "${country}" (venue "${venue}"): add it to src/timezones.mjs`);
  return zone;
}

function offsetMinutes(utcMs, zone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric',
  }).formatToParts(new Date(utcMs));
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second'));
  return Math.round((asUtc - Math.floor(utcMs / 1000) * 1000) / 60000);
}

/** "2026-12-06", "15:00", "America/Denver" -> "2026-12-06T15:00:00-07:00". */
export function localToIso(date, time, zone) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const local = Date.UTC(y, mo - 1, d, h, mi, 0);
  let off = offsetMinutes(local, zone);
  off = offsetMinutes(local - off * 60000, zone);
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  const hh = String(Math.floor(a / 60)).padStart(2, '0');
  const mm = String(a % 60).padStart(2, '0');
  return `${date}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:00${sign}${hh}:${mm}`;
}

/** UTC instant (ms) -> ISO string in the zone with its DST-correct offset. */
export function instantToZoned(utcMs, zone) {
  const off = offsetMinutes(utcMs, zone);
  const local = new Date(Math.floor(utcMs / 60000) * 60000 + off * 60000).toISOString();
  const sign = off < 0 ? '-' : '+';
  const a = Math.abs(off);
  const hh = String(Math.floor(a / 60)).padStart(2, '0');
  const mm = String(a % 60).padStart(2, '0');
  return `${local.slice(0, 19)}${sign}${hh}:${mm}`;
}

/** "2026-12-06", "13:00:00Z", "Asia/Dubai" -> "2026-12-06T17:00:00+04:00". */
export function utcToZoned(dateUtc, timeUtc, zone) {
  const t = String(timeUtc).replace(/Z$/, '');
  const [h, mi, s = '0'] = t.split(':');
  const ms = Date.parse(`${dateUtc}T${h.padStart(2, '0')}:${mi}:${String(s).padStart(2, '0')}Z`);
  if (Number.isNaN(ms)) throw new Error(`invalid UTC date/time "${dateUtc} ${timeUtc}"`);
  return instantToZoned(ms, zone);
}
