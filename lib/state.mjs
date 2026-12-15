import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function getXdgCacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}

function statePath() { return path.join(getXdgCacheHome(), 'grom/state.json'); }
function overviewPath() { return path.join(getXdgCacheHome(), 'grom/overview.json'); }
function lockPath() { return `${statePath()}.lock`; }

const STATE_PATH = statePath();
const OVERVIEW_PATH = overviewPath();
const LOCK_PATH = lockPath();

export function getStatePath() { return path.join(getXdgCacheHome(), 'grom/state.json'); }
export function getOverviewPath() { return path.join(getXdgCacheHome(), 'grom/overview.json'); }
export function getLockPath() { return `${path.join(getXdgCacheHome(), 'grom/state.json')}.lock`; }

function atomicWriteJson(targetPath, obj) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, targetPath);
}

function acquireLock() {
  const lp = getLockPath();
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  const staleMs = 2000;
  const retryMs = 50;
  const maxWaitMs = 2000;
  const start = Date.now();
  while (true) {
    try {
      fs.writeFileSync(lp, `${process.pid}\n${Date.now()}`, { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const stat = fs.statSync(lp);
        const age = Date.now() - stat.mtimeMs;
        if (age > staleMs) {
          try { fs.unlinkSync(lp); } catch {}
          continue;
        }
      } catch {}
      if (Date.now() - start > maxWaitMs) {
        try { fs.unlinkSync(lp); } catch {}
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryMs);
    }
  }
}

function releaseLock() {
  try { fs.unlinkSync(getLockPath()); } catch {}
}

function loadStateRaw() {
  const sp = getStatePath();
  const op = getOverviewPath();
  if (!fs.existsSync(sp)) return { lastRun: {}, worktrees: {}, overview: null, updatedAt: null, prCi: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(sp, 'utf8'));
    if (!parsed.prCi) parsed.prCi = {};
    if (!parsed.lastRun) parsed.lastRun = {};
    if (!parsed.worktrees) parsed.worktrees = {};
    // migrate legacy overview blob to separate file if needed
    if (parsed.overview && !fs.existsSync(op)) {
      try { atomicWriteJson(op, parsed.overview); } catch {}
    }
    // don't expose overview from state file anymore — callers should use loadOverview()
    // keep it for backward compat but delete from returned object after migration
    if ('overview' in parsed) delete parsed.overview;
    return parsed;
  } catch {
    return { lastRun: {}, worktrees: {}, overview: null, updatedAt: null, prCi: {} };
  }
}

export function loadState() {
  return loadStateRaw();
}

export function loadOverview() {
  const op = getOverviewPath();
  if (!fs.existsSync(op)) return null;
  try {
    return JSON.parse(fs.readFileSync(op, 'utf8'));
  } catch {
    return null;
  }
}

