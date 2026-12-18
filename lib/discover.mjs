import { execFileLogged as execFileAsync } from './exec.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getScmForHost as getScmForHostBase } from './scm/base.mjs';


/**
 * Parse a git remote URL to owner/repo (no .git suffix, no prefix).
 * Handles:
 *  - https://github.com/o/r.git / https://github.com/o/r
 *  - https://gitlab.com/o/r / https://bitbucket.org/o/r
 *  - git@github.com:o/r.git / git@gitlab.com:o/r / git@bitbucket.org:o/r
 *  - ssh://git@github.com/o/r.git / ssh://git@gitlab.com/o/r.git
 */
export function parseOrigin(url, config) {
  const r = parseRemote(url, config);
  return r ? r.fullName : null;
}

/**
 * Parse a git remote URL to { host, fullName } or null.
 * Host is lowercased (e.g. github.com, gitlab.com, bitbucket.org).
 * Second arg is optional config to resolve hosts map for N-part handling.
 */
export function parseRemote(url, config) {
  if (!url) return null;
  const trimmed = url.trim();
  let host = null;
  let cleaned = trimmed;
  if (cleaned.startsWith('ssh://')) {
    try {
      const u = new URL(cleaned);
      host = u.hostname.toLowerCase();
      cleaned = u.pathname.replace(/^\//, '');
    } catch { return null; }
  } else if (cleaned.startsWith('git@')) {
    const at = cleaned.indexOf(':');
    if (at === -1) return null;
    const hostPart = cleaned.slice(4, at);
    host = hostPart.toLowerCase();
    cleaned = cleaned.slice(at + 1);
  } else if (cleaned.startsWith('https://') || cleaned.startsWith('http://')) {
    try {
      const u = new URL(cleaned);
      host = u.hostname.toLowerCase();
      cleaned = u.pathname.replace(/^\//, '');
    } catch { return null; }
  } else {
    return null;
  }
  cleaned = cleaned.replace(/\.git$/, '').replace(/\/$/, '');
  if (!cleaned) return null;
  const scm = getScmForHost(host, config);
  const parts = cleaned.split('/').filter(Boolean);
  if (scm === 'gitlab' || scm === 'bitbucket' || scm === 'forgejo') {
    if (parts.length < 2) return null;
    if (parts.some(p => !p)) return null;
    return { host, fullName: parts.join('/') };
  }
  // github: require exactly 2 segments
  if (parts.length !== 2) {
    if (parts.length > 2) {
      console.warn(`parseRemote: github host ${host} expects owner/repo (2 parts), got ${parts.length}: ${cleaned}`);
    }
    return null;
  }
  if (!parts[0] || !parts[1]) return null;
  if (parts[1].includes('/')) return null;
  return { host, fullName: `${parts[0]}/${parts[1]}` };
}

function normalizeScm(v) {
	const lower = String(v).toLowerCase();
	if (lower === 'gitea') return 'forgejo';
	return lower;
}

export function getScmForHost(host, config) {
	return getScmForHostBase(host, config);
}

export { normalizeScm };

/**
 * Resolve the origin fullName for the repo containing `cwd` (default process.cwd()).
 * Walks up to the git toplevel, reads origin, and parses it. Returns null when:
 * cwd isn't in a git checkout, has no origin, the remote doesn't parse, or git fails.
 * Used by CLI commands to default --repo/positional repo when omitted (grom-22).
 */
export async function inferRepoFromCwd(config, cwd = process.cwd()) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', cwd, 'rev-parse', '--show-toplevel'], { timeout: 2000 });
    const toplevel = stdout.trim();
    if (!toplevel) return null;
    const { stdout: origin } = await execFileAsync('git', ['-C', toplevel, 'remote', 'get-url', 'origin'], { timeout: 2000 });
    const parsed = parseRemote(origin, config);
    return parsed?.fullName || null;
  } catch {
    return null;
  }
}

export async function findLocalRepos(scanRoots, depth = 4, config) {
  // depth may be config if caller passes (scanRoots, config)
  if (typeof depth === 'object' && depth !== null && !Array.isArray(depth) && !(typeof depth === 'number')) {
    config = depth;
    depth = 4;
  }
  const roots = (scanRoots || []).map(r => r.replace(/^~/, os.homedir()));
  // read-through file cache (TTL 5min): autofix/overview/server each spawn
  // findLocalRepos per run; the walk + per-repo `git remote get-url` costs ~8s.
  // cache is keyed on roots+depth; bypass with GROM_NO_DISCOVERY_CACHE=1 or GROM_FAST_AUTOFIX=0.
  const cacheOk = process.env.GROM_NO_DISCOVERY_CACHE !== '1' && process.env.GROM_FAST_AUTOFIX !== '0';
  const cachePath = cacheOk ? discoveryCachePath() : null;
  if (cachePath) {
    try {
      const cached = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
      if (cached && Array.isArray(cached.findings) && cached.rootsKey === roots.join('|') && cached.depth === depth) {
        if (Date.now() - new Date(cached.updatedAt).getTime() < 5 * 60 * 1000) {
          return cached.findings;
        }
      }
    } catch {}
  }
  const findings = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    await scanDir(root, 0, depth, findings, config);
  }
  if (cachePath) {
    try {
      fs.mkdirSync(path.dirname(cachePath), { recursive: true });
      const payload = JSON.stringify({ updatedAt: new Date().toISOString(), rootsKey: roots.join('|'), depth, findings }, null, 2);
      const tmp = cachePath + '.tmp';
      fs.writeFileSync(tmp, payload);
      fs.renameSync(tmp, cachePath);
    } catch {}
  }
  return findings;
}

