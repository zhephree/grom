import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const STATE_PATH = path.join(os.homedir(), '.cache/devflow/state.json');
const OVERVIEW_PATH = path.join(os.homedir(), '.cache/devflow/overview.json');
const LOCK_PATH = `${STATE_PATH}.lock`;

export function getStatePath() { return STATE_PATH; }
export function getOverviewPath() { return OVERVIEW_PATH; }
export function getLockPath() { return LOCK_PATH; }

function atomicWriteJson(targetPath, obj) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, targetPath);
}

function acquireLock() {
  fs.mkdirSync(path.dirname(LOCK_PATH), { recursive: true });
  const staleMs = 2000;
  const retryMs = 50;
  const maxWaitMs = 2000;
  const start = Date.now();
  while (true) {
    try {
      fs.writeFileSync(LOCK_PATH, `${process.pid}\n${Date.now()}`, { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try {
        const stat = fs.statSync(LOCK_PATH);
        const age = Date.now() - stat.mtimeMs;
        if (age > staleMs) {
          try { fs.unlinkSync(LOCK_PATH); } catch {}
          continue;
        }
      } catch {}
      if (Date.now() - start > maxWaitMs) {
        try { fs.unlinkSync(LOCK_PATH); } catch {}
        continue;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, retryMs);
    }
  }
}

function releaseLock() {
  try { fs.unlinkSync(LOCK_PATH); } catch {}
}

function loadStateRaw() {
  if (!fs.existsSync(STATE_PATH)) return { lastRun: {}, worktrees: {}, overview: null, updatedAt: null, prCi: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (!parsed.prCi) parsed.prCi = {};
    if (!parsed.lastRun) parsed.lastRun = {};
    if (!parsed.worktrees) parsed.worktrees = {};
    // migrate legacy overview blob to separate file if needed
    if (parsed.overview && !fs.existsSync(OVERVIEW_PATH)) {
      try { atomicWriteJson(OVERVIEW_PATH, parsed.overview); } catch {}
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
  if (!fs.existsSync(OVERVIEW_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(OVERVIEW_PATH, 'utf8'));
  } catch {
    return null;
  }
}

export function saveOverview(overview) {
  atomicWriteJson(OVERVIEW_PATH, overview);
  return overview;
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
    atomicWriteJson(STATE_PATH, current);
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

export function removeWorktreeEntry(repo, bugId) {
  let removed = false;
  mutateState(draft => {
    const key = `${repo}::${bugId}`;
    if (draft.worktrees[key]) {
      delete draft.worktrees[key];
      removed = true;
    }
  });
  return removed;
}

export function removeWorktreeByPath(wpath) {
  let changed = false;
  mutateState(draft => {
    for (const [k, v] of Object.entries(draft.worktrees || {})) {
      if (v.path === wpath) {
        delete draft.worktrees[k];
        changed = true;
      }
    }
  });
  return changed;
}
