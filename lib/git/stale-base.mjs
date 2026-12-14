import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../exec.mjs';

// Stale-base guard: a conflict resolution that takes a whole old file instead
// of merging hunks produces a branch commit that reverts the target's work.
// The detector is "the branch's own version of this file is an older version of
// the target's file" — one shape that covers rebase and merge resolutions.
// Files the branch did not change are not a risk (the 3-way merge keeps the
// target's side), so the comparison starts from the merge-base, never from the
// target tip.
const HISTORY_WINDOW = 30;
const MAX_FILES = 40;
const MAX_LISTED_FILES = 6;
const MAX_LISTED_COMMITS = 4;
const CACHE_MS = 5 * 60 * 1000;
const CACHE_MAX = 64;
const FETCH_TIMEOUT = 5000;
const FETCH_THROTTLE_MS = 30 * 1000;
const ZERO_SHA = /^0+$/;

const cache = new Map();
const fetchedAt = new Map();

function git(repoPath, args, timeout = 15000) {
  return execFileAsync('git', ['-C', repoPath, ...args], { timeout, maxBuffer: 16 * 1024 * 1024 });
}

function revCandidates(rev) {
  const r = String(rev || '').trim();
  if (!r) return [];
  if (r === 'HEAD' || r.startsWith('refs/') || r.startsWith('origin/')) return [r];
  if (/^[0-9a-f]{7,40}$/i.test(r)) return [r];
  // the remote-tracking ref is what a merge acts on; a local branch may lag it
  return [`origin/${r}`, r];
}

