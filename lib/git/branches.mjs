import { execFileLogged as execFileAsync, spawnLogged } from '../exec.mjs';


function defaultExec(args, timeout = 8000, maxBuffer = 10 * 1024 * 1024) {
  return execFileAsync('git', args, { timeout, maxBuffer });
}

// git patch-id reads a diff stream on stdin — used by the content-merged
// checks below (branch diff vs base commit patch-ids). Never rejects.
function patchIdFromInput(input, opts = {}) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawnLogged('git', ['patch-id', '--stable'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        timeout: opts.timeout ?? 8000,
      });
    } catch {
      resolve('');
      return;
    }
    child.stdout?.on('data', (d) => {
      out += String(d);
    });
    child.once('error', () => resolve(''));
    child.once('close', () => resolve(out.trim()));
    try {
      child.stdin?.end(String(input || ''));
    } catch {}
  });
}


// getDefaultBranch(repoPath, opts?) -> { name, source } — never throws.
// Chain: symbolic-ref refs/remotes/origin/HEAD -> ls-remote --symref -> apiFallback hook -> "main".
export async function getDefaultBranch(repoPath, opts = {}) {
  const execFn = opts.execFn || ((args) => defaultExec(args, 5000));
  try {
    const r = await execFn(['-C', repoPath, 'symbolic-ref', 'refs/remotes/origin/HEAD']);
    const out = String(r?.stdout || '').trim();
    // e.g. refs/remotes/origin/main
    const m = out.match(/refs\/remotes\/origin\/(.+)\s*$/);
    if (m?.[1]) return { name: m[1].trim(), source: 'symref' };
  } catch {}
  try {
    const r = await execFn(['-C', repoPath, 'ls-remote', '--symref', 'origin', 'HEAD']);
    const out = String(r?.stdout || '');
    // e.g. "ref: refs/heads/main\tHEAD"
    const m = out.match(/ref:\s*refs\/heads\/([^\s]+)/);
    if (m?.[1]) return { name: m[1].trim(), source: 'ls-remote' };
  } catch {}
  if (typeof opts.apiFallback === 'function') {
    try {
      const name = await opts.apiFallback();
      if (name && String(name).trim()) return { name: String(name).trim(), source: 'api' };
    } catch {}
  }
  return { name: 'main', source: 'fallback' };
}

