import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseCalendar, parseEventDetails, parseRace, parseDateRange } from '../src/fis.mjs';

const fx = (n) => fs.readFileSync(new URL(`./fixtures/${n}.html`, import.meta.url), 'utf8');

function checkEvents(events, min) {
  assert.ok(events.length >= min, `expected >= ${min} events, got ${events.length}`);
  assert.equal(new Set(events.map((e) => e.id)).size, events.length, 'unique ids');
  for (const e of events) {
    assert.ok(e.id && e.venue, `id/venue ${e.id}`);
    assert.match(e.country, /^[A-Z]{3}$/);
    assert.ok(e.startDate <= e.endDate, `${e.id} ${e.startDate} <= ${e.endDate}`);
  }
}

test('JP calendar: >= 20 unique WC events', () => {
  const ev = parseCalendar(fx('calendar_jp'), 'skijumping');
  checkEvents(ev, 20);
  assert.ok(ev.some((e) => e.venue === 'Zakopane' && e.id === 'fis-jp-63037' && e.startDate === '2027-01-15' && e.endDate === '2027-01-17'));
});

test('AL calendar: >= 20 unique WC events, both genders', () => {
  const ev = parseCalendar(fx('calendar_al'), 'alpine');
  checkEvents(ev, 20);
  const g = new Set(ev.flatMap((e) => e.genders));
  assert.ok(g.has('M') && g.has('W'));
});

test('date ranges incl. month and year change', () => {
  assert.deepEqual(parseDateRange('20-22 Nov 2026'), { startDate: '2026-11-20', endDate: '2026-11-22' });
  assert.deepEqual(parseDateRange('22 Dec 2026'), { startDate: '2026-12-22', endDate: '2026-12-22' });
  assert.deepEqual(parseDateRange('29 Dec-06 Jan 2027'), { startDate: '2026-12-29', endDate: '2027-01-06' });
});

test('event details (finished event): races with discipline, gender, start', () => {
  const races = parseEventDetails(fx('event_jp_finished'), { sport: 'skijumping', defaultZone: 'Europe/Oslo' });
  assert.ok(races.length >= 1);
  for (const r of races) {
    assert.ok(r.discipline && ['M', 'W', 'X'].includes(r.gender));
    assert.match(r.start, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00[+-]\d{2}:\d{2}$/);
  }
  assert.equal(races[0].start, '2026-11-20T10:30:00+01:00');
  assert.equal(races[0].status, 'finished');
});

test('event details (live event): live and date-only races', () => {
  const races = parseEventDetails(fx('event_jp_live'), { sport: 'skijumping', defaultZone: 'Europe/Helsinki', fallbackDate: '2026-11-27' });
  assert.ok(races.some((r) => r.status === 'live'));
  assert.ok(races.some((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.start)));
});

test('results: ranks 1..n strictly increasing (JP race, no ties), n >= 10, name + nation', () => {
  // The AL fixture race has genuine ties (two athletes ranked 9), so it only needs non-decreasing ranks.
  for (const [n, strict] of [['race_jp_results', true], ['race_al_results', false]]) {
    const { results } = parseRace(fx(n));
    assert.ok(results.length >= 10, `${n}: ${results.length} rows`);
    assert.equal(results[0].rank, 1);
    for (let i = 1; i < results.length; i++) {
      assert.ok(strict ? results[i].rank > results[i - 1].rank : results[i].rank >= results[i - 1].rank, `${n} rank order at ${i}`);
    }
    for (const r of results) assert.ok(r.name && r.nation, `${n} row ${r.rank}`);
    assert.ok(results[0].value, `${n}: value`);
  }
});

test('start list is parsed when no results exist', () => {
  const { results, startList } = parseRace(fx('race_jp_startlist'));
  assert.equal(results.length, 0);
  assert.ok(startList.length >= 10);
  assert.ok(startList.every((s) => s.name && s.nation && s.bib));
});
