/**
 * Regression snapshot of the FIS build: runs build() with a fake fetcher (URL -> fixture) at a fixed `now`
 * and compares the output with test/fixtures/build-snapshot/ (generated once by the pre-refactor code).
 * Regenerate only deliberately: UPDATE_SNAPSHOT=1 node --test test/build-regression.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from '../src/build.mjs';
import { fisSource, calendarUrl, eventUrl, raceUrl } from '../src/fis.mjs';

const FX = new URL('./fixtures/', import.meta.url);
const SNAP = fileURLToPath(new URL('./fixtures/build-snapshot', import.meta.url));
const fx = (n) => fs.readFileSync(new URL(`${n}.html`, FX), 'utf8');
const NOW = new Date('2026-11-28T12:00:00Z');

const URLS = new Map([
  [calendarUrl('alpine'), 'calendar_al'],
  [calendarUrl('skijumping'), 'calendar_jp'],
  [eventUrl('alpine', '62771'), 'event_al_finished'],
  [eventUrl('skijumping', '63024'), 'event_jp_finished'],
  [eventUrl('skijumping', '63025'), 'event_jp_live'],
  [raceUrl('alpine', '131577'), 'race_al_results'],
  [raceUrl('skijumping', '7798'), 'race_jp_results'],
  [raceUrl('skijumping', '7802'), 'race_jp_startlist'],
]);

function fakeFetcher() {
  const f = {
    requests: 0,
    async get(url) {
      f.requests++;
      const n = URLS.get(url);
      if (!n) throw new Error(`HTTP 404 for ${url}`);
      return fx(n);
    },
  };
  return f;
}

function walk(dir, base = dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) Object.assign(out, walk(p, base));
    else out[path.relative(base, p).replace(/\\/g, '/')] = fs.readFileSync(p, 'utf8');
  }
  return out;
}

async function runBuild() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feed-reg-'));
  await build({ outDir: dir, sources: [fisSource], fetchers: { fis: fakeFetcher() }, now: NOW, log: () => {} });
  return path.join(dir, 'v1');
}

test('FIS build output equals the pre-refactor snapshot', async () => {
  const v1 = await runBuild();
  if (process.env.UPDATE_SNAPSHOT) {
    fs.rmSync(SNAP, { recursive: true, force: true });
    fs.cpSync(v1, SNAP, { recursive: true });
    return;
  }
  const got = walk(v1);
  const want = walk(SNAP);
  assert.deepEqual(Object.keys(got).sort(), Object.keys(want).sort(), 'file list');
  for (const f of Object.keys(want)) {
    if (f === 'calendar.json') {
      const a = JSON.parse(got[f]); const b = JSON.parse(want[f]);
      delete a.sports; delete b.sports;
      assert.equal(JSON.stringify(a, null, 1), JSON.stringify(b, null, 1), f);
    } else if (f === 'status.json') {
      const a = JSON.parse(got[f]); const b = JSON.parse(want[f]);
      assert.equal(a.requests, b.requests, 'status.requests');
      assert.deepEqual(a.errors, b.errors, 'status.errors');
    } else {
      assert.equal(got[f], want[f], f);
    }
  }
});
