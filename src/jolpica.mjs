/**
 * Formula 1 from the Jolpica-F1 API (https://github.com/jolpica/jolpica-f1, Ergast-compatible, data CC BY-NC-SA 4.0).
 * Public, no auth; limits 4 req/s and 500 req/h per IP (HTTP 429 when exceeded).
 *
 * - parseCalendar(json)              -> events with their sessions (races), no results yet
 * - parseResults(json, kind, errors) -> result rows of results / qualifying / sprint
 * - raceStatus(race, now)            -> scheduled | live | finished, recomputed every run
 * - jolpicaSource                    -> source object for build.mjs (see sources.mjs)
 *
 * Unknown circuitId is fatal (add it to CIRCUITS); unknown nationality gives nation "" and a status.json error.
 */
import { createFetcher } from './fis.mjs';
import { instantToZoned, utcToZoned } from './timezones.mjs';
import { raceStartMs, iso, DAY, RETRY_MS } from './sources.mjs';

export const BASE = 'https://api.jolpi.ca/ergast/f1';
export const calendarUrl = (season) => `${BASE}/${season}.json?limit=100`;
export const resultsUrl = (season, round, kind) => `${BASE}/${season}/${round}/${kind}.json?limit=100`;

const MAX_REQUESTS = 60;

/** circuitId -> IOC country code + IANA zone. */
export const CIRCUITS = {
  albert_park: { country: 'AUS', zone: 'Australia/Melbourne' },
  shanghai: { country: 'CHN', zone: 'Asia/Shanghai' },
  suzuka: { country: 'JPN', zone: 'Asia/Tokyo' },
  bahrain: { country: 'BRN', zone: 'Asia/Bahrain' },
  jeddah: { country: 'KSA', zone: 'Asia/Riyadh' },
  miami: { country: 'USA', zone: 'America/New_York' },
  imola: { country: 'ITA', zone: 'Europe/Rome' },
  monza: { country: 'ITA', zone: 'Europe/Rome' },
  mugello: { country: 'ITA', zone: 'Europe/Rome' },
  monaco: { country: 'MON', zone: 'Europe/Monaco' },
  catalunya: { country: 'ESP', zone: 'Europe/Madrid' },
  madring: { country: 'ESP', zone: 'Europe/Madrid' },
  villeneuve: { country: 'CAN', zone: 'America/Toronto' },
  red_bull_ring: { country: 'AUT', zone: 'Europe/Vienna' },
  silverstone: { country: 'GBR', zone: 'Europe/London' },
  spa: { country: 'BEL', zone: 'Europe/Brussels' },
  hungaroring: { country: 'HUN', zone: 'Europe/Budapest' },
  zandvoort: { country: 'NED', zone: 'Europe/Amsterdam' },
  baku: { country: 'AZE', zone: 'Asia/Baku' },
  marina_bay: { country: 'SGP', zone: 'Asia/Singapore' },
  sepang: { country: 'MAS', zone: 'Asia/Kuala_Lumpur' },
  americas: { country: 'USA', zone: 'America/Chicago' },
  rodriguez: { country: 'MEX', zone: 'America/Mexico_City' },
  interlagos: { country: 'BRA', zone: 'America/Sao_Paulo' },
  vegas: { country: 'USA', zone: 'America/Los_Angeles' },
  losail: { country: 'QAT', zone: 'Asia/Qatar' },
  yas_marina: { country: 'UAE', zone: 'Asia/Dubai' },
  portimao: { country: 'POR', zone: 'Europe/Lisbon' },
  ricard: { country: 'FRA', zone: 'Europe/Paris' },
  hockenheimring: { country: 'GER', zone: 'Europe/Berlin' },
  nurburgring: { country: 'GER', zone: 'Europe/Berlin' },
  istanbul: { country: 'TUR', zone: 'Europe/Istanbul' },
  sochi: { country: 'RUS', zone: 'Europe/Moscow' },
};

