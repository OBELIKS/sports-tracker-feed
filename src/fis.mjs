/**
 * FIS (fis-ski.com) fetching and parsing. Only public pages, sequential polite requests.
 *
 * - parseCalendar(html, sport)  -> events of a calendar page (one row per event, de-duplicated by id)
 * - parseEventDetails(html)     -> races of an event details page (date, venue-local time, gender, status)
 * - parseRace(html)             -> results table or start list of a race page
 * - createFetcher()             -> sequential fetcher with request counter and >= 600 ms spacing
 * - fisSource                   -> source object for build.mjs (see sources.mjs)
 */
import * as cheerio from 'cheerio';
import { localToIso, zoneFor } from './timezones.mjs';
import { selectEvents, raceStartMs, iso, DAY } from './sources.mjs';

export const UA = 'sports-tracker-feed/1.0 (personal, non-commercial; https://github.com/OBELIKS/sports-tracker-feed)';
export const SPORT_FIS = {
  alpine: { code: 'AL', short: 'al', slug: 'alpine-skiing' },
  skijumping: { code: 'JP', short: 'jp', slug: 'ski-jumping' },
};
export const calendarUrl = (sport) => {
  const s = SPORT_FIS[sport];
  return `https://www.fis-ski.com/DB/${s.slug}/calendar-results.html?sectorcode=${s.code}&seasoncode=2027&categorycode=WC`;
};
export const eventUrl = (sport, fisId) =>
  `https://www.fis-ski.com/DB/general/event-details.html?sectorcode=${SPORT_FIS[sport].code}&eventid=${fisId}&seasoncode=2027`;