export function saveOverview(overview, opts = {}) {
  // Guard against transient discovery drops overwriting the cache.
  // If the new overview has drastically fewer repos than the cached one,
  // keep the cached repos that are missing (they'll appear stale but not vanish).
  // Two escapes so intentional switches converge instead of self-perpetuating:
  //  - mode switch (hybrid <-> detail): cached.baseline.detailMode differs from
  //    the incoming baseline, so accept the new set as-is.
  //  - detail scope: only restore cached repos still in the detail registry.
  const nextBaseline = opts.baseline || overview?.baseline || null;
  if (nextBaseline && overview && typeof overview === 'object') {
    overview.baseline = nextBaseline;
  }
  const allowedSet = toAllowedSet(opts.detailRepos || opts.allowed || nextBaseline?.allowed);
  try {
    const existing = loadOverview();
    if (existing && Array.isArray(existing.repos) && Array.isArray(overview?.repos)) {
      // intentional mode switch — accept the new baseline, no merge
      if (existing.baseline?.detailMode !== undefined && nextBaseline?.detailMode !== undefined
        && existing.baseline.detailMode !== nextBaseline.detailMode) {
        atomicWriteJson(getOverviewPath(), overview);
        try { saveBugRepoHintsFromOverview(overview); } catch {}
        return overview;
      }
      const cachedCount = existing.repos.length;
      const nextCount = overview.repos.length;
      if (cachedCount >= 5 && nextCount <= 2) {
        // In detail mode with a registry allowlist, a tiny next set whose
        // entries are all expected is a scoped result, not a failed scan.
        if (nextBaseline?.detailMode === true && allowedSet) {
          const allExpected = overview.repos.length > 0
            && overview.repos.every(r => r.repo && allowedSet.has(r.repo));
          if (allExpected) {
            atomicWriteJson(getOverviewPath(), overview);
            try { saveBugRepoHintsFromOverview(overview); } catch {}
            return overview;
          }
        }
        console.warn(`saveOverview: refusing to shrink repos ${cachedCount} → ${nextCount}, keeping cached`);
        // don't overwrite with tiny overview — return existing
        return existing;
      }
      if (cachedCount - nextCount >= 3 && nextCount / cachedCount < 0.6) {
        const seen = new Set(overview.repos.map(r => r.repo));
        let missing = existing.repos.filter(r => r.repo && !seen.has(r.repo));
        if (missing.length) {
          // in detail mode only restore repos still expected (detail registry)
          if (nextBaseline?.detailMode === true && allowedSet) {
            missing = missing.filter(r => allowedSet.has(r.repo));
          }
          if (missing.length) {
            console.warn(`saveOverview: transient drop ${cachedCount} → ${nextCount}, merging ${missing.length} cached repos`);
            overview = { ...overview, repos: [...overview.repos, ...missing] };
          }
        }
      }
    }
  } catch {}
  atomicWriteJson(getOverviewPath(), overview);
  // P2: persist bugId → repo hint cache for fast autofix
  try { saveBugRepoHintsFromOverview(overview); } catch {}
  return overview;
}

export function loadOverviewIfFresh(ttlMs = 60_000) {
  const ov = loadOverview();
  if (!ov || !ov.generatedAt) return null;
  const age = Date.now() - new Date(ov.generatedAt).getTime();
  if (Number.isNaN(age) || age > ttlMs) return null;
  return ov;
}

function toAllowedSet(allowed) {
  if (!allowed) return null;
  if (allowed instanceof Set) return allowed;
  if (Array.isArray(allowed)) {
    const s = new Set();
    for (const r of allowed) {
      if (!r) continue;
      if (typeof r === 'string') s.add(r);
      else if (r.fullName) s.add(r.fullName);
      else if (r.repo) s.add(r.repo);
    }
    return s;
  }
  return null;
}

export function mutateState(fn) {
  let acquired = false;
  try {
    acquired = acquireLock();
    const current = loadStateRaw();
    // ensure draft has expected shape
    if (!current.prCi) current.prCi = {};
    if (!current.lastRun) current.lastRun = {};
    if (!current.worktrees) current.worktrees = {};
    fn(current);
    current.updatedAt = new Date().toISOString();
    if (!current.prCi) current.prCi = {};
    if (!current.lastRun) current.lastRun = {};
    if (!current.worktrees) current.worktrees = {};
    if ('overview' in current) delete current.overview;
    atomicWriteJson(getStatePath(), current);
    return current;
  } finally {
    if (acquired) releaseLock();
  }
}

export function recordWorktree(repo, bugId, worktreePath) {
  mutateState(draft => {
    draft.worktrees[`${repo}::${bugId}`] = { repo, bugId, path: worktreePath, createdAt: new Date().toISOString() };
  });
}

// ---- autonomy deploy batch ----

export function loadDeployPending() {
  try {
    const s = loadStateRaw();
    return s.deployPending && typeof s.deployPending === 'object' ? s.deployPending : {};
  } catch { return {}; }
}

export function getDeployPending(repo) {
  return loadDeployPending()[repo] || null;
}

// coalesce: another merge for the same repo bumps merges and unions envs
// (null = legacy single deploy target).
export function markDeployPending(repo, { sha = null, envs = [] } = {}) {
  if (!repo) return null;
  const envList = [...new Set((envs || []).map((e) => (e == null || e === '' ? null : String(e))))];
  let entry = null;
  mutateState((draft) => {
    if (!draft.deployPending || typeof draft.deployPending !== 'object') draft.deployPending = {};
    const prev = draft.deployPending[repo] && typeof draft.deployPending[repo] === 'object' ? draft.deployPending[repo] : {};
    const prevEnvs = Array.isArray(prev.envs) ? prev.envs : [];
    const mergedEnvs = [...new Set([...prevEnvs, ...envList])];
    entry = { sha: sha || prev.sha || null, at: new Date().toISOString(), merges: (prev.merges || 0) + 1, envs: mergedEnvs };
    draft.deployPending[repo] = entry;
  });
  return entry;
}