function discoveryCachePath() {
  const base = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  return path.join(base, 'grom/discovery.json');
}

async function scanDir(dir, currentDepth, maxDepth, findings, config) {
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
    // one retry: a single transient `git` failure (timeout under scan load)
    // records fullName:null and surfaces a false "no local checkout" gap
    // for a repo the user plainly has. origin-less repos fail fast twice.
    let origin = null;
    for (let attempt = 0; attempt < 2 && origin === null; attempt++) {
      try {
        const { stdout } = await execFileAsync('git', ['-C', dir, 'remote', 'get-url', 'origin'], { timeout: 5000 });
        origin = stdout.trim() || null;
      } catch {
        origin = null;
      }
    }
    if (origin) {
      const parsed = parseRemote(origin, config);
      findings.push({ path: dir, origin, fullName: parsed?.fullName || null, host: parsed?.host || null, scm: getScmForHost(parsed?.host, config) });
    } else {
      findings.push({ path: dir, origin: null, fullName: null, host: null, scm: null });
    }
    // Don't recurse into .git, but do recurse into siblings at same depth
  }
  if (currentDepth === maxDepth) return;
  const subdirs = entries.filter(e => {
    if (!e.isDirectory()) return false;
    if (e.name === '.git' || e.name === 'node_modules' || e.name === '.cache') return false;
    if (e.name.startsWith('.')) return false;
    return true;
  });
  await Promise.all(subdirs.map(e => scanDir(path.join(dir, e.name), currentDepth + 1, maxDepth, findings, config)));
}

/**
 * Drop gap claims for repos that ARE in the overview with a real path.
 * A transient scan miss (one failed `git remote get-url`) removes the repo
 * from fresh matched without tripping stabilization's big-drop heuristic,
 * so the banner would cry "no local checkout found" for a checkout that
 * is sitting right there. Matched entries with no path (hybrid remote-only
 * tracking) keep their gaps — those are genuine.
 */
export function filterFalseGaps(gaps, matched) {
  if (!Array.isArray(gaps) || gaps.length === 0) return gaps || [];
  if (!Array.isArray(matched) || matched.length === 0) return gaps;
  const withPath = new Set(matched.filter(m => m && m.fullName && m.path).map(m => m.fullName));
  if (withPath.size === 0) return gaps;
  return gaps.filter(g => !g || !withPath.has(g.fullName));
}

// Same filter, but reports how many gap claims were dropped so the banner
// can say so out loud ("N transient misses hidden") instead of swallowing
// the verdict. A silent backstop is what made the phantom checkout-missing
// warning unanswerable — the count is trust collateral.
export function applyGapFilter(gaps, matched) {
  const before = Array.isArray(gaps) ? gaps : [];
  const after = filterFalseGaps(before, matched);
  return { gaps: after, suppressed: before.length - after.length };
}

/**
 * Pure matching: detailRepos: [{fullName}], localFindings: [{path, fullName}], config: {repos: {fullName: {path}}}
 * Detail mode unions explicit config repos outside the Detail registry whose
 * bugs source is non-detail (github/gitlab/forgejo/grom) so a mixed setup stays
 * tracked. Detail remains the registry for detail-sourced repos; a stale
 * bugs:detail entry outside it is not revived.
 * Returns { matched: [{fullName, path}], gaps: [{fullName, reason}], ignored: localFindings not in scope }
 */
