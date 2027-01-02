import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileLogged as execFileAsync } from './exec.mjs';
import { parseOrigin } from './discover.mjs';
import { mutateState } from './state.mjs';
import { isHandoffOpen } from './tasks/handoff.mjs';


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

// merge evidence for keep:no-pr rows: a clean checkout whose branch is
// fully merged into the local default holds nothing unique, so the worktree
// dir is safe to remove. all local, no network (an ls-remote here would hang
// exactly like the gh calls the pr cache exists to avoid). any probe failure
// keeps the row. squash-merges never satisfy merge-base, so those stay kept
// — conservative by design, and the linked-PR path already covers them.
export async function isBranchMerged(parent, branch, defBranch) {
  if (!parent || !branch || !defBranch) return false;
  try {
    await execFileAsync('git', ['-C', parent, 'merge-base', '--is-ancestor', branch, defBranch], { timeout: 5000 });
    return true;
  } catch {
    return false;
  }
}

// local-only default branch (origin/HEAD symref, else remote-tracking
// main/master — both read local refs only). null when unknowable — the
// caller keeps the row. never falls back to ls-remote: network has no place
// in a per-worktree probe.
export async function localDefaultBranch(parent) {
  if (!parent) return null;
  try {
    const { stdout } = await execFileAsync('git', ['-C', parent, 'symbolic-ref', 'refs/remotes/origin/HEAD'], { timeout: 3000 });
    const m = String(stdout || '').trim().match(/refs\/remotes\/origin\/(.+)\s*$/);
    if (m?.[1]?.trim()) return m[1].trim();
  } catch {}
  // checkouts (like this repo) that were never cloned with an origin/HEAD
  // symref still usually have fetched remote-tracking branches.
  for (const guess of ['main', 'master']) {
    try {
      await execFileAsync('git', ['-C', parent, 'rev-parse', '--verify', `refs/remotes/origin/${guess}`], { timeout: 3000 });
      return guess;
    } catch {}
  }
  return null;
}