export function clearDeployPending(repo) {
  if (!repo) return false;
  let removed = false;
  mutateState((draft) => {
    if (draft.deployPending && typeof draft.deployPending === 'object' && draft.deployPending[repo]) {
      delete draft.deployPending[repo];
      removed = true;
    }
  });
  return removed;
}

// ---- P2: bug → repo hint cache ----

function bugRepoCachePath() {
  return path.join(getXdgCacheHome(), 'grom/bug-repo.json');
}

export function loadBugRepoCache() {
  const p = bugRepoCachePath();
  if (!fs.existsSync(p)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    return {};
  } catch { return {}; }
}

export function loadBugRepoHint(bugId) {
  if (!bugId) return null;
  const cache = loadBugRepoCache();
  const entry = cache[String(bugId)];
  if (!entry) return null;
  // entry may be string (legacy) or object
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object' && entry.repo) {
    // optional TTL: 7 days
    if (entry.updatedAt) {
      const age = Date.now() - new Date(entry.updatedAt).getTime();
      if (age > 7 * 24 * 60 * 60 * 1000) return null;
    }
    return entry.repo;
  }
  return null;
}

function atomicWriteBugRepoCache(cache) {
  const targetPath = bugRepoCachePath();
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, JSON.stringify(cache, null, 2));
  fs.renameSync(tmp, targetPath);
}

export function saveBugRepoHint(bugId, repoFullName) {
  if (!bugId || !repoFullName) return;
  const p = bugRepoCachePath();
  let cache = {};
  try { cache = loadBugRepoCache(); } catch {}
  cache[String(bugId)] = { repo: repoFullName, updatedAt: new Date().toISOString() };
  // cap size to 500 entries, evict oldest
  const keys = Object.keys(cache);
  if (keys.length > 500) {
    // sort by updatedAt
    const sorted = keys
      .map(k => ({ k, t: cache[k]?.updatedAt ? new Date(cache[k].updatedAt).getTime() : 0 }))
      .sort((a,b) => a.t - b.t);
    for (let i = 0; i < keys.length - 500; i++) {
      delete cache[sorted[i].k];
    }
  }
  try { atomicWriteBugRepoCache(cache); } catch {}
}

export function saveBugRepoHints(hints) {
  if (!hints || typeof hints !== 'object') return;
  let cache = {};
  try { cache = loadBugRepoCache(); } catch {}
  const now = new Date().toISOString();
  for (const [bugId, repo] of Object.entries(hints)) {
    if (!bugId || !repo) continue;
    cache[String(bugId)] = { repo: String(repo), updatedAt: now };
  }
  const keys = Object.keys(cache);
  if (keys.length > 500) {
    const sorted = keys
      .map(k => ({ k, t: cache[k]?.updatedAt ? new Date(cache[k].updatedAt).getTime() : 0 }))
      .sort((a,b) => a.t - b.t);
    for (let i = 0; i < keys.length - 500; i++) delete cache[sorted[i].k];
  }
  try { atomicWriteBugRepoCache(cache); } catch {}
}

export function saveBugRepoHintsFromOverview(overview) {
  if (!overview || !Array.isArray(overview.repos)) return;
  const hints = {};
  // grom-54: count holders first — a hint for a multi-homed id is how the
  // old first-match resolution pinned (and kept pinning) the wrong repo
  const holders = new Map();
  for (const r of overview.repos) {
    for (const b of r.pendingBugs || []) {
      if (b && b.id && r.repo) {
        if (!holders.has(b.id)) holders.set(b.id, []);
        holders.get(b.id).push(r.repo);
      }
    }
  }
  for (const [id, repos] of holders) {
    if (repos.length === 1) hints[id] = repos[0];
  }
  if (Object.keys(hints).length) saveBugRepoHints(hints);
}

