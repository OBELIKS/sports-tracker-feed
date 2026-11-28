/**
 * Feed builder: node src/build.mjs --out docs
 *
 * 1. loads the previous output (cache) from <out>/v1
 * 2. fetches the FIS calendar pages, then event details / race pages only where needed
 *    (events within [now-2d, now+7d], never fetched, or older than 24 h; capped per run)
 * 3. validates, then writes calendar.json, events/<id>.json, status.json, .nojekyll
 *
 * Exits non-zero and writes nothing if validation fails or a sport's event count
 * drops below 50 % of the cached count.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { SPORT_FIS, calendarUrl, eventUrl, raceUrl, parseCalendar, parseEventDetails, parseRace, createFetcher } from './fis.mjs';
import { zoneFor } from './timezones.mjs';
import { SPORTS, validateCalendar, validateEvent } from './schema.mjs';

const DAY = 86400000;
const MAX_STALE_PER_RUN = 20;
const MAX_REQUESTS = 450;
const RETRY_MS = 6 * 3600000;
const iso = (d) => d.toISOString().slice(0, 10);
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function raceStartMs(start) {
  return /^\d{4}-\d{2}-\d{2}$/.test(start) ? Date.parse(`${start}T00:00:00Z`) : Date.parse(start);
}

function deriveStatus(ev, races, calendarLive, today) {
  if (ev.cancelled) return 'cancelled';
  const active = races.filter((r) => r.status !== 'cancelled');
  if (active.some((r) => r.status === 'live')) return 'live';
  if (active.length && active.every((r) => r.status === 'finished')) return 'finished';
  if (calendarLive) return 'live';
  if (!active.length && ev.endDate < today) return 'finished';
  return 'scheduled';
}

/**
 * Which events get their details page fetched this run.
 * In-window events always; out-of-window events only if never fetched or older than 24 h (stale, capped per run),
 * and only if the last failed attempt is >= 6 h ago.
 */
export function selectEvents({ events, cachedDetail, attempts = {}, now, winFrom, winTo }) {
  const retryOk = (e) => !attempts[e.id] || now - Date.parse(attempts[e.id]) >= RETRY_MS;
  const inWindow = (e) => e.endDate >= winFrom && e.startDate <= winTo;
  const toFetch = events.filter((e) => inWindow(e) || (!cachedDetail.has(e.id) && retryOk(e)));
  const ids = new Set(toFetch.map((e) => e.id));
  const stamp = (e) => Date.parse(cachedDetail.get(e.id).fetchedAt || 0);
  const stale = events
    .filter((e) => !ids.has(e.id) && cachedDetail.has(e.id) && now - stamp(e) > DAY && retryOk(e))
    .sort((a, b) => stamp(a) - stamp(b))
    .slice(0, MAX_STALE_PER_RUN);
  toFetch.push(...stale);
  return { toFetch, staleIds: new Set(stale.map((e) => e.id)) };
}

const stripRace =({ results, startList, ...r }) => r;