/** Ergast nationality (as in Driver.nationality) -> IOC code. */
export const NATIONS = {
  British: 'GBR', Dutch: 'NED', Monegasque: 'MON', Spanish: 'ESP', Mexican: 'MEX', Australian: 'AUS',
  Canadian: 'CAN', French: 'FRA', German: 'GER', Thai: 'THA', Japanese: 'JPN', Chinese: 'CHN',
  Finnish: 'FIN', Danish: 'DEN', American: 'USA', 'New Zealander': 'NZL', Brazilian: 'BRA',
  Argentine: 'ARG', Italian: 'ITA', Swiss: 'SUI', Belgian: 'BEL', Austrian: 'AUT', Polish: 'POL',
  Russian: 'RUS', Swedish: 'SWE', Estonian: 'EST', Israeli: 'ISR', Indian: 'IND', Indonesian: 'INA',
  Colombian: 'COL', Venezuelan: 'VEN', Portuguese: 'POR', Malaysian: 'MAS', 'South African': 'RSA',
  Hungarian: 'HUN', Czech: 'CZE', Irish: 'IRL', Liechtensteiner: 'LIE', Chilean: 'CHI',
  Uruguayan: 'URU', Singaporean: 'SGP', Emirati: 'UAE', Saudi: 'KSA',
};

/** Calendar key -> [session code, title, duration in minutes]. */
const SESSIONS = {
  FirstPractice: ['FP1', 'Practice 1', 60],
  SecondPractice: ['FP2', 'Practice 2', 60],
  ThirdPractice: ['FP3', 'Practice 3', 60],
  SprintQualifying: ['SQ', 'Sprint Qualifying', 45],
  SprintShootout: ['SQ', 'Sprint Qualifying', 45],
  Sprint: ['SPR', 'Sprint', 60],
  Qualifying: ['Q', 'Qualifying', 60],
};
const RACE = ['R', 'Race', 120];
const RESULT_KIND = { R: 'results', SPR: 'sprint', Q: 'qualifying' };

/** Seasons fetched in a run: Y and Y+1, plus Y-1 during January-March (Y = UTC year of now). */
export function seasonsFor(now) {
  const y = now.getUTCFullYear();
  return now.getUTCMonth() < 3 ? [y - 1, y, y + 1] : [y, y + 1];
}

/** Season JSON -> events (each with `races` = sessions in start order, status "scheduled", no results). */
export function parseCalendar(json) {
  const races = json?.MRData?.RaceTable?.Races;
  if (!Array.isArray(races)) throw new Error('jolpica: calendar JSON has no MRData.RaceTable.Races');
  const usedIds = new Set();
  const events = [];
  for (const r of races) {
    const circuitId = r.Circuit?.circuitId;
    const c = CIRCUITS[circuitId];
    if (!c) throw new Error(`jolpica: unknown circuitId "${circuitId}" (${r.raceName} ${r.season}): add it to CIRCUITS in src/jolpica.mjs`);
    let id = `f1-${r.season}-${circuitId}`;
    if (usedIds.has(id)) id = `${id}-${r.round}`;
    usedIds.add(id);
    const defs = [];
    for (const [key, [code, title, mins]] of Object.entries(SESSIONS)) {
      if (r[key]?.date) defs.push({ code, title, mins, date: r[key].date, time: r[key].time });
    }
    if (r.date) defs.push({ code: RACE[0], title: RACE[1], mins: RACE[2], date: r.date, time: r.time });
    const sessions = defs.map((d) => {
      const start = d.time ? utcToZoned(d.date, d.time, c.zone) : d.date;
      const race = {
        id: `${id}-${d.code.toLowerCase()}`, title: d.title, discipline: d.code, gender: 'X', start,
        status: 'scheduled', winner: null, results: [], startList: [],
      };
      if (d.time) race.end = instantToZoned(Date.parse(start) + d.mins * 60000, c.zone);
      return { race, ms: raceStartMs(start) };
    }).sort((a, b) => a.ms - b.ms);
    if (!sessions.length) continue;
    const first = sessions[0].race.start.slice(0, 10);
    const last = sessions[sessions.length - 1].race.start.slice(0, 10);
    events.push({
      id, sport: 'f1', name: r.raceName, venue: r.Circuit.Location?.locality || r.raceName,
      country: c.country, timeZone: c.zone, startDate: first, endDate: last,
      sourceUrl: r.url, season: r.season, round: r.round, races: sessions.map((s) => s.race),
    });
  }
  return events;
}