// listLocalBranches(repoPath, opts?) -> Branch[] (local wins, cap 50, sort kept).
// `pushed` is true when an origin/<name> ref was seen alongside the local one —
// a local-only branch is not on the remote, and gh pr create --head skips
// pushing by design, so callers that hand a head to a host must check it.
export async function listLocalBranches(repoPath, opts = {}) {
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  const r = await execFn(['-C', repoPath, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)|%(committerdate:unix)|%(objectname:short)|%(refname)', 'refs/heads', 'refs/remotes/origin']);
  const out = String(r?.stdout || '');
  const byName = new Map();
  const order = [];
  for (const line of out.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('|');
    if (parts.length < 4) continue;
    const [shortName, unixStr, sha, fullRef] = parts;
    const isRemoteRef = String(fullRef || '').startsWith('refs/remotes/');
    let name = String(shortName || '').trim();
    if (isRemoteRef) name = name.replace(/^origin\//, '');
    // skip HEAD pointers like origin/HEAD
    if (!name || name === 'HEAD') continue;
    const lastCommitAt = Number(unixStr) || 0;
    const entry = {
      name,
      displayName: name,
      lastCommitAt,
      commitSha: String(sha || '').trim(),
      isRemote: isRemoteRef,
      source: isRemoteRef ? 'remote' : 'local',
      pushed: isRemoteRef,
    };
    if (!byName.has(name)) {
      byName.set(name, entry);
      order.push(name);
    } else {
      // local wins over remote, keep original position to preserve sort
      const existing = byName.get(name);
      if (existing.source === 'remote' && entry.source === 'local') {
        byName.set(name, { ...entry, pushed: existing.pushed, lastCommitAt: Math.max(existing.lastCommitAt, entry.lastCommitAt) || entry.lastCommitAt });
      } else if (entry.source === 'remote') {
        // both refs exist but the local one was listed first — still pushed
        byName.set(name, { ...existing, pushed: true });
      }
    }
  }
  return order.slice(0, 50).map((n) => byName.get(n));
}

// gitFetch(repoPath, opts?) — best-effort, never throws. Prunes tracking
// refs for branches deleted on the remote: without it a merged-and-deleted
// branch keeps its origin/<name> ref forever, still counts as pushed, and
// the create-PR banner keeps nudging a branch whose PR already merged
// (squash merges read ahead, so only the pushed flag + PR state suppress).
// Pruned refs are gone on the remote by definition, so no caller loses data.
export async function gitFetch(repoPath, opts = {}) {
  const timeout = opts.timeout ?? 8000;
  const execFn = opts.execFn || ((args) => defaultExec(args, timeout));
  try {
    await execFn(['-C', repoPath, 'fetch', '--quiet', '--prune', 'origin']);
    return { ok: true };
  } catch (e) {
    return { ok: false, warning: `fetch failed: ${String(e?.message || e).slice(0, 200)}` };
  }
}

// pushBranch(repoPath, branch, opts?) -> { ok, stdout }. Throws BAD_BRANCH
// (name rejected before it reaches git) or PUSH_FAILED (git said no).
// Only ever pushes to origin — that is the remote `pushed` is computed from,
// and pushing anywhere else would leave the branch looking unpushed still.
// No --set-upstream: rewriting a branch's tracking config is not ours to do.
const SAFE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
export function assertPushableBranch(branch) {
  const name = String(branch || '').trim();
  const invalid = !name || !SAFE_BRANCH_RE.test(name) ||
    name.includes('..') || name.includes('//') ||
    name.endsWith('.') || name.endsWith('/') || name.endsWith('.lock');
  if (invalid) {
    const e = new Error(`"${name.slice(0, 80)}" is not a branch name grom will push`);
    e.code = 'BAD_BRANCH';
    throw e;
  }
  return name;
}

export async function pushBranch(repoPath, branch, opts = {}) {
  const name = assertPushableBranch(branch);
  if (!repoPath) {
    const e = new Error('no checkout to push from');
    e.code = 'BAD_BRANCH';
    throw e;
  }
  const execFn = opts.execFn || ((args) => defaultExec(args, opts.timeout ?? 30000));
  try {
    const { stdout } = await execFn(['-C', repoPath, 'push', 'origin', name]);
    return { ok: true, stdout: String(stdout || '').trim() };
  } catch (e) {
    const detail = String(e?.stderr || e?.message || '').trim();
    const err = new Error(detail.slice(0, 500) || 'push failed');
    err.code = 'PUSH_FAILED';
    err.stderr = detail.slice(0, 500);
    throw err;
  }
}

// isAheadOfBase(repoPath, head, base, opts?) -> boolean. Never throws (false on error).
// "Ahead" means head has commits not in base (rev-list b..head > 0). Prefer
// the remote-tracking base (origin/<base>) after a fetch; only fall through
// to the local base when the remote ref itself is absent, never when the
// remote ref exists but head is behind/diverged — that avoids the stale
// local main false-positive for spent branches. A diverged branch (both
// sides moved) still has count>0 and is considered ahead, unlike the old
// --is-ancestor gate which rejected all diverged branches as "not ahead".
export async function isAheadOfBase(repoPath, head, base, opts = {}) {
  if (!head || !base || head === base) return false;
  const execFn = opts.execFn || ((args) => defaultExec(args, 5000));
  for (const b of [`origin/${base}`, base]) {
    let exists = true;
    try {
      await execFn(['-C', repoPath, 'rev-parse', '--verify', b]);
    } catch {
      exists = false;
    }
    if (!exists) continue;
    try {
      const r = await execFn(['-C', repoPath, 'rev-list', '--count', `${b}..${head}`]);
      const n = Number(String(r?.stdout || '').trim());
      if (Number.isFinite(n)) return n > 0;
      return true;
    } catch {
      // head may be unknown or rev-list failed — treat as not ahead but
      // don't fall through to stale local when the remote ref existed.
      return false;
    }
  }
  return false;
}

// listWorktrees(repoPath, opts?) -> [{path, branch, head, detached, locked}]. Never throws.
// Parses `git worktree list --porcelain`. Branch is stripped to short name
// (refs/heads/feat -> feat). Detached/locked entries keep path but no branch.
export async function listWorktrees(repoPath, opts = {}) {
  if (!repoPath) return [];
  const execFn = opts.execFn || ((args) => defaultExec(args, 5000));
  try {
    const r = await execFn(['-C', repoPath, 'worktree', 'list', '--porcelain']);
    const out = String(r?.stdout || '');
    if (!out.trim()) return [];
    const outArr = [];
    let cur = null;
    const push = () => {
      if (cur?.path) outArr.push(cur);
      cur = null;
    };
    for (const rawLine of out.split('\n')) {
      const line = rawLine.trim();
      if (!line) {
        push();
        continue;
      }
      if (line.startsWith('worktree ')) {
        push();
        cur = { path: line.slice('worktree '.length).trim(), branch: null, head: null, detached: false, locked: false };
      } else if (!cur) {
        continue;
      } else if (line.startsWith('HEAD ')) {
        cur.head = line.slice(5).trim() || null;
      } else if (line.startsWith('branch ')) {
        const full = line.slice(7).trim();
        cur.branch = full.replace(/^refs\/heads\//, '');
      } else if (line === 'detached') {
        cur.detached = true;
      } else if (line.startsWith('locked')) {
        cur.locked = true;
      } else if (line.startsWith('prunable')) {
        cur.prunable = true;
      }
    }
    push();
    return outArr;
  } catch {
    return [];
  }
}

// listBranchesNotMerged(repoPath, base, opts?) -> Set<string> | null.
// Branch tips whose commits are not reachable from the base ref — i.e. ahead
// by ancestry. One for-each-ref instead of per-branch rev-list so every branch
// gets an honest ahead flag (the old 24h shortlist left old branches undefined).
// Tries origin/<base> first, then the local base ref; null when unreadable.
export async function listBranchesNotMerged(repoPath, base, opts = {}) {
  if (!repoPath || !base) return null;
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  for (const ref of [`origin/${base}`, base]) {
    try {
      const r = await execFn(['-C', repoPath, 'for-each-ref', `--no-merged=${ref}`, '--format=%(refname:short)', 'refs/heads']);
      return new Set(String(r?.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean));
    } catch {}
  }
  return null;
}

// branchNetEmpty(repoPath, base, head, opts?) -> boolean. True when the
// branch's net diff vs its merge-base with base is empty: commits exist
// (e.g. merge commits from syncing main in) but there is nothing left to PR.
// Never throws.
export async function branchNetEmpty(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return false;
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  for (const ref of [`origin/${base}`, base]) {
    try {
      const r = await execFn(['-C', repoPath, 'diff', '--name-only', `${ref}...${head}`]);
      return String(r?.stdout || '').trim() === '';
    } catch {}
  }
  return false;
}

// branchPatchMerged(repoPath, base, head, opts?) -> boolean. True when every
// non-merge commit in base..head has a patch-equivalent commit already in
// base (git cherry marks them all '-') — rebase/cherry-pick/squash merges
// leave the branch tip un-ancestored forever. Never throws.
export async function branchPatchMerged(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return false;
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  for (const ref of [`origin/${base}`, base]) {
    try {
      const r = await execFn(['-C', repoPath, 'cherry', ref, head]);
      const lines = String(r?.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean);
      if (lines.length) return lines.every((l) => l.startsWith('-'));
    } catch {}
  }
  return false;
}

// listBasePatchIds(repoPath, base, opts?) -> Set<string> | null. Patch-ids of
// recent non-merge commits on base, for squash-merge detection (multi-commit
// squash diffs don't match any single branch commit). Scan capped at
// opts.limit (default 600 commits) to keep big histories cheap.
export async function listBasePatchIds(repoPath, base, opts = {}) {
  if (!repoPath || !base) return null;
  const execFn = opts.execFn || ((args) => defaultExec(args, 15000, 64 * 1024 * 1024));
  for (const ref of [`origin/${base}`, base]) {
    try {
      const r = await execFn(['-C', repoPath, 'log', '--no-merges', '-p', '-n', String(opts.limit ?? 600), ref]);
      const out = await patchIdFromInput(String(r?.stdout || ''), opts);
      if (out) {
        const ids = new Set(out.split('\n').map((l) => l.trim().split(/\s+/)[0]).filter(Boolean));
        if (ids.size) return ids;
      }
    } catch {}
  }
  return null;
}

// combinedPatchId(repoPath, base, head, opts?) -> patch-id string ('' on
// error/empty). The branch's combined diff vs merge-base — matches a commit
// in base history when a multi-commit branch was squash-merged. Never throws.
export async function combinedPatchId(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return '';
  const execFn = opts.execFn || ((args) => defaultExec(args, 10000, 32 * 1024 * 1024));
  for (const ref of [`origin/${base}`, base]) {
    try {
      const r = await execFn(['-C', repoPath, 'diff', `${ref}...${head}`]);
      const out = String(r?.stdout || '');
      if (!out.trim()) return '';
      const pid = await patchIdFromInput(out, opts);
      return pid.split(/\s+/)[0] || '';
    } catch {}
  }
  return '';
}

// getBranchCommits(repoPath, base, head, opts?) -> one-line log text (max 20 lines). Never throws ("").
// Tries origin/base first, falls back to the local base ref.
export async function getBranchCommits(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return '';
  const execFn = opts.execFn || ((args) => defaultExec(args, 5000));
  const specsToTry = [`origin/${base}..${head}`, `${base}..${head}`];
  for (const spec of specsToTry) {
    try {
      const r = await execFn(['-C', repoPath, 'log', '--oneline', '--no-merges', '-20', spec]);
      return String(r?.stdout || '').trim();
    } catch {}
  }
  return '';
}

// getBranchCommitMessages(repoPath, base, head, opts?) -> subject+body text for up to 5 commits (capped). Never throws ("").
export async function getBranchCommitMessages(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return '';
  const execFn = opts.execFn || ((args) => defaultExec(args, 5000));
  const maxChars = opts.maxChars ?? 2000;
  const specsToTry = [`origin/${base}..${head}`, `${base}..${head}`];
  for (const spec of specsToTry) {
    try {
      const r = await execFn(['-C', repoPath, 'log', '--no-merges', '-5', '--format=%B%x1e', spec]);
      const parts = String(r?.stdout || '').split('\x1e').map((s) => s.trim()).filter(Boolean);
      if (!parts.length) continue;
      const out = parts.join('\n---\n');
      return out.length > maxChars ? `${out.slice(0, maxChars)}\n…` : out;
    } catch {}
  }
  return '';
}

// getBranchStat(repoPath, base, head, opts?) -> `git diff --stat` text. Never throws ("").
export async function getBranchStat(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return '';
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  const specsToTry = [`origin/${base}...${head}`, `${base}...${head}`];
  for (const spec of specsToTry) {
    try {
      const r = await execFn(['-C', repoPath, 'diff', '--stat', spec]);
      const out = String(r?.stdout || '').trim();
      // empty stat with no error means "no diff" for this spec only when the
      // spec resolved — but an empty string is also the safe degrade either way
      if (out) return out;
      return '';
    } catch {}
  }
  return '';
}

// getBranchNumstat(repoPath, base, head, opts?) -> [{name, adds, dels}]. Never throws.
// Machine-readable per-file counts for scope labels — the --stat graph is
// scaled to fit, so it can't back real numbers. Binary files report '-' and
// keep null counts; the row then shows the name alone.
export async function getBranchNumstat(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return [];
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  const specsToTry = [`origin/${base}...${head}`, `${base}...${head}`];
  const num = (v) => (v === '-' ? null : Number(v) || 0);
  for (const spec of specsToTry) {
    try {
      const r = await execFn(['-C', repoPath, 'diff', '--numstat', spec]);
      const out = String(r?.stdout || '').trim();
      if (!out) return [];
      return out.split('\n').map((line) => {
        const m = line.match(/^(\d+|-)\s+(\d+|-)\s+(.*)$/);
        if (!m) return null;
        const name = String(m[3] || '').trim();
        if (!name) return null;
        return { name, adds: num(m[1]), dels: num(m[2]) };
      }).filter(Boolean);
    } catch {}
  }
  return [];
};

// getBranchDiff(repoPath, base, head, opts?) -> { diff, truncated }. Never throws.
// Truncates to maxChars (default 15k) and maxLines (default 400).
export async function getBranchDiff(repoPath, base, head, opts = {}) {
  if (!repoPath || !base || !head || head === base) return { diff: '', truncated: false };
  const maxChars = opts.maxChars ?? 15000;
  const maxLines = opts.maxLines ?? 400;
  const execFn = opts.execFn || ((args) => defaultExec(args, 8000));
  const specsToTry = [`origin/${base}...${head}`, `${base}...${head}`];
  for (const spec of specsToTry) {
    try {
      const r = await execFn(['-C', repoPath, 'diff', spec]);
      const full = String(r?.stdout || '');
      if (!full) return { diff: '', truncated: false };
      const lines = full.split('\n');
      const truncatedByLines = lines.length > maxLines;
      let diff = truncatedByLines ? lines.slice(0, maxLines).join('\n') : full;
      const truncatedByChars = diff.length > maxChars;
      if (truncatedByChars) diff = diff.slice(0, maxChars);
      return { diff, truncated: truncatedByLines || truncatedByChars || full.length > maxChars };
    } catch {}
  }
  return { diff: '', truncated: false };
}
