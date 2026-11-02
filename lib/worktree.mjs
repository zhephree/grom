import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { recordWorktree, loadState } from './state.mjs';

const execFileAsync = promisify(execFile);

function cacheHome() {
  return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}
function worktreePathFor(repo, bugId) {
  const safeRepo = repo.replaceAll('/', '__');
  return path.join(cacheHome(), 'devflow/worktrees', safeRepo, bugId);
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

async function getPrimaryBranch(repoPath) {
  let primary = 'main';
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'remote', 'show', 'origin'], { timeout: 5000 });
    const m = stdout.match(/HEAD branch:\s*(\S+)/);
    if (m) primary = m[1];
  } catch {}
  return primary;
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
        let fetchFailed = false;
        let fetchError = null;
        try {
          await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin', primary], { timeout: 30000 });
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

      // normal resume: fetch first
      let fetchFailed = false;
      let fetchError = null;
      try {
        await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin', primary], { timeout: 30000 });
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
  if (opts.dryRun) {
    const primary = await getPrimaryBranch(repoPath);
    return { dryRun: true, cmd: `git -C ${repoPath} worktree add ${wpath} -b fix/${bugId} origin/${primary}`, path: wpath, primary };
  }
  fs.mkdirSync(path.dirname(wpath), { recursive: true });
  // Determine primary branch: try origin/main then origin/master
  let primary = await getPrimaryBranch(repoPath);
  try {
    await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin', primary], { timeout: 30000 });
  } catch {}
  // create worktree from origin/<primary>
  await execFileAsync('git', ['-C', repoPath, 'worktree', 'add', wpath, '-b', `fix/${bugId}`, `origin/${primary}`]);
  recordWorktree(repoFullName, bugId, wpath);
  return { path: wpath, resumed: false };
}

export async function removeWorktree(repoPath, wpath, opts = {}) {
  const force = opts.force !== false; // default force for backward compat; clean/ship pass {force:false} for clean worktrees
  const args = ['-C', repoPath, 'worktree', 'remove', wpath];
  if (force) args.push('--force');
  try {
    await execFileAsync('git', args);
  } catch {}
  try { fs.rmSync(wpath, { recursive: true, force: true }); } catch {}
}

export async function listWorktrees(repoPath) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'worktree', 'list', '--porcelain']);
    return stdout;
  } catch { return ''; }
}

export function getWorktreePath(repo, bugId) {
  return worktreePathFor(repo, bugId);
}
