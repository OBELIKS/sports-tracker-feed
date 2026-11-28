/**
 * Decides whether the workflow commits docs/ after a build.
 *
 * Commit when the real content changed (events, races, results, start lists, cache-meta),
 * when a run refreshed stale timestamps (status.staleRefreshed > 0, otherwise the checked-out
 * fetchedAt would stay old and those events would be refetched every run), or when the last docs
 * commit is older than 24 h (keeps the repo active so GitHub does not disable the schedule).
 * Pure timestamps (generatedAt, fetchedAt) and status.json are ignored for the content comparison.
 *
 * CLI (from the repo root, after `git add -A docs`): node src/commit-decision.mjs  -> prints "commit" or "skip"
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';

const IGNORED_KEYS = new Set(['generatedAt', 'fetchedAt']);
const DAY_S = 86400;

function strip(v) {
  if (Array.isArray(v)) return v.map(strip);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).filter(([k]) => !IGNORED_KEYS.has(k)).map(([k, x]) => [k, strip(x)]));
  }
  return v;
}

const canon = (text) => {
  if (text === null || text === undefined) return null;
  try { return JSON.stringify(strip(JSON.parse(text))); } catch { return text; }
};

/**
 * @param {{file:string, before:string|null, after:string|null}[]} changes changed files under docs/
 * @param {number} lastCommitAgeSec age of the last commit touching docs/
 * @param {boolean} staleRefreshed true if the run refreshed stale timestamps
 */
export function decide({ changes, lastCommitAgeSec, staleRefreshed = false }) {
  if (lastCommitAgeSec > DAY_S) return { commit: true, reason: 'last docs commit older than 24 h' };
  if (staleRefreshed) return { commit: true, reason: 'stale timestamps refreshed' };
  for (const c of changes) {
    if (c.file.endsWith('/status.json')) continue;
    if (canon(c.before) !== canon(c.after)) return { commit: true, reason: `content changed: ${c.file}` };
  }
  return { commit: false, reason: 'only timestamps changed' };
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

function main() {
  const files = git('diff', '--cached', '--name-only', '--', 'docs').split('\n').filter(Boolean);
  const changes = files.map((file) => {
    let before = null;
    try { before = git('show', `HEAD:${file}`); } catch { /* new file */ }
    const after = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    return { file, before, after };
  });
  let last = 0;
  try { last = Number(git('log', '-1', '--format=%ct', '--', 'docs').trim()) || 0; } catch { /* no commit yet */ }
  const age = last ? Math.floor(Date.now() / 1000) - last : Infinity;
  let staleRefreshed = false;
  try { staleRefreshed = JSON.parse(fs.readFileSync('docs/v1/status.json', 'utf8')).staleRefreshed > 0; } catch { /* none */ }
  const d = decide({ changes, lastCommitAgeSec: age, staleRefreshed });
  console.error(`decision: ${d.commit ? 'commit' : 'skip'} (${d.reason})`);
  console.log(d.commit ? 'commit' : 'skip');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