export async function currentBranch(wpath) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', wpath, 'branch', '--show-current'], { timeout: 3000 });
    return String(stdout || '').trim() || null;
  } catch {
    return null;
  }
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
  // Resolve the main checkout that owns this worktree. The naive
  // --git-common-dir prefix strip takes the text before the FIRST /.git,
  // which lands on the superproject for submodule worktrees
  // (.../.git/modules/<sub>/...) — and the superproject's `worktree remove`
  // fails with "not a working tree". (`worktree list` is no help either:
  // git prints the admin dir, not the checkout, as the main entry.)
  try {
    const { stdout } = await execFileAsync('git', ['-C', wpath, 'rev-parse', '--path-format=absolute', '--git-common-dir'], { timeout: 3000 });
    let gitDir = String(stdout || '').trim();
    if (!gitDir) return null;
    // older git may ignore --path-format and return a relative path
    if (!path.isAbsolute(gitDir)) gitDir = path.resolve(wpath, gitDir);
    const modIdx = gitDir.indexOf('/.git/modules/');
    if (modIdx !== -1) {
      const superProject = gitDir.slice(0, modIdx);
      const subPath = gitDir.slice(modIdx + '/.git/modules/'.length);
      const checkout = path.join(superProject, subPath);
      try {
        if (fs.existsSync(checkout) && fs.statSync(checkout).isDirectory()) return checkout;
      } catch {}
      return null;
    }
    const idx = gitDir.indexOf('/.git');
    if (idx !== -1) return gitDir.slice(0, idx);
    return gitDir;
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
  // second evidence pass for keep:no-pr rows only (remove/dirty/open rows
  // never reach here): clean + fully merged into the local default branch
  // means the checkout holds nothing unique. runs inside the same bounded
  // fan-out; per-row cost is 2-3 local git spawns (~10ms each), zero network.
  // rows in a repo with a live scan daemon are skipped by both passes — a
  // running scan may be working inside that dir right now.
  const defCache = new Map();
  const scanActive = new Map();
  const checkScanActive = (r) => {
    let active = scanActive.get(r.safeRepo);
    if (active === undefined) {
      active = repoHasActiveScan(r.safeRepo);
      scanActive.set(r.safeRepo, active);
    }
    return active;
  };
  const needsProof = results.filter((r) => r.isWorktree && r.decision === 'keep:no-pr' && r.repo && r.parent && !r.dirty);
  await mapLimit(needsProof, 24, async (r) => {
    try {
      if (checkScanActive(r)) return;
      const branch = await currentBranch(r.wpath);
      // detached HEAD has no branch, but merge-base still works on the
      // commit directly — resolve it so detached checkouts get the same
      // ancestry proof (or an honest detached reason below).
      let ref = branch;
      let detached = false;
      if (!ref) {
        try {
          const { stdout } = await execFileAsync('git', ['-C', r.wpath, 'rev-parse', 'HEAD'], { timeout: 3000 });
          ref = String(stdout || '').trim() || null;
          detached = !!ref;
        } catch {
          ref = null;
        }
      }
      if (!ref) return;
      if (branch) r.branch = branch;
      let def = defCache.get(r.parent);
      if (def === undefined) {
        def = await localDefaultBranch(r.parent);
        defCache.set(r.parent, def);
      }
      if (!def) return;
      if (branch && branch === def) {
        r.reason = `on ${def} (kept)`;
        return;
      }
      if (await isBranchMerged(r.parent, ref, def)) {
        r.decision = 'remove';
        r.reason = `merged into ${def}`;
        // detached checkouts have no branch to delete — and fix/<bugId>
        // may point somewhere else entirely, so only branch-backed rows
        // opt into branch deletion.
        r.deleteBranch = !!branch;
        return;
      }
      if (detached) r.reason = 'detached HEAD (kept)';
    } catch {
      // fail closed: row stays keep:no-pr with its existing reason
    }
  });
  // third pass: abandoned output. a clean checkout with no linked PR whose
  // run left no live job behind is stale AI output, not precious unmerged
  // work — but the branch stays as a recoverable ref (deleteBranch false),
  // so the worst case is a lingering ref, never lost commits. in-flight
  // runs (live job or active scan daemon for the repo) are never touched.
  const jobDecisions = new Map();
  for (const j of scanJobDirs()) {
    const id = j.bugId || j.id;
    if (id && !jobDecisions.has(id)) jobDecisions.set(id, j);
  }
  const needsAbandoned = results.filter(
    (r) => r.isWorktree && r.decision === 'keep:no-pr' && r.reason === 'no PR (worktree kept)' && r.repo && r.parent && !r.dirty && r.branch,
  );
  await mapLimit(needsAbandoned, 24, async (r) => {
    try {
      if (checkScanActive(r)) return;
      const job = jobDecisions.get(r.bugId);
      if (!job) {
        r.decision = 'remove';
        r.reason = 'stale output (no job, no PR)';
        r.deleteBranch = false;
        return;
      }
      if (job.decision === 'remove') {
        r.decision = 'remove';
        r.reason = job.status ? `stale output (job ${job.status}, no PR)` : 'stale output (no job, no PR)';
        r.deleteBranch = false;
        return;
      }
      r.reason = `job ${job.status || 'unknown'} (kept)`;
    } catch {
      // fail closed: row stays keep:no-pr with its existing reason
    }
  });
  return results;
}

