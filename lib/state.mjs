import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const STATE_PATH = path.join(os.homedir(), '.cache/devflow/state.json');

export function getStatePath() { return STATE_PATH; }

export function loadState() {
  if (!fs.existsSync(STATE_PATH)) return { lastRun: {}, worktrees: {}, overview: null, updatedAt: null, prCi: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_PATH, 'utf8'));
    if (!parsed.prCi) parsed.prCi = {};
    if (!parsed.lastRun) parsed.lastRun = {};
    if (!parsed.worktrees) parsed.worktrees = {};
    return parsed;
  } catch {
    return { lastRun: {}, worktrees: {}, overview: null, updatedAt: null, prCi: {} };
  }
}

export function saveState(patch) {
  const current = loadState();
  const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
  fs.mkdirSync(path.dirname(STATE_PATH), { recursive: true });
  fs.writeFileSync(STATE_PATH, JSON.stringify(next, null, 2));
  return next;
}

export function recordLastRun(repo, info) {
  const s = loadState();
  s.lastRun[repo] = { ...info, at: new Date().toISOString() };
  saveState(s);
}

export function recordWorktree(repo, bugId, worktreePath) {
  const s = loadState();
  s.worktrees[`${repo}::${bugId}`] = { repo, bugId, path: worktreePath, createdAt: new Date().toISOString() };
  saveState(s);
}

export function removeWorktreeEntry(repo, bugId) {
  const s = loadState();
  const key = `${repo}::${bugId}`;
  if (s.worktrees[key]) {
    delete s.worktrees[key];
    saveState(s);
    return true;
  }
  return false;
}

export function removeWorktreeByPath(wpath) {
  const s = loadState();
  let changed = false;
  for (const [k, v] of Object.entries(s.worktrees || {})) {
    if (v.path === wpath) {
      delete s.worktrees[k];
      changed = true;
    }
  }
  if (changed) saveState(s);
  return changed;
}
