import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

/**
 * Collect in-flight signals.
 * @param {object} opts
 * @param {Array} opts.openPRs - flat array of PR objects with detailBugId, state, number, repo
 * @param {string} [opts.worktreeBase] - base dir for worktrees, default ~/.cache/devflow/worktrees
 * @param {string} [opts.autofixBase] - base dir for autofix jobs, default ~/.cache/devflow/autofix
 * @returns {{prOpen: Map<string, object>, prMerged: Map<string, object>, worktrees: Set<string>, autofix: Set<string>}}
 */
function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }
export function collectSignals({ openPRs = [], worktreeBase, autofixBase } = {}) {
  const wtBase = worktreeBase || path.join(cacheHome(), 'devflow/worktrees');
  const afBase = autofixBase || path.join(cacheHome(), 'devflow/autofix');

  const prOpen = new Map();
  const prMerged = new Map();

  for (const pr of openPRs) {
    const bugId = pr.detailBugId;
    if (!bugId) continue;
    const state = String(pr.state || '').toUpperCase();
    if (state === 'OPEN') {
      // if multiple PRs for same bug, keep first open
      if (!prOpen.has(bugId)) prOpen.set(bugId, pr);
    } else if (state === 'MERGED') {
      if (!prMerged.has(bugId)) prMerged.set(bugId, pr);
    }
  }

  const worktrees = new Set();
  try {
    const repoDirs = fs.readdirSync(wtBase, { withFileTypes: true });
    for (const repoDir of repoDirs) {
      if (!repoDir.isDirectory()) continue;
      const repoPath = path.join(wtBase, repoDir.name);
      let bugDirs;
      try {
        bugDirs = fs.readdirSync(repoPath, { withFileTypes: true });
      } catch { continue; }
      for (const bugDir of bugDirs) {
        if (!bugDir.isDirectory()) continue;
        const bugPath = path.join(repoPath, bugDir.name);
        const gitPath = path.join(bugPath, '.git');
        // stale dir without .git doesn't count; disk is source of truth
        if (fs.existsSync(gitPath)) {
          worktrees.add(bugDir.name);
        }
      }
    }
  } catch {}

  const autofix = new Set();
  try {
    const entries = fs.readdirSync(afBase, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const jobPath = path.join(afBase, e.name, 'job.json');
      let job;
      try {
        job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      } catch { continue; }
      if (job.status === 'running' && isAlive(job.pid)) {
        autofix.add(e.name);
      }
    }
  } catch {}

  return { prOpen, prMerged, worktrees, autofix };
}

/**
 * Partition sorted queue into actionable vs skipped.
 * Pure - never mutates input order (already sorted).
 * Precedence: PR open > PR merged > autofix > worktree
 * @param {Array} bugs - sorted bugs (already sorted by priority)
 * @param {{prOpen: Map, prMerged: Map, worktrees: Set, autofix: Set}} signals
 * @returns {{actionable: Array, skipped: Array<{id: string, repo: string, reason: string, pr?: object}>}}
 */
export function partitionQueue(bugs, signals) {
  const prOpen = signals.prOpen || new Map();
  const prMerged = signals.prMerged || new Map();
  const worktrees = signals.worktrees || new Set();
  const autofix = signals.autofix || new Set();

  const actionable = [];
  const skipped = [];

  for (const bug of bugs) {
    const id = bug.id;
    let reason = null;
    let pr = null;

    if (prOpen.has(id)) {
      pr = prOpen.get(id);
      reason = `PR #${pr.number} open`;
    } else if (prMerged.has(id)) {
      pr = prMerged.get(id);
      const repo = pr.repo || bug.repo || '';
      reason = `PR #${pr.number} merged (run: devflow ship ${repo} ${pr.number})`;
    } else if (autofix.has(id)) {
      pr = null;
      reason = `autofix running`;
    } else if (worktrees.has(id)) {
      reason = `worktree exists`;
    }

    if (reason) {
      const entry = { id, repo: bug.repo, reason };
      if (pr) {
        entry.pr = { number: pr.number, repo: pr.repo || bug.repo, state: pr.state, url: pr.url || null };
      }
      skipped.push(entry);
    } else {
      actionable.push(bug);
    }
  }

  return { actionable, skipped };
}
