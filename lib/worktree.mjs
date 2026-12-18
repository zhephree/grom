import { execFileLogged as execFileAsync, spawnLogged as spawn } from './exec.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { recordWorktree, loadState } from './state.mjs';


function cacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}
function worktreePathFor(repo, bugId) {
  const safeRepo = repo.replaceAll('/', '__');
  return path.join(cacheHome(), 'grom/worktrees', safeRepo, bugId);
}

/**
 * Pure classifier for resume sync.
 * @param {{ahead:number,behind:number,dirty:boolean}} p
 * @returns {'noop'|'ff'|'merge'|'skip:dirty'}
 */
export function planSync({ ahead, behind, dirty }) {
  const a = Number(ahead) || 0;
  const b = Number(behind) || 0;
  if (dirty) return 'skip:dirty';
  if (b === 0) return 'noop';
  if (a === 0) return 'ff';
  return 'merge';
}

const primaryBranchCache = new Map();

export async function getPrimaryBranch(repoPath) {
  if (primaryBranchCache.has(repoPath)) {
    const cached = primaryBranchCache.get(repoPath);
    // validate cached branch actually exists as origin/<branch>; if not, invalidate
    try {
      await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', `refs/remotes/origin/${cached}`], { timeout: 1000 });
      return cached;
    } catch {
      primaryBranchCache.delete(repoPath);
    }
  }
  let primary = 'main';
  // fast path: symbolic-ref (local, <20ms)
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'symbolic-ref', 'refs/remotes/origin/HEAD'], { timeout: 2000 });
    const ref = stdout.trim();
    const m = ref.match(/^refs\/remotes\/origin\/(.+)$/);
    if (m && m[1]) {
      primary = m[1];
      primaryBranchCache.set(repoPath, primary);
      return primary;
    }
  } catch {}
  // fallback: branch -r parse
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'branch', '-r'], { timeout: 2000 });
    const m = stdout.match(/origin\/HEAD\s*->\s*origin\/(\S+)/);
    if (m && m[1]) {
      primary = m[1];
      primaryBranchCache.set(repoPath, primary);
      return primary;
    }
  } catch {}
  // fallback: config
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'config', '--get', 'remote.origin.head'], { timeout: 2000 });
    const v = stdout.trim();
    if (v) {
      const mm = v.match(/refs\/heads\/(.+)/);
      if (mm) primary = mm[1];
      else if (!v.includes('/')) primary = v;
      else primary = v.split('/').pop();
      primaryBranchCache.set(repoPath, primary);
      return primary;
    }
  } catch {}
  // fallback: check which of origin/main vs origin/master actually exists (covers repos without local origin/HEAD, like 504comedy which uses master)
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'branch', '-r'], { timeout: 2000 });
    const hasMain = stdout.includes('origin/main');
    const hasMaster = stdout.includes('origin/master');
    if (hasMaster && !hasMain) {
      primary = 'master';
      primaryBranchCache.set(repoPath, primary);
      return primary;
    }
    if (hasMain && !hasMaster) {
      primary = 'main';
      primaryBranchCache.set(repoPath, primary);
      return primary;
    }
    if (hasMaster && hasMain) {
      // both exist — try ls-remote --symref to discover remote HEAD without fetching
      try {
        const { stdout: ls } = await execFileAsync('git', ['-C', repoPath, 'ls-remote', '--symref', 'origin', 'HEAD'], { timeout: 3000 });
        const m2 = ls.match(/ref:\s+refs\/heads\/(\S+)\s+HEAD/);
        if (m2 && m2[1]) {
          primary = m2[1];
          primaryBranchCache.set(repoPath, primary);
          return primary;
        }
      } catch {}
    }
    // if only one exists we already returned; if neither or both without symref, fall through
    // still try explicit show-ref probe as final local check
    try {
      await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', 'refs/remotes/origin/master'], { timeout: 1000 });
      try {
        await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', 'refs/remotes/origin/main'], { timeout: 1000 });
        // both exist — keep default main but don't cache: ambiguous without symref,
        // leave uncached so a later ls-remote can correct the guess
        return primary;
      } catch {
        // only master exists
        primary = 'master';
        primaryBranchCache.set(repoPath, primary);
        return primary;
      }
    } catch {
      // no master ref, try main existence already handled above
    }
  } catch {}
  // final fallback: keep main without caching — no evidence, so don't freeze
  // a wrong guess for the process lifetime; retry next call (e.g. after
  // `git remote set-head origin -a` or a fresh fetch populates origin/*)
  return primary;
}

