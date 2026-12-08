import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileLogged as execFileAsync } from './exec.mjs';
import { parseOrigin } from './discover.mjs';
import { mutateState } from './state.mjs';


// ---- pure classifiers ----

export function classifyWorktree({ isWorktree, dirty, prState }) {
  if (!isWorktree) return 'remove';
  if (dirty) return 'keep:dirty';
  if (prState === 'MERGED' || prState === 'CLOSED') return 'remove';
  if (prState === 'OPEN') return 'keep:pr-open';
  return 'keep:no-pr';
}

export function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export function classifyJob({ status, pid }, opts = {}) {
  const alive = isAlive(pid);
  if (status === 'running' && alive) return 'keep:running';
  if (status === 'running' && !alive) return 'remove';
  if (status === 'error') {
    if (opts.force) return 'remove';
    return 'keep:error';
  }
  // any non-running, non-error status is prunable
  // includes 'done', 'timeout', undefined, etc.
  return 'remove';
}

// ---- helpers for disk scan ----

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }
export function getWorktreesBase() {
  return path.join(cacheHome(), 'grom/worktrees');
}
export function getAutofixBase() {
  return path.join(cacheHome(), 'grom/autofix');
}
export function getWatchBase() {
  return path.join(cacheHome(), 'grom/watch');
}
export function getTasksBase() {
  return path.join(cacheHome(), 'grom/tasks');
}

export function isDefinitiveNotARepo(err) {
	if (!err || typeof err !== 'object') return false;
	// timeouts, signals, and spawn failures leave the answer unknown — fail closed
	if (err.killed || err.signal) return false;
	if (typeof err.code !== 'number') return false;
	return /not a git repository/i.test(String(err.stderr || ''));
}

export async function isWorktreeDir(wpath) {
	try {
		await execFileAsync('git', ['-C', wpath, 'rev-parse', '--git-dir'], { timeout: 3000 });
		return true;
	} catch (e) {
		// fail closed: only a definitive "not a git repository" means stale.
		// any other probe error (timeout, signal, spawn failure) is unknown,
		// so treat the dir as a worktree and let the guarded removal path
		// (fail-closed dirty check + non-forced `git worktree remove`) decide.
		return !isDefinitiveNotARepo(e);
	}
}

export async function isDirty(wpath) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', wpath, 'status', '--porcelain'], { timeout: 5000 });
    return stdout.trim().length > 0;
  } catch {
    // if we can't run status, assume dirty to be safe (fail closed)
    return true;
  }
}

export async function getWorktreeParent(wpath) {
  try {
    // try absolute format first
    try {
      const { stdout } = await execFileAsync('git', ['-C', wpath, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 3000 });
      const gitDir = stdout.trim();
      if (!gitDir) return null;
      // gitDir is like /path/to/parent/.git or /path/to/parent/.git/worktrees/<bug>
      // git-common-dir always points to the main repo's .git (not worktree's)
      // so strip trailing /.git or /.git/worktrees/...
      // Simplest: if ends with /.git -> strip it; if contains /.git -> take prefix before /.git
      const idx = gitDir.indexOf('/.git');
      if (idx !== -1) return gitDir.slice(0, idx);
      return gitDir;
    } catch {
      const { stdout } = await execFileAsync('git', ['-C', wpath, 'rev-parse', '--git-common-dir'], { timeout: 3000 });
      let gitDir = stdout.trim();
      if (!gitDir) return null;
      // may be relative
      if (!path.isAbsolute(gitDir)) gitDir = path.resolve(wpath, gitDir);
      const idx = gitDir.indexOf('/.git');
      if (idx !== -1) return gitDir.slice(0, idx);
      return gitDir;
    }
  } catch {
    return null;
  }
}

export async function getRepoForParent(parentPath) {
  if (!parentPath) return null;
  try {
    const { stdout } = await execFileAsync('git', ['-C', parentPath, 'remote', 'get-url', 'origin'], { timeout: 3000 });
    const origin = stdout.trim();
    return parseOrigin(origin);
  } catch {
    return null;
  }
}

export async function getPrState(repo, bugId) {
  if (!repo || !bugId) return null;
  const found = matchPrForBranch(await listPrsForRepo(repo), `fix/${bugId}`);
  return found ? found.state : null;
}

