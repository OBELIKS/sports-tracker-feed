import test from 'node:test';
import assert from 'node:assert/strict';
import { localToIso, zoneFor } from '../src/timezones.mjs';
import { validateEvent, validateCalendar, SPORTS } from '../src/schema.mjs';

test('time zones: Beaver Creek 15:00 on 06.12.2026 is -07:00', () => {
  assert.equal(localToIso('2026-12-06', '15:00', zoneFor('USA', 'Beaver Creek')), '2026-12-06T15:00:00-07:00');
});

test('time zones: Soelden DST edge', () => {
  const z = zoneFor('AUT', 'Soelden');
  assert.equal(localToIso('2026-10-24', '10:30', z), '2026-10-24T10:30:00+02:00');
  assert.equal(localToIso('2026-10-25', '10:30', z), '2026-10-25T10:30:00+01:00');
});

test('time zones: overrides and unknown country', () => {
  assert.equal(zoneFor('CAN', 'Lake Louise'), 'America/Edmonton');
  assert.equal(zoneFor('USA', 'Copper Mountain, CO'), 'America/Denver');
  assert.throws(() => zoneFor('XXX', 'Nowhere'), /No time zone/);
});

const goodEvent = () => ({
  id: 'fis-al-1', sport: 'alpine', name: 'A', venue: 'A', country: 'AUT', timeZone: 'Europe/Vienna',
  startDate: '2026-10-24', endDate: '2026-10-25', status: 'scheduled', sourceUrl: 'https://x',
  races: [{ id: 'r1', title: 'GS', discipline: 'GS', gender: 'W', start: '2026-10-24T10:00:00+02:00', status: 'scheduled', winner: null }],
});

test('schema: valid event passes, date-only start passes', () => {
  assert.deepEqual(validateEvent(goodEvent()), []);
  const e = goodEvent(); e.races[0].start = '2026-10-24';
  assert.deepEqual(validateEvent(e), []);
});

test('schema: rejects missing sport and invalid race start', () => {
  const a = goodEvent(); delete a.sport;
  assert.ok(validateEvent(a).some((m) => /sport/.test(m)));
  const b = goodEvent(); b.races[0].start = 'tomorrow';
  assert.ok(validateEvent(b).some((m) => /start/.test(m)));
});

test('schema: calendar needs 9 sports and unique ids', () => {
  const cal = { schemaVersion: 1, generatedAt: '2026-11-28T10:00:00Z', sports: SPORTS, events: [goodEvent(), goodEvent()] };
  assert.ok(validateCalendar(cal).some((m) => /duplicate/.test(m)));
  cal.events.pop();
  assert.deepEqual(validateCalendar(cal), []);
});