/** Results / qualifying / sprint JSON -> rows (empty when the API has no results yet). */
export function parseResults(json, kind, errors = []) {
  const race = json?.MRData?.RaceTable?.Races?.[0];
  const list = race?.[{ results: 'Results', qualifying: 'QualifyingResults', sprint: 'SprintResults' }[kind]] || [];
  const leaderLaps = Number(list[0]?.laps) || 0;
  return list.map((x) => {
    const d = x.Driver || {};
    const nat = d.nationality || '';
    let nation = NATIONS[nat];
    if (!nation) {
      nation = '';
      const msg = `unknown nationality "${nat}"`;
      if (!errors.includes(msg)) errors.push(msg);
    }
    // Lapped cars: Jolpica gives a gap measured a lap down (e.g. "+22.479"), which reads as faster than P8.
    const down = leaderLaps - Number(x.laps);
    const value = kind === 'qualifying'
      ? (x.Q3 || x.Q2 || x.Q1 || '')
      : x.status === 'Lapped' && down > 0 ? `+${down} Lap${down > 1 ? 's' : ''}`
        : (x.Time?.time || x.status || '');
    return {
      rank: Number(x.position), bib: String(x.number ?? ''), name: `${d.givenName || ''} ${d.familyName || ''}`.trim(),
      nation, value, detail: x.Constructor?.name || '',
    };
  });
}

/** Status of a session, recomputed from the clock (never trusted from cache). */
export function raceStatus(race, now, zone) {
  if (race.results?.length) return 'finished';
  const nowMs = now.getTime();
  if (race.end) {
    if (nowMs >= Date.parse(race.end)) return 'finished';
    return Date.parse(race.start) <= nowMs ? 'live' : 'scheduled';
  }
  const today = zone ? instantToZoned(nowMs, zone).slice(0, 10) : iso(now); // venue-local date
  return race.start < today ? 'finished' : 'scheduled';
}

const stamp = (now) => now.toISOString().replace(/\.\d+Z$/, 'Z');

async function fetchCalendar({ fetcher, now }) {
  const events = [];
  for (const season of seasonsFor(now)) {
    const text = await fetcher.get(calendarUrl(season));
    events.push(...parseCalendar(JSON.parse(text)));
  }
  return events;
}

async function fetchDetails({ fetcher, events, cachedDetail, attempts, now, errors, maxRequests = MAX_REQUESTS }) {
  const winFrom = iso(new Date(now.getTime() - 2 * DAY));
  const winTo = iso(new Date(now.getTime() + 7 * DAY));
  const inWindow = (e) => e.endDate >= winFrom && e.startDate <= winTo;
  const order = [...events].sort((a, b) => Number(inWindow(b)) - Number(inWindow(a)) || b.startDate.localeCompare(a.startDate));
  const fresh = new Map();
  let stopped = false;
  for (const ev of order) {
    const prev = new Map((cachedDetail.get(ev.id)?.races || []).map((r) => [r.id, r]));
    const races = ev.races;
    for (const r of races) { const old = prev.get(r.id); r.results = old?.results || []; }
    const win = inWindow(ev);
    const retryOk = !attempts[ev.id] || now - Date.parse(attempts[ev.id]) >= RETRY_MS;
    const candidates = races.filter((r) => RESULT_KIND[r.discipline] && raceStartMs(r.start) <= now.getTime()
      && (win || !r.results.length));
    let tried = false;
    let limited = false;
    if (!stopped && candidates.length && (win || retryOk)) {
      for (const r of candidates) {
        if (fetcher.requests >= maxRequests) { errors.push(`jolpica: request cap ${maxRequests} reached`); stopped = true; break; }
        tried = true;
        try {
          const json = JSON.parse(await fetcher.get(resultsUrl(ev.season, ev.round, RESULT_KIND[r.discipline])));
          const rows = parseResults(json, RESULT_KIND[r.discipline], errors);
          if (rows.length) r.results = rows;
        } catch (err) {
          errors.push(`race ${r.id}: ${err.message}`);
          if (/HTTP 429/.test(err.message)) { stopped = true; limited = true; break; }
        }
      }
    }
    for (const r of races) {
      r.winner = r.results.length && RESULT_KIND[r.discipline]
        ? (r.results[0].nation ? `${r.results[0].name} (${r.results[0].nation})` : r.results[0].name) : null;
      r.status = raceStatus(r, now, ev.timeZone);
    }
    if (limited) { /* rate limited: not the event's fault, retry next run */ }
    else if (tried && !win && candidates.some((r) => !r.results.length)) attempts[ev.id] = stamp(now);
    else if (tried || !candidates.length) delete attempts[ev.id];
    fresh.set(ev.id, races);
  }
  return fresh;
}

export const jolpicaSource = {
  id: 'jolpica',
  sports: ['f1'],
  maxRequests: MAX_REQUESTS,
  // Jolpica answers 429 (Retry-After ~30 s) after ~20 requests at 600 ms spacing: stay at <= 30 requests/min.
  createFetcher: () => createFetcher({ minGapMs: 2000, accept: 'application/json' }),
  fetchCalendar,
  fetchDetails,
};
