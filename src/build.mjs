/**
 * Feed builder: node src/build.mjs --out docs
 *
 * 1. loads the previous output (cache) from <out>/v1
 * 2. per source (FIS, Jolpica-F1; see sources.mjs): fetches the calendar, then details / results where needed.
 *    A fetch error of a source's calendar keeps that source's cached events and details (error in status.json,
 *    exit 0). Parse / validation errors and a per-sport event-count drop are fatal.
 * 3. validates, then writes calendar.json, events/<id>.json, status.json, .nojekyll
 *
 * Exits non-zero and writes nothing if validation fails or a sport's event count
 * (events ending within the last 180 days) drops below 50 % of the cached count.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fisSource } from './fis.mjs';
import { jolpicaSource } from './jolpica.mjs';
import { DAY, iso, selectEvents, dropCheck } from './sources.mjs';
import { SPORTS, validateCalendar, validateEvent } from './schema.mjs';

export { selectEvents };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

function deriveStatus(ev, races, calendarLive, today) {
  if (ev.cancelled) return 'cancelled';
  const active = races.filter((r) => r.status !== 'cancelled');
  if (active.some((r) => r.status === 'live')) return 'live';
  if (active.length && active.every((r) => r.status === 'finished')) return 'finished';
  if (calendarLive) return 'live';
  if (!active.length && ev.endDate < today) return 'finished';
  return 'scheduled';
}

const stripRace = ({ results, startList, ...r }) => r;

/** Wraps a fetcher so every error it throws is marked `isFetch` (network / HTTP), as opposed to parse errors. */
function tagged(raw) {
  return {
    get requests() { return raw.requests; },
    async get(url) {
      try { return await raw.get(url); } catch (err) { err.isFetch = true; throw err; }
    },
  };
}

export async function build({ outDir, sources = [fisSource, jolpicaSource], fetchers = {}, now = new Date(), log = console.log }) {
  const v1 = path.join(outDir, 'v1');
  const cachedCal = readJson(path.join(v1, 'calendar.json'));
  const cachedList = cachedCal?.events || [];
  const errors = [];
  const today = iso(now);
  const detailPath = (id) => path.join(v1, 'events', `${id}.json`);
  const metaPath = path.join(v1, 'cache-meta.json');
  const attempts = { ...(readJson(metaPath)?.attempts || {}) };
  const cachedDetail = new Map();
  const readDetail = (id) => { const d = readJson(detailPath(id)); if (d) cachedDetail.set(id, d); };

  // 1. calendars (per source; fetch errors are isolated)
  const runs = [];
  for (const src of sources) {
    const raw = fetchers[src.id] || src.createFetcher();
    const fetcher = tagged(raw);
    try {
      const events = await src.fetchCalendar({ fetcher, now });
      for (const sport of src.sports) {
        const problem = dropCheck({ sport, cachedEvents: cachedList, newEvents: events, today });
        if (problem) throw new Error(problem);
      }
      runs.push({ src, raw, fetcher, events, failed: false });
    } catch (err) {
      if (!err.isFetch) throw err;
      errors.push(`${src.id}: calendar fetch failed, keeping cached events: ${err.message}`);
      runs.push({ src, raw, fetcher, events: cachedList.filter((e) => src.sports.includes(e.sport)), failed: true });
    }
  }

  // 2. details / results per source
  const fresh = new Map();
  const staleIds = new Set();
  for (const run of runs) {
    for (const e of run.events) readDetail(e.id);
    if (run.failed) continue;
    const f = await run.src.fetchDetails({ fetcher: run.fetcher, events: run.events, cachedDetail, attempts, now, errors });
    for (const [id, races] of f) fresh.set(id, races);
    for (const id of f.staleIds || []) staleIds.add(id);
  }

  // 3. assemble
  const events = [];
  const details = new Map();
  for (const run of runs) {
    for (const e of run.events) {
      if (run.failed) {
        events.push(e);
        details.set(e.id, cachedDetail.get(e.id) || { ...e, races: e.races || [] });
        continue;
      }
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
  }
  events.sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
  const calendar = { schemaVersion: 1, generatedAt: now.toISOString().replace(/\.\d+Z$/, 'Z'), sports: SPORTS, events };
  // 5. validate before writing anything
  const problems = validateCalendar(calendar);
  for (const d of details.values()) problems.push(...validateEvent(d));
  if (problems.length) throw new Error(`validation failed (${problems.length}):\n${problems.slice(0, 20).join('\n')}`);

  const requestsBySource = Object.fromEntries(runs.map((r) => [r.src.id, r.raw.requests]));
  const requests = Object.values(requestsBySource).reduce((a, b) => a + b, 0);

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
    JSON.stringify({ generatedAt: calendar.generatedAt, requests: requests, requestsBySource, staleRefreshed, errors }, null, 1) + '\n');
  const counts = Object.fromEntries(sources.flatMap((s) => s.sports).map((s) => [s, events.filter((e) => e.sport === s).length]));
  log(`events: ${JSON.stringify(counts)}; fetched details for ${fresh.size} events; errors: ${errors.length}`);
  log(`requests: ${requests} ${JSON.stringify(requestsBySource)}`);
  return { calendar, requests, requestsBySource, errors };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--out');
  const outDir = i > 0 ? process.argv[i + 1] : 'docs';
  build({ outDir }).catch((e) => { console.error(e.message); process.exit(1); });
}