async function getFetchHeadPath(repoPath) {
  // FETCH_HEAD lives in git common dir (handles worktrees)
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', '--git-common-dir'], { timeout: 1000 });
    const common = stdout.trim();
    const absCommon = path.isAbsolute(common) ? common : path.resolve(repoPath, common);
    return path.join(absCommon, 'FETCH_HEAD');
  } catch {
    return path.join(repoPath, '.git', 'FETCH_HEAD');
  }
}

async function shouldSkipFetch(repoPath, opts = {}) {
  if (opts.skipFetch) return true;
  if (opts.forceFetch) return false;
  // env gate for coalescing — allow disabling via GROM_FAST_AUTOFIX=0 for debug
  if (process.env.GROM_FAST_AUTOFIX === '0') return false;
  try {
    const fp = await getFetchHeadPath(repoPath);
    const stat = fs.statSync(fp);
    const ageMs = Date.now() - stat.mtimeMs;
    if (ageMs < 5 * 60 * 1000) return true;
  } catch {}
  return false;
}

async function fetchPrimaryBranch(repoPath, primary, opts = {}) {
  if (await shouldSkipFetch(repoPath, opts)) {
    return { skipped: true };
  }
  await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin', primary], { timeout: 30000 });
  return { skipped: false };
}

async function getOriginStaleness(repoPath, primary, maxAgeMs = 60 * 60 * 1000) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'log', '-1', '--format=%ct', `origin/${primary}`], { timeout: 2000 });
    const ts = parseInt(stdout.trim(), 10);
    if (!ts || Number.isNaN(ts)) return { valid: false, stale: true, ageMs: Infinity };
    const ageMs = Date.now() - ts * 1000;
    return { valid: true, stale: ageMs > maxAgeMs, ageMs, commitTs: ts };
  } catch {
    return { valid: false, stale: true, ageMs: Infinity };
  }
}

function spawnBackgroundFetch(repoPath, primary, logPath) {
  try {
    const child = spawn('git', ['-C', repoPath, 'fetch', 'origin', primary], { detached: true, stdio: 'ignore' });
    child.unref();
    if (logPath) {
      try { fs.appendFileSync(logPath, `[lazy] background fetch for origin/${primary} spawned (pid ${child.pid})\n`); } catch {}
    }
  } catch (e) {
    if (logPath) try { fs.appendFileSync(logPath, `[lazy] background fetch spawn failed: ${e.message || e}\n`); } catch {}
  }
}

async function getAheadBehind(wpath, primary) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', wpath, 'rev-list', '--left-right', '--count', `HEAD...origin/${primary}`], { timeout: 5000 });
    const parts = stdout.trim().split(/\s+/);
    const ahead = parseInt(parts[0], 10) || 0;
    const behind = parseInt(parts[1], 10) || 0;
    return { ahead, behind };
  } catch {
    // if origin/<primary> missing or rev-list fails, treat as not behind
    return { ahead: 0, behind: 0, error: true };
  }
}

async function isDirtyGit(wpath) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', wpath, 'status', '--porcelain'], { timeout: 5000 });
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

// A fix branch can outlive its worktree (or live in another tool's cache
// home). Ask git where it is checked out before trying `worktree add -b`.
async function findBranchWorktree(repoPath, branch) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'worktree', 'list', '--porcelain'], { timeout: 5000 });
    for (const block of stdout.split(/\n{2,}/)) {
      const wt = block.match(/^worktree (.+)$/m)?.[1];
      const br = block.match(/^branch (.+)$/m)?.[1];
      if (wt && br === `refs/heads/${branch}`) return path.resolve(wt);
    }
  } catch {}
  return null;
}

async function branchExists(repoPath, branch) {
  try {
    await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', `refs/heads/${branch}`], { timeout: 2000 });
    return true;
  } catch {
    return false;
  }
}

function syncToResultSync(plan) {
  if (plan === 'skip:dirty') return 'skipped:dirty';
  return plan;
}

function buildResumeMessage(sync, primary, behind) {
  if (sync === 'noop') return 'resumed — already current';
  if (sync === 'ff') return `resumed — fast-forwarded ${behind} commits`;
  if (sync === 'merge') return `resumed — merged origin/${primary}`;
  if (sync === 'skipped:dirty') return 'resumed — dirty, not syncing';
  if (sync === 'skipped:fetch') return 'resumed — fetch failed, not syncing';
  if (sync === 'conflict') return `resumed — conflict merging origin/${primary}, not syncing`;
  return `resumed — ${sync}`;
}