// pure: pick the PR for a branch out of a repo PR list (gh head filter can
// be fuzzy, so match exact headRefName first). Exported for tests.
export function matchPrForBranch(prs, branch) {
  if (!Array.isArray(prs) || prs.length === 0) return null;
  const match = prs.find(p => p.headRefName === branch) || prs[0];
  const state = String(match.state || '').toUpperCase();
  if (!['MERGED', 'CLOSED', 'OPEN'].includes(state)) return null;
  return { state, number: match.number != null ? String(match.number) : null };
}

// one gh call per repo instead of one per worktree — 200 worktrees across
// 5 repos used to mean 200+ gh invocations and a multi-minute /api/clean.
// Results are cached in-process (60s hits, 5min on failure) so the 15s
// dashboard poll and transient gh stalls don't re-hang the panel.
const prListCache = new Map();
const PR_LIST_TTL_MS = 60_000;
const PR_LIST_FAIL_TTL_MS = 5 * 60_000;

export function clearPrListCache() {
  prListCache.clear();
}

export async function listPrsForRepo(repo, opts = {}) {
  const now = Date.now();
  const hit = prListCache.get(repo);
  if (hit && now - hit.at < (hit.ok ? (opts.ttlMs ?? PR_LIST_TTL_MS) : PR_LIST_FAIL_TTL_MS)) return hit.prs;
  try {
    const { stdout } = await execFileAsync('gh', ['pr', 'list', '--repo', repo, '--state', 'all', '--limit', '200', '--json', 'number,state,headRefName'], { timeout: opts.timeout ?? 10000, maxBuffer: 5 * 1024 * 1024 });
    const parsed = JSON.parse(stdout);
    const prs = Array.isArray(parsed) ? parsed : [];
    prListCache.set(repo, { at: now, prs, ok: true });
    return prs;
  } catch {
    prListCache.set(repo, { at: now, prs: [], ok: false });
    return [];
  }
}

