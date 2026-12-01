/**
 * Source interface and helpers shared by the builder and the sources (fis.mjs, jolpica.mjs).
 *
 * A source is a plain object:
 *   {
 *     id: 'fis',                 // key in status.json requestsBySource
 *     sports: ['alpine', ...],   // sport ids this source owns
 *     maxRequests: 450,          // request cap per run (calendar + details)
 *     createFetcher(): fetcher,  // { requests, get(url) -> Promise<string> }, own counter and own spacing
 *     fetchCalendar({ fetcher, now }) -> Promise<event[]>
 *         parsed events { id, sport, name, venue, country, timeZone, startDate, endDate, sourceUrl, live?, cancelled?, ... }.
 *         A thrown error from fetcher.get is a fetch error (isolated: the source keeps its cached output);
 *         any other thrown error (parse / unknown time zone) is fatal.
 *     fetchDetails({ fetcher, events, cachedDetail, attempts, now, errors }) -> Promise<Map<eventId, race[]>>
 *         races for the events that were (re)built this run. Events missing from the map keep their cached races.
 *         `attempts` (eventId -> ISO time) is mutated; `errors` receives non-fatal messages.
 *   }
 */
export const DAY = 86400000;
export const RETRY_MS = 6 * 3600000;
const MAX_STALE_PER_RUN = 20;

export const iso = (d) => d.toISOString().slice(0, 10);

export function raceStartMs(start) {
  return /^\d{4}-\d{2}-\d{2}$/.test(start) ? Date.parse(`${start}T00:00:00Z`) : Date.parse(start);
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

/** Events of a sport whose endDate is within 180 days of today (or later). */
export function windowCount(events, sport, today) {
  const from = iso(new Date(Date.parse(`${today}T00:00:00Z`) - 180 * DAY));
  return events.filter((e) => e.sport === sport && e.endDate >= from).length;
}

/** Returns an error string when the new event list lost more than half of the cached one (per sport), else null. */
export function dropCheck({ sport, cachedEvents, newEvents, today }) {
  const before = windowCount(cachedEvents, sport, today);
  const after = windowCount(newEvents, sport, today);
  if (before > 0 && after < before * 0.5) {
    return `${sport}: ${after} events in the last-180-days window, cached ${before} (layout / API change?) - nothing written`;
  }
  return null;
}