export async function createWorktree(repoPath, repoFullName, bugId, opts = {}) {
  const wpath = worktreePathFor(repoFullName, bugId);
  // resume if exists
  if (fs.existsSync(wpath)) {
    let isWorktree = false;
    try {
      await execFileAsync('git', ['-C', wpath, 'rev-parse', '--git-dir']);
      isWorktree = true;
    } catch {
      isWorktree = false;
    }
    if (!isWorktree) {
      fs.rmSync(wpath, { recursive: true, force: true });
    } else {
      // it's a valid worktree — resume path with sync
      const primary = await getPrimaryBranch(repoPath);

      // dry-run preview: fetch + classify, but don't merge
      if (opts.dryRun) {
        const wantLazyDry = opts.lazy === true || process.env.GROM_LAZY_WORKTREE === '1';
        if (wantLazyDry && !opts.forceFetch && !opts.skipFetch) {
          try {
            const st = await getOriginStaleness(repoPath, primary);
            if (st.valid && !st.stale) {
              if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] dry-run without fetch (origin/${primary} age ${Math.round(st.ageMs/1000)}s)\n`); } catch {}
              const { ahead, behind } = await getAheadBehind(wpath, primary);
              const dirty = await isDirtyGit(wpath);
              const plan = planSync({ ahead, behind, dirty });
              const sync = syncToResultSync(plan);
              const message = buildResumeMessage(sync, primary, behind);
              return { dryRun: true, resumed: true, path: wpath, sync, primary, ahead, behind, dirty, lazy: true, message: `[dry-run] would ${message} (lazy)`, would: message + ' (lazy)' };
            } else if (st.valid && st.stale) {
              if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] origin/${primary} stale ${Math.round(st.ageMs/60000)}m >60m — dry-run will fetch\n`); } catch {}
            }
          } catch {}
        }
        let fetchFailed = false;
        let fetchError = null;
        try {
          await fetchPrimaryBranch(repoPath, primary, opts);
        } catch (e) {
          fetchFailed = true;
          fetchError = e.message || String(e);
        }
        if (fetchFailed) {
          const sync = 'skipped:fetch';
          const message = buildResumeMessage(sync, primary, 0);
          return { dryRun: true, resumed: true, path: wpath, sync, primary, ahead: 0, behind: 0, dirty: false, fetchFailed: true, fetchError, message: `[dry-run] would ${message}`, would: message };
        }
        const { ahead, behind } = await getAheadBehind(wpath, primary);
        const dirty = await isDirtyGit(wpath);
        const plan = planSync({ ahead, behind, dirty });
        const sync = syncToResultSync(plan);
        const message = buildResumeMessage(sync, primary, behind);
        return { dryRun: true, resumed: true, path: wpath, sync, primary, ahead, behind, dirty, message: `[dry-run] would ${message}`, would: message };
      }

      // normal resume: fetch first (coalesced via FETCH_HEAD mtime unless forceFetch) — with lazy opt-in
      const wantLazyResume = opts.lazy === true || process.env.GROM_LAZY_WORKTREE === '1';
      if (wantLazyResume && !opts.forceFetch && !opts.skipFetch) {
        try {
          const st = await getOriginStaleness(repoPath, primary);
          if (st.valid && !st.stale) {
            // lazy: skip blocking fetch, classify, background fetch
            const { ahead, behind } = await getAheadBehind(wpath, primary);
            const dirty = await isDirtyGit(wpath);
            const plan = planSync({ ahead, behind, dirty });
            if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] resume without fetch (origin/${primary} age ${Math.round(st.ageMs/1000)}s), background fetch started\n`); } catch {}
            spawnBackgroundFetch(repoPath, primary, opts.logPath);
            if (plan === 'skip:dirty') {
              const sync = 'skipped:dirty';
              return { path: wpath, resumed: true, sync, primary, ahead, behind, dirty: true, lazy: true, message: buildResumeMessage(sync, primary, behind) + ' (lazy)' };
            }
            if (plan === 'noop') {
              return { path: wpath, resumed: true, sync: 'noop', primary, ahead, behind, dirty: false, lazy: true, message: buildResumeMessage('noop', primary, behind) + ' (lazy)' };
            }
            if (plan === 'ff') {
              try {
                await execFileAsync('git', ['-C', wpath, 'merge', '--ff-only', `origin/${primary}`], { timeout: 15000 });
                return { path: wpath, resumed: true, sync: 'ff', primary, ahead, behind, dirty: false, lazy: true, fastForwarded: behind, message: buildResumeMessage('ff', primary, behind) + ' (lazy)' };
              } catch (e) {
                const raw = e.stderr ? e.stderr.toString() : (e.message || String(e));
                return { path: wpath, resumed: true, sync: 'skipped:fetch', primary, ahead, behind, dirty: false, lazy: true, warning: raw, message: buildResumeMessage('skipped:fetch', primary, behind), ffError: raw };
              }
            }
            if (plan === 'merge') {
              try {
                await execFileAsync('git', ['-C', wpath, 'merge', '--no-edit', `origin/${primary}`], { timeout: 30000 });
                return { path: wpath, resumed: true, sync: 'merge', primary, ahead, behind, dirty: false, lazy: true, message: buildResumeMessage('merge', primary, behind) + ' (lazy)' };
              } catch (e) {
                try { await execFileAsync('git', ['-C', wpath, 'merge', '--abort'], { timeout: 10000 }); } catch {}
                const raw = e.stderr ? e.stderr.toString() : (e.message || String(e));
                const manual = `Resolve manually: cd ${wpath} && git merge origin/${primary}`;
                return { path: wpath, resumed: true, sync: 'conflict', primary, ahead, behind, dirty: false, lazy: true, error: raw, manual, message: `${buildResumeMessage('conflict', primary, behind)} — ${manual} (lazy)` };
              }
            }
            return { path: wpath, resumed: true, lazy: true };
          } else if (st.valid && st.stale) {
            if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] origin/${primary} stale ${Math.round(st.ageMs/60000)}m >60m — doing blocking fetch\n`); } catch {}
          } else {
            if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] origin/${primary} missing — doing blocking fetch\n`); } catch {}
          }
        } catch {}
      }
      let fetchFailed = false;
      let fetchError = null;
      try {
        await fetchPrimaryBranch(repoPath, primary, opts);
      } catch (e) {
        fetchFailed = true;
        fetchError = e.message || String(e);
      }
      if (fetchFailed) {
        const sync = 'skipped:fetch';
        return { path: wpath, resumed: true, sync, primary, ahead: 0, behind: 0, dirty: false, fetchFailed: true, fetchError, message: buildResumeMessage(sync, primary, 0), warning: 'fetch failed, not syncing' };
      }

      const { ahead, behind } = await getAheadBehind(wpath, primary);
      const dirty = await isDirtyGit(wpath);
      const plan = planSync({ ahead, behind, dirty });

      if (plan === 'skip:dirty') {
        const sync = 'skipped:dirty';
        return { path: wpath, resumed: true, sync, primary, ahead, behind, dirty: true, message: buildResumeMessage(sync, primary, behind) };
      }
      if (plan === 'noop') {
        return { path: wpath, resumed: true, sync: 'noop', primary, ahead, behind, dirty: false, message: buildResumeMessage('noop', primary, behind) };
      }
      if (plan === 'ff') {
        try {
          await execFileAsync('git', ['-C', wpath, 'merge', '--ff-only', `origin/${primary}`], { timeout: 15000 });
          return { path: wpath, resumed: true, sync: 'ff', primary, ahead, behind, dirty: false, fastForwarded: behind, message: buildResumeMessage('ff', primary, behind) };
        } catch (e) {
          // ff-only failed (shouldn't happen when ahead==0) — treat as warning, don't throw
          const raw = e.stderr ? e.stderr.toString() : (e.message || String(e));
          return { path: wpath, resumed: true, sync: 'skipped:fetch', primary, ahead, behind, dirty: false, warning: raw, message: buildResumeMessage('skipped:fetch', primary, behind), ffError: raw };
        }
      }
      if (plan === 'merge') {
        try {
          await execFileAsync('git', ['-C', wpath, 'merge', '--no-edit', `origin/${primary}`], { timeout: 30000 });
          return { path: wpath, resumed: true, sync: 'merge', primary, ahead, behind, dirty: false, message: buildResumeMessage('merge', primary, behind) };
        } catch (e) {
          // conflict — abort
          try {
            await execFileAsync('git', ['-C', wpath, 'merge', '--abort'], { timeout: 10000 });
          } catch {}
          const raw = e.stderr ? e.stderr.toString() : (e.message || String(e));
          const manual = `Resolve manually: cd ${wpath} && git merge origin/${primary}`;
          return { path: wpath, resumed: true, sync: 'conflict', primary, ahead, behind, dirty: false, error: raw, manual, message: `${buildResumeMessage('conflict', primary, behind)} — ${manual}` };
        }
      }

      // fallback
      return { path: wpath, resumed: true };
    }
  }
  const primary = await getPrimaryBranch(repoPath);
  const branch = opts.branch || `fix/${bugId}`;
  const existing = await findBranchWorktree(repoPath, branch);
  if (existing && !fs.existsSync(existing)) throw new Error(`cannot create worktree: ${branch} is checked out at ${existing}, which no longer exists — run git -C ${repoPath} worktree prune`);
  if (existing) {
    const message = `resumed — ${branch} is checked out at ${existing}`;
    if (opts.dryRun) return { dryRun: true, resumed: true, path: existing, branch, message: `[dry-run] would resume ${branch} at ${existing}`, would: `resume ${branch} at ${existing}` };
    if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[worktree] ${message}\n`); } catch {}
    return { path: existing, resumed: true, branch, message };
  }
  const reuseBranch = await branchExists(repoPath, branch);
  let startPoint = primary;
  if (!reuseBranch && opts.startPoint && opts.startPoint !== primary) {
    // fork/cross-repo heads aren't on origin — fall back to the default branch
    try {
      await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin', opts.startPoint], { timeout: 30000 });
      await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', `refs/remotes/origin/${opts.startPoint}`], { timeout: 2000 });
      startPoint = opts.startPoint;
    } catch {
      if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[worktree] origin/${opts.startPoint} not available, using origin/${primary}\n`); } catch {}
    }
  }
  const addArgs = reuseBranch
    ? ['worktree', 'add', wpath, branch]
    : ['worktree', 'add', wpath, '-b', branch, `origin/${startPoint}`];
  if (opts.dryRun) {
    const wantLazyDry2 = opts.lazy === true || process.env.GROM_LAZY_WORKTREE === '1';
    let lazyDry = false;
    if (wantLazyDry2 && !opts.forceFetch && !opts.skipFetch) {
      try {
        const st = await getOriginStaleness(repoPath, primary);
        if (st.valid && !st.stale) lazyDry = true;
      } catch {}
    }
    return { dryRun: true, cmd: `git -C ${repoPath} ${addArgs.join(' ')}`, path: wpath, primary, lazy: lazyDry, ...(reuseBranch ? { reusedBranch: branch } : {}) };
  }
  fs.mkdirSync(path.dirname(wpath), { recursive: true });
  if (reuseBranch) {
    await execFileAsync('git', ['-C', repoPath, ...addArgs]);
    recordWorktree(repoFullName, bugId, wpath);
    if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[worktree] checked out existing ${branch} into ${wpath}\n`); } catch {}
    return { path: wpath, resumed: false, reusedBranch: branch, primary };
  }
  const wantLazyNew = opts.lazy === true || process.env.GROM_LAZY_WORKTREE === '1';
  if (wantLazyNew && !opts.forceFetch && !opts.skipFetch) {
    try {
      const st = await getOriginStaleness(repoPath, primary);
      if (st.valid && !st.stale) {
        // lazy: worktree add without blocking fetch, then background fetch
        await execFileAsync('git', ['-C', repoPath, ...addArgs]);
        recordWorktree(repoFullName, bugId, wpath);
        if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] worktree created from cached origin/${primary} (age ${Math.round(st.ageMs/1000)}s), background fetch started\n`); } catch {}
        else if (process.env.DEBUG && process.env.DEBUG.includes('grom')) console.log(`[lazy] worktree created without fetch, background fetch for ${primary}`);
        spawnBackgroundFetch(repoPath, primary, opts.logPath);
        return { path: wpath, resumed: false, lazy: true, primary };
      } else if (st.valid && st.stale) {
        if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] origin/${primary} stale ${Math.round(st.ageMs/60000)}m >60m — doing blocking fetch\n`); } catch {}
      } else {
        if (opts.logPath) try { fs.appendFileSync(opts.logPath, `[lazy] origin/${primary} missing — doing blocking fetch\n`); } catch {}
      }
    } catch {}
  }
  let fetchError = null;
  try {
    await fetchPrimaryBranch(repoPath, primary, opts);
  } catch (e) {
    fetchError = e;
  }
  // verify origin/<startPoint> exists before worktree add so a wrong primary
  // fails here with the real cause instead of a bare `invalid reference`
  try {
    await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', `refs/remotes/origin/${startPoint}`], { timeout: 2000 });
  } catch {
    primaryBranchCache.delete(repoPath);
    const hint = fetchError ? ` (fetch also failed: ${fetchError.message || fetchError})` : '';
    throw new Error(`cannot create worktree: origin/${startPoint} not found${hint} — remote may use a different default branch`);
  }
  await execFileAsync('git', ['-C', repoPath, ...addArgs]);
  recordWorktree(repoFullName, bugId, wpath);
  return { path: wpath, resumed: false, branch };
}

export function getWorktreePath(repo, bugId) {
  return worktreePathFor(repo, bugId);
}