// true when a scan daemon heartbeat for this repo directory is pid-alive.
// reading the heartbeat never starts anything; a dead pid reads as inactive.
export function repoHasActiveScan(safeRepo) {
  if (!safeRepo) return false;
  try {
    const raw = fs.readFileSync(path.join(cacheHome(), 'grom/scan', safeRepo, 'daemon.json'), 'utf8');
    const pid = JSON.parse(raw)?.scan?.pid;
    if (!pid) return false;
    try { process.kill(pid, 0); return true; } catch { return false; }
  } catch {
    return false;
  }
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
      let decision = classifyJob({ status: job.status, pid: job.pid });
      let reason = job.status || 'unknown';
      if (isHandoffOpen(job.handoff)) {
        decision = 'keep:running';
        reason = 'waiting on a handoff (kept)';
      } else if (decision === 'keep:running') reason = `${job.status} (running)`;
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

// short-TTL plan cache (GROM-98): the full probe costs ~25s across ~160
// worktree dirs, so the 15s dashboard poll must not recompute it. serve
// the last plan instantly; when stale, serve it anyway and recompute in
// the background (same shape as the overview cached/live split). live
// bypasses for manual refreshes; force keeps its error-override meaning.
let planCache = null;
let planRefresh = null;
const PLAN_TTL_MS = 60_000;

export async function getCachedPlan(opts = {}) {
  const ttlMs = opts.ttlMs ?? PLAN_TTL_MS;
  if (opts.live) {
    const plan = await planClean(opts);
    planCache = { at: Date.now(), plan };
    return plan;
  }
  const now = Date.now();
  if (planCache && now - planCache.at < ttlMs) return planCache.plan;
  if (planCache) {
    if (!planRefresh) {
      planRefresh = planClean(opts)
        .then((plan) => {
          planCache = { at: Date.now(), plan };
          planRefresh = null;
        })
        .catch(() => {
          planRefresh = null;
        });
    }
    return planCache.plan;
  }
  const plan = await planClean(opts);
  planCache = { at: Date.now(), plan };
  return plan;
}

// after an execute/delete, the cached plan is stale — recompute in the
// background so the next poll converges without blocking the response.
export function refreshPlanCache() {
  if (planRefresh) return;
  planRefresh = planClean({})
    .then((plan) => {
      planCache = { at: Date.now(), plan };
      planRefresh = null;
    })
    .catch(() => {
      planRefresh = null;
    });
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
        // branch deletion: merged rows remove the actual branch (safe — its
        // content is in the default branch); abandoned rows keep their ref
        // (deleteBranch false) so the commits stay recoverable. rows from
        // the PR path predate branch tracking and fall back to fix/<bugId>.
        if (w.deleteBranch === false) {
          // checkout removed above; ref stays as a recoverable pointer
        } else {
          const branch = w.branch || (bugId ? `fix/${bugId}` : null);
          if (branch) {
            try {
              await execFileAsync('git', ['-C', effectiveParent, 'branch', '-D', branch], { timeout: 5000 });
            } catch {}
          }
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
  if (!fs.existsSync(wpath)) return { removed: false, reason: 'already gone', wpath };
  if (!(await isWorktreeDir(wpath))) return { removed: false, reason: 'not a git worktree', wpath };
  const bugId = opts.bugId || path.basename(wpath);
  // the caller rarely knows the parent checkout — resolve it here. without
  // this, `git worktree remove` runs in the wrong cwd, fails, and the row
  // reports "kept" with no reason (the dead per-row Delete buttons).
  const parent = opts.parent || (await getWorktreeParent(wpath));
  const branch = await currentBranch(wpath);
  const res = await executeClean({ worktrees: [{ wpath, bugId, parent, repo: opts.repo || null, isWorktree: true, decision: 'remove', branch, deleteBranch: false }], jobs: [] });
  if (!(res.removedW > 0)) {
    // execute re-verified dirtiness just before removal — surface that
    // outcome instead of a bare "kept".
    try {
      if (await isDirty(wpath)) return { removed: false, reason: 'dirty (uncommitted changes)', wpath };
    } catch {}
    return { removed: false, reason: 'git refused — kept', wpath };
  }
  // checkout gone. the branch goes only with merge proof against the local
  // default — never by guessing fix/<bugId>, which may point at unmerged
  // work (e.g. a crafted request for an open-PR row). callers with their own
  // evidence (ship flow after a merged PR) pass deleteBranch: true.
  const wanted = opts.deleteBranch === true ? branch || (bugId ? `fix/${bugId}` : null) : branch;
  if (wanted && parent) {
    try {
      let proven = opts.deleteBranch === true;
      if (!proven) {
        const def = await localDefaultBranch(parent);
        proven = !!def && (await isBranchMerged(parent, wanted, def));
      }
      if (proven) {
        await execFileAsync('git', ['-C', parent, 'branch', '-D', wanted], { timeout: 5000 });
        return { removed: true, wpath };
      }
      return { removed: true, reason: 'branch kept (not merged)', wpath };
    } catch {}
  }
  return { removed: true, wpath };
}

export async function removeWorktreeForBug(repo, bugId, opts = {}) {
  if (!repo || !bugId) return { skipped: true, reason: 'repo+bugId required' };
  const { getWorktreePath } = await import('./worktree.mjs');
  const wpath = getWorktreePath(repo, bugId);
  if (!fs.existsSync(wpath)) return { skipped: true, reason: 'worktree missing — skip' };
  if (opts.dryRun) return { dryRun: true, wpath, commands: [`git worktree remove ${wpath}`, `git -C <parent> branch -D fix/${bugId}`, `git worktree prune`] };
  try {
    // ship flow runs after a merged PR, so the branch goes with the
    // checkout (caller's own merge evidence — see removeSingleWorktree).
    const r = await removeSingleWorktree(wpath, { bugId, repo, deleteBranch: true });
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