async function resolveCommit(repoPath, rev) {
  for (const candidate of revCandidates(rev)) {
    try {
      const { stdout } = await git(repoPath, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`], 8000);
      const sha = String(stdout || '').trim();
      if (sha) return sha;
    } catch {}
  }
  return null;
}

// git diff --raw -z emits ":<meta>\0<path>\0" per entry.
function parseRawDiff(stdout) {
  const rows = new Map();
  const parts = String(stdout || '').split('\0');
  for (let i = 0; i < parts.length; i++) {
    const meta = parts[i];
    if (!meta || !meta.startsWith(':')) continue;
    const file = parts[i + 1];
    i += 1;
    if (!file) continue;
    const fields = meta.slice(1).split(' ');
    if (fields.length < 4) continue;
    rows.set(file, { oldSha: fields[2], newSha: fields[3], status: fields[4] || '' });
  }
  return rows;
}

async function rawDiff(repoPath, from, to) {
  const { stdout } = await git(repoPath, ['diff', '--raw', '--no-abbrev', '--no-renames', '-z', from, to, '--']);
  return parseRawDiff(stdout);
}

// blob hash -> rev whose tree still had it ("<sha>" when the commit introduced
// that content, "<sha>^" when the commit replaced it). One git call per file;
// bounded so a 40-file PR stays around half a second.
async function historyBlobs(repoPath, baseSha, file) {
  const byBlob = new Map();
  let commit = null;
  const { stdout } = await git(repoPath, [
    'log', '--no-merges', `--max-count=${HISTORY_WINDOW}`, '--format=__C__%H', '--raw', '--no-abbrev', baseSha, '--', file,
  ]);
  for (const line of String(stdout || '').split('\n')) {
    if (line.startsWith('__C__')) {
      commit = line.slice(5).trim();
      continue;
    }
    if (!line.startsWith(':') || !commit) continue;
    const tab = line.indexOf('\t');
    if (tab === -1) continue;
    const fields = line.slice(1, tab).split(' ');
    const [oldSha, newSha] = [fields[2], fields[3]];
    if (oldSha && /^[0-9a-f]{7,40}$/.test(oldSha) && !ZERO_SHA.test(oldSha) && !byBlob.has(oldSha)) byBlob.set(oldSha, `${commit}^`);
    if (newSha && /^[0-9a-f]{7,40}$/.test(newSha) && !ZERO_SHA.test(newSha) && !byBlob.has(newSha)) byBlob.set(newSha, commit);
  }
  return byBlob;
}

async function discardedFor(repoPath, fromSha, toSha, file) {
  if (!fromSha) return { count: 0, commits: [] };
  try {
    const { stdout } = await git(repoPath, ['log', '--no-merges', '--format=%h%x09%s', `${fromSha}..${toSha}`, '--', file], 10000);
    const lines = String(stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
    return {
      count: lines.length,
      commits: lines.slice(0, MAX_LISTED_COMMITS).map((line) => {
        const tab = line.indexOf('\t');
        return tab === -1 ? { sha: line, subject: '' } : { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
      }),
    };
  } catch {
    return { count: 0, commits: [] };
  }
}

export function formatStaleBaseMessage({ repo, pr, base, baseLabel, flagged, mode = 'merge' }) {
  const target = baseLabel || base;
  const n = flagged.length;
  const head = mode === 'resolve'
    ? `Conflict resolution for PR #${pr} in ${repo} put ${n} file${n === 1 ? '' : 's'} back to an older version of ${target} — not pushing.`
    : `PR #${pr} in ${repo} reverts ${n} file${n === 1 ? '' : 's'} on ${target} — refusing to merge.`;
  const lines = [head, ''];
  for (const f of flagged.slice(0, MAX_LISTED_FILES)) {
    lines.push(`  ${f.file}`);
    if (f.discarded?.count) {
      lines.push(`    drops ${f.discarded.count} ${target} commit${f.discarded.count === 1 ? '' : 's'}:`);
      for (const c of f.discarded.commits) lines.push(`      ${c.sha} ${c.subject}`.trimEnd());
      const rest = f.discarded.count - f.discarded.commits.length;
      if (rest > 0) lines.push(`      … +${rest} more`);
    }
  }
  if (n > MAX_LISTED_FILES) lines.push(`  … +${n - MAX_LISTED_FILES} more file${n - MAX_LISTED_FILES === 1 ? '' : 's'}`);
  lines.push('');
  lines.push('This is what a whole-file conflict resolution looks like: the merged tree kept the');
  lines.push(`file as it was before ${target} changed it, instead of keeping ${target}'s side.`);
  if (mode === 'resolve') {
    lines.push('Nothing was pushed — the PR is unchanged. Re-resolve keeping both sides, then retry.');
  } else {
    lines.push('Re-resolve the conflicts (keep both sides) and push, then retry.');
    lines.push(`To merge anyway: grom merge ${repo} ${pr} --force — and say in the PR why those commits should go.`);
  }
  return lines.join('\n');
}

export async function findStaleBaseReverts({ repoPath, base, head, maxFiles = MAX_FILES, fetch = true } = {}) {
  if (!repoPath || !base || !head) return { ok: true, skipped: 'bad-args', checked: 0, flagged: [] };
  let stat = null;
  try {
    stat = fs.statSync(repoPath);
  } catch {}
  if (!stat || !stat.isDirectory()) return { ok: true, skipped: 'no-checkout', checked: 0, flagged: [] };

  const lookup = async () => {
    const baseSha = await resolveCommit(repoPath, base);
    const headSha = await resolveCommit(repoPath, head);
    return { baseSha, headSha };
  };
  const cached = (baseSha, headSha) => {
    const hit = cache.get(`${repoPath}\0${baseSha}\0${headSha}`);
    return hit && Date.now() - hit.at < CACHE_MS ? hit.value : null;
  };

  let { baseSha, headSha } = await lookup();
  if (!baseSha || !headSha) return { ok: true, skipped: 'missing-refs', checked: 0, flagged: [] };
  let result = baseSha === headSha ? null : cached(baseSha, headSha);
  if (result) return result;

  // Remote-tracking refs lag after every push, and a lagging head reads as a
  // revert. Fetch the two refs (throttled per checkout) and bail rather than
  // block on refs we cannot trust.
  if (fetch && Date.now() - (fetchedAt.get(repoPath) || 0) > FETCH_THROTTLE_MS) {
    fetchedAt.set(repoPath, Date.now());
    const strip = (r) => String(r || '').replace(/^refs\/heads\//, '').replace(/^origin\//, '').trim();
    const refs = [...new Set([strip(base), strip(head)])].filter((r) => r && r !== 'HEAD' && !/^[0-9a-f]{7,40}$/i.test(r));
    if (refs.length) {
      try {
        await git(repoPath, ['fetch', '--quiet', 'origin', ...refs], FETCH_TIMEOUT);
      } catch (e) {
        return { ok: true, skipped: `fetch-failed: ${String(e?.stderr || e?.message || e).trim().slice(0, 160)}`, checked: 0, flagged: [] };
      }
      ({ baseSha, headSha } = await lookup());
      if (!baseSha || !headSha) return { ok: true, skipped: 'missing-refs', checked: 0, flagged: [] };
      if (baseSha === headSha) return { ok: true, checked: 0, flagged: [], baseSha, headSha };
      result = cached(baseSha, headSha);
      if (result) return result;
    }
  }

  let mergeBase = null;
  try {
    const { stdout } = await git(repoPath, ['merge-base', baseSha, headSha], 10000);
    mergeBase = String(stdout || '').trim() || null;
  } catch {
    return { ok: true, skipped: 'unrelated-history', checked: 0, flagged: [] };
  }

  // merge-base -> head is what the branch changed. Files it left alone cannot
  // revert anything (the 3-way merge keeps the target's side), so only this
  // diff is compared against the target's history.
  const own = await rawDiff(repoPath, mergeBase, headSha).catch(() => new Map());

  const files = [...own.keys()].sort().slice(0, maxFiles);
  const flagged = [];
  for (const file of files) {
    const row = own.get(file);
    if (!row) continue;
    // a deletion is explicit intent, and a file the branch left unchanged
    // cannot revert the target through a 3-way merge
    if (!row.newSha || ZERO_SHA.test(row.newSha)) continue;
    if (row.newSha === row.oldSha) continue;
    let history = null;
    try {
      history = await historyBlobs(repoPath, baseSha, file);
    } catch {
      history = null;
    }
    if (!history || !history.has(row.newSha)) continue;
    const since = history.get(row.newSha);
    flagged.push({ file, since, discarded: await discardedFor(repoPath, since, baseSha, file) });
  }

  const out = {
    ok: flagged.length === 0,
    checked: files.length,
    truncated: own.size > files.length,
    baseSha,
    headSha,
    mergeBase,
    flagged,
  };
  cache.set(`${repoPath}\0${baseSha}\0${headSha}`, { at: Date.now(), value: out });
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  return out;
}

export function resolveCheckoutPath(repo, config) {
  const raw = config?.repos?.[repo]?.path;
  if (!raw || typeof raw !== 'string') return null;
  const expanded = raw.startsWith('~') ? path.join(process.env.HOME || '', raw.slice(1)) : raw;
  try {
    if (fs.existsSync(expanded)) return expanded;
  } catch {}
  return null;
}

// Merge-gate shape: never throws, never blocks on its own bookkeeping. A missing
// checkout or stale refs is reported as skipped, not as a pass.
export async function staleBaseGate({ repo, pr, base, head, config, repoPath, mode = 'merge', baseLabel, fetch } = {}) {
  try {
    const dir = repoPath || resolveCheckoutPath(repo, config);
    if (!dir) return { ok: true, skipped: 'no-checkout', flagged: [] };
    const res = await findStaleBaseReverts({ repoPath: dir, base, head, fetch });
    if (res.ok) return res;
    return {
      ...res,
      ok: false,
      code: 'STALE_BASE',
      error: formatStaleBaseMessage({ repo, pr, base, baseLabel, flagged: res.flagged, mode }),
      files: res.flagged.map((f) => f.file),
    };
  } catch (e) {
    return { ok: true, skipped: `error: ${String(e?.message || e).slice(0, 200)}`, flagged: [] };
  }
}