export const raceUrl = (sport, raceId) =>
  `https://www.fis-ski.com/DB/general/results.html?sectorcode=${SPORT_FIS[sport].code}&raceid=${raceId}`;

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** "20-22 Nov 2026" | "22 Dec 2026" | "29 Dec-06 Jan 2027" -> { startDate, endDate } (ISO dates) or null. */
export function parseDateRange(text) {
  const t = clean(text);
  let m = t.match(/^(\d{1,2})(?:\s+([A-Za-z]{3}))?\s*-\s*(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
  if (m) {
    const endMonth = MONTHS[m[4].toLowerCase()];
    const startMonth = m[2] ? MONTHS[m[2].toLowerCase()] : endMonth;
    const endYear = Number(m[5]);
    const startYear = startMonth > endMonth ? endYear - 1 : endYear;
    return {
      startDate: `${startYear}-${pad(startMonth)}-${pad(Number(m[1]))}`,
      endDate: `${endYear}-${pad(endMonth)}-${pad(Number(m[3]))}`,
    };
  }
  m = t.match(/^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/);
  if (m) {
    const d = `${m[3]}-${pad(MONTHS[m[2].toLowerCase()])}-${pad(Number(m[1]))}`;
    return { startDate: d, endDate: d };
  }
  return null;
}

/** Parses a calendar page into unique events. `FIS` umbrella events (e.g. Four Hills Tournament) are skipped. */
export function parseCalendar(html, sport) {
  const $ = cheerio.load(html);
  const { short } = SPORT_FIS[sport];
  const out = new Map();
  $('#calendardata .table-row').each((_, row) => {
    const $r = $(row);
    const fisId = $r.attr('id');
    if (!fisId || out.has(fisId)) return;
    const range = parseDateRange($r.find('a.g-lg-4').first().text());
    const venue = clean($r.find('span.bold.clip-xs').first().text());
    const country = clean($r.find('a').filter((_, a) => /^[A-Z]{3}$/.test(clean($(a).text()))).first().text());
    if (!range || !venue || !country) return;
    if (country === 'FIS') return;
    const genders = new Set();
    $r.find('.gender__item').each((_, g) => genders.add(clean($(g).text())));
    out.set(fisId, {
      fisId,
      id: `fis-${short}-${fisId}`,
      sport,
      name: venue,
      venue,
      country,
      ...range,
      genders: [...genders],
      live: $r.find('.live').not('.review').length > 0,
      cancelled: $r.find('.status__item_selected').filter((_, s) => $(s).attr('title') === 'Cancelled').length > 0,
      sourceUrl: eventUrl(sport, fisId),
    });
  });
  return [...out.values()];
}

/** Discipline code from the FIS race title. */
export function disciplineCode(title) {
  const t = title.toLowerCase();
  if (/giant slalom/.test(t)) return 'GS';
  if (/super.?g/.test(t)) return 'SG';
  if (/parallel/.test(t)) return 'PAR';
  if (/slalom/.test(t)) return 'SL';
  if (/downhill/.test(t)) return 'DH';
  if (/combined/.test(t)) return 'AC';
  if (/flying hill/.test(t)) return 'FH';
  if (/large hill/.test(t)) return 'LH';
  if (/normal hill/.test(t)) return 'NH';
  if (/mega/.test(t)) return 'MH';
  return title.split(/\s+/).map((w) => w[0]).join('').toUpperCase().slice(0, 4) || 'X';
}

/** Parses an event details page into races. `defaultZone` is used when the page has no time zone. */
export function parseEventDetails(html, { sport, defaultZone, fallbackDate }) {
  const $ = cheerio.load(html);
  const { short } = SPORT_FIS[sport];
  const races = [];
  const seen = new Set();
  $('#eventdetailscontent > .table-row').each((_, row) => {
    const $r = $(row);
    const href = $r.find('a[href*="raceid="]').first().attr('href') || '';
    const raceId = (href.match(/raceid=(\d+)/) || [])[1];
    if (!raceId || seen.has(raceId)) return;
    seen.add(raceId);
    const title = clean($r.find('.clip').first().text());
    const g = clean($r.find('.gender__item').first().text());
    const gender = g === 'M' ? 'M' : g === 'W' || g === 'L' ? 'W' : 'X';
    const dateEl = $r.find('.timezone-date').first();
    const timeEl = $r.find('.timezone-time').first();
    const date = dateEl.attr('data-date') || timeEl.attr('data-date') || fallbackDate;
    const time = timeEl.attr('data-time');
    const zone = timeEl.attr('data-timezone') || dateEl.attr('data-timezone') || defaultZone;
    const start = time && /^\d{1,2}:\d{2}$/.test(time) ? localToIso(date, time, zone) : date;
    let status = 'scheduled';
    const text = clean($r.text());
    if ($r.find('.status__item_selected').filter((_, s) => $(s).attr('title') === 'Cancelled').length) status = 'cancelled';
    else if ($r.find('.live').not('.review').length) status = 'live';
    else if ($r.find('.live.review').length || /Official results/.test(text)) status = 'finished';
    races.push({
      id: `fis-${short}-r${raceId}`,
      fisRaceId: raceId,
      title,
      discipline: disciplineCode(title),
      gender,
      start,
      status,
      winner: null,
    });
  });
  return races;
}

const rowCells = ($, row) => $(row).children('.g-row').first().children('.g-row').first().children('div');

/** Parses a race page: results (rank column present), start list, or nothing. */
export function parseRace(html) {
  const $ = cheerio.load(html);
  const box = $('#events-info-results');
  const header = clean(box.parent().find('.thead').first().text());
  const isResults = /\bRank\b/.test(header);
  const isStartList = !isResults && /\b(Order|Bib)\b/.test(header);
  const results = [];
  const startList = [];
  if (!isResults && !isStartList) return { results, startList };
  box.find('a.table-row').each((_, row) => {
    const $r = $(row);
    if (!$r.find('.country__name-short').length) return;
    const cells = rowCells($, row);
    const nation = clean($r.find('.country__name-short').first().text());
    const name = clean($r.find('.athlete-name').first().text()) || clean(cells.eq(3).text());
    if (!name) return;
    if (isStartList) {
      startList.push({ bib: clean(cells.eq(1).text()), name, nation });
      return;
    }
    const rank = parseInt(clean(cells.eq(0).text()), 10);
    if (!Number.isInteger(rank)) return;
    const bib = clean(cells.eq(1).text());
    const value = clean($r.children('.g-row').find('div.blue').first().text());
    let detail = '';
    const rounds = $r.find('.split-row__item .g-row.justify-right');
    if (rounds.length) {
      detail = rounds.map((_, rr) => `${clean($(rr).children().eq(1).text())} m`).get().join(' / ');
    } else {
      detail = cells.filter((_, c) => /\bbold\b/.test($(c).attr('class') || '') && /\d:\d\d\.\d\d/.test(clean($(c).text()))
        && /hidden-xs/.test($(c).attr('class') || '') && !/blue/.test($(c).attr('class') || ''))
        .map((_, c) => clean($(c).text())).get().join(' / ');
    }
    results.push({ rank, bib, name, nation, value, detail });
  });
  return { results, startList };
}


/** Sequential fetcher: counts requests, waits >= minGapMs between them. Errors carry `.isFetch = true`. */
export function createFetcher({ minGapMs = 600, accept = 'text/html' } = {}) {
  let last = 0;
  const f = {
    requests: 0,
    /** One retry after HTTP 429 when the server asks to wait <= 60 s (Retry-After); otherwise the error is thrown. */
    async get(url, retried = false) {
      const wait = last + minGapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      f.requests++;
      let res;
      try {
        res = await fetch(url, { headers: { 'User-Agent': UA, Accept: accept } });
      } catch (err) {
        last = Date.now();
        throw Object.assign(new Error(`${err.message} for ${url}`), { isFetch: true });
      }
      last = Date.now();
      const retryAfter = Number(res.headers.get('retry-after'));
      if (res.status === 429 && !retried && retryAfter > 0 && retryAfter <= 60) {
        await new Promise((r) => setTimeout(r, retryAfter * 1000));
        return f.get(url, true);
      }
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status} for ${url}`), { isFetch: true });
      return res.text();
    },
  };
  return f;
}

const FIS_MAX_REQUESTS = 450;
const stamp = (now) => now.toISOString().replace(/\.\d+Z$/, 'Z');

async function fisCalendar({ fetcher }) {
  const parsed = [];
  for (const sport of Object.keys(SPORT_FIS)) {
    const html = await fetcher.get(calendarUrl(sport));
    const evs = parseCalendar(html, sport);
    if (evs.length === 0) throw new Error(`${sport}: parsed 0 events (layout change?) - nothing written`);
    for (const e of evs) e.timeZone = zoneFor(e.country, e.venue);
    parsed.push(...evs);
  }
  return parsed;
}

/** Event details page + race pages for the events chosen by selectEvents. Returns Map(eventId -> races). */
async function fisDetails({ fetcher, events, cachedDetail, attempts, now, errors }) {
  const winFrom = iso(new Date(now.getTime() - 2 * DAY));
  const winTo = iso(new Date(now.getTime() + 7 * DAY));
  const { toFetch, staleIds } = selectEvents({ events, cachedDetail, attempts, now, winFrom, winTo });
  const fresh = new Map();
  for (const ev of toFetch) {
    if (fetcher.requests >= FIS_MAX_REQUESTS) { errors.push(`fis: request cap ${FIS_MAX_REQUESTS} reached`); break; }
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
        if (need && fetcher.requests < FIS_MAX_REQUESTS) {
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
      attempts[ev.id] = stamp(now);
    }
  }
  fresh.staleIds = staleIds;
  return fresh;
}

export const fisSource = {
  id: 'fis',
  sports: Object.keys(SPORT_FIS),
  maxRequests: FIS_MAX_REQUESTS,
  createFetcher: () => createFetcher({ minGapMs: 600 }),
  fetchCalendar: fisCalendar,
  fetchDetails: fisDetails,
};