export async function build({ outDir, fetcher = createFetcher(), now = new Date(), log = console.log }) {
  const v1 = path.join(outDir, 'v1');
  const cachedCal = readJson(path.join(v1, 'calendar.json'));
  const cachedEvents = new Map((cachedCal?.events || []).map((e) => [e.id, e]));
  const errors = [];
  const today = iso(now);
  const winFrom = iso(new Date(now.getTime() - 2 * DAY));
  const winTo = iso(new Date(now.getTime() + 7 * DAY));

  // 1. calendars
  const parsed = [];
  for (const sport of Object.keys(SPORT_FIS)) {
    const html = await fetcher.get(calendarUrl(sport));
    const evs = parseCalendar(html, sport);
    const before = [...cachedEvents.values()].filter((e) => e.sport === sport).length;
    if (evs.length === 0 || (before > 0 && evs.length < before * 0.5)) {
      throw new Error(`${sport}: parsed ${evs.length} events, cached ${before} (layout change?) - nothing written`);
    }
    for (const e of evs) e.timeZone = zoneFor(e.country, e.venue);
    parsed.push(...evs);
  }

  // 2. decide which events need a details fetch
  const detailPath = (id) => path.join(v1, 'events', `${id}.json`);
  const metaPath = path.join(v1, 'cache-meta.json');
  const attempts = { ...(readJson(metaPath)?.attempts || {}) };
  const cachedDetail = new Map();
  for (const e of parsed) { const d = readJson(detailPath(e.id)); if (d) cachedDetail.set(e.id, d); }
  const { toFetch, staleIds } = selectEvents({ events: parsed, cachedDetail, attempts, now, winFrom, winTo });

  // 3. fetch details + race pages
  const fresh = new Map();
  for (const ev of toFetch) {
    if (fetcher.requests >= MAX_REQUESTS) { errors.push(`request cap ${MAX_REQUESTS} reached`); break; }
    const prev = cachedDetail.get(ev.id);
    const prevRaces = new Map((prev?.races || []).map((r) => [r.id, r]));
    try {
      const html = await fetcher.get(eventUrl(ev.sport, ev.fisId));
      const races = parseEventDetails(html, { sport: ev.sport, defaultZone: ev.timeZone, fallbackDate: ev.startDate });
      for (const r of races) {
        const old = prevRaces.get(r.id);
        r.results = old?.results || [];
        r.startList = old?.startList || [];
        r.winner = old?.winner ?? null;
        const soon = raceStartMs(r.start) <= now.getTime() + 36 * 3600000;
        const need = r.status === 'live' || (r.status === 'finished' && !r.results.length) || (r.status === 'scheduled' && soon);
        if (need && fetcher.requests < MAX_REQUESTS) {
          try {
            const page = parseRace(await fetcher.get(raceUrl(ev.sport, r.fisRaceId)));
            if (page.results.length) { r.results = page.results; r.startList = []; }
            else if (page.startList.length) { r.startList = page.startList; }
          } catch (err) { errors.push(`race ${r.id}: ${err.message}`); }
        }
        r.winner = r.results.length ? `${r.results[0].name} (${r.results[0].nation})` : r.winner;
        delete r.fisRaceId;
      }
      fresh.set(ev.id, races);
      delete attempts[ev.id];
    } catch (err) {
      errors.push(`event ${ev.id}: ${err.message}`);
      attempts[ev.id] = now.toISOString().replace(/\.\d+Z$/, 'Z');
    }
  }

  // 4. assemble
  const events = [];
  const details = new Map();
  for (const e of parsed) {
    const races = fresh.get(e.id) || cachedDetail.get(e.id)?.races || [];
    const event = {
      id: e.id, sport: e.sport, name: e.name, venue: e.venue, country: e.country, timeZone: e.timeZone,
      startDate: e.startDate, endDate: e.endDate,
      status: deriveStatus(e, races, e.live, today),
      sourceUrl: e.sourceUrl,
      races: races.map(stripRace),
    };
    events.push(event);
    details.set(e.id, { ...event, races });
  }
  events.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
  const calendar = { schemaVersion: 1, generatedAt: now.toISOString().replace(/\.\d+Z$/, 'Z'), sports: SPORTS, events };

  // 5. validate before writing anything
  const problems = validateCalendar(calendar);
  for (const d of details.values()) problems.push(...validateEvent(d));
  if (problems.length) throw new Error(`validation failed (${problems.length}):\n${problems.slice(0, 20).join('\n')}`);

  // 6. write
  fs.mkdirSync(path.join(v1, 'events'), { recursive: true });
  fs.writeFileSync(path.join(outDir, '.nojekyll'), '');
  let staleRefreshed = 0;
  for (const [id, d] of details) {
    const old = cachedDetail.get(id);
    const same = old && JSON.stringify({ ...old, fetchedAt: undefined }) === JSON.stringify({ ...d, fetchedAt: undefined });
    if (same && now - Date.parse(old.fetchedAt || 0) <= DAY) continue;
    if (!fresh.has(id) && old) continue; // not refetched: keep the cached file
    if (same && staleIds.has(id)) staleRefreshed++; // pure timestamp refresh: must be committed (see commit-decision.mjs)
    fs.writeFileSync(detailPath(id), JSON.stringify({ ...d, fetchedAt: now.toISOString().replace(/\.\d+Z$/, 'Z') }, null, 1) + '\n');
  }
  for (const f of fs.readdirSync(path.join(v1, 'events'))) {
    if (!details.has(f.replace(/\.json$/, ''))) fs.rmSync(path.join(v1, 'events', f));
  }
  fs.writeFileSync(path.join(v1, 'calendar.json'), JSON.stringify(calendar, null, 1) + '\n');
  if (Object.keys(attempts).length) {
    const sorted = Object.fromEntries(Object.entries(attempts).sort(([a], [b]) => a.localeCompare(b)));
    fs.writeFileSync(metaPath, JSON.stringify({ attempts: sorted }, null, 1) + '\n');
  } else if (fs.existsSync(metaPath)) fs.rmSync(metaPath);
  fs.writeFileSync(path.join(v1, 'status.json'),
    JSON.stringify({ generatedAt: calendar.generatedAt, requests: fetcher.requests, staleRefreshed, errors }, null, 1) + '\n');
  const counts = Object.fromEntries(Object.keys(SPORT_FIS).map((s) => [s, events.filter((e) => e.sport === s).length]));
  log(`events: ${JSON.stringify(counts)}; fetched details for ${fresh.size} events; errors: ${errors.length}`);
  log(`requests: ${fetcher.requests}`);
  return { calendar, requests: fetcher.requests, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--out');
  const outDir = i > 0 ? process.argv[i + 1] : 'docs';
  build({ outDir }).catch((e) => { console.error(e.message); process.exit(1); });
}
