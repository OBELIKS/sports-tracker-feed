import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseCalendar, parseResults, raceStatus, CIRCUITS, calendarUrl, resultsUrl, jolpicaSource,
} from '../src/jolpica.mjs';
import { fisSource, calendarUrl as fisCal, eventUrl, raceUrl } from '../src/fis.mjs';
import { build } from '../src/build.mjs';
import { dropCheck } from '../src/sources.mjs';
import { validateEvent } from '../src/schema.mjs';

const J = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}.json`, import.meta.url), 'utf8'));
const H = (n) => fs.readFileSync(new URL(`./fixtures/${n}.html`, import.meta.url), 'utf8');
const cal2026 = () => J('jolpica_2026');
const events = () => parseCalendar(cal2026());
const byRound = (evs, round) => evs.find((e) => e.round === String(round));
const EMPTY = JSON.stringify({ MRData: { RaceTable: { Races: [] } } });
const NOW = new Date('2026-11-28T12:00:00Z');

test('calendar 2026: 23 events, 5 sessions each, sprint weekend order', () => {
  const evs = events();
  assert.equal(evs.length, 23);
  for (const e of evs) assert.equal(e.races.length, 5, e.id);
  const sprint = byRound(evs, 2);
  assert.deepEqual(sprint.races.map((r) => r.discipline), ['FP1', 'SQ', 'SPR', 'Q', 'R']);
  const normal = byRound(evs, 1);
  assert.deepEqual(normal.races.map((r) => r.discipline), ['FP1', 'FP2', 'FP3', 'Q', 'R']);
  assert.ok(evs.every((e) => e.races.every((r) => r.gender === 'X')));
});

test('calendar 2026: times, offsets, event dates', () => {
  const evs = events();
  const abu = byRound(evs, 23);
  const race = abu.races.find((r) => r.discipline === 'R');
  assert.equal(race.start, '2026-12-06T17:00:00+04:00');
  assert.equal(race.end, '2026-12-06T19:00:00+04:00');
  assert.equal(abu.id, 'f1-2026-yas_marina');
  assert.equal(abu.country, 'UAE');
  const mel = byRound(evs, 1);
  assert.equal(mel.races[0].start, '2026-03-06T12:30:00+11:00');
  assert.equal(mel.startDate, '2026-03-06');
  assert.equal(mel.endDate, '2026-03-08');
  assert.match(evs.find((e) => e.id === 'f1-2026-miami').races[0].start, /-04:00$/);
  assert.match(evs.find((e) => e.id === 'f1-2026-vegas').races[4].start, /-08:00$/);
  assert.match(abu.sourceUrl, /wikipedia/);
});

test('calendar events validate against the schema', () => {
  for (const e of events()) {
    const ev = { ...e, status: 'scheduled' };
    assert.deepEqual(validateEvent(ev), [], e.id);
  }
});

test('results fixture: ranks, names, nations, winner, qualifying value', () => {
  for (const [f, kind] of [['jolpica_2026_1_results', 'results'], ['jolpica_2026_2_results', 'results'], ['jolpica_2026_2_sprint', 'sprint']]) {
    const errors = [];
    const rows = parseResults(J(f), kind, errors);
    assert.ok(rows.length >= 18, f);
    rows.forEach((r, i) => {
      assert.equal(r.rank, i + 1, `${f} rank ${i}`);
      assert.ok(r.name && /^[A-Z]{3}$/.test(r.nation) && r.detail, `${f} row ${i}`);
    });
    assert.equal(errors.length, 0);
    assert.ok(rows[0].value);
  }
  const q = parseResults(J('jolpica_2026_1_qualifying'), 'qualifying');
  assert.equal(q[0].value, '1:18.518');
  assert.equal(q[0].name, 'George Russell');
  assert.ok(q.length >= 18);
  // lapped cars: "+N Lap(s)" instead of Jolpica's gap measured a lap down
  const lap = (laps, status, time) => ({ position: '1', number: '1', laps, status, Time: time && { time }, Driver: { nationality: 'British' } });
  const res = { MRData: { RaceTable: { Races: [{ Results: [lap('57', 'Finished', '1:23:58.209'), lap('56', 'Lapped', '+22.479'), lap('55', 'Lapped', '+3.100'), lap('40', 'Retired')] }] } } };
  assert.deepEqual(parseResults(res, 'results').map((r) => r.value), ['1:23:58.209', '+1 Lap', '+2 Laps', 'Retired']);
});

test('status at fixed times', () => {
  const abu = byRound(events(), 23);
  const race = abu.races.find((r) => r.discipline === 'R');
  assert.equal(raceStatus(race, new Date('2026-12-06T12:59:00Z')), 'scheduled');
  assert.equal(raceStatus(race, new Date('2026-12-06T13:10:00Z')), 'live');
  assert.equal(raceStatus(race, new Date('2026-12-06T15:00:00Z')), 'finished');
  assert.equal(raceStatus({ ...race, results: [{ rank: 1, name: 'X' }] }, new Date('2026-12-06T12:00:00Z')), 'finished');
  const dateOnly = { start: '2026-12-06', results: [] };
  assert.equal(raceStatus(dateOnly, new Date('2026-12-05T10:00:00Z')), 'scheduled');
  assert.equal(raceStatus(dateOnly, new Date('2026-12-07T10:00:00Z')), 'finished');
});

test('unknown circuit throws naming it; unknown nationality gives "" + error', () => {
  const j = cal2026();
  j.MRData.RaceTable.Races[0].Circuit.circuitId = 'nowhere_ring';
  assert.throws(() => parseCalendar(j), /nowhere_ring/);
  const r = J('jolpica_2026_1_results');
  r.MRData.RaceTable.Races[0].Results[0].Driver.nationality = 'Martian';
  const errors = [];
  const rows = parseResults(r, 'results', errors);
  assert.equal(rows[0].nation, '');
  assert.deepEqual(errors, ['unknown nationality "Martian"']);
});

test('every circuit of the 2026 calendar is in the table', () => {
  for (const r of cal2026().MRData.RaceTable.Races) assert.ok(CIRCUITS[r.Circuit.circuitId], r.Circuit.circuitId);
});

// ---- build level ----
const FIS_URLS = new Map([
  [fisCal('alpine'), 'calendar_al'], [fisCal('skijumping'), 'calendar_jp'],
  [eventUrl('alpine', '62771'), 'event_al_finished'], [eventUrl('skijumping', '63024'), 'event_jp_finished'],
  [eventUrl('skijumping', '63025'), 'event_jp_live'], [raceUrl('alpine', '131577'), 'race_al_results'],
]);
const fisFake = () => {
  const f = { requests: 0, async get(url) { f.requests++; const n = FIS_URLS.get(url); if (!n) throw new Error(`HTTP 404 for ${url}`); return H(n); } };
  return f;
};
const jolpicaFake = (calendar = cal2026()) => {
  const files = new Map([[calendarUrl(2026), JSON.stringify(calendar)], [calendarUrl(2027), EMPTY]]);
  for (const [round, kinds] of [[1, ['results', 'qualifying']], [2, ['results', 'qualifying', 'sprint']]]) {
    for (const k of kinds) files.set(resultsUrl(2026, round, k), JSON.stringify(J(`jolpica_2026_${round}_${k}`)));
  }
  const f = { requests: 0, async get(url) { f.requests++; if (!files.has(url)) throw new Error(`HTTP 404 for ${url}`); return files.get(url); } };
  return f;
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'feed-jol-'));
const readAll = (dir) => Object.fromEntries(fs.readdirSync(path.join(dir, 'v1', 'events')).map((f) => [f, fs.readFileSync(path.join(dir, 'v1', 'events', f), 'utf8')]));

test('build with both sources: f1 events, results merged, request split', async () => {
  const dir = tmp();
  const r = await build({ outDir: dir, fetchers: { fis: fisFake(), jolpica: jolpicaFake() }, now: NOW, log: () => {} });
  const f1 = r.calendar.events.filter((e) => e.sport === 'f1');
  assert.equal(f1.length, 23);
  assert.ok(r.calendar.sports.find((s) => s.id === 'f1').available);
  assert.ok(r.requestsBySource.jolpica > 0 && r.requestsBySource.fis > 0);
  assert.equal(r.requests, r.requestsBySource.jolpica + r.requestsBySource.fis);
  const d = JSON.parse(fs.readFileSync(path.join(dir, 'v1', 'events', 'f1-2026-albert_park.json'), 'utf8'));
  const race = d.races.find((x) => x.discipline === 'R');
  assert.equal(race.status, 'finished');
  assert.equal(race.winner, 'George Russell (GBR)');
  assert.equal(race.results.length, 22);
  assert.ok(f1.find((e) => e.id === 'f1-2026-albert_park').races.every((x) => x.results === undefined));
});

test('source isolation: jolpica HTTP 429 keeps cached f1 events, FIS unchanged', async () => {
  const dir = tmp();
  await build({ outDir: dir, fetchers: { fis: fisFake(), jolpica: jolpicaFake() }, now: NOW, log: () => {} });
  const before = readAll(dir);
  const calBefore = JSON.parse(fs.readFileSync(path.join(dir, 'v1', 'calendar.json'), 'utf8'));
  const failing = { requests: 0, async get() { failing.requests++; throw new Error('HTTP 429 for x'); } };
  const r = await build({ outDir: dir, fetchers: { fis: fisFake(), jolpica: failing }, now: new Date(NOW.getTime() + 3600000), log: () => {} });
  assert.equal(r.calendar.events.filter((e) => e.sport === 'f1').length, 23);
  assert.deepEqual(r.calendar.events.filter((e) => e.sport === 'f1'), calBefore.events.filter((e) => e.sport === 'f1'));
  assert.deepEqual(r.calendar.events.filter((e) => e.sport !== 'f1'), calBefore.events.filter((e) => e.sport !== 'f1'));
  assert.ok(r.errors.some((m) => /jolpica/.test(m) && /429/.test(m)));
  const after = readAll(dir);
  for (const f of Object.keys(before).filter((n) => n.startsWith('f1-'))) assert.equal(after[f], before[f], f);
});

test('drop check: 23 -> 5 events is fatal, season rollover is not', async () => {
  const dir = tmp();
  await build({ outDir: dir, fetchers: { fis: fisFake(), jolpica: jolpicaFake() }, now: NOW, log: () => {} });
  const small = cal2026();
  small.MRData.RaceTable.Races = small.MRData.RaceTable.Races.slice(18);
  assert.equal(small.MRData.RaceTable.Races.length, 5);
  await assert.rejects(
    build({ outDir: dir, fetchers: { fis: fisFake(), jolpica: jolpicaFake(small) }, now: NOW, log: () => {} }),
    /f1: 5 events/);
  const cachedEvents = events().map((e) => ({ sport: 'f1', endDate: e.endDate }));
  assert.equal(dropCheck({ sport: 'f1', cachedEvents, newEvents: [], today: '2027-07-01' }), null);
  assert.ok(dropCheck({ sport: 'f1', cachedEvents, newEvents: [], today: '2026-11-28' }));
});

test('schema: end must be after start and well formed', () => {
  const base = byRound(events(), 23);
  const ev = { ...base, status: 'scheduled' };
  ev.races = ev.races.map((r) => ({ ...r }));
  ev.races[0].end = ev.races[0].start;
  assert.ok(validateEvent(ev).some((m) => /end must be after start/.test(m)));
  ev.races[0].end = 'later';
  assert.ok(validateEvent(ev).some((m) => /end invalid/.test(m)));
});

test('details: out-of-window events are fetched at most every 6 h', async () => {
  const dir = tmp();
  const fake1 = jolpicaFake();
  await build({ outDir: dir, sources: [jolpicaSource], fetchers: { jolpica: fake1 }, now: NOW, log: () => {} });
  const first = fake1.requests;
  const fake2 = jolpicaFake();
  await build({ outDir: dir, sources: [jolpicaSource], fetchers: { jolpica: fake2 }, now: new Date(NOW.getTime() + 3600000), log: () => {} });
  assert.ok(fake2.requests < first, `${fake2.requests} < ${first}`);
});

test('fetcher: one retry after 429 with Retry-After <= 60 s, none for longer waits', async () => {
  const { createFetcher } = await import('../src/fis.mjs');
  const real = globalThis.fetch;
  const replies = [];
  let calls = 0;
  globalThis.fetch = async () => { calls++; return replies.shift(); };
  const reply = (status, retryAfter) => new Response('ok', { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} });
  try {
    const f = createFetcher({ minGapMs: 0 });
    replies.push(reply(429, '0.01'), reply(200));
    assert.equal(await f.get('u'), 'ok');
    assert.equal(calls, 2);
    replies.push(reply(429, '120'));
    await assert.rejects(f.get('u'), /HTTP 429/);
    assert.equal(calls, 3);
    replies.push(reply(429, '0.01'), reply(429, '0.01'));
    await assert.rejects(f.get('u'), /HTTP 429/);
    assert.equal(calls, 5);
  } finally { globalThis.fetch = real; }
});
