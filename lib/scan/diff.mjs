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
export async function getChangedFiles(repoPath, baseRef = 'origin/main') {
  const files = new Set();
  // helper to run git diff and add files
  async function addDiff(args) {
    try {
      const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], { timeout: 5000 });
      for (const line of stdout.split('\n')) {
        const t = line.trim();
        if (t) files.add(t);
      }
    } catch {}
  }
  // diff vs base
  await addDiff(['diff', '--name-only', '--diff-filter=ACMRT', `${baseRef}...HEAD`]);
  // staged vs HEAD (covers not yet committed)
  await addDiff(['diff', '--cached', '--name-only', '--diff-filter=ACMRT']);
  // unstaged
  await addDiff(['diff', '--name-only', '--diff-filter=ACMRT']);
  // untracked
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-files', '--others', '--exclude-standard'], { timeout: 3000 });
    for (const line of stdout.split('\n')) {
      const t = line.trim();
      if (t) files.add(t);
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