export function matchRepos(detailRepos, localFindings, config = {}) {
  const configRepos = config.repos || {};
  const defaults = config.defaults || {};
  const defaultScm = defaults.scm || 'github';
  const defaultBugs = defaults.bugs || 'detail';
  const findings = localFindings || [];
  const localByName = new Map();
  for (const f of findings) {
    if (f.fullName) {
      // first occurrence wins
      if (!localByName.has(f.fullName)) localByName.set(f.fullName, f);
    }
  }
  const matched = [];
  const gaps = [];
  const detailSet = new Set();
  for (const r of detailRepos || []) {
    const name = r.fullName;
    detailSet.add(name);
    const cfg = configRepos[name];
    const enabled = cfg?.enabled !== false;
    // config override first
    if (cfg?.path) {
      const p = cfg.path.replace(/^~/, os.homedir());
      matched.push({ fullName: name, path: p, source: 'config', scm: cfg.scm || null, bugs: cfg.bugs || null, enabled });
      continue;
    }
    const local = localByName.get(name);
    if (local) {
      matched.push({ fullName: name, path: local.path, source: 'discovered', scm: local.scm || null, host: local.host || null, enabled });
    } else {
      gaps.push({ fullName: name, reason: 'no local checkout found' });
    }
    // annotate enabled for gaps? not needed
  }
  // explicit config repos outside the Detail registry — added on purpose with a
  // non-detail bugs source (github/gitlab/forgejo/grom), track them through it.
  // Detail-sourced entries stay governed by Detail's registry, so a stale config
  // entry for a repo Detail doesn't list (disabled/unknown there) can't revive it.
  const scopedConfigNames = new Set();
  for (const [name, cfg] of Object.entries(configRepos)) {
    if (detailSet.has(name)) continue;
    const bugs = cfg?.bugs || defaultBugs;
    if (bugs === 'detail') continue;
    scopedConfigNames.add(name);
    const local = localByName.get(name);
    const pathFinal = cfg?.path ? cfg.path.replace(/^~/, os.homedir()) : (local?.path || null);
    if (!pathFinal) gaps.push({ fullName: name, reason: 'no local checkout found' });
    matched.push({
      fullName: name,
      path: pathFinal,
      source: 'config',
      scm: cfg?.scm || defaultScm,
      bugs,
      host: local?.host || null,
      enabled: cfg?.enabled !== false,
    });
  }
  const inScope = new Set([...detailSet, ...scopedConfigNames]);
  const ignored = findings.filter(f => f.fullName && !inScope.has(f.fullName));
  return { matched, gaps, ignored };
}

/**
 * Repo scope a detail-mode cache may restore on a transient drop: the Detail
 * registry plus explicit non-detail config repos (tracked in detail mode too).
 */
export function detailScopeRepos(detailRepos, config = {}) {
  const names = new Set();
  for (const r of detailRepos || []) {
    const n = typeof r === 'string' ? r : (r?.fullName || r?.repo);
    if (n) names.add(n);
  }
  const defaultBugs = config?.defaults?.bugs || 'detail';
  for (const [name, cfg] of Object.entries(config?.repos || {})) {
    if ((cfg?.bugs || defaultBugs) !== 'detail') names.add(name);
  }
  return [...names];
}

/**
 * Hybrid repo discovery for non-Detail bug sources.
 * Config repos (explicit) always win; when autoDiscover is true, discovered locals with a recognized remote are added.
 * Config repos with no resolvable local checkout stay in matched (with path null, for remote-only
 * tracking) and are also reported in gaps — mirroring matchRepos — so status/repos can hint the fix.
 * Returns { matched: [{fullName, path, source, scm, bugs}], gaps: [{fullName, reason}], ignored }
 */
export function getTrackedRepos(localFindings, config = {}) {
  const defaults = config.defaults || {};
  const autoDiscover = defaults.autoDiscover !== false;
  const maxAuto = defaults.maxAutoDiscovered ?? 50;
  const defaultScm = defaults.scm || 'github';
  const defaultBugs = defaults.bugs || 'github';
  const configRepos = config.repos || {};

  const matched = [];
  const gaps = [];
  const seen = new Set();

  // 1) explicit config repos — always tracked (but may be disabled)
  for (const [fullName, v] of Object.entries(configRepos)) {
    const p = v.path ? v.path.replace(/^~/, os.homedir()) : null;
    // if path missing, try to find local checkout for it
    let pathFinal = p;
    if (!pathFinal) {
      const local = localFindings.find(f => f.fullName === fullName);
      if (local) pathFinal = local.path;
    }
    if (!pathFinal) {
      gaps.push({ fullName, reason: 'no local checkout found' });
    }
    matched.push({
      fullName,
      path: pathFinal,
      source: 'config',
      scm: v.scm || defaultScm,
      bugs: v.bugs || defaultBugs,
      host: null,
      enabled: v.enabled !== false,
    });
    seen.add(fullName);
  }

  // 2) auto-discovered locals (if enabled) — only those with a parseable remote
  if (autoDiscover) {
    const byName = new Map();
    for (const f of localFindings) {
      if (!f.fullName || seen.has(f.fullName)) continue;
      if (!byName.has(f.fullName)) byName.set(f.fullName, f);
    }
    let autoCount = 0;
    let totalDiscovered = byName.size;
    for (const [fullName, f] of byName) {
      if (autoCount >= maxAuto) break;
      // infer scm from host if available, else default
      const scm = f.scm || getScmForHost(f.host, config) || defaultScm;
      // check if this discovered repo has a config entry that disables it (e.g. previously disabled)
      const cfg = configRepos[fullName];
      const enabled = cfg ? cfg.enabled !== false : true;
      matched.push({
        fullName,
        path: f.path,
        source: 'discovered',
        scm,
        bugs: defaultBugs,
        host: f.host || null,
        enabled,
      });
      autoCount++;
    }
    if (totalDiscovered > maxAuto) {
      // caller (shared) may surface warning; keep count for diagnostics
      matched._truncated = totalDiscovered - maxAuto;
      matched._totalDiscovered = totalDiscovered;
    }
  }

  // ignored = locals not in matched (useful for diagnostics)
  const matchedSet = new Set(matched.map(m => m.fullName));
  const ignored = localFindings.filter(f => f.fullName && !matchedSet.has(f.fullName));

  return { matched, gaps, ignored };
}
