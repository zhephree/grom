import { execFileLogged as execFileAsync } from '../exec.mjs';


function defaultExec(args, timeout = 8000) {
  return execFileAsync('git', args, { timeout, maxBuffer: 10 * 1024 * 1024 });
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
