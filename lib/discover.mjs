import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const execFileAsync = promisify(execFile);

/**
 * Parse a git remote URL to owner/repo (no .git suffix, no prefix).
 * Handles:
 *  - https://github.com/o/r.git / https://github.com/o/r
 *  - git@github.com:o/r.git / git@github.com:o/r
 *  - ssh://git@github.com/o/r.git
 */
export function parseOrigin(url) {
  if (!url) return null;
  let cleaned = url.trim();
  // ssh://git@github.com/o/r.git
  if (cleaned.startsWith('ssh://')) {
    cleaned = cleaned.replace(/^ssh:\/\/[^@]+@[^/]+\//, '');
  } else if (cleaned.startsWith('git@')) {
    // git@github.com:o/r.git
    const at = cleaned.indexOf(':');
    if (at !== -1) cleaned = cleaned.slice(at + 1);
  } else if (cleaned.startsWith('https://') || cleaned.startsWith('http://')) {
    try {
      const u = new URL(cleaned);
      cleaned = u.pathname.replace(/^\//, '');
    } catch {
      return null;
    }
  } else {
    return null;
  }
  cleaned = cleaned.replace(/\.git$/, '').replace(/\/$/, '');
  // Must be owner/repo
  const parts = cleaned.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  // github.com/user/repo with extra path?
  if (parts[1].includes('/')) return null;
  return `${parts[0]}/${parts[1]}`;
}

export async function findLocalRepos(scanRoots, depth = 4) {
  const roots = scanRoots.map(r => r.replace(/^~/, os.homedir()));
  const findings = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    await scanDir(root, 0, depth, findings);
  }
  return findings;
}

async function scanDir(dir, currentDepth, maxDepth, findings) {
  if (currentDepth > maxDepth) return;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  // If this dir has .git, record it
  const gitPath = path.join(dir, '.git');
  if (fs.existsSync(gitPath)) {
    try {
      const { stdout } = await execFileAsync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { timeout: 2000 });
      const origin = stdout.trim();
      const fullName = parseOrigin(origin);
      findings.push({ path: dir, origin, fullName });
    } catch {
      findings.push({ path: dir, origin: null, fullName: null });
    }
    // Don't recurse into .git, but do recurse into siblings at same depth
  }
  if (currentDepth === maxDepth) return;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    if (e.name === '.git' || e.name === 'node_modules' || e.name === '.cache') continue;
    if (e.name.startsWith('.')) {
      // still scan hidden dirs that might contain repos? skip dot-dirs generally
      continue;
    }
    await scanDir(path.join(dir, e.name), currentDepth + 1, maxDepth, findings);
  }
}

/**
 * Pure matching: detailRepos: [{fullName}], localFindings: [{path, fullName}], config: {repos: {fullName: {path}}}
 * Returns { matched: [{fullName, path}], gaps: [{fullName, reason}], ignored: localFindings not in scope }
 */
export function matchRepos(detailRepos, localFindings, config = {}) {
  const configRepos = config.repos || {};
  const localByName = new Map();
  for (const f of localFindings) {
    if (f.fullName) {
      // first occurrence wins
      if (!localByName.has(f.fullName)) localByName.set(f.fullName, f);
    }
  }
  const matched = [];
  const gaps = [];
  for (const r of detailRepos) {
    const name = r.fullName;
    // config override first
    if (configRepos[name]?.path) {
      const p = configRepos[name].path.replace(/^~/, os.homedir());
      matched.push({ fullName: name, path: p, source: 'config' });
      continue;
    }
    const local = localByName.get(name);
    if (local) {
      matched.push({ fullName: name, path: local.path, source: 'discovered' });
    } else {
      gaps.push({ fullName: name, reason: 'no local checkout found' });
    }
  }
  const detailSet = new Set(detailRepos.map(r => r.fullName));
  const ignored = localFindings.filter(f => f.fullName && !detailSet.has(f.fullName));
  return { matched, gaps, ignored };
}
