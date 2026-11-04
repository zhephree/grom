import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';

const execFileAsync = promisify(execFile);

/**
 * Get changed files vs baseRef (default origin/main).
 * Includes: staged, unstaged, and untracked (git diff --name-only + untracked).
 * Returns stable sorted unique list relative to repo.
 */
export async function getChangedFiles(repoPath, baseRef = null) {
  // resolve baseRef: if not provided, detect primary branch (origin/main vs origin/master) to avoid hardcoding
  let effectiveBase = baseRef;
  if (!effectiveBase) {
    try {
      const { getPrimaryBranch } = await import('../worktree.mjs');
      const primary = await getPrimaryBranch(repoPath);
      effectiveBase = `origin/${primary}`;
    } catch {
      effectiveBase = 'origin/main';
    }
    // fallback validation: if origin/main doesn't exist but origin/master does, use master
    if (effectiveBase === 'origin/main') {
      try {
        await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', 'refs/remotes/origin/main'], { timeout: 1000 });
      } catch {
        try {
          await execFileAsync('git', ['-C', repoPath, 'show-ref', '--verify', 'refs/remotes/origin/master'], { timeout: 1000 });
          effectiveBase = 'origin/master';
        } catch {}
      }
    }
  }
  const files = new Set();
  // helper to run git diff and add files
  async function addDiff(args) {
    try {
      const { stdout } = await execFileAsync('git', ['-C', repoPath, '-c', 'core.quotepath=false', ...args, '-z'], { timeout: 5000 });
      for (const f of stdout.split('\0')) {
        if (f) files.add(f);
      }
    } catch {}
  }
  // diff vs base
  await addDiff(['diff', '--name-only', '--diff-filter=ACMRT', `${effectiveBase}...HEAD`]);
  // staged vs HEAD (covers not yet committed)
  await addDiff(['diff', '--cached', '--name-only', '--diff-filter=ACMRT']);
  // unstaged
  await addDiff(['diff', '--name-only', '--diff-filter=ACMRT']);
  // untracked
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, '-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard', '-z'], { timeout: 3000 });
    for (const f of stdout.split('\0')) {
      if (f) files.add(f);
    }
  } catch {}
  // filter out deleted files that don't exist and are not tracked?
  const out = [...files].filter(Boolean).sort();
  return out;
}

/**
 * Expand related files by 1-hop import grep.
 * For each changed file, grep for its basename in the repo and include those files.
 * Capped at +20 additional files.
 */
export async function expandRelatedFiles(changedFiles, repoPath) {
  if (!changedFiles || changedFiles.length === 0) return [];
  const basenames = [...new Set(changedFiles.map(f => path.basename(f, path.extname(f))))].filter(Boolean);
  if (basenames.length === 0) return changedFiles;
  const related = new Set(changedFiles);
  // Build grep pattern: basename list
  // Use git grep for speed
  for (const base of basenames.slice(0, 10)) {
    if (related.size >= changedFiles.length + 20) break;
    try {
      const { stdout } = await execFileAsync('git', ['-C', repoPath, 'grep', '-l', '--', base], { timeout: 5000 });
      for (const line of stdout.split('\n')) {
        const t = line.trim();
        if (!t) continue;
        // filter to reasonable file extensions
        if (/\.(m?js|ts|jsx|tsx|py|go|rs|md)$/.test(t)) {
          related.add(t);
          if (related.size >= changedFiles.length + 20) break;
        }
      }
    } catch {
      // git grep exits 1 when no matches
    }
  }
  return [...related].sort();
}
