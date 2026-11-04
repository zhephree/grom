import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function getXdgCacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}

function statePath() { return path.join(getXdgCacheHome(), 'devflow/state.json'); }
function overviewPath() { return path.join(getXdgCacheHome(), 'devflow/overview.json'); }
function lockPath() { return `${statePath()}.lock`; }

const STATE_PATH = statePath();
const OVERVIEW_PATH = overviewPath();
const LOCK_PATH = lockPath();

export function getStatePath() { return path.join(getXdgCacheHome(), 'devflow/state.json'); }
export function getOverviewPath() { return path.join(getXdgCacheHome(), 'devflow/overview.json'); }
export function getLockPath() { return `${path.join(getXdgCacheHome(), 'devflow/state.json')}.lock`; }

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

export function saveOverview(overview) {
  // Guard against transient discovery drops overwriting the cache.
  // If the new overview has drastically fewer repos than the cached one,
  // keep the cached repos that are missing (they'll appear stale but not vanish).
  try {
    const existing = loadOverview();
    if (existing && Array.isArray(existing.repos) && Array.isArray(overview?.repos)) {
      const cachedCount = existing.repos.length;
      const nextCount = overview.repos.length;
      if (cachedCount >= 5 && nextCount <= 2) {
        console.warn(`saveOverview: refusing to shrink repos ${cachedCount} → ${nextCount}, keeping cached`);
        // don't overwrite with tiny overview — return existing
        return existing;
      }
      if (cachedCount - nextCount >= 3 && nextCount / cachedCount < 0.6) {
        const seen = new Set(overview.repos.map(r => r.repo));
        const missing = existing.repos.filter(r => r.repo && !seen.has(r.repo));
        if (missing.length) {
          console.warn(`saveOverview: transient drop ${cachedCount} → ${nextCount}, merging ${missing.length} cached repos`);
          overview = { ...overview, repos: [...overview.repos, ...missing] };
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

// backward-compat wrapper — prefer mutateState(fn) for race safety
export function saveState(patch) {
  // if patch contains overview, redirect to overview file
  if (patch && typeof patch === 'object' && 'overview' in patch) {
    try { saveOverview(patch.overview); } catch {}
    const { overview: _ov, ...rest } = patch;
    if (!Object.keys(rest).length) return loadStateRaw();
    return mutateState(draft => { Object.assign(draft, rest); });
  }
  return mutateState(draft => { Object.assign(draft, patch); });
}

export function recordLastRun(repo, info) {
  mutateState(draft => {
    draft.lastRun[repo] = { ...info, at: new Date().toISOString() };
  });
}

export function recordWorktree(repo, bugId, worktreePath) {
  mutateState(draft => {
    draft.worktrees[`${repo}::${bugId}`] = { repo, bugId, path: worktreePath, createdAt: new Date().toISOString() };
  });
}

// ---- P2: bug → repo hint cache ----

function bugRepoCachePath() {
  return path.join(getXdgCacheHome(), 'devflow/bug-repo.json');
}

export function getBugRepoCachePath() {
  return bugRepoCachePath();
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
  for (const r of overview.repos) {
    const bugs = r.pendingBugs || [];
    for (const b of bugs) {
      if (b && b.id && r.repo) hints[b.id] = r.repo;
    }
  }
  if (Object.keys(hints).length) saveBugRepoHints(hints);
}

// ---- P2: bug → repo hint cache ----

function bugRepoCachePath() {
  return path.join(getXdgCacheHome(), 'devflow/bug-repo.json');
}

export function getBugRepoCachePath() {
  return bugRepoCachePath();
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
  for (const r of overview.repos) {
    const bugs = r.pendingBugs || [];
    for (const b of bugs) {
      if (b && b.id && r.repo) hints[b.id] = r.repo;
    }
  }
  if (Object.keys(hints).length) saveBugRepoHints(hints);
}
