import test from 'node:test';
import assert from 'node:assert/strict';
import { selectEvents } from '../src/build.mjs';
import { decide } from '../src/commit-decision.mjs';

const now = new Date('2026-11-28T12:00:00Z');
const H = 3600000;
const events = Array.from({ length: 30 }, (_, i) => ({ id: `e${i}`, startDate: '2027-02-01', endDate: '2027-02-02' }));
const win = { winFrom: '2026-11-26', winTo: '2026-12-05' };
const at = (hoursAgo) => new Date(now.getTime() - hoursAgo * H).toISOString();

test('failed out-of-window events: not retried within 6 h, retried after', () => {
  const recent = Object.fromEntries(events.map((e) => [e.id, at(1)]));
  assert.equal(selectEvents({ events, cachedDetail: new Map(), attempts: recent, now, ...win }).toFetch.length, 0);
  const old = Object.fromEntries(events.map((e) => [e.id, at(7)]));
  assert.equal(selectEvents({ events, cachedDetail: new Map(), attempts: old, now, ...win }).toFetch.length, 30);
});

test('failed stale events obey the same 6 h rule; in-window events are always selected', () => {
  const cached = new Map(events.slice(0, 10).map((e) => [e.id, { fetchedAt: at(30) }]));
  const few = events.slice(0, 10);
  const recent = Object.fromEntries(few.map((e) => [e.id, at(1)]));
  assert.equal(selectEvents({ events: few, cachedDetail: cached, attempts: recent, now, ...win }).toFetch.length, 0);
  assert.equal(selectEvents({ events: few, cachedDetail: cached, attempts: {}, now, ...win }).toFetch.length, 10);
  const inWin = [{ id: 'w', startDate: '2026-11-28', endDate: '2026-11-29' }];
  assert.equal(selectEvents({ events: inWin, cachedDetail: new Map(), attempts: { w: at(1) }, now, ...win }).toFetch.length, 1);
});

const ev = (extra = {}) => JSON.stringify({ id: 'e', fetchedAt: 'A', races: [{ id: 'r', results: [{ rank: 1, name: 'X' }], ...extra }] });

test('commit decision (a): only generatedAt/fetchedAt changed, 2 h ago -> no commit', () => {
  const changes = [
    { file: 'docs/v1/events/e.json', before: ev(), after: ev().replace('"A"', '"B"') },
    { file: 'docs/v1/calendar.json', before: '{"generatedAt":"1","events":[]}', after: '{"generatedAt":"2","events":[]}' },
    { file: 'docs/v1/status.json', before: '{"requests":1}', after: '{"requests":9}' },
  ];
  assert.equal(decide({ changes, lastCommitAgeSec: 2 * 3600 }).commit, false);
});

test('commit decision (b): a result row changed -> commit', () => {
  const changes = [{ file: 'docs/v1/events/e.json', before: ev(), after: ev({ results: [{ rank: 1, name: 'Y' }] }) }];
  assert.equal(decide({ changes, lastCommitAgeSec: 3600 }).commit, true);
});

test('commit decision (c): nothing changed but last commit 25 h ago -> commit', () => {
  assert.equal(decide({ changes: [], lastCommitAgeSec: 25 * 3600 }).commit, true);
});

test('commit decision: stale timestamp refresh forces a commit', () => {
  assert.equal(decide({ changes: [], lastCommitAgeSec: 3600, staleRefreshed: true }).commit, true);
});
