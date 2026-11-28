/**
 * FIS (fis-ski.com) fetching and parsing. Only public pages, sequential polite requests.
 *
 * - parseCalendar(html, sport)  -> events of a calendar page (one row per event, de-duplicated by id)
 * - parseEventDetails(html)     -> races of an event details page (date, venue-local time, gender, status)
 * - parseRace(html)             -> results table or start list of a race page
 * - createFetcher()             -> sequential fetcher with request counter and >= 500 ms spacing
 */
import * as cheerio from 'cheerio';
import { localToIso } from './timezones.mjs';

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

/** Sequential fetcher: counts requests, waits >= minGapMs between them. */
export function createFetcher({ minGapMs = 600 } = {}) {
  let last = 0;
  const f = {
    requests: 0,
    async get(url) {
      const wait = last + minGapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      last = Date.now();
      f.requests++;
      const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: 'text/html' } });
      last = Date.now();
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
      return res.text();
    },
  };
  return f;
}