// bounded parallel fan-out for local git probes (fast, but 200 sequential
// spawns still add up).
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = new Array(Math.max(1, Math.min(limit, items.length))).fill(null).map(async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

// scan disk for worktrees: ~/.cache/grom/worktrees/*/*
export async function scanWorktreeDirs() {
  const base = getWorktreesBase();
  const out = [];
  let repoEntries = [];
  try {
    repoEntries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const repoEnt of repoEntries) {
    if (!repoEnt.isDirectory()) continue;
    const repoDir = path.join(base, repoEnt.name);
    let bugEntries = [];
    try {
      bugEntries = fs.readdirSync(repoDir, { withFileTypes: true });
    } catch { continue; }
    for (const bugEnt of bugEntries) {
      if (!bugEnt.isDirectory()) continue;
      const wpath = path.join(repoDir, bugEnt.name);
      const bugId = bugEnt.name;
      // safeRepo is repoEnt.name which is owner__repo
      out.push({ wpath, bugId, safeRepo: repoEnt.name });
    }
  }
  return out;
}

export async function collectWorktreePlan(opts = {}) {
  const candidates = await scanWorktreeDirs();
  const probed = await mapLimit(candidates, 24, async (c) => {
    const { wpath, bugId } = c;
    if (!fs.existsSync(wpath)) return null;
    const isWt = await isWorktreeDir(wpath);
    if (!isWt) {
      return { ...c, isWorktree: false, dirty: false, parent: null, repo: null, prState: null, prNumber: null, decision: classifyWorktree({ isWorktree: false, dirty: false, prState: null }), reason: 'stale dir (not a git worktree)' };
    }
    const [dirty, parent] = await Promise.all([isDirty(wpath), getWorktreeParent(wpath)]);
    const repo = await getRepoForParent(parent);
    return { ...c, isWorktree: true, dirty, parent, repo, prState: null, prNumber: null };
  });
  const results = probed.filter(Boolean);
  // batch the PR lookups: one gh call per repo, matched locally
  const byRepo = new Map();
  for (const r of results) {
    if (!r.isWorktree || !r.repo) continue;
    if (!byRepo.has(r.repo)) byRepo.set(r.repo, []);
    byRepo.get(r.repo).push(r);
  }
  const prLists = new Map();
  await mapLimit([...byRepo.keys()], 4, async (repo) => {
    prLists.set(repo, await listPrsForRepo(repo));
  });
  for (const r of results) {
    if (!r.isWorktree) continue;
    if (r.repo) {
      const found = matchPrForBranch(prLists.get(r.repo) || [], `fix/${r.bugId}`);
      if (found) { r.prState = found.state; r.prNumber = found.number; }
    }
    // If repo couldn't be resolved, per spec stale→remove without GH. But we already have isWorktree true here.
    // If parent/repo missing but worktree valid, we can't query PR -> treat as keep:no-pr? However spec says stale dir remove.
    // For valid worktree but unknown repo, we treat as keep:no-pr (keep, report no PR)
    // Unless parent is null -> we already handled stale? Valid worktree always has parent.
    const decision = classifyWorktree({ isWorktree: true, dirty: r.dirty, prState: r.prState });
    let reason = '';
    if (decision === 'keep:dirty') reason = 'dirty (uncommitted changes)';
    else if (decision === 'remove' && r.prState) reason = `PR ${r.prState}`;
    else if (decision === 'remove' && !r.prState) reason = 'stale dir';
    else if (decision === 'keep:pr-open') reason = r.prNumber ? `PR #${r.prNumber} open` : (r.prState ? 'PR open' : 'PR open');
    else if (decision === 'keep:no-pr') reason = r.repo ? 'no PR (worktree kept)' : 'unknown repo (kept)';
    r.decision = decision;
    r.reason = reason;
  }
  return results;
}

export function scanJobDirs() {
  const out = [];
  const autofixBase = getAutofixBase();
  try {
    const entries = fs.readdirSync(autofixBase, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(autofixBase, e.name);
      const jobPath = path.join(dir, 'job.json');
      let job = null;
      try { job = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch { job = null; }
      // if job.json missing, treat as stale dir -> remove
      if (!job) {
        out.push({ dir, type: 'autofix', bugId: e.name, job: null, status: null, pid: null, decision: 'remove', reason: 'stale (no job.json)' });
        continue;
      }
      const status = job.status;
      const pid = job.pid;
      const decision = classifyJob({ status, pid });
      let reason = status || 'unknown';
      if (decision === 'keep:running') reason = `${status} (running)`;
      else if (decision === 'keep:error') reason = 'error (kept)';
      else if (decision === 'remove' && status === 'error') reason = 'error';
      out.push({ dir, type: 'autofix', bugId: e.name, job, status, pid, decision, reason });
    }
  } catch {}

  const watchBase = getWatchBase();
  try {
    const entries = fs.readdirSync(watchBase, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(watchBase, e.name);
      const jobPath = path.join(dir, 'job.json');
      let job = null;
      try { job = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch { job = null; }
      if (!job) {
        out.push({ dir, type: 'watch', id: e.name, job: null, status: null, pid: null, decision: 'remove', reason: 'stale (no job.json)' });
        continue;
      }
      const status = job.status;
      const pid = job.pid;
      // apply force handling for error keep
      const decision = classifyJob({ status, pid });
      // respect force override for error jobs: caller will re-evaluate with force flag
      let reason = status || 'unknown';
      if (decision === 'keep:running') reason = `${status} (running)`;
      else if (decision === 'keep:error') reason = 'error (kept)';
      out.push({ dir, type: 'watch', id: e.name, repo: job.repo, pr: job.pr, job, status, pid, decision, reason });
    }
  } catch {}
  // apply force override if needed outside
  // background tasks: ~/.cache/grom/tasks/<uuid>/job.json — same
  // classifyJob rules as other jobs (running+alive kept, terminal removed).
  // NOTE: `grom clean` removes all terminal task dirs regardless of age;
  // the dashboard's POST /api/tasks/prune keeps 7 days (store.pruneTasks).
  const tasksBase = getTasksBase();
  try {
    const entries = fs.readdirSync(tasksBase, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const dir = path.join(tasksBase, e.name);
      const jobPath = path.join(dir, 'job.json');
      let job = null;
      try { job = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch { job = null; }
      if (!job) {
        out.push({ dir, type: 'task', id: e.name, job: null, status: null, pid: null, decision: 'remove', reason: 'stale (no job.json)' });
        continue;
      }
      const decision = classifyJob({ status: job.status, pid: job.pid });
      let reason = job.status || 'unknown';
      if (decision === 'keep:running') reason = `${job.status} (running)`;
      else if (decision === 'keep:error') reason = 'error (kept)';
      out.push({ dir, type: job.type || 'task', id: e.name, repo: job.repo, pr: job.pr, job, status: job.status, pid: job.pid, decision, reason });
    }
  } catch {}
  return out;
}

export async function planClean(opts = {}) {
  const worktrees = await collectWorktreePlan(opts);
  let jobs = scanJobDirs();
  // if force flag, override error-kept to remove
  if (opts.force) {
    for (const j of jobs) {
      if (j.decision === 'keep:error') {
        j.decision = 'remove';
        j.reason = 'error (forced)';
      }
    }
  }
  return { worktrees, jobs };
}

export function formatPlan(plan) {
  const lines = [];
  lines.push(`Worktrees — ${plan.worktrees.length} found`);
  for (const w of plan.worktrees) {
    const action = w.decision === 'remove' ? 'REMOVE' : 'KEEP';
    lines.push(`  [${action}] ${w.wpath} — ${w.reason} (${w.decision})`);
  }
  const wtRemove = plan.worktrees.filter(w => w.decision === 'remove').length;
  const wtKeep = plan.worktrees.filter(w => w.decision !== 'remove').length;
  lines.push(`\nJobs — ${plan.jobs.length} found`);
  for (const j of plan.jobs) {
    const action = j.decision === 'remove' ? 'REMOVE' : 'KEEP';
    const target = j.type === 'autofix' ? j.bugId : (j.repo ? `${j.repo}${j.pr ? `#${j.pr}` : ''}` : (j.id || '?'));
    lines.push(`  [${action}] ${j.type} ${target} — ${j.reason} (${j.decision}) dir=${j.dir}`);
  }
  const jobsRemove = plan.jobs.filter(j => j.decision === 'remove').length;
  const jobsKeep = plan.jobs.filter(j => j.decision !== 'remove').length;
  lines.push(`\nSummary: worktrees: ${wtRemove} to remove, ${wtKeep} kept / jobs: ${jobsRemove} to remove, ${jobsKeep} kept`);
  return { lines, wtRemove, wtKeep, jobsRemove, jobsKeep };
}

export async function executeClean(plan) {
  const parentsToPrune = new Set();
  let removedW = 0;
  for (const w of plan.worktrees) {
    if (w.decision !== 'remove') continue;
    const { wpath, bugId, parent, repo } = w;
    try {
      if (!w.isWorktree) {
        // stale dir — but the plan-time probe may have flaked, so re-probe
        // before rm. Only delete when git still definitively says "not a git
        // repository"; a worktree (or an unknown/probe error, which
        // isWorktreeDir treats as a worktree) skips deletion.
        let stillStale = false;
        try {
          stillStale = !(await isWorktreeDir(wpath));
        } catch {
          stillStale = false;
        }
        if (!stillStale) continue;
        fs.rmSync(wpath, { recursive: true, force: true });
      } else {
        // clean worktree: git worktree remove (no --force), then branch -D, then fs cleanup.
        // never use --force here: git's dirty-worktree refusal is the last line of
        // defense for uncommitted changes, so a failure keeps the worktree.
        const effectiveParent = parent || path.dirname(path.dirname(wpath));
        // re-verify dirtiness immediately before removal to close the
        // plan-to-execute race (worktree may have become dirty since planning)
        try {
          if (await isDirty(wpath)) continue;
        } catch {
          continue;
        }
        try {
          await execFileAsync('git', ['-C', effectiveParent, 'worktree', 'remove', wpath], { timeout: 10000 });
        } catch {
          // git refused (e.g. dirty worktree) — keep it, don't force, don't rm
          continue;
        }
        // only reached when git's remove succeeded; rm is best-effort for leftovers
        try { fs.rmSync(wpath, { recursive: true, force: true }); } catch {}
        // branch deletion
        if (bugId) {
          const branch = `fix/${bugId}`;
          try {
            await execFileAsync('git', ['-C', effectiveParent, 'branch', '-D', branch], { timeout: 5000 });
          } catch {}
        }
        if (effectiveParent) parentsToPrune.add(effectiveParent);
        // state entry — mutate only worktrees, don't clobber prCi/lastRun
        try {
          mutateState(draft => {
            if (repo && bugId) {
              const key = `${repo}::${bugId}`;
              if (draft.worktrees[key]) delete draft.worktrees[key];
            }
            for (const [k, v] of Object.entries(draft.worktrees || {})) {
              if (v.path === wpath) delete draft.worktrees[k];
            }
          });
        } catch {}
      }
      removedW++;
    } catch (e) {
      // best effort
    }
  }
  // prune each parent
  for (const p of parentsToPrune) {
    try { await execFileAsync('git', ['-C', p, 'worktree', 'prune'], { timeout: 5000 }); } catch {}
  }

  let removedJ = 0;
  let sessionsCleaned = 0;
  for (const j of plan.jobs) {
    if (j.decision !== 'remove') continue;
    // grom-94: best-effort delete of the ephemeral opencode session stored
    // on the job before removing its dir, so pruned jobs don't leak sessions.
    try {
      const sid = j.job && j.job.sessionId;
      if (sid && typeof sid === 'string' && /^ses_[0-9a-f]{24}$/.test(sid)) {
        try {
          const { deleteAgentSession } = await import('./agent/index.mjs');
          const cmd = (j.job && j.job.agent && j.job.agent.command) || 'opencode';
          const r = await deleteAgentSession(cmd, sid);
          if (r && r.ok) sessionsCleaned++;
        } catch {}
      }
    } catch {}
    try {
      fs.rmSync(j.dir, { recursive: true, force: true });
      removedJ++;
    } catch {}
  }

  return { removedW, removedJ, sessionsCleaned };
}

// ship helper
export async function removeSingleWorktree(wpath, opts = {}) {
  if (!wpath || typeof wpath !== 'string') throw new Error('wpath required');
  const bugId = opts.bugId || path.basename(wpath);
  const res = await executeClean({ worktrees: [{ wpath, bugId, parent: opts.parent || null, repo: opts.repo || null, isWorktree: true, decision: 'remove' }], jobs: [] });
  return { removed: res.removedW > 0, wpath };
}

export async function removeWorktreeForBug(repo, bugId, opts = {}) {
  if (!repo || !bugId) return { skipped: true, reason: 'repo+bugId required' };
  const { getWorktreePath } = await import('./worktree.mjs');
  const wpath = getWorktreePath(repo, bugId);
  if (!fs.existsSync(wpath)) return { skipped: true, reason: 'worktree missing — skip' };
  if (opts.dryRun) return { dryRun: true, wpath, commands: [`git worktree remove ${wpath}`, `git -C <parent> branch -D fix/${bugId}`, `git worktree prune`] };
  try {
    const r = await removeSingleWorktree(wpath, { bugId, repo });
    if (r.removed) return { removed: true, wpath };
    return { kept: true, reason: 'dirty or git refused — kept', wpath };
  } catch (e) {
    return { error: e.message || String(e), wpath };
  }
}
export async function cleanupWorktreeAfterShip({ repo, bugId, dryRun }) {
  if (!bugId) {
    return { skipped: true, reason: 'no bug id in PR body — skipping worktree cleanup (can\'t map PR → worktree)' };
  }
  const { getWorktreePath } = await import('./worktree.mjs');
  const wpath = getWorktreePath(repo, bugId);
  if (!fs.existsSync(wpath)) {
    return { skipped: true, reason: 'worktree missing — skip' };
  }
  if (dryRun) {
    return { dryRun: true, commands: [`git worktree remove ${wpath}`, `git -C <parent> branch -D fix/${bugId}`, `git worktree prune`] };
  }
  // check dirty
  let dirty = false;
  try {
    const { stdout } = await execFileAsync('git', ['-C', wpath, 'status', '--porcelain'], { timeout: 5000 });
    dirty = stdout.trim().length > 0;
  } catch {
    // if can't check, assume dirty to be safe
    dirty = true;
  }
  if (dirty) {
    return { kept: true, reason: 'dirty', message: `kept worktree (uncommitted changes) — remove manually: git worktree remove ${wpath}` };
  }
  // check is worktree (fail closed: probe errors route to the guarded path)
  const isWt = await isWorktreeDir(wpath);

  if (!isWt) {
    try { fs.rmSync(wpath, { recursive: true, force: true }); } catch {}
    return { removed: true, stale: true };
  }

  const parent = await getWorktreeParent(wpath);
  const effectiveParent = parent || path.dirname(path.dirname(wpath));
  try {
    await execFileAsync('git', ['-C', effectiveParent, 'worktree', 'remove', wpath], { timeout: 10000 });
  } catch (e) {
    return { error: e.message, wpath };
  }
  try { fs.rmSync(wpath, { recursive: true, force: true }); } catch {}
  try {
    await execFileAsync('git', ['-C', effectiveParent, 'branch', '-D', `fix/${bugId}`], { timeout: 5000 });
  } catch {}
  try { await execFileAsync('git', ['-C', effectiveParent, 'worktree', 'prune'], { timeout: 5000 }); } catch {}
  // state cleanup — only touch worktrees
  try {
    mutateState(draft => {
      const key = `${repo}::${bugId}`;
      if (draft.worktrees[key]) delete draft.worktrees[key];
      for (const [k, v] of Object.entries(draft.worktrees || {})) {
        if (v.path === wpath) delete draft.worktrees[k];
      }
    });
  } catch {}
  return { removed: true, wpath };
}
