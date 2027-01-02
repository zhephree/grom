import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { execFileLogged as execFileAsync, spawnLogged as spawn, runWithShellContext, shellContext, getShellContext } from './exec.mjs';
import { loadConfig, ensureDefaultConfig, validateConfig, saveConfig, getConfigPath, getAuthToken } from './config.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos, parseRemote, getScmForHost, applyGapFilter, detailScopeRepos } from './discover.mjs';
import { attemptSingleMerge } from './tasks/handlers/merge.mjs';
import { attemptPrAction, resolveScmForRepo } from './tasks/handlers/close.mjs';
import { getScmProvider, getScmForRepo } from './scm/base.mjs';
import { buildOverview } from './overview.mjs';
import { buildDeployCommands, runDeploy, probeDeployedSha } from './deploy.mjs';
import { loadOverview, mutateState } from './state.mjs';
import { mergeBaseWithFallback } from './git/merge-base.mjs';
import { isApprovalDecisionStale } from './approvals.mjs';
import { VERSION } from './cmd/shared.mjs';
import { testNotifier } from './notify.mjs';
import { listActiveNotifications, setNotificationStatus, toPublicNotification } from './notifications/index.mjs';
import { handleMcpRequest } from './mcp/protocol.mjs';
import { classifyDetailFailure, cachedFallbackOverview } from './detail-fallback.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DASHBOARD_HTML = path.join(__dirname, '..', 'dashboard', 'index.html');
const DASHBOARD_DIR = path.join(__dirname, '..', 'dashboard');

// Last successful `git fetch origin` per checkout path, so repeat
// /conflicts views inside the window skip the handshake (GH #116).
const _conflictFetchAt = new Map();

async function getOverviewCachedFirst() {
  return loadOverview();
}

// grom-113: /api/overview used to rebuild the whole fan-out on every request —
// measured 5.7-9.1s live vs 6-15ms for the cached file, once a minute per open
// dashboard tab. The last build is now served while a background rebuild
// refreshes it (stale-while-revalidate), concurrent callers share one build,
// mutations invalidate, and ?fresh=1 waits for a real rebuild.
const OVERVIEW_CACHE_DEFAULT_MS = 15000;

function overviewCacheMs() {
  const raw = process.env.GROM_OVERVIEW_CACHE_MS;
  if (raw == null || raw === '') return OVERVIEW_CACHE_DEFAULT_MS;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : OVERVIEW_CACHE_DEFAULT_MS;
}

let overviewCache = { at: 0, overview: null };
let overviewBuild = null;
let overviewEpoch = 0;

function invalidateOverviewCache() {
  overviewEpoch++;
  overviewCache = { at: 0, overview: null };
  // don't let callers join a build that started before the mutation
  overviewBuild = null;
}

// Server-driven autopilot deploy sweep: throttled and fire-and-forget from
// the dashboard's poll endpoints (overview + tasks). No new daemon interval.
let _deploySweepPromise = null;
let _deploySweepAt = 0;
function kickDeploySweep() {
  const now = Date.now();
  if (_deploySweepPromise || now - _deploySweepAt < 30000) return;
  _deploySweepAt = now;
  _deploySweepPromise = (async () => {
    try {
      const { sweepDeployPending } = await import('./deploy.mjs');
      await sweepDeployPending(null, {});
    } catch {}
  })().finally(() => { _deploySweepPromise = null; });
}

let _chaperoneSweepPromise = null;
let _chaperoneSweepAt = 0;
function kickChaperoneSweep() {
  const now = Date.now();
  if (_chaperoneSweepPromise || now - _chaperoneSweepAt < 30000) return;
  _chaperoneSweepAt = now;
  _chaperoneSweepPromise = (async () => {
    try {
      const { sweepChaperones } = await import('./chaperone.mjs');
      await sweepChaperones();
    } catch {}
  })().finally(() => { _chaperoneSweepPromise = null; });
}

function overviewCacheAge() {
  return overviewCache.overview ? Date.now() - overviewCache.at : Infinity;
}

// Shared build: a request arriving while one is in flight awaits the same
// promise instead of starting a second fan-out.
function startOverviewBuild() {
  if (overviewBuild) return overviewBuild;
  const epoch = overviewEpoch;
  const p = buildLiveOverview()
    .then((fresh) => {
      // a mutation invalidated the cache while this build was in flight —
      // answer the caller but never cache the pre-mutation snapshot
      if (epoch === overviewEpoch) overviewCache = { at: Date.now(), overview: fresh };
      return fresh;
    })
    .finally(() => { if (overviewBuild === p) overviewBuild = null; });
  overviewBuild = p;
  return p;
}

async function getOverviewLive({ fresh = false } = {}) {
  const ttl = overviewCacheMs();
  const age = overviewCacheAge();
  if (!fresh && ttl > 0 && overviewCache.overview && age < ttl) {
    return { overview: overviewCache.overview, cacheAgeMs: age, servedFrom: 'memory' };
  }
  if (!fresh && overviewCache.overview && ttl > 0) {
    // stale-while-revalidate: answer from the last build, refresh behind it so
    // the next poll is instant. failures stay quiet — the stale copy is still
    // better than an error, and the next poll retries.
    if (!overviewBuild) startOverviewBuild().catch(() => {});
    return { overview: overviewCache.overview, cacheAgeMs: age, servedFrom: 'stale' };
  }
  const overview = await startOverviewBuild();
  return { overview, cacheAgeMs: 0, servedFrom: 'build' };
}

function buildDiagnostics({ config, localFindings, detailRepos, detailReposCount, gaps, ignored, matched, detailAvailable, detailError, detailFallback = null, detailErrorKind = null, detailErrorSummary = null, detailCachedAt = null }) {
  const rawRoots = config.scanRoots || [];
  const scanRootsResolved = rawRoots.map(r => r.replace(/^~/, os.homedir()));
  const missingRoots = scanRootsResolved.filter(p => {
    try { return !fs.existsSync(p); } catch { return true; }
  });
  const truncated = matched && matched._truncated ? {
    totalDiscovered: matched._totalDiscovered ?? 0,
    shown: (matched.length - Object.keys(config.repos || {}).length),
    maxAutoDiscovered: config.defaults?.maxAutoDiscovered ?? 50,
    truncatedCount: matched._truncated,
  } : null;
  const ignoredCapped = (ignored || []).slice(0, 20).map(f => ({ path: f.path, fullName: f.fullName, origin: f.origin }));
  // gaps are computed pre-stabilization — never flag a repo the overview
  // itself carries with a real checkout path (transient scan miss). the
  // suppression count rides along so the banner can say so out loud.
  const { gaps: filteredGaps, suppressed } = applyGapFilter(gaps || [], matched);
  return {
    scanRoots: rawRoots,
    scanRootsResolved,
    missingRoots,
    detailMode: config.defaults?.bugs === 'detail',
    detailAvailable: !!detailAvailable,
    detailError: detailError || null,
    detailErrorKind: detailErrorKind || null,
    detailErrorSummary: detailErrorSummary || null,
    detailFallback: detailFallback || null,
    detailCachedAt: detailCachedAt || null,
    detailReposCount: detailReposCount ?? (detailRepos ? detailRepos.length : 0),
    gaps: filteredGaps,
    suppressed,
    ignored: ignoredCapped,
    ignoredCount: (ignored || []).length,
    truncated,
    localFindingsCount: (localFindings || []).length,
    generatedAt: new Date().toISOString(),
  };
}

function stabilizeMatched(matched, config, opts = {}) {
  // Don't let a transient scan/discovery drop wipe known repos.
  // If the new matched set is drastically smaller than the cached overview,
  // re-inject missing repos from the cache (they'll be marked stale).
  const currentDetailMode = opts.detailMode !== undefined ? !!opts.detailMode : config?.defaults?.bugs === 'detail';
  let cached = null;
  try { cached = loadOverview(); } catch {}
  if (!cached || !Array.isArray(cached.repos) || cached.repos.length === 0) return matched;
  // intentional bug-source mode switch (hybrid <-> detail) — accept the new set
  if (cached.baseline?.detailMode !== undefined && cached.baseline.detailMode !== currentDetailMode) return matched;
  if (matched.length >= cached.repos.length) return matched;
  const cachedCount = cached.repos.length;
  const drop = cachedCount - matched.length;
  const ratio = cachedCount ? matched.length / cachedCount : 1;
  // Heuristic: treat as transient if we collapsed to 1-2 while we had >=5, or lost >=3 and kept <60%.
  const isTransientDrop = (matched.length <= 2 && cachedCount >= 5) || (drop >= 3 && ratio < 0.6);
  if (!isTransientDrop) return matched;
  const seen = new Set(matched.map(m => m.fullName));
  let missing = cached.repos.filter(r => r.repo && !seen.has(r.repo));
  if (!missing.length) return matched;
  // In detail mode the registry + explicit config repos are the source of truth —
  // only restore cached repos still in that scope. The old path-exists fallback
  // resurrected hybrid auto-discovered repos (e.g. 66 -> 14) forever.
  if (currentDetailMode && Array.isArray(opts.detailRepos)) {
    const allowed = new Set(detailScopeRepos(opts.detailRepos, config));
    missing = missing.filter(r => allowed.has(r.repo));
    if (!missing.length) return matched;
  }
  // Only keep missing that are still expected: either in config.repos, in detail registry (if detail mode would include them),
  // or whose path still exists on disk. For hybrid auto-discovered repos without a config entry, keep if path exists.
  const kept = [];
  for (const r of missing) {
    const cfgEntry = config.repos?.[r.repo];
    // config-pinned repos always kept (they have explicit path)
    if (cfgEntry) { kept.push(r); continue; }
    // otherwise keep if the cached path still exists (checkout not deleted)
    if (r.path) {
      try { if (fs.existsSync(r.path) && fs.existsSync(path.join(r.path, '.git'))) { kept.push(r); continue; } } catch {}
    }
    // for Detail mode: if the repo is still expected it would be in detailRepos, but we don't have that list here caller-side;
    // keep it anyway when the drop is transient — the next successful discovery will confirm.
    // To avoid keeping truly deleted repos forever, we only keep when the drop looks transient (above) and the repo had a .git recently.
    // Fallback: keep if we can't prove it's gone.
    if (!r.path) continue;
  }
  if (!kept.length) return matched;
  console.warn(`buildLiveOverview: transient repo drop detected (${cachedCount} → ${matched.length}), preserving ${kept.length} cached repos`);
  const restored = kept.map(r => ({
    fullName: r.repo,
    path: r.path,
    source: r.source || 'cached',
    scm: r.source === 'config' ? (config.repos?.[r.repo]?.scm || config.defaults?.scm || 'github') : (r.scm || config.defaults?.scm || 'github'),
    bugs: config.repos?.[r.repo]?.bugs || config.defaults?.bugs || 'github',
    enabled: r.enabled !== false,
    host: r.host || null,
    _stale: true,
  }));
  const merged = [...matched, ...restored];
  // preserve truncation flags
  merged._truncated = matched._truncated;
  merged._totalDiscovered = matched._totalDiscovered;
  merged._stabilized = { from: cachedCount, to: matched.length, kept: kept.length };
  return merged;
}

async function buildLiveOverview() {
  const config = ensureDefaultConfig();
  const localFindings = await findLocalRepos(config.scanRoots, config);
  const wantsDetailRegistry = config.defaults?.bugs === 'detail';
  let detailRepos = null;
  let detailAvailable = false;
  let detailError = null;
  let detailErrorKind = null;
  let detailErrorSummary = null;
  let detailFallback = null;
  let detailCachedAt = null;
  let gaps = [];
  let ignored = [];
  let matchedForOverview = null;

  if (wantsDetailRegistry) {
    try {
      const { detailReposList } = await import('./bugs/detail.mjs');
      detailRepos = await detailReposList();
      detailAvailable = true;
      const res = matchRepos(detailRepos, localFindings, config);
      gaps = res.gaps;
      ignored = res.ignored;
      const annotated = res.matched.map(m => ({
        ...m,
        scm: config.repos?.[m.fullName]?.scm || config.defaults?.scm || 'github',
        bugs: config.repos?.[m.fullName]?.bugs || config.defaults?.bugs || 'detail',
      }));
      matchedForOverview = annotated;
      // keep matched with truncation info if any (matchRepos doesn't truncate, but getTrackedRepos does)
      matchedForOverview._truncated = res.matched._truncated;
      matchedForOverview._totalDiscovered = res.matched._totalDiscovered;
      const stabilized = stabilizeMatched(matchedForOverview, config, { detailMode: true, detailRepos });
      const overview = await buildOverview(stabilized, config, { baseline: { detailMode: true, detailReposCount: detailRepos.length }, detailRepos });
      // diagnostics should reflect the pre-stabilized matched length so the banner can surface staleness,
      // but queue/repo counts must stay stable — include stabilized in overview.repos
      const diagnostics = buildDiagnostics({ config, localFindings, detailRepos, gaps, ignored, matched: stabilized, detailAvailable, detailError });
      if (stabilized._stabilized) diagnostics.stabilized = stabilized._stabilized;
      return { ...overview, diagnostics };
    } catch (e) {
      detailAvailable = false;
      detailError = e.message || String(e);
      const classified = classifyDetailFailure(e);
      detailErrorKind = classified.kind;
      detailErrorSummary = classified.summary;
      const cached = cachedFallbackOverview(loadOverview());
      console.error(`buildLiveOverview detail failed: ${e.message} — ${cached ? 'using cached overview' : 'falling back to hybrid'}`);
      if (cached) {
        detailFallback = 'cached';
        detailCachedAt = cached.generatedAt || null;
        const diagnostics = buildDiagnostics({
          config,
          localFindings,
          detailRepos: null,
          detailReposCount: cached.baseline?.detailReposCount || cached.repos.length,
          gaps: [],
          ignored: [],
          matched: cached.repos.map(r => ({ fullName: r.repo, path: r.path })),
          detailAvailable: false,
          detailError,
          detailFallback,
          detailErrorKind,
          detailErrorSummary,
          detailCachedAt,
        });
        return { ...cached, diagnostics };
      }
      detailFallback = 'discovered';
    }
  }
  const tracked = getTrackedRepos(localFindings, config);
  const matched = tracked.matched;
  ignored = tracked.ignored;
  gaps = tracked.gaps || [];
  if (!detailRepos) detailRepos = [];
  // if we already attempted detail and failed, detailAvailable stays false
  if (!wantsDetailRegistry) {
    detailAvailable = false;
  }
  const stabilized = stabilizeMatched(matched, config, { detailMode: false });
  const overview = await buildOverview(stabilized, config, { baseline: { detailMode: false } });
  const diagnostics = buildDiagnostics({ config, localFindings, detailRepos, gaps, ignored, matched: stabilized, detailAvailable, detailError, detailFallback, detailErrorKind, detailErrorSummary });
  if (stabilized._stabilized) diagnostics.stabilized = stabilized._stabilized;
  return { ...overview, diagnostics };
}

function stripCreateHtml(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function sortBranchesForPicker(branches) {
  const sorted = [...branches].sort((a, b) => (b.lastCommitAt || 0) - (a.lastCommitAt || 0));
  // deprioritize open-PR branches but keep date order within each group (stable)
  const fresh = sorted.filter((b) => !b.hasOpenPr);
  const stale = sorted.filter((b) => b.hasOpenPr);
  return [...fresh, ...stale];
}

// getMissingReason(branch, defaultBranch) -> 'not pushed' | 'no PR' | undefined.
// Single copy so server and tests agree: unpushed implies no PR, so only ever
// one pill. Default, scan-managed, and open-PR branches are never missing.
// aheadOfBase === false explicitly clears; undefined (fetch raced) stays missing.
function getMissingReason(branch, defaultBranch) {
  const name = branch?.name;
  if (!name || name === defaultBranch) return undefined;
  if (String(name).includes('scan-')) return undefined;
  if (branch.hasOpenPr) return undefined;
  if (branch.mergedIntoBase || branch.hasMergedPr) return undefined;
  if (branch.aheadOfBase === false) return undefined;
  if (branch.pushed === false) return 'not pushed';
  return 'no PR';
}

// assertBranchUsable(data, head, base) — shared by POST /prs/create and
// /prs/generate. Throws code BRANCH_NOT_FOUND (+ defaultBranch, which the
// route catch echoes) so both turn it into a 400.
//
// An unpushed head fails exactly like an unknown one: gh pr create is always
// called with --head, which skips gh's push/fork prompt by design, so a
// local-only branch sails past validation and comes back from GitHub as a raw
// "Head ref must be a branch" GraphQL wall.
export function assertBranchUsable(data, head, base) {
  const byName = new Map((data.branches || []).map((b) => [b.name, b]));
  for (const [label, val] of [['head', head], ['base', base]]) {
    const entry = byName.get(val);
    if (!entry) {
      // base may legitimately be the default even with no local branch entry — allow it
      if (label === 'base' && val === data.defaultBranch) continue;
      const e = new Error(`unknown ${label} "${val}" in ${data.repo} — git push origin ${val} first?`);
      e.code = 'BRANCH_NOT_FOUND';
      e.defaultBranch = data.defaultBranch;
      throw e;
    }
    // pushed === false only comes from listLocalBranches; undefined means
    // "unknown" (API branch lists, no local refs) and must not block. fetchOk
    // is false only when the fetch itself failed — a raced fetch still
    // reflects the last good refs, so it stays enforceable.
    if (label === 'head' && entry.pushed === false && data.fetchOk === true) {
      const e = new Error(`head "${val}" in ${data.repo} exists locally but isn't on the remote — git push origin ${val} first?`);
      e.code = 'BRANCH_NOT_FOUND';
      e.defaultBranch = data.defaultBranch;
      throw e;
    }
  }
}

// Background fetches deduped per checkout (module memory only — cleared on
// settle, no disk state). Awaiting `git fetch` made every banner view pay
// remote latency, often the full 8s timeout on a slow/hanging remote.
const inflightFetches = new Map(); // repoPath -> Promise<{ok, warning?}>
function ensureBackgroundFetch(repoPath, gitFetch, gitOpts) {
  const existing = inflightFetches.get(repoPath);
  if (existing) return existing;
  const p = (async () => {
    try { return await gitFetch(repoPath, gitOpts); }
    catch (e) { return { ok: false, warning: `fetch failed: ${String(e?.message || e).slice(0, 200)}` }; }
  })();
  inflightFetches.set(repoPath, p);
  const forget = () => { if (inflightFetches.get(repoPath) === p) inflightFetches.delete(repoPath); };
  p.then(forget, forget);
  return p;
}

function delay(ms) {
  return new Promise((resolve) => { const t = setTimeout(() => resolve(null), ms); if (t && typeof t.unref === 'function') t.unref(); });
}

function warnIfSlowBranches(repo, timings) {
  if (timings.totalMs > 4000) console.warn(`[branches] slow ${repo}: ${timings.totalMs}ms (scan=${timings.scanMs} fetch=${timings.fetchMs}${timings.fetchRaced ? ':raced' : ''} prs=${timings.prsMs}${timings.prsRaced ? ':raced' : ''} branches=${timings.branchesMs} ahead=${timings.aheadMs} worktree=${timings.worktreeMs})`);
}

async function probeApiDefaultBranch(provider, scmName, repo, opts = {}) {
	if (provider && typeof provider.getDefaultBranch === 'function') {
		try {
			const r = await provider.getDefaultBranch(repo, opts);
			const name = typeof r === 'string' ? r : r?.name;
			if (name) return { name: String(name), source: r?.source || 'api' };
		} catch {}
	}
	return { name: 'main', source: 'fallback' };
}

// resolveRepoCheckout(repo, config) — light local-checkout lookup for the file
// view and editor launch. Same fast path as fetchBranchesForRepo (explicit
// config path first, then one scanRoots traversal) but no fetch/PR network.
async function resolveRepoCheckout(repo, config) {
	const cfg = config || ensureDefaultConfig();
	const cfgEntry = cfg.repos?.[repo];
	if (cfgEntry?.path) {
		const expanded = String(cfgEntry.path).replace(/^~/, os.homedir());
		if (fs.existsSync(expanded) && fs.existsSync(path.join(expanded, '.git')))
			return expanded;
	}
	const localFindings = await findLocalRepos(cfg.scanRoots, cfg);
	const hit = localFindings.find((f) => f.fullName === repo);
	if (hit?.path && fs.existsSync(hit.path) && fs.existsSync(path.join(hit.path, '.git')))
		return hit.path;
	return null;
}

// assertRepoRelPath(repoPath, rel) — guard a ?path= against escape. Returns
// the normalized repo-relative path. Throws code BAD_PATH.
function assertRepoRelPath(repoPath, rel) {
	const raw = String(rel || '');
	if (!raw || raw.length > 512 || raw.includes('\0')) {
		const e = new Error('path is required (max 512 chars)');
		e.code = 'BAD_PATH';
		throw e;
	}
	if (path.isAbsolute(raw)) {
		const e = new Error(`absolute paths not allowed: "${raw.slice(0, 120)}"`);
		e.code = 'BAD_PATH';
		throw e;
	}
	const resolved = path.resolve(repoPath, raw);
	const relative = path.relative(repoPath, resolved);
	if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
		const e = new Error(`path escapes repo: "${raw.slice(0, 120)}"`);
		e.code = 'BAD_PATH';
		throw e;
	}
	return relative;
}

export async function fetchBranchesForRepo(repo, opts = {}) {
  const config = opts.config || ensureDefaultConfig();
  const t0 = Date.now();
  const timings = { scanMs: 0, fetchMs: 0, fetchRaced: false, defaultBranchMs: 0, branchesMs: 0, prsMs: 0, prsRaced: false, aheadMs: 0, worktreeMs: 0, totalMs: 0 };
  const cfgEntry = config.repos?.[repo];
  // Fast path: explicit config path with a checkout — skip the full scanRoots
  // traversal (findLocalRepos walks every scanRoot to depth 4). Only scan when
  // the config entry has no usable path (auto-discovered or config-only repos).
  let repoPath = null;
  let skippedScan = false;
  if (cfgEntry?.path) {
    const expanded = String(cfgEntry.path).replace(/^~/, os.homedir());
    if (fs.existsSync(expanded) && fs.existsSync(path.join(expanded, '.git'))) {
      repoPath = expanded;
      skippedScan = true;
    }
  }
  let localFindings;
  if (skippedScan) localFindings = [];
  else if (opts.localFindings) localFindings = opts.localFindings;
  else {
    const s = Date.now();
    localFindings = await findLocalRepos(config.scanRoots, config);
    timings.scanMs = Date.now() - s;
  }
  const localHit = localFindings.find((f) => f.fullName === repo);
  const known = !!cfgEntry || !!localHit;
  if (!known) {
    const e = new Error(`repo ${repo} not found`);
    e.code = 'UNKNOWN_REPO';
    e.status = 400;
    throw e;
  }
  if (!repoPath) {
    if (cfgEntry?.path) repoPath = String(cfgEntry.path).replace(/^~/, os.homedir());
    else if (localHit?.path) repoPath = localHit.path;
  }
  const hasCheckout = !!(repoPath && fs.existsSync(repoPath) && fs.existsSync(path.join(repoPath, '.git')));
  // Provider resolution without another scanRoots traversal: explicit
  // per-repo scm wins, else the checkout's own origin (one fast local git
  // call), else the scanned hit, else the full resolver as fallback.
  // (resolveScmForRepo re-runs findLocalRepos when no per-repo scm is set —
  // the branches endpoint would otherwise pay that scan twice per request.)
	let provider = null;
	let scmName = null;
	if (cfgEntry?.scm) {
		provider = getScmProvider(cfgEntry.scm, { config, repo, path: repoPath });
		scmName = provider.name;
	}
	if (!provider && repoPath) {
		try {
			const { stdout } = await execFileAsync('git', ['-C', repoPath, 'remote', 'get-url', 'origin'], { timeout: 5000 });
			const parsed = parseRemote(String(stdout || '').trim(), config);
			if (parsed?.host) {
				provider = getScmForRepo(repo, config, { host: parsed.host, path: repoPath });
				scmName = provider.name;
			}
		} catch {}
	}
	if (!provider && (localHit?.scm || localHit?.host)) {
		provider = getScmForRepo(repo, config, { host: localHit.host, path: repoPath });
		scmName = provider.name;
	}
	if (!provider) ({ provider, scmName } = await resolveScmForRepo(repo));
  const fetchedAt = new Date().toISOString();
  let warning = null;
  if (hasCheckout) {
    const { gitFetch, listLocalBranches, getDefaultBranch, isAheadOfBase, listWorktrees } = await import('./git/branches.mjs');
    // Don't block the response on the remote fetch — race a short freshness
    // budget instead. Healthy remotes resolve inside it and the response is
    // fresh; slow/hanging ones return current refs now and converge on the
    // next 60s client-cache refresh (the fetch keeps running in background).
    // POST /create passes awaitFetch to validate against fully-fresh refs.
    const fetchPromise = ensureBackgroundFetch(repoPath, gitFetch, opts.git || {});
    const fetchLeg = (async () => {
      if (opts.awaitFetch) {
        const s = Date.now();
        const r = await fetchPromise;
        timings.fetchMs = Date.now() - s;
        return r;
      }
      const s = Date.now();
      const r = await Promise.race([fetchPromise, delay(2500)]);
      timings.fetchMs = Date.now() - s;
      timings.fetchRaced = r === null;
      return r;
    })();
    // listPRs is the last uncapped network call — race it too. Losing the
    // race degrades to unannotated branches (same as today's error path).
    // prsIncomplete tells the banner not to nudge on unknown PR state:
    // without it the picker reads hasOpenPr:false and keeps suggesting a
    // branch that already has a PR.
    let prsIncomplete = false;
    const [fetchRes, def, locals, openPRs] = await Promise.all([
      fetchLeg,
      (async () => {
        const s = Date.now();
        try { return await getDefaultBranch(repoPath, opts.git || {}); }
        catch { return { name: 'main', source: 'fallback' }; }
        finally { timings.defaultBranchMs = Date.now() - s; }
      })(),
      (async () => {
        const s = Date.now();
        try { return await listLocalBranches(repoPath, opts.git || {}); }
        catch (e) { warning = [warning, `branch list failed: ${String(e?.message || e).slice(0, 200)}`].filter(Boolean).join('; '); return []; }
        finally { timings.branchesMs = Date.now() - s; }
      })(),
      (async () => {
        const s = Date.now();
        const run = (async () => {
          // Full recent slice (open + merged/closed): the Missing card
          // suppresses branches whose PR merged — squash merges are not
          // ancestors so git alone can't tell. recentFields keeps github's
          // second call light (state/head/time projection only).
          try { return await provider.listPRs(repo, { limitOpen: 100, openOnly: false, limitRecent: 100, recentFields: 'number,state,headRefName,updatedAt,url' }); }
          catch (e) {
            prsIncomplete = true;
            const msg = String(e?.message || '');
            if (/requires (the )?(bkt|bb|glab) CLI|not found on PATH/i.test(msg)) warning = [warning, msg.slice(0, 200)].filter(Boolean).join('; ');
            return [];
          }
        })();
        const r = await Promise.race([run, delay(3500)]);
        timings.prsMs = Date.now() - s;
        timings.prsRaced = r === null;
        if (r === null) prsIncomplete = true;
        return r === null ? [] : r;
      })(),
    ]);
    if (fetchRes && !fetchRes.ok && fetchRes.warning) warning = fetchRes.warning;
    const openSet = new Set();
    const openPrMap = {};
    for (const pr of openPRs || []) {
      if (String(pr?.state || 'OPEN').toUpperCase() !== 'OPEN') continue;
      const b = pr.headRefName || pr.branch || pr.source_branch || '';
      if (b) {
        openSet.add(b);
        if (!openPrMap[b]) openPrMap[b] = { number: pr.number ?? null, url: pr.url || null };
      }
    }
    const branches = (locals || []).map((b) => ({ ...b, hasOpenPr: openSet.has(b.name) }));
    // merged PRs from the recent list: a branch whose PR merged (squash /
    // rebase / stacked-base merges) is never missing even when its tip isn't
    // an ancestor of base. Newer commits than the merge mean a reused branch
    // so it can still be missing.
    const mergedPrByHead = new Map();
    for (const pr of openPRs || []) {
      if (String(pr?.state || '').toUpperCase() !== 'MERGED') continue;
      const head = pr.headRefName || pr.branch || pr.source_branch || '';
      if (!head) continue;
      const at = Date.parse(pr.mergedAt || pr.updatedAt || pr.closedAt || '');
      mergedPrByHead.set(head, { number: pr.number ?? null, at: Number.isFinite(at) ? at : 0 });
    }
    const prMergedFor = (b) => {
      const hit = mergedPrByHead.get(b.name);
      if (!hit) return false;
      if (b.lastCommitAt && hit.at && b.lastCommitAt * 1000 > hit.at + 60000) return false;
      return true;
    };
    // ahead-of-base for EVERY branch in one for-each-ref: the old 24h
    // shortlist left old branches undefined, and getMissingReason treated
    // undefined as eligible, so merged old branches flooded the Missing card.
    const aheadStart = Date.now();
    const gitOpts = opts.git || {};
    const { listBranchesNotMerged, branchNetEmpty, branchPatchMerged, listBasePatchIds, combinedPatchId } = await import('./git/branches.mjs');
    let notMerged = null;
    try { notMerged = await listBranchesNotMerged(repoPath, def.name, gitOpts); } catch {}
    if (notMerged) {
      for (const b of branches) b.aheadOfBase = notMerged.has(b.name);
    } else {
      // base ref unreadable (no origin/<base> yet) — old shortlist fallback
      const nowSec = Date.now() / 1000;
      const dayAgo = nowSec - 24 * 3600;
      const ranked = [...branches].sort((a, b) => (b.lastCommitAt || 0) - (a.lastCommitAt || 0));
      const shortlist = new Set(ranked.filter((b) => b.name !== def.name && !b.hasOpenPr && (b.lastCommitAt || 0) > dayAgo).map((b) => b.name));
      try {
        await Promise.all(branches.map(async (b) => {
          if (!shortlist.has(b.name)) return;
          try { b.aheadOfBase = await isAheadOfBase(repoPath, b.name, def.name, gitOpts); }
          catch { b.aheadOfBase = undefined; }
        }));
      } catch {}
    }
    // content-merged checks: squash/rebase/cherry-pick merges leave the tip
    // ahead by ancestry. Only branches that would otherwise be missing pay
    // for the git calls (net diff empty, all commits patch-merged, combined
    // diff patch-id present in base history).
    const candidates = branches.filter((b) =>
      b.name !== def.name &&
      !String(b.name).includes('scan-') &&
      !b.hasOpenPr &&
      !prMergedFor(b) &&
      b.aheadOfBase !== false);
    await Promise.all(candidates.map(async (b) => {
      try {
        const [empty, patch] = await Promise.all([
          branchNetEmpty(repoPath, def.name, b.name, gitOpts),
          branchPatchMerged(repoPath, def.name, b.name, gitOpts),
        ]);
        if (empty || patch) b.mergedIntoBase = true;
      } catch {}
    }));
    const leftovers = candidates.filter((b) => !b.mergedIntoBase);
    if (leftovers.length) {
      const basePatchIds = await listBasePatchIds(repoPath, def.name, gitOpts);
      if (basePatchIds?.size) {
        await Promise.all(leftovers.map(async (b) => {
          try {
            const pid = await combinedPatchId(repoPath, def.name, b.name, gitOpts);
            if (pid && basePatchIds.has(pid)) b.mergedIntoBase = true;
          } catch {}
        }));
      }
    }
    timings.aheadMs = Date.now() - aheadStart;
    const sorted = sortBranchesForPicker(branches).slice(0, 50);
    const wtStart = Date.now();
    let worktrees = [];
    try { worktrees = await listWorktrees(repoPath, opts.git || {}); }
    catch { worktrees = []; }
    timings.worktreeMs = Date.now() - wtStart;
    const wtByBranch = new Map();
    for (const wt of worktrees || []) {
      if (wt?.branch && !wtByBranch.has(wt.branch)) wtByBranch.set(wt.branch, wt.path);
    }
    for (const b of sorted) {
      if (wtByBranch.has(b.name)) b.worktreePath = wtByBranch.get(b.name);
      if (prMergedFor(b)) b.hasMergedPr = true;
      const mr = getMissingReason(b, def.name);
      if (mr) b.missingReason = mr;
    }
    timings.totalMs = Date.now() - t0;
    warnIfSlowBranches(repo, timings);
    // null means the 2.5s freshness budget raced: origin exists and the refs
    // are from the last good fetch, which is enough to trust `pushed` — a
    // false "not pushed" only costs an idempotent push that reads
    // "Everything up-to-date". Only a definite failure (no origin, offline)
    // leaves the flags untrustworthy, and that is the case to skip.
    const fetchOk = !(fetchRes && fetchRes.ok === false);
    return { repo, defaultBranch: def.name, defaultBranchSource: def.source, branches: sorted, openPrBranches: [...openSet], openPrMap, prsIncomplete, source: 'local', fetchedAt, path: repoPath, warning, scm: scmName, fetchOk, timings, worktrees };
  }
  // API-only (config-only, no checkout) — three independent round trips, run together
  const [branchesRes, defRes, prsRes] = await Promise.allSettled([
    (async () => {
      const s = Date.now();
      try {
        if (typeof provider.listBranches !== 'function') { warning = `${scmName} provider has no branch list API`; return []; }
        return await provider.listBranches(repo, { config, ...opts.api });
      } finally { timings.branchesMs = Date.now() - s; }
    })(),
    (async () => {
      const s = Date.now();
      try { return await probeApiDefaultBranch(provider, scmName, repo, { config, ...opts.api }); }
      finally { timings.defaultBranchMs = Date.now() - s; }
    })(),
    (async () => {
      const s = Date.now();
      try { return await provider.listPRs(repo, { limitOpen: 100, openOnly: true }); }
      catch { return []; }
      finally { timings.prsMs = Date.now() - s; }
    })(),
  ]);
  let apiBranches = [];
  if (branchesRes.status === 'fulfilled') {
    apiBranches = branchesRes.value;
  } else {
    const msg = String(branchesRes.reason?.message || '');
    if (/host unknown|refusing to guess|set hosts/i.test(msg)) {
      const err = new Error(`${msg.slice(0, 400)} — set hosts["<host>"]="forgejo" in config`);
      err.code = 'UNKNOWN_HOST';
      err.status = 400;
      throw err;
    }
    warning = `branch list failed: ${stripCreateHtml(msg).slice(0, 300)}`;
  }
  const defProbe = defRes.status === 'fulfilled' ? defRes.value : { name: 'main', source: 'fallback' };
  const openSet = new Set();
  const openPrMap = {};
  let prsIncomplete = false;
  if (prsRes.status === 'fulfilled') {
    for (const pr of prsRes.value || []) {
      if (String(pr?.state || 'OPEN').toUpperCase() !== 'OPEN') continue;
      const b = pr.headRefName || pr.branch || pr.source_branch || '';
      if (b) {
        openSet.add(b);
        if (!openPrMap[b]) openPrMap[b] = { number: pr.number ?? null, url: pr.url || null };
      }
    }
  } else {
    prsIncomplete = true;
  }
  const branches = sortBranchesForPicker((apiBranches || []).map((b) => ({ ...b, hasOpenPr: openSet.has(b.name) }))).slice(0, 50);
  // API-only branches have no local checkout to compare against base —
  // no Missing entries (ahead/merged are unknowable here, not "all missing").
  timings.totalMs = Date.now() - t0;
  warnIfSlowBranches(repo, timings);
  return { repo, defaultBranch: defProbe.name, defaultBranchSource: defProbe.source, branches, openPrBranches: [...openSet], openPrMap, prsIncomplete, source: 'api', fetchedAt, path: null, warning, scm: scmName, timings, worktrees: [] };
}

const GZIP_MIN_BYTES = 1024;

function sendJson(res, obj, status = 200, extraHeaders = {}) {
  const body = JSON.stringify(obj);
  // the representation depends on Accept-Encoding whether or not we compress
  const headers = { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Content-Type-Options': 'nosniff', Vary: 'Accept-Encoding', ...extraHeaders };
  // grom-113: overview payloads run ~900KB uncompressed and ~240KB gzipped.
  // Only when the caller asked for it, so integration tests (no Accept-Encoding)
  // still read plain JSON.
  if (res._gzipOk && body.length >= GZIP_MIN_BYTES && !headers['Content-Encoding']) {
    const gz = zlib.gzipSync(body);
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    headers.Vary = 'Accept-Encoding';
    res.writeHead(status, headers);
    res.end(gz);
    return;
  }
  res.writeHead(status, headers);
  res.end(body);
}

function sendText(res, body, contentType = 'text/plain', status = 200, extraHeaders = {}) {
  const headers = { 'Content-Type': contentType, 'Content-Length': Buffer.byteLength(body), 'X-Content-Type-Options': 'nosniff', ...extraHeaders };
  res.writeHead(status, headers);
  res.end(body);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (!k) continue;
    // Cookie values may carry raw % or other malformed percent-encodings
    // (crafted or from non-encodeURIComponent setters). Never let one bad
    // value throw out of the request handler — fall back to the raw value.
    let decoded = v;
    try { decoded = decodeURIComponent(v); } catch {}
    out[k] = decoded;
  }
  return out;
}

function getBearerToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return null;
}

function isLoopback(addr) {
  if (!addr) return false;
  const a = String(addr);
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}

function hasProxyHeader(req) {
  return !!(req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto']);
}

function isAuthenticated(req, token) {
  if (!token) return true;
  const bearer = getBearerToken(req);
  if (bearer && bearer === token) return true;
  const cookies = parseCookies(req);
  if (cookies.grom_token && cookies.grom_token === token) return true;
  return false;
}

function shouldBypassAuth(req, token) {
  if (!token) return true;
  const remote = req.socket?.remoteAddress;
  if (isLoopback(remote) && !hasProxyHeader(req)) return true;
  return false;
}

function wantsHtml(req) {
  const accept = req.headers.accept || '';
  return accept.includes('text/html');
}

// GROM-106: self-restart. The ok goes out first; then the listener closes
// (the port must be free before the child binds, or it dies EADDRINUSE), a
// replacement spawns on the same host:port, and this process exits. The
// serve.mjs exit handler clears the pidfile; the child rewrites it on
// listen. Cancelled if the server closes first (so tests can close the
// server right after the ok without spawning an orphan).
function scheduleServerRestart(server, port, host) {
  if (server._restartTimer) return;
  server._restartTimer = setTimeout(() => {
    let done = false;
    const respawn = () => {
      if (done) return;
      done = true;
      try {
        const binPath = path.join(__dirname, '..', 'bin/grom');
        const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
        const logPath = path.join(cacheHome, 'grom/serve.log');
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        const logFd = fs.openSync(logPath, 'a');
        const child = spawn(process.execPath, [binPath, 'serve', '--port', String(port), '--host', host], { detached: true, stdio: ['ignore', logFd, logFd], env: process.env });
        child.unref();
        try { fs.closeSync(logFd); } catch {}
      } catch (e) {
        console.error(`server restart: respawn failed: ${e.message || e}`);
      }
      try { process.exit(0); } catch {}
    };
    try { server.closeAllConnections?.(); } catch {}
    try { server.close(() => respawn()); } catch { respawn(); }
    // close waits out open connections — never hang the restart on them.
    try { setTimeout(respawn, 2000).unref?.(); } catch {}
  }, 250);
  try { server._restartTimer.unref?.(); } catch {}
  server.on('close', () => {
    try { clearTimeout(server._restartTimer); } catch {}
    server._restartTimer = null;
  });
}

function sendUnauthorized(req, res) {
  if (wantsHtml(req)) {
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>grom — login required</title><style>body{font-family:system-ui,sans-serif;max-width:480px;margin:80px auto;padding:24px}input{width:100%;padding:10px;margin:8px 0;box-sizing:border-box}button{padding:10px 20px;cursor:pointer}pre{white-space:pre-wrap;word-break:break-word}</style></head><body><h2>🔒 grom — authentication required</h2><p>Enter your <code>GROM_TOKEN</code> to continue.</p><input id="tok" type="password" placeholder="token" autofocus><button onclick="login()">Login</button><pre id="msg"></pre><script>async function login(){const t=document.getElementById('tok').value.trim();if(!t){document.getElementById('msg').textContent='enter a token';return}const r=await fetch('/api/auth/login',{method:'POST',headers:{Authorization:'Bearer '+t}});const j=await r.json().catch(()=>({}));if(r.ok&&j.ok){location.reload()}else{document.getElementById('msg').textContent=j.error||'login failed ('+r.status+')'}}document.getElementById('tok').addEventListener('keydown',e=>{if(e.key==='Enter')login()})</script></body></html>`;
    return sendText(res, html, 'text/html', 401);
  }
  const body = JSON.stringify({ error: 'unauthorized' });
  res.writeHead(401, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'X-Content-Type-Options': 'nosniff' });
  res.end(body);
}

export function createServer(opts = {}) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;
    // grom-113: opt-in gzip for JSON responses (see sendJson)
    res._gzipOk = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
    try { shellContext.enterWith({ trigger: 'server', repo: null, taskId: null }); } catch {}

    if (req.method === 'OPTIONS') { res.writeHead(204, { 'X-Content-Type-Options': 'nosniff' }); res.end(); return; }

    // --- auth ---
    let authToken = null;
    try {
      const cfgForAuth = loadConfig();
      authToken = getAuthToken(cfgForAuth);
    } catch {}
    // allow env-only token even when config missing
    if (!authToken && process.env.GROM_TOKEN) authToken = process.env.GROM_TOKEN.trim() || null;

    const isHealth = pathname === '/api/health' && req.method === 'GET';
    const isLogin = pathname === '/api/auth/login' && req.method === 'POST';
    const isLogout = pathname === '/api/auth/logout' && req.method === 'POST';
    const isApi = pathname.startsWith('/api/');
    const isHtmlRoute = pathname === '/' || pathname === '/index.html' || pathname === '/queue' || pathname === '/onboarding' || pathname === '/config' || pathname.startsWith('/config/') || pathname === '/repos' || pathname.startsWith('/repos/') || pathname === '/prs' || pathname.startsWith('/prs/') || pathname.startsWith('/bugs/') || pathname.startsWith('/bug/') || pathname === '/tasks';
    const isComponentsRoute = pathname === '/components' || pathname === '/components.html';
    const isStylesRoute = pathname === '/styles/tokens.css' || pathname === '/styles/fonts.css' || pathname === '/styles/base.css' || pathname === '/styles/layout.css' || pathname === '/styles/utilities.css' || pathname.startsWith('/styles/components/') || pathname.startsWith('/styles/views/');
    const isFontsRoute = pathname.startsWith('/fonts/');
    const isJsRoute = pathname.startsWith('/js/');
	const isVendorRoute = pathname.startsWith('/vendor/');
	const isViewsRoute = pathname.startsWith('/views/');
	const needsAuth = !!authToken && !isHealth && (isApi || isHtmlRoute || isStylesRoute || isFontsRoute || isJsRoute || isVendorRoute || isViewsRoute);

    try {
    // grom-113: any mutation can change the queue, so drop the cached overview
    // before dispatch. One line is cheaper and safer than a per-route list.
    // Drop it again once the response lands: slow mutations (gh pr merge can
    // take seconds) let a concurrent poll rebuild the cache mid-flight with
    // pre-mutation state, so the immediate follow-up load() read stale OPEN.
    if (req.method !== 'GET' && isApi) {
      invalidateOverviewCache();
      const drop = () => invalidateOverviewCache();
      res.once('finish', drop);
      res.once('close', drop);
    }
    // handle login/logout explicitly before generic auth gate (inside the
    // request try/catch so an unexpected auth-path throw returns a 500
    // instead of rejecting the handler promise and killing the process)
    if (authToken && (isLogin || isLogout)) {
      if (isLogin) {
        const bearer = getBearerToken(req);
        if (bearer && bearer === authToken) {
          const secure = (req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
          const cookieParts = [`grom_token=${encodeURIComponent(authToken)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=2592000'];
          if (secure) cookieParts.push('Secure');
          res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': cookieParts.join('; '), 'X-Content-Type-Options': 'nosniff' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        return sendUnauthorized(req, res);
      }
      if (isLogout) {
        // require valid auth to logout (bearer or cookie)
        if (!isAuthenticated(req, authToken) && !shouldBypassAuth(req, authToken)) {
          return sendUnauthorized(req, res);
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'grom_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0', 'X-Content-Type-Options': 'nosniff' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
    }

    if (needsAuth) {
      if (shouldBypassAuth(req, authToken)) {
        // pass — direct loopback without proxy header
      } else if (isAuthenticated(req, authToken)) {
        // optionally set cookie on Bearer success for convenience
        const bearer = getBearerToken(req);
        if (bearer && bearer === authToken) {
          const cookies = parseCookies(req);
          if (!cookies.grom_token || cookies.grom_token !== authToken) {
            // attach Set-Cookie to the response — we do this by wrapping sendJson/sendText via extraHeaders
            // Instead, set header now; downstream handlers will use writeHead which would overwrite.
            // So we stash it and monkey-patch res.writeHead for this request.
            const secure = (req.headers['x-forwarded-proto'] || '').toLowerCase() === 'https';
            const cookieParts = [`grom_token=${encodeURIComponent(authToken)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=2592000'];
            if (secure) cookieParts.push('Secure');
            const origWriteHead = res.writeHead.bind(res);
            res.writeHead = function(status, headers) {
              headers = headers || {};
              // normalize to object
              if (typeof headers === 'object' && !Array.isArray(headers)) {
                headers['Set-Cookie'] = cookieParts.join('; ');
              }
              return origWriteHead(status, headers);
            };
          }
        }
      } else {
        return sendUnauthorized(req, res);
      }
    }

      if (isHealth) {
        const _hc = parseCookies(req);
        return sendJson(res, {
          ok: true,
          version: VERSION,
          auth: !!authToken,
          authed:
            !authToken ||
            shouldBypassAuth(req, authToken) ||
            isAuthenticated(req, authToken),
          // HttpOnly cookie is invisible to document.cookie — report it here
          cookie: !!authToken && _hc.grom_token === authToken,
        });
      }
      if (isComponentsRoute) {
        const compPath = path.join(DASHBOARD_DIR, 'components.html');
        if (fs.existsSync(compPath)) {
          const html = fs.readFileSync(compPath, 'utf8');
          sendText(res, html, 'text/html', 200, { 'Cache-Control': 'no-store, no-cache, must-revalidate', Pragma: 'no-cache', Expires: '0' });
        } else {
          sendText(res, '<h1>components tester not found</h1>', 'text/html', 404);
        }
        return;
      }
      if (isHtmlRoute) {
        // querystring is ignored on purpose — ?repo= (global repo focus) is dashboard-only, applied client-side
        if (fs.existsSync(DASHBOARD_HTML)) {
          const html = fs.readFileSync(DASHBOARD_HTML, 'utf8');
          sendText(res, html, 'text/html', 200, { 'Cache-Control': 'no-store, no-cache, must-revalidate', 'Pragma': 'no-cache', 'Expires': '0' });
        } else {
          sendText(res, '<h1>grom dashboard</h1><p>dashboard/index.html not found</p>', 'text/html', 500);
        }
        return;
      }
      if (isStylesRoute && req.method === 'GET') {
        // guarded static handler — css only, no traversal
        if (!pathname.endsWith('.css')) { res.writeHead(404); res.end('not found'); return; }
        const resolved = path.resolve(path.join(DASHBOARD_DIR, '.' + pathname));
        if (!resolved.startsWith(DASHBOARD_DIR + path.sep) && resolved !== DASHBOARD_DIR) { res.writeHead(404); res.end('not found'); return; }
        if (!fs.existsSync(resolved)) { res.writeHead(404); res.end('not found'); return; }
        const css = fs.readFileSync(resolved, 'utf8');
        sendText(res, css, 'text/css; charset=utf-8', 200, { 'Cache-Control': 'no-store, must-revalidate' });
        return;
      }
      if (isFontsRoute && req.method === 'GET') {
        // guarded static handler — woff2 only, no traversal; immutable hashed-ish
        // assets so they can cache for a year (fonts.css itself stays no-store)
        if (!pathname.endsWith('.woff2')) { res.writeHead(404); res.end('not found'); return; }
        const resolved = path.resolve(path.join(DASHBOARD_DIR, '.' + pathname));
        if (!resolved.startsWith(DASHBOARD_DIR + path.sep) && resolved !== DASHBOARD_DIR) { res.writeHead(404); res.end('not found'); return; }
        if (!fs.existsSync(resolved)) { res.writeHead(404); res.end('not found'); return; }
        const buf = fs.readFileSync(resolved);
        res.writeHead(200, { 'Content-Type': 'font/woff2', 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
        res.end(buf);
        return;
      }

      if (isJsRoute && req.method === 'GET') {
        // guarded static handler — js only, no traversal (dashboard ESM modules, GH #115)
        if (!pathname.endsWith('.js')) { res.writeHead(404); res.end('not found'); return; }
        const resolved = path.resolve(path.join(DASHBOARD_DIR, '.' + pathname));
        if (!resolved.startsWith(DASHBOARD_DIR + path.sep) && resolved !== DASHBOARD_DIR) { res.writeHead(404); res.end('not found'); return; }
        if (!fs.existsSync(resolved)) { res.writeHead(404); res.end('not found'); return; }
        const js = fs.readFileSync(resolved, 'utf8');
        sendText(res, js, 'text/javascript; charset=utf-8', 200, { 'Cache-Control': 'no-store, must-revalidate' });
        return;
      }
      if (isViewsRoute && req.method === 'GET') {
        // guarded static handler — html templates only, no traversal
        // (GROM-GR-68: dashboard/views/*.html <template> fragments).
        if (!pathname.endsWith('.html')) { res.writeHead(404); res.end('not found'); return; }
        const resolved = path.resolve(path.join(DASHBOARD_DIR, '.' + pathname));
        if (!resolved.startsWith(DASHBOARD_DIR + path.sep) && resolved !== DASHBOARD_DIR) { res.writeHead(404); res.end('not found'); return; }
        if (!fs.existsSync(resolved)) { res.writeHead(404); res.end('not found'); return; }
        const html = fs.readFileSync(resolved, 'utf8');
        sendText(res, html, 'text/html; charset=utf-8', 200, { 'Cache-Control': 'no-store, must-revalidate' });
        return;
      }
	  if (isVendorRoute && req.method === 'GET') {
		// guarded static handler — vendored twinkleplop dist (js+css only, no
		// traversal). Committed copies under dashboard/vendor, no node_modules
		// exposure and no CDN so `grom serve` stays offline-friendly.
		if (!pathname.endsWith('.js') && !pathname.endsWith('.css')) { res.writeHead(404); res.end('not found'); return; }
		const resolved = path.resolve(path.join(DASHBOARD_DIR, '.' + pathname));
		if (!resolved.startsWith(DASHBOARD_DIR + path.sep) && resolved !== DASHBOARD_DIR) { res.writeHead(404); res.end('not found'); return; }
		if (!fs.existsSync(resolved)) { res.writeHead(404); res.end('not found'); return; }
		if (pathname.endsWith('.css')) {
		  const css = fs.readFileSync(resolved, 'utf8');
		  sendText(res, css, 'text/css; charset=utf-8', 200, { 'Cache-Control': 'no-store, must-revalidate' });
		} else {
		  const js = fs.readFileSync(resolved, 'utf8');
		  sendText(res, js, 'text/javascript; charset=utf-8', 200, { 'Cache-Control': 'no-store, must-revalidate' });
		}
		return;
	  }

      if (pathname === '/api/overview' && req.method === 'GET') {
        kickDeploySweep();
        kickChaperoneSweep();
        // Check ?live=1 query or if we want cached-first: return cached instantly, client will poll again?
        // Simple: if ?cached=1 returns cached, otherwise live. Default: live with cached fallback on error.
        // For fast render, client will first fetch with ?cached=1 then fetch live.
        if (url.searchParams.get('cached') === '1') {
          const cached = await getOverviewCachedFirst();
          if (cached) return sendJson(res, { ...cached, cached: true });
          // no cache, fall through to live
        }
        const fresh = url.searchParams.get('fresh') === '1';
        const live = await getOverviewLive({ fresh });
        return sendJson(res, { ...live.overview, servedFrom: live.servedFrom, cacheAgeMs: live.cacheAgeMs });
      }

      if (pathname === '/api/mcp' && req.method === 'POST') {
        // MCP (Streamable HTTP, JSON-RPC 2.0): initialize → tools/list → tools/call.
        // Auth already gated above via needsAuth (Bearer + cookie + loopback bypass).
        // GROM-48: mcp.enabled=false turns the server off — agents fall back to CLI per SKILL.md.
        let body = null;
        try {
          body = await readJson(req);
        } catch {
          return sendJson(res, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }, 400);
        }
        try {
          const cfg = ensureDefaultConfig();
          if (cfg?.mcp?.enabled === false) {
            return sendJson(res, { jsonrpc: '2.0', id: body?.id ?? null, error: { code: -32601, message: 'MCP server disabled in config (mcp.enabled=false)' } }, 404);
          }
        } catch {}
        const out = await handleMcpRequest(body);
        const status = out?.error ? (out.error.code === -32601 ? 404 : 400) : 200;
        // tools/call domain errors come back as result.isError — still 200 so agents can branch
        if (out?.result?.isError) return sendJson(res, out, 200);
        return sendJson(res, out, status);
      }

      if (pathname === '/api/repos/validate' && req.method === 'POST') {
        const body = await readJson(req);
        let rawPath = (body.path || '').trim();
        if (!rawPath) return sendJson(res, { ok: false, error: 'path required', code: 'NO_PATH' }, 400);
        const expanded = rawPath.replace(/^~/, os.homedir());
        const resolved = path.resolve(expanded);
        // check .git
        const gitPath = path.join(resolved, '.git');
        if (!fs.existsSync(gitPath)) {
          return sendJson(res, { ok: false, error: `No .git at ${resolved}`, code: 'NO_GIT', path: resolved, rawPath }, 400);
        }
        // try to get origin
        let origin = null;
        let parsed = null;
        let scm = null;
        try {
          const cfgForParse = ensureDefaultConfig();
          const { stdout } = await execFileAsync('git', ['-C', resolved, 'remote', 'get-url', 'origin'], { timeout: 3000 });
          origin = stdout.trim();
          parsed = parseRemote(origin, cfgForParse);
          scm = getScmForHost(parsed?.host, cfgForParse);
        } catch (e) {
          // no origin or parse failed — still return path ok but with warning
          return sendJson(res, { ok: true, path: resolved, rawPath, origin: null, fullName: null, host: null, scm: null, warning: e.message || String(e) });
        }
        if (!parsed || !parsed.fullName) {
          return sendJson(res, { ok: false, error: `Origin not parseable: ${origin}`, code: 'BAD_ORIGIN', path: resolved, rawPath, origin, host: parsed?.host || null }, 400);
        }
        // check if already tracked
        let alreadyTracked = false;
        try {
          const cfg = ensureDefaultConfig();
          if (cfg.repos && cfg.repos[parsed.fullName]) alreadyTracked = true;
        } catch {}
        return sendJson(res, { ok: true, path: resolved, rawPath, origin, fullName: parsed.fullName, host: parsed.host, scm, alreadyTracked });
      }

      if (pathname === '/api/notify/test' && req.method === 'POST') {
        const body = await readJson(req);
        if (!body || body.notifier === undefined) return sendJson(res, { ok: false, error: 'notifier required', code: 'NO_NOTIFIER' }, 400);
        try {
          const r = await testNotifier(body.notifier);
          return sendJson(res, r);
        } catch (e) {
          return sendJson(res, { ok: false, via: 'error', detail: (e.message || String(e)).slice(0, 200) }, 500);
        }
      }

      if (pathname === '/api/notifications' && req.method === 'GET') {
        const notifications = listActiveNotifications().map(toPublicNotification);
        return sendJson(res, { notifications });
      }

      const notifMatch = pathname.match(/^\/api\/notifications\/([^/]+)\/(resolve|dismiss)$/);
      if (notifMatch && req.method === 'POST') {
        let id = '';
        try { id = decodeURIComponent(notifMatch[1]); } catch { id = notifMatch[1]; }
        if (!/^ntf_[A-Za-z0-9-]{8,64}$/.test(id)) return sendJson(res, { ok: false, error: 'invalid notification id', code: 'BAD_ID' }, 400);
        const status = notifMatch[2] === 'resolve' ? 'resolved' : 'dismissed';
        const r = setNotificationStatus(id, status);
        if (!r.ok) return sendJson(res, { ok: false, error: 'notification not found', code: 'NOT_FOUND' }, 404);
        return sendJson(res, { ok: true, notification: r.notification, changed: r.changed });
      }

      // --- discussions linked to work records (GROM-GR-145) ---
      if (pathname === '/api/discussions' && req.method === 'GET') {
        const { listThreads, normalizeRecord } = await import('./discussions/store.mjs');
        const kind = url.searchParams.get('kind');
        const repo = url.searchParams.get('repo');
        const id = url.searchParams.get('id');
        let record = null;
        if (kind || repo || id) {
          const norm = normalizeRecord({ kind: kind || '', repo: repo || '', id: id || '' });
          if (!norm.ok) return sendJson(res, { error: norm.error, code: norm.code }, 400);
          record = norm.record;
        }
        const limitRaw = parseInt(url.searchParams.get('limit') || '100', 10);
        return sendJson(res, { threads: listThreads({ record, limit: Number.isFinite(limitRaw) ? limitRaw : 100 }) });
      }

      if (pathname === '/api/discussions' && req.method === 'POST') {
        const body = await readJson(req);
        const { createThread } = await import('./discussions/store.mjs');
        const r = createThread({ record: body.record, title: body.title, ask: body.ask, by: body.by });
        if (!r.ok) return sendJson(res, { error: r.error || 'could not open discussion', code: r.code || 'BAD_REQUEST' }, r.code === 'NOT_FOUND' ? 404 : 400);
        return sendJson(res, { ok: true, created: !!r.created, thread: r.thread });
      }

      const discussionMatch = pathname.match(/^\/api\/discussions\/([^/]+)\/(messages|resolve)$/);
      if (discussionMatch && req.method === 'POST') {
        let discId = '';
        try { discId = decodeURIComponent(discussionMatch[1]); } catch { discId = discussionMatch[1]; }
        if (!/^disc_[A-Za-z0-9-]{8,64}$/.test(discId)) return sendJson(res, { error: 'invalid discussion id', code: 'BAD_ID' }, 400);
        const body = await readJson(req);
        if (discussionMatch[2] === 'messages') {
          const { addMessage } = await import('./discussions/store.mjs');
          const by = body.by || (typeof body.agent === 'string' ? body.agent : undefined);
          const r = addMessage(discId, { body: body.body, by, agent: body.agent === true || typeof body.agent === 'string' });
          if (!r.ok) return sendJson(res, { error: r.error || 'comment failed', code: r.code || 'BAD_REQUEST' }, r.code === 'NOT_FOUND' ? 404 : r.code === 'THREAD_RESOLVED' ? 409 : 400);
          return sendJson(res, { ok: true, thread: r.thread });
        }
        const { resolveThread } = await import('./discussions/store.mjs');
        const r = resolveThread(discId, { resolution: body.resolution, by: body.by });
        if (!r.ok) return sendJson(res, { error: r.error || 'resolve failed', code: r.code || 'BAD_REQUEST' }, r.code === 'NOT_FOUND' ? 404 : 400);
        return sendJson(res, { ok: true, changed: !!r.changed, thread: r.thread });
      }

      // --- coordination event delivery safety (GROM-GR-147) ---
      if (pathname === '/api/coordination/deliveries' && req.method === 'GET') {
        const { listDeliveries } = await import('./coordination/events.mjs');
        const state = url.searchParams.get('state') || null;
        const source = url.searchParams.get('source') || null;
        const limitRaw = parseInt(url.searchParams.get('limit') || '100', 10);
        return sendJson(res, { deliveries: listDeliveries({ state, source, limit: Number.isFinite(limitRaw) ? limitRaw : 100 }) });
      }

      if (pathname === '/api/coordination/deliveries' && req.method === 'POST') {
        const body = await readJson(req);
        const { admitDelivery } = await import('./coordination/events.mjs');
        const r = admitDelivery({
          source: body.source,
          eventId: body.eventId,
          kind: body.kind,
          target: body.target,
          observed: body.observed,
          payload: body.payload,
        });
        if (!r.ok) {
          return sendJson(res, {
            error: r.error,
            code: r.code || 'BAD_DELIVERY',
            duplicate: !!r.duplicate,
            ...(r.delivery ? { delivery: r.delivery } : {}),
          }, r.code === 'EVENT_ID_CONFLICT' ? 409 : 400);
        }
        return sendJson(res, { ok: true, duplicate: !!r.duplicate, delivery: r.delivery });
      }

      const deliveryMatch = pathname.match(/^\/api\/coordination\/deliveries\/([^/]+)\/(guard|complete)$/);
      if (deliveryMatch && req.method === 'POST') {
        let delId = '';
        try { delId = decodeURIComponent(deliveryMatch[1]); } catch { delId = deliveryMatch[1]; }
        if (!/^evt_[A-Za-z0-9-]{8,64}$/.test(delId)) return sendJson(res, { error: 'invalid delivery id', code: 'BAD_ID' }, 400);
        const body = await readJson(req);
        if (deliveryMatch[2] === 'guard') {
          const { guardDelivery } = await import('./coordination/events.mjs');
          const r = guardDelivery(delId, {
            current: body.current || null,
            maxAgeMs: body.maxAgeMs == null ? null : Number(body.maxAgeMs),
          });
          if (!r.ok) {
            const status = r.code === 'NOT_FOUND' ? 404 : (r.code === 'STALE_EVENT' || r.code === 'DELIVERY_SETTLED') ? 409 : 400;
            return sendJson(res, {
              error: r.error || 'event is stale',
              code: r.code || 'STALE_EVENT',
              ...(r.reasons ? { reasons: r.reasons } : {}),
              ...(r.delivery ? { delivery: r.delivery } : {}),
            }, status);
          }
          return sendJson(res, { ok: true, fresh: true, delivery: r.delivery });
        }
        const { completeDelivery } = await import('./coordination/events.mjs');
        const r = completeDelivery(delId, {
          state: body.state || 'handled',
          result: body.result ?? null,
          reason: body.reason ?? null,
        });
        if (!r.ok) {
          return sendJson(res, { error: r.error || 'complete failed', code: r.code || 'BAD_REQUEST' }, r.code === 'NOT_FOUND' ? 404 : 400);
        }
        return sendJson(res, { ok: true, changed: !!r.changed, delivery: r.delivery });
      }

      if (pathname.startsWith('/api/repos/') && pathname.endsWith('/branches') && req.method === 'GET') {
        // GET /api/repos/:owner/:repo/branches — picker data (local git or API fallback)
        const inner = decodeURIComponent(pathname.slice('/api/repos/'.length, -'/branches'.length));
        const repo = inner.replace(/\/$/, '');
        if (!repo || repo.includes('..')) return sendJson(res, { error: 'bad path, expected /api/repos/:owner/:repo/branches', code: 'BAD_PATH' }, 400);
        try {
          const data = await fetchBranchesForRepo(repo);
          return sendJson(res, data);
        } catch (e) {
          if (e.code === 'UNKNOWN_REPO') return sendJson(res, { error: e.message, code: e.code }, 400);
          if (e.code === 'UNKNOWN_HOST') return sendJson(res, { error: e.message, code: e.code }, 400);
          return sendJson(res, { error: stripCreateHtml(e.message).slice(0, 500) || 'branch list failed', code: 'PROVIDER_ERROR' }, e.status || 500);
        }
      }

      if (pathname.startsWith('/api/repos/') && pathname.endsWith('/push') && req.method === 'POST') {
        // POST /api/repos/:owner/:repo/push {branch} — the create modal's
        // "push it first" button. Reuses the branch list so the name is
        // validated against real refs before it reaches git, and only a
        // checkout (`source: 'local'`) has anything to push from.
        const inner = decodeURIComponent(pathname.slice('/api/repos/'.length, -'/push'.length));
        const repo = inner.replace(/\/$/, '');
        if (!repo || repo.includes('..')) return sendJson(res, { error: 'bad path, expected /api/repos/:owner/:repo/push', code: 'BAD_PATH' }, 400);
        const body = await readJson(req);
        if (!String(body.branch || '').trim()) return sendJson(res, { error: 'branch is required', code: 'BAD_ARGS' }, 400);
        try {
          const { assertPushableBranch, pushBranch } = await import('./git/branches.mjs');
          // name shape first — a malformed ref never earns a fetch
          const branch = assertPushableBranch(body.branch);
          const data = await fetchBranchesForRepo(repo, { awaitFetch: true });
          if (data.source !== 'local' || !data.path) return sendJson(res, { error: `${repo} has no local checkout to push from`, code: 'NO_CHECKOUT' }, 400);
          const entry = (data.branches || []).find((b) => b.name === branch);
          if (!entry) return sendJson(res, { error: `unknown branch "${branch}" in ${repo}`, code: 'BRANCH_NOT_FOUND', defaultBranch: data.defaultBranch }, 400);
          const out = await pushBranch(data.path, branch);
          return sendJson(res, { ok: true, repo, branch, pushed: true, output: out.stdout.slice(0, 300) });
        } catch (e) {
          if (e.code === 'UNKNOWN_REPO' || e.code === 'UNKNOWN_HOST' || e.code === 'BAD_BRANCH' || e.code === 'BRANCH_NOT_FOUND') return sendJson(res, { error: e.message, code: e.code, ...(e.defaultBranch ? { defaultBranch: e.defaultBranch } : {}) }, 400);
          if (e.code === 'PUSH_FAILED') return sendJson(res, { error: stripCreateHtml(e.stderr || e.message).slice(0, 500) || 'push failed', code: 'PUSH_FAILED' }, 502);
          return sendJson(res, { error: stripCreateHtml(e.message).slice(0, 500) || 'push failed', code: 'PROVIDER_ERROR' }, e.status || 500);
        }
      }

      if (pathname.startsWith('/api/repos/') && pathname.endsWith('/branch') && req.method === 'GET') {
        // GET /api/repos/:owner/:repo/branch?head=&base= — Missing-card drawer
        // context: commits + files + diff of head vs base. Local checkout only.
        // Helpers never throw, so unknown refs degrade to empty lists, not 500s.
        const inner = decodeURIComponent(pathname.slice('/api/repos/'.length, -'/branch'.length));
        const repo = inner.replace(/\/$/, '');
        if (!repo || repo.includes('..')) return sendJson(res, { error: 'bad path, expected /api/repos/:owner/:repo/branch', code: 'BAD_PATH' }, 400);
        const head = (url.searchParams.get('head') || '').trim();
        const base = (url.searchParams.get('base') || '').trim();
        if (!head || !base) return sendJson(res, { error: 'head and base are required', code: 'BAD_ARGS' }, 400);
        if (head === base) return sendJson(res, { error: 'head and base must differ', code: 'BAD_ARGS' }, 400);
        try {
          const config = ensureDefaultConfig();
          const repoPath = await resolveRepoCheckout(repo, config);
          if (!repoPath) return sendJson(res, { error: `${repo} has no local checkout`, code: 'NO_CHECKOUT' }, 400);
          const { assertPushableBranch, getBranchCommits, getBranchNumstat, getBranchDiff } = await import('./git/branches.mjs');
          // name shape first — a malformed ref never reaches git
          assertPushableBranch(head);
          assertPushableBranch(base);
          const [commitsRaw, files, { diff, truncated }] = await Promise.all([
            getBranchCommits(repoPath, base, head),
            getBranchNumstat(repoPath, base, head),
            getBranchDiff(repoPath, base, head),
          ]);
          const commits = String(commitsRaw || '').split('\n').map((l) => l.trim()).filter(Boolean);
          const insertions = (files || []).reduce((n, f) => n + (f.adds || 0), 0);
          const deletions = (files || []).reduce((n, f) => n + (f.dels || 0), 0);
          return sendJson(res, { ok: true, repo, head, base, commits, files, insertions, deletions, diff, truncated });
        } catch (e) {
          if (e.code === 'BAD_BRANCH') return sendJson(res, { error: e.message, code: e.code }, 400);
          return sendJson(res, { error: stripCreateHtml(e.message).slice(0, 500) || 'branch context failed', code: e.code || 'PROVIDER_ERROR' }, e.status || 500);
        }
      }

  if (pathname === '/api/tags' && req.method === 'GET') {
    // GET /api/tags?repo= - tag list (newest first) + semver suggestion +
    // origin/<default> head for the tag form. Local checkout only.
    const repo = (url.searchParams.get('repo') || '').trim();
    if (!repo || repo.includes('..')) return sendJson(res, { error: 'repo is required', code: 'BAD_ARGS' }, 400);
    try {
      const config = ensureDefaultConfig();
      const repoPath = await resolveRepoCheckout(repo, config);
      if (!repoPath) return sendJson(res, { error: `${repo} has no local checkout`, code: 'NO_CHECKOUT' }, 400);
      const tags = await import('./git/tags.mjs');
      const { listTags, listTagNames, suggestNextTag, getTagHead, tagShas } = tags;
      const { getDefaultBranch } = await import('./git/branches.mjs');
      const names = await listTagNames(repoPath).catch(() => []);
      const listed = await listTags(repoPath).catch(() => []);
      let shas = {};
      try { shas = await tagShas(repoPath); } catch {}
      let head = null;
      try {
        head = await getTagHead(repoPath, { getDefaultBranch });
      } catch {}
      const withShas = listed.map((t) => ({ ...t, sha: shas[t.name] || null }));
      return sendJson(res, { ok: true, repo, tags: withShas, suggestion: suggestNextTag(names), head });
    } catch (e) {
      return sendJson(res, { error: e.message || 'tags failed', code: e.code || 'PROVIDER_ERROR' }, e.status || 500);
    }
  }

  if (pathname === '/api/tags' && req.method === 'POST') {
    // POST /api/tags {repo, name, sha} - create annotated tag + push it.
    // The sha is pinned by the client (resolved when the form opened), so
    // a moved origin/main between open and confirm can't retarget the tag.
    const body = await readJson(req);
    const repo = String(body.repo || '').trim();
    if (!repo || repo.includes('..')) return sendJson(res, { error: 'repo is required', code: 'BAD_ARGS' }, 400);
    try {
      const config = ensureDefaultConfig();
      const repoPath = await resolveRepoCheckout(repo, config);
      if (!repoPath) return sendJson(res, { error: `${repo} has no local checkout to tag from`, code: 'NO_CHECKOUT' }, 400);
      const { assertTagName, createTag, pushTag } = await import('./git/tags.mjs');
      const name = assertTagName(body.name);
      const sha = String(body.sha || '').trim();
      if (!sha) return sendJson(res, { error: 'sha is required', code: 'BAD_ARGS' }, 400);
      const created = await createTag(repoPath, name, sha);
      try {
        await pushTag(repoPath, created.tag);
      } catch (e) {
        const cleanup = `git tag -d ${created.tag}`;
        if (e.code === 'TAG_EXISTS') return sendJson(res, { ok: false, error: e.message, code: 'TAG_EXISTS', tag: created.tag, tagCreated: true, remote: true, cleanup }, 409);
        if (e.code === 'TAG_AUTH') return sendJson(res, { ok: false, error: e.message, code: 'TAG_AUTH', tag: created.tag, tagCreated: true, cleanup }, 502);
        return sendJson(res, { ok: false, error: e.message || 'push failed', code: e.code || 'TAG_PUSH_FAILED', tag: created.tag, tagCreated: true, cleanup }, 500);
      }
      return sendJson(res, { ok: true, repo, tag: created.tag, sha: created.sha, pushed: true, reused: !!created.reused });
    } catch (e) {
      if (e.code === 'BAD_NAME' || e.code === 'BAD_SHA' || e.code === 'BAD_ARGS') return sendJson(res, { error: e.message, code: e.code }, 400);
      if (e.code === 'TAG_EXISTS') return sendJson(res, { error: e.message, code: 'TAG_EXISTS', tag: e.tag }, 409);
      return sendJson(res, { error: e.message || 'tag failed', code: e.code || 'PROVIDER_ERROR' }, e.status || 500);
    }
  }

  if (pathname.startsWith('/api/repos/') && pathname.endsWith('/file') && req.method === 'GET') {
// GET /api/repos/:owner/:repo/file?path=&line= — read-only source for
// the in-app file view. Local checkout only; API-only repos get
// NO_CHECKOUT and the client falls back to a GitHub blob link.
const inner = decodeURIComponent(pathname.slice('/api/repos/'.length, -'/file'.length));
const repo = inner.replace(/\/$/, '');
if (!repo || repo.includes('..')) return sendJson(res, { error: 'bad path, expected /api/repos/:owner/:repo/file', code: 'BAD_PATH' }, 400);
const rel = url.searchParams.get('path') || '';
const lineRaw = url.searchParams.get('line') || '';
const line = /^\d+$/.test(lineRaw) ? Math.min(Math.max(parseInt(lineRaw, 10), 1), 1000000) : null;
try {
  const repoPath = await resolveRepoCheckout(repo, ensureDefaultConfig());
  if (!repoPath) return sendJson(res, { error: `${repo} has no local checkout`, code: 'NO_CHECKOUT', repo, path: rel, line }, 400);
  const relative = assertRepoRelPath(repoPath, rel);
  const abs = path.join(repoPath, relative);
  let st;
  try {
      st = fs.statSync(abs);
  } catch {
      return sendJson(res, { error: `not found: ${relative}`, code: 'NOT_FOUND', repo, path: relative, line }, 404);
  }
  if (!st.isFile()) return sendJson(res, { error: `not a file: ${relative}`, code: 'NOT_FOUND', repo, path: relative, line }, 404);
  const CAP = 500 * 1024;
  const full = st.size > CAP;
  const buf = Buffer.alloc(Math.min(st.size, CAP));
  const fd = fs.openSync(abs, 'r');
  try {
      fs.readSync(fd, buf, 0, buf.length, 0);
  } finally {
      fs.closeSync(fd);
  }
  // binary sniff on the head — null byte means not text
  if (buf.slice(0, 8192).includes(0)) return sendJson(res, { error: `${relative} is binary`, code: 'BINARY', repo, path: relative, line }, 415);
  const content = buf.toString('utf8');
  const totalLines = full ? null : content.split('\n').length;
  let defaultBranch = null;
  try {
      const { getDefaultBranch } = await import('./git/branches.mjs');
      defaultBranch = (await getDefaultBranch(repoPath)).name || null;
  } catch {}
  // onDefaultBranch: does this path exist on the default branch?
  // Uncommitted worktree files (the usual case when browsing fresh
  // scan findings) 404 on `blob/<default>/…` — the client then links
  // the repo root instead. Local refs may lag the remote; a stale
  // false only costs one extra click, never a 404.
  let onDefaultBranch = null;
  if (defaultBranch) {
      try {
        const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-tree', defaultBranch, '--', relative], { timeout: 5000 });
        onDefaultBranch = String(stdout || '').trim().length > 0;
      } catch { onDefaultBranch = null; }
  }
  return sendJson(res, { repo, path: relative, line, content, totalLines, truncated: full, size: st.size, defaultBranch, onDefaultBranch, root: repoPath });
} catch (e) {
  if (e.code === 'BAD_PATH') return sendJson(res, { error: e.message, code: 'BAD_PATH' }, 400);
  return sendJson(res, { error: stripCreateHtml(e.message).slice(0, 500) || 'file read failed', code: 'PROVIDER_ERROR' }, e.status || 500);
}
	  }

	  if (pathname === '/api/open-in-editor' && req.method === 'POST') {
		// POST /api/open-in-editor {repo, path, line, editor} — run the user's
		// editor on the server host via an allowlisted argv (never a shell).
		const EDITORS = {
		  vscode: { label: 'VS Code', cmd: 'code', args: ['-g', '{abs}:{line}'] },
		  cursor: { label: 'Cursor', cmd: 'cursor', args: ['-g', '{abs}:{line}'] },
		  zed: { label: 'Zed', cmd: 'zed', args: ['{abs}:{line}'] },
		  sublime: { label: 'Sublime', cmd: 'subl', args: ['{abs}:{line}'] },
		  webstorm: { label: 'WebStorm', cmd: 'webstorm', args: ['{abs}:{line}'] },
		};
		const body = await readJson(req).catch(() => ({}));
		const repo = String(body.repo || '');
		const editor = String(body.editor || '');
		const entry = EDITORS[editor];
		if (!repo || repo.includes('..')) return sendJson(res, { error: 'repo is required', code: 'BAD_ARGS' }, 400);
		if (!entry) return sendJson(res, { error: `unknown editor "${editor.slice(0, 40)}"`, code: 'EDITOR_UNKNOWN', editors: Object.keys(EDITORS) }, 400);
		try {
		  const repoPath = await resolveRepoCheckout(repo, ensureDefaultConfig());
		  if (!repoPath) return sendJson(res, { error: `${repo} has no local checkout`, code: 'NO_CHECKOUT' }, 400);
		  const relative = assertRepoRelPath(repoPath, body.path);
		  const lineNum = /^\d+$/.test(String(body.line ?? '')) ? Math.min(Math.max(parseInt(body.line, 10), 1), 1000000) : 1;
		  const abs = path.join(repoPath, relative);
		  if (!fs.existsSync(abs)) return sendJson(res, { error: `not found: ${relative}`, code: 'NOT_FOUND' }, 404);
		  const args = entry.args.map((a) => a.replace('{abs}', abs).replace('{line}', String(lineNum)));
		  try {
			await execFileAsync(entry.cmd, args, { timeout: 5000 });
		  } catch (e) {
			if (e.code === 'ENOENT') return sendJson(res, { error: `"${entry.cmd}" not found on PATH — install the ${entry.label} CLI first`, code: 'EDITOR_NOT_FOUND', editor }, 502);
			return sendJson(res, { error: stripCreateHtml(e.stderr || e.message).slice(0, 500) || 'editor launch failed', code: 'EDITOR_FAILED', editor }, 502);
		  }
		  return sendJson(res, { ok: true, repo, path: relative, line: lineNum, editor });
		} catch (e) {
		  if (e.code === 'BAD_PATH') return sendJson(res, { error: e.message, code: 'BAD_PATH' }, 400);
		  return sendJson(res, { error: stripCreateHtml(e.message).slice(0, 500) || 'editor launch failed', code: 'PROVIDER_ERROR' }, e.status || 500);
		}
	  }

      if (pathname === '/api/prs/create' && req.method === 'POST') {
        // POST /api/prs/create {repo, head, base, title, body?, draft?} — dashboard PR creation
        const body = await readJson(req);
        const repo = String(body.repo || '').trim();
        const head = String(body.head || '').trim();
        const base = String(body.base || '').trim();
        const title = String(body.title || '').trim();
        const prBody = body.body != null ? String(body.body) : '';
        const draft = !!body.draft;
        if (!repo || !head || !base || !title) return sendJson(res, { error: 'repo, head, base, and title are required', code: 'BAD_ARGS' }, 400);
        if (title.length > 240) return sendJson(res, { error: 'title must be 1..240 chars', code: 'BAD_TITLE' }, 400);
        if (head === base) return sendJson(res, { error: `head and base must differ (both are "${head}")`, code: 'BAD_HEAD' }, 400);
        try {
          // awaitFetch: branch validation must see fully-fresh refs (the GET
          // path returns current refs immediately and lets a slow fetch
          // converge in background; creation must not 400 on a real branch).
          const data = await fetchBranchesForRepo(repo, { awaitFetch: true });
          assertBranchUsable(data, head, base);
          // Block a create that GitHub would reject with "No commits between"
          // — the banner now filters these via aheadOfBase, but the modal must
          // also block (and a stale cache could still try). Use the live
          // isAhead check against the requested base, not just the cached
          // default-branch ahead flag.
          if (data.source === 'local' && data.path) {
            try {
              const { isAheadOfBase } = await import('./git/branches.mjs');
              const ahead = await isAheadOfBase(data.path, head, base);
              if (ahead === false) {
                return sendJson(res, { error: `${head} has no commits ahead of ${base} — nothing to compare (already merged or no changes)`, code: 'NO_CHANGES' }, 400);
              }
            } catch {}
          } else {
            const headMeta = (data.branches || []).find((b) => b.name === head);
            if (headMeta && headMeta.aheadOfBase === false) {
              return sendJson(res, { error: `${head} has no commits ahead of ${base} — nothing to compare`, code: 'NO_CHANGES' }, 400);
            }
          }
          // provider comes from the same resolution the branch list used —
          // no second scanRoots traversal via resolveScmForRepo.
          const scmName = data.scm || 'github';
          const provider = getScmProvider(scmName, { config: ensureDefaultConfig(), repo, path: data.path || null });
          if (typeof provider.createPR !== 'function') return sendJson(res, { error: `${scmName} provider does not implement createPR`, code: 'NOT_IMPLEMENTED' }, 500);
          let created;
          try {
            created = await provider.createPR(repo, { head, base, title, body: prBody || undefined, draft }, { config: ensureDefaultConfig() });
          } catch (e) {
            if (e.code === 'ALREADY_EXISTS') return sendJson(res, { error: e.message, code: 'ALREADY_EXISTS', existingUrl: e.existingUrl || null, existingNumber: e.existingNumber ?? null }, 409);
            if (e.code === 'PROVIDER_MISSING') return sendJson(res, { error: e.message, code: 'PROVIDER_MISSING' }, 500);
            if (e.code === 'UNKNOWN_HOST') return sendJson(res, { error: e.message, code: 'UNKNOWN_HOST' }, 400);
            return sendJson(res, { error: stripCreateHtml(e.stderr || e.message).slice(0, 800) || 'create failed', code: 'PROVIDER_ERROR' }, 500);
          }
          // Agent claim follows the work: a new PR that closes/links an
          // agent-claimed in_progress issue moves it to in_review (claim
          // cleared). Fail-open — never turns a 201 into a 500.
          try {
            const { releaseAgentClaimForBug } = await import('./issues/pr-link.mjs');
            let linkedId = null;
            try {
              const probe = { body: prBody || '', number: created.number ?? null };
              linkedId = typeof provider.prLinkedBugId === 'function'
                ? provider.prLinkedBugId(probe, { config: ensureDefaultConfig(), repo })
                : null;
            } catch {}
            if (linkedId) await releaseAgentClaimForBug(repo, linkedId, { config: ensureDefaultConfig() });
          } catch {}
          // GROM-44: creation watcher — fire-and-forget, never turns 201 into 500.
          // Looks up risk (scan finding for fix/scan-* heads, else PR view) and
          // queues auto-merge when at/below threshold. Future non-scan PRs reuse this.
          try {
            const createdNum = created.number ?? null;
            const createdHead = created.headRefName || head;
            if (createdNum != null) {
              setImmediate(async () => {
                try {
                  const { maybeAutoMergeByRisk } = await import('./tasks/handlers/merge.mjs');
                  const cfg = ensureDefaultConfig();
                  let risk = null;
                  let full = null;
                  try {
                    if (String(createdHead).startsWith('fix/scan-') || String(createdHead).startsWith('scan-')) {
                      const fid = String(createdHead).startsWith('fix/') ? String(createdHead).slice(4) : String(createdHead);
                      try {
                        const { readFindings } = await import('./scan/store.mjs');
                        const f = (readFindings(repo) || []).find((x) => x.id === fid);
                        if (f?.risk) risk = f.risk;
                      } catch {}
                    }
                  } catch {}
                  try {
                    const view = await provider.getPR(repo, String(createdNum));
                    full = Array.isArray(view) ? view[0] : view;
                    if (!risk && full?.risk) risk = full.risk;
                  } catch {}
                  const prForGate = { ...(full && typeof full === 'object' ? full : {}), number: createdNum, headRefName: createdHead, isDraft: full?.isDraft ?? !!created.isDraft, risk };
                  await maybeAutoMergeByRisk(repo, prForGate, cfg, { provider });
                } catch {}
              });
            }
          } catch {}
          return sendJson(res, { ok: true, repo, scm: scmName, pr: { number: created.number ?? null, url: created.url || null, title: created.title || title, headRefName: created.headRefName || head, baseRefName: created.baseRefName || base, isDraft: !!created.isDraft, ...(created.warning ? { warning: created.warning } : {}) } }, 201);
        } catch (e) {
          if (e.code === 'UNKNOWN_REPO' || e.code === 'BRANCH_NOT_FOUND') return sendJson(res, { error: e.message, code: e.code, ...(e.defaultBranch ? { defaultBranch: e.defaultBranch } : {}) }, 400);
          if (e.code === 'UNKNOWN_HOST') return sendJson(res, { error: e.message, code: e.code }, 400);
          return sendJson(res, { error: stripCreateHtml(e.message).slice(0, 500) || 'create failed', code: 'PROVIDER_ERROR' }, e.status || 500);
        }
      }

      if (pathname === '/api/prs/generate' && req.method === 'POST') {
        // POST /api/prs/generate {repo, head, base} — one-shot title/body draft.
        // Stateless: validates against the fresh branch list (same as create),
        // collects cheap local context, runs the repo's agent once (60s), and
        // returns {title, body} for the user to edit before Create.
        const body = await readJson(req);
        const repo = String(body.repo || '').trim();
        const head = String(body.head || '').trim();
        const base = String(body.base || '').trim();
        if (!repo || !head || !base) return sendJson(res, { error: 'repo, head, and base are required', code: 'BAD_ARGS' }, 400);
        if (head === base) return sendJson(res, { error: `head and base must differ (both are "${head}")`, code: 'BAD_HEAD' }, 400);
        try {
          const data = await fetchBranchesForRepo(repo, { awaitFetch: true });
          assertBranchUsable(data, head, base);
          const config = ensureDefaultConfig();
          const repoPath = data.source === 'local' && data.path ? data.path : null;
          // prefetch=1 warms the git-context cache (no model call) so the
          // later Generate click skips collect. Agent-agnostic.
          if (body.prefetch) {
            const { collectPrGenContext } = await import('./pr-generate.mjs');
            const ctx = await collectPrGenContext({ repoPath, base, head, repo });
            const lines = String(ctx.log || '')
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean);
            const statLines = String(ctx.stat || '')
              .split('\n')
              .map((l) => l.trim())
              .filter(Boolean);
            const trimWord = (s, n) => {
              const t = String(s || '');
              if (t.length <= n) return t;
              const cut = t.slice(0, n);
              const sp = cut.lastIndexOf(' ');
              return (sp > n / 2 ? cut.slice(0, sp) : cut) + '…';
            };
            const files = statLines.length
              ? statLines.slice(0, -1).slice(0, 5)
              : [];
            return sendJson(res, {
              ok: true,
              prefetched: true,
              preview: {
                count: lines.length,
                subjects: lines.slice(0, 5),
                statLines: files,
                statSummary: statLines.length
                  ? trimWord(statLines[statLines.length - 1], 160)
                  : '',
              },
            });
          }
          const { runPrGen } = await import('./pr-generate.mjs');
          const out = await runPrGen({ repo, head, base, repoPath, config });
          return sendJson(res, { title: out.title, body: out.body, truncated: out.truncated, autoCloses: out.autoCloses, cached: !!out.cached, timings: out.timings });
        } catch (e) {
          if (e.code === 'UNKNOWN_REPO' || e.code === 'BRANCH_NOT_FOUND' || e.code === 'BAD_HEAD') return sendJson(res, { error: e.message, code: e.code, ...(e.defaultBranch ? { defaultBranch: e.defaultBranch } : {}) }, 400);
          if (e.code === 'UNKNOWN_HOST') return sendJson(res, { error: e.message, code: e.code }, 400);
          if (e.code === 'PR_GEN_TIMEOUT') return sendJson(res, { error: 'generation timed out — the model took too long, retry', code: 'TIMEOUT' }, 504);
          if (e.code === 'APPLE_FM_TIMEOUT') return sendJson(res, { error: 'generation timed out — apple-fm took too long, retry', code: 'TIMEOUT' }, 504);
          if (String(e.code || '').startsWith('APPLE_FM_')) return sendJson(res, { error: String(e.message || 'apple-fm failed').slice(0, 800), code: e.code }, e.code === 'APPLE_FM_UNAVAILABLE' ? 503 : 500);
          const msg = String(e.message || '');
          if (e.code === 'PROVIDER_MISSING' || /requires (bb|glab) CLI|not found on PATH|ENOENT/i.test(msg)) {
            return sendJson(res, { error: `${msg.slice(0, 400) || 'agent provider missing'} — install the configured agent CLI`, code: 'PROVIDER_MISSING' }, 500);
          }
          if (/agent returned (empty output|non-JSON|unusable title)/i.test(msg)) return sendJson(res, { error: msg.slice(0, 800), code: 'PARSE_ERROR' }, 500);
          return sendJson(res, { error: stripCreateHtml(msg).slice(0, 800) || 'generate failed', code: 'PROVIDER_ERROR' }, 500);
        }
      }

      if (pathname === '/api/issues/generate' && req.method === 'POST') {
        // POST /api/issues/generate {repo, title} — one-shot body draft.
        const body = await readJson(req);
        const repo = String(body.repo || '').trim();
        const title = String(body.title || '').trim();
        if (!repo || !title) return sendJson(res, { error: 'repo and title are required', code: 'BAD_ARGS' }, 400);
        try {
          const config = ensureDefaultConfig();
          let repoPath = config.repos?.[repo]?.path || null;
          if (repoPath && repoPath.startsWith('~')) repoPath = repoPath.replace(/^~/, process.env.HOME || '');
          const { runIssueGen } = await import('./pr-generate.mjs');
          const out = await runIssueGen({ repo, title, repoPath, config });
          return sendJson(res, { body: out.body, cached: !!out.cached, timings: out.timings });
        } catch (e) {
          if (e.code === 'PR_GEN_TIMEOUT') return sendJson(res, { error: 'generation timed out — the model took too long, retry', code: 'TIMEOUT' }, 504);
          if (e.code === 'APPLE_FM_TIMEOUT') return sendJson(res, { error: 'generation timed out — apple-fm took too long, retry', code: 'TIMEOUT' }, 504);
          if (String(e.code || '').startsWith('APPLE_FM_')) return sendJson(res, { error: String(e.message || 'apple-fm failed').slice(0, 800), code: e.code }, e.code === 'APPLE_FM_UNAVAILABLE' ? 503 : 500);
          const msg = String(e.message || '');
          if (e.code === 'PROVIDER_MISSING' || /not found on PATH|ENOENT/i.test(msg)) {
            return sendJson(res, { error: `${msg.slice(0, 400) || 'agent provider missing'} — install the configured agent CLI`, code: 'PROVIDER_MISSING' }, 500);
          }
          return sendJson(res, { error: stripCreateHtml(msg).slice(0, 800) || 'generate failed', code: 'PROVIDER_ERROR' }, 500);
        }
      }

      if (pathname === '/api/templates/pr' || pathname === '/api/templates/issues') {
        const kind = pathname.endsWith('/pr') ? 'pr' : 'issues';
        const { TEMPLATE_MAX_CHARS } = await import('./templates.mjs');
        if (req.method === 'GET') {
          const { getPrTemplate, getIssueTemplate, DEFAULT_PR_TEMPLATE, DEFAULT_ISSUES_TEMPLATE } = await import('./templates.mjs');
          const { getGlobalInstructions } = await import('./instructions.mjs');
          const content = kind === 'pr' ? getPrTemplate() : getIssueTemplate();
          const defaultContent = kind === 'pr' ? DEFAULT_PR_TEMPLATE : DEFAULT_ISSUES_TEMPLATE;
          return sendJson(res, { content, defaultContent, instructions: getGlobalInstructions(kind) });
        }
        if (req.method === 'PUT') {
          const body = await readJson(req);
          const hasContent = body.content !== undefined;
          const hasInstructions = body.instructions !== undefined;
          if (!hasContent && !hasInstructions) return sendJson(res, { error: 'content or instructions must be a string', code: 'BAD_ARGS' }, 400);
          if (hasContent && typeof body.content !== 'string') return sendJson(res, { error: 'content must be a string', code: 'BAD_ARGS' }, 400);
          if (hasInstructions && typeof body.instructions !== 'string') return sendJson(res, { error: 'instructions must be a string', code: 'BAD_ARGS' }, 400);
          if (hasContent && body.content.length > TEMPLATE_MAX_CHARS) return sendJson(res, { error: `content too large (max ${TEMPLATE_MAX_CHARS} chars)`, code: 'CONTENT_TOO_LARGE' }, 400);
          try {
            if (hasContent) {
              const { savePrTemplate, saveIssueTemplate } = await import('./templates.mjs');
              if (kind === 'pr') savePrTemplate(body.content);
              else saveIssueTemplate(body.content);
            }
            if (hasInstructions) {
              const { saveGlobalInstructions } = await import('./instructions.mjs');
              saveGlobalInstructions(kind, body.instructions);
            }
          } catch (e) {
            if (e?.code === 'CONTENT_TOO_LARGE') return sendJson(res, { error: e.message, code: e.code }, 400);
            throw e;
          }
          return sendJson(res, { ok: true });
        }
      }

      if (pathname.startsWith('/api/repos/') && req.method === 'GET') {
        // /api/repos/:owner/:repo  -> repo = owner/repo (contains slash)
        const repo = decodeURIComponent(pathname.slice('/api/repos/'.length));
        const live = await startOverviewBuild();
        const found = live.repos.find(r => r.repo === repo);
        if (!found) return sendJson(res, { error: `repo ${repo} not found` }, 404);
        return sendJson(res, found);
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/diff') && req.method === 'GET') {
        // /api/prs/:owner/:repo/:n/diff  -> tricky: repo has slash, pr number after
        // pattern: /api/prs/<owner>/<repo>/<n>/diff
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'diff']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/diff' }, 400);
        const owner = parts[3], repo = parts[4], n = parts[5];
        const full = `${owner}/${repo}`;
        try {
          const { provider } = await resolveScmForRepo(full);
          const diff = await provider.diffPR(full, n);
          if (typeof diff !== 'string') throw Object.assign(new Error(`${provider.name} provider returned no diff`), { code: 'PROVIDER_ERROR' });
          // truncate check
          if (diff.length > 500 * 1024) {
            const trunc = diff.slice(0, 500 * 1024) + `\n\n[truncated — >500KB, view on ${provider.name}]`;
            return sendText(res, trunc, 'text/plain');
          }
          return sendText(res, diff, 'text/plain');
        } catch (e) {
          if (e.code === 'DIFF_TOO_LARGE') return sendJson(res, { error: e.message, code: 'DIFF_TOO_LARGE' }, 502);
          const msg = String((e.stderr || e.message || String(e))).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 800) || 'diff failed';
          return sendJson(res, { error: msg, code: 'PROVIDER_ERROR' }, 500);
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/ready') && req.method === 'POST') {
        // POST /api/prs/:owner/:repo/:n/ready — mark draft PR ready for review
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'ready']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/ready' }, 400);
        const owner = parts[3], repoPart = parts[4], n = parts[5];
        const full = `${owner}/${repoPart}`;
        try {
          const { provider: readyScm } = await resolveScmForRepo(full);
          if (readyScm.name !== 'github') return sendJson(res, { error: `mark ready is GitHub-only (repo ${full} uses ${readyScm.name})`, code: 'GITHUB_ONLY' }, 400);
          const { ghPrReady } = await import('./github.mjs');
          const prBefore = await (await import('./github.mjs')).ghPrView(full, n);
          if (!prBefore.isDraft) return sendJson(res, { ok: true, alreadyReady: true, message: `PR #${n} is already ready for review` });
          const result = await ghPrReady(full, n);
          // verify
          const prAfter = await (await import('./github.mjs')).ghPrView(full, n);
          return sendJson(res, { ok: true, alreadyReady: false, isDraft: !!prAfter.isDraft, result });
        } catch (e) {
          const out = (e.stdout || '').toString();
          const errStr = (e.stderr || '').toString();
          const raw = (out + '\n' + errStr).trim() || e.message || String(e);
          const friendly = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200) || 'Mark ready failed';
          return sendJson(res, { error: friendly, raw: raw.slice(0, 3000) }, 500);
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/auto-merge') && req.method === 'POST') {
        // POST /api/prs/:owner/:repo/:n/auto-merge — cancel a queued auto-merge (provider-aware)
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'auto-merge']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/auto-merge' }, 400);
        const owner = parts[3], repoPart = parts[4], n = parts[5];
        const full = `${owner}/${repoPart}`;
        try {
          const { provider: autoScm } = await resolveScmForRepo(full);
          if (typeof autoScm.disableAutoMerge !== 'function') return sendJson(res, { error: 'auto-merge cancel not supported by this provider', code: 'NOT_IMPLEMENTED' }, 501);
          try {
            const result = await autoScm.disableAutoMerge(full, n);
            return sendJson(res, { ok: true, scm: autoScm.name, ...result });
          } catch (ce) {
            if (ce?.code === 'AUTO_MERGE_UNSUPPORTED') return sendJson(res, { error: ce.message, code: 'AUTO_MERGE_UNSUPPORTED' }, 400);
            throw ce;
          }
        } catch (e) {
          const out = (e.stdout || '').toString();
          const errStr = (e.stderr || '').toString();
          const raw = (out + '\n' + errStr).trim() || e.message || String(e);
          const friendly = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200) || 'Disable auto-merge failed';
          return sendJson(res, { error: friendly, raw: raw.slice(0, 3000) }, 500);
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/recheck') && req.method === 'POST') {
        // POST /api/prs/:owner/:repo/:n/recheck — re-run the failed checks (provider-aware)
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'recheck']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/recheck' }, 400);
        const owner = parts[3], repoPart = parts[4], n = parts[5];
        const full = `${owner}/${repoPart}`;
        try {
          const { provider: rcScm } = await resolveScmForRepo(full);
          const { runRecheck } = await import('./pr-recheck.mjs');
          try {
            const result = await runRecheck(rcScm, full, n);
            return sendJson(res, { ok: true, scm: rcScm.name, ...result });
          } catch (ce) {
            if (ce?.code === 'RECHECK_UNSUPPORTED') return sendJson(res, { error: ce.message, code: 'RECHECK_UNSUPPORTED' }, 400);
            if (ce?.code === 'NO_RUN') return sendJson(res, { error: ce.message, code: 'NO_RUN' }, 404);
            throw ce;
          }
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname.startsWith('/api/prs/') && req.method === 'GET') {
        // /api/prs/:owner/:repo/:n  -> PR view (state, checks, etc)
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n]
        if (parts.length === 6) {
          const owner = parts[3], repo = parts[4], n = parts[5];
          const full = `${owner}/${repo}`;
          try {
            const { provider, config: scmConfig } = await resolveScmForRepo(full);
            const pr = await provider.getPR(full, n);
            const v = Array.isArray(pr) ? pr[0] : pr;
            const { prLinkedBugId, prLinkedIssueIds } = await import('./scm/base.mjs');
            const linkOpts = { config: scmConfig, repo: full };
            if (v && typeof v === 'object') {
              try {
                if (!v.ci) {
                  if (typeof provider.deriveCi === 'function') v.ci = provider.deriveCi(v.statusCheckRollup);
                  else {
                    const { deriveCi } = await import('./scm/github.mjs');
                    v.ci = deriveCi(v.statusCheckRollup);
                  }
                }
              } catch {}
              try { v.linkedIssueIds = prLinkedIssueIds(v, provider); } catch {}
              try { v.linkedBugId = v.detailBugId || prLinkedBugId(v, provider, linkOpts); } catch {}
              try { v.branch = v.branch || v.headRefName; } catch {}
              try {
                const { getRecheckAvailable } = await import('./pr-recheck.mjs');
                v.recheckAvailable = await getRecheckAvailable(provider);
              } catch { v.recheckAvailable = false; }
              try {
                const { loadState } = await import('./state.mjs');
                const ad = loadState().approvals?.[`${full}#${n}`] || null;
                v.approvalDecision = ad ? { ...ad, stale: isApprovalDecisionStale(ad, v) } : null;
              } catch {}
            }
            return sendJson(res, v || pr);
          } catch (e) {
            return sendJson(res, { error: e.message||String(e) }, 404);
          }
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/comments') && req.method === 'POST') {
        // /api/prs/:owner/:repo/:n/comments — compose (write side of the timeline)
        const parts = pathname.split('/');
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/comments' }, 400);
        const owner = parts[3], repoPart = parts[4], n = parts[5];
        const full = `${owner}/${repoPart}`;
        try {
          const b = await readJson(req);
          const { commentOnPr } = await import('./scm/base.mjs');
          const out = await commentOnPr({ repo: full, prNum: n, body: b.body, agent: b.agent, config: ensureDefaultConfig() });
          return sendJson(res, { ok: true, ...out }, 201);
        } catch (e) {
          const code = e.code || 'PROVIDER_ERROR';
          const msg = (e.message || String(e)).toString();
          if (/host unknown|refusing to guess|set hosts|fail-closed/i.test(msg)) {
            return sendJson(res, { error: `${msg.slice(0, 400)} — set hosts["<host>"]="forgejo" in config`, code: 'UNKNOWN_HOST' }, 400);
          }
          const status = code === 'BAD_ARGS' || code === 'EMPTY_BODY' || code === 'UNKNOWN_HOST' ? 400
            : code === 'PROVIDER_MISSING' || code === 'NOT_IMPLEMENTED' ? 400
            : 502;
          return sendJson(res, { error: msg.slice(0, 400), code }, status);
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/comments') && req.method === 'GET') {
        // /api/prs/:owner/:repo/:n/comments — read-only timeline (no compose here)
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'comments']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/comments' }, 400);
        const owner = parts[3], repoPart = parts[4], n = parts[5];
        const full = `${owner}/${repoPart}`;
        try {
          const { provider, config } = await resolveScmForRepo(full);
          let prInfo = null;
          try {
            prInfo = await provider.getPR(full, n);
          } catch (e) {
            const msg = (e.message || '').toString();
            if (/requires (the )?(bkt|bb|glab) CLI|not found on PATH/i.test(msg)) return sendJson(res, { error: msg.slice(0, 400), code: 'PROVIDER_MISSING' }, 500);
            return sendJson(res, { error: `PR #${n} not found in ${full}`, code: 'PR_NOT_FOUND' }, 404);
          }
          if (typeof provider.listComments !== 'function') {
            return sendJson(res, { repo: full, pr: n, scm: provider.name, comments: [], note: `${provider.name} provider has no comments API` });
          }
          let all = [];
          try {
            const out = await provider.listComments(full, n, { config });
            all = Array.isArray(out) ? out : (out.comments || []);
          } catch (e) {
            const msg = (e.message || '').toString();
            // fail-closed host resolution must stay loud — never mask it as []
            if (/host unknown|refusing to guess|set hosts|fail-closed/i.test(msg)) {
              return sendJson(res, { error: `${msg.slice(0, 400)} — set hosts["<host>"]="forgejo" in config`, code: 'UNKNOWN_HOST' }, 400);
            }
            return sendJson(res, { repo: full, pr: n, scm: provider.name, comments: [], note: msg.slice(0, 300) });
          }
          const cap = 100;
          const sliced = all.slice(0, cap);
          const more = all.length > cap ? all.length - cap : 0;
          const resp = { repo: full, pr: n, scm: provider.name, comments: sliced };
          if (more) {
            const v = Array.isArray(prInfo) ? prInfo[0] : prInfo;
            resp.more = more;
            if (v?.url || v?.web_url) resp.moreLink = v.url || v.web_url;
          }
          return sendJson(res, resp);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/conflicts') && req.method === 'GET') {
        // /api/prs/:owner/:repo/:n/conflicts — what files conflict with base?
        const parts = pathname.split('/');
        // ['', 'api', 'prs', owner, repo, n, 'conflicts']
        if (parts.length !== 7) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/conflicts' }, 400);
        const owner = parts[3], repoPart = parts[4], n = parts[5];
        const full = `${owner}/${repoPart}`;
        // The PR view already knows both refs (overview) and may pass them —
        // that skips a `gh pr view` round-trip (GH #116). Validate lightly:
        // single git-ref-ish token, no flags/shell.
        const refOk = (s) => typeof s === 'string' && /^[\w][\w./-]{0,200}$/.test(s);
        const qBase = url.searchParams.get('baseRef') || '';
        const qHead = url.searchParams.get('headRef') || '';
        const skipGh = refOk(qBase) && refOk(qHead);
        try {
          const config = ensureDefaultConfig();
          // Explicit config path needs no discovery at all; otherwise the PR
          // view and the local scan are independent — run them together.
          const cfgPath = config.repos?.[full]?.path;
          const [{ ghPrView }, localFindings] = await Promise.all([
            import('./github.mjs'),
            cfgPath ? Promise.resolve([]) : findLocalRepos(config.scanRoots, config),
          ]);
          const pr = skipGh
            ? { baseRefName: qBase, headRefName: qHead, mergeable: null }
            : await ghPrView(full, n);
          const baseRef = pr.baseRefName || 'main';
          const headRef = pr.headRefName;
          if (!headRef) return sendJson(res, { error: 'PR has no headRefName' }, 400);
          let repoPath = cfgPath ? String(cfgPath).replace(/^~/, os.homedir()) : null;
          if (!repoPath) {
            // The origin URL in local findings already identifies the checkout —
            // only consult the detail registry when it doesn't (it costs a
            // `detail` CLI round-trip with no timeout).
            repoPath = localFindings.find(f => f.fullName === full)?.path || null;
          }
          if (!repoPath && config.defaults?.bugs === 'detail') {
            try {
              const { detailReposList } = await import('./bugs/detail.mjs');
              const detailRepos = await detailReposList();
              const res = matchRepos(detailRepos, localFindings, config);
              repoPath = res.matched.find(x => x.fullName === full)?.path || null;
            } catch {}
          }
          if (!repoPath) {
            const res = getTrackedRepos(localFindings, config);
            repoPath = res.matched.find(x => x.fullName === full)?.path || null;
          }
          if (!repoPath || !fs.existsSync(repoPath)) return sendJson(res, { error: `no local checkout for ${full} (set repos.${full}.path)` }, 400);
          // Throttle the fetch: a fresh checkout per PR view is the 0.7s
          // handshake every time (GH #116). Refs resolve locally below, so a
          // fetch within the window is still fresh enough; failures retry.
          const now = Date.now();
          if (now - (_conflictFetchAt.get(repoPath) || 0) > 90000) {
            try {
              await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin'], { timeout: 15000 });
              _conflictFetchAt.set(repoPath, Date.now());
            } catch {}
          }
          const baseSha = await mergeBaseWithFallback(repoPath, baseRef, headRef);
          const { stdout } = await execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, `origin/${headRef}`, `origin/${baseRef}`], { maxBuffer: 10*1024*1024, timeout: 20000 }).catch(async () => {
            // fallback without origin/
            return execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, headRef, baseRef], { maxBuffer: 10*1024*1024, timeout: 20000 });
          });
          const conflicts = [];
          const blocks = stdout.split('changed in both');
          // build per-file details for modal view
          const fileDetails = [];
          for (let i=1; i<blocks.length; i++) {
            const block = blocks[i];
            const hasConflicts = block.includes('<<<<<<<');
            // extract file name — prefer base line, fallback to our/their
            let file = null;
            const mmBase = block.match(/^\s*base\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
            if (mmBase) file = mmBase[1].trim();
            else {
              const mmOur = block.match(/^\s*our\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
              if (mmOur) file = mmOur[1].trim();
              else {
                const mmTheir = block.match(/^\s*their\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
                if (mmTheir) file = mmTheir[1].trim();
              }
            }
            if (!file) continue;
            if (hasConflicts) {
              const mm = block.match(/^\s*base\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
              if (mm) conflicts.push(mm[1].trim());
              else {
                const mm2 = block.match(/^\s*our\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
                if (mm2) conflicts.push(mm2[1].trim());
              }
            }
            // keep a per-file preview — the block's raw text (trimmed, capped) for modal
            const preview = block.trim().slice(0, 6000);
            fileDetails.push({ file, hasConflicts, preview, rawBlock: block.slice(0, 8000) });
          }
          if (conflicts.length===0 && stdout.includes('<<<<<<<')) {
            const re = /changed in both\s+base\s+\d+\s+[0-9a-f]+\s+(.+)/g;
            let mm; while ((mm=re.exec(stdout))) conflicts.push(mm[1].trim());
          }
          const allChangedInBoth = [];
          {
            const re2 = /changed in both\s+base\s+\d+\s+[0-9a-f]+\s+(.+)/g;
            let mm; while ((mm=re2.exec(stdout))) allChangedInBoth.push(mm[1].trim());
          }
          // if fileDetails missed some allChangedInBoth files (e.g. no base line), add them
          const knownFiles = new Set(fileDetails.map(fd => fd.file));
          for (const f of allChangedInBoth) {
            if (!knownFiles.has(f)) {
              fileDetails.push({ file: f, hasConflicts: conflicts.includes(f), preview: `changed in both — ${f}`, rawBlock: '' });
            }
          }
          return sendJson(res, { repo: full, pr: n, baseRef, headRef, mergeable: pr.mergeable, mergeStateStatus: pr.mergeStateStatus, conflicts, allChangedInBoth, rawPreview: stdout.slice(0, 8000), fileDetails });
        } catch (e) {
          return sendJson(res, { error: e.message||String(e), stack: e.stack }, 500);
        }
      }

      // --- PR lifecycle (close/decline, reopen, review) — provider-aware, 4-forge parity ---
      // attemptPrAction lives in lib/tasks/handlers/close.mjs so the
      // background bulk-close runner shares the exact same contract.
      function spawnTaskRunner(taskId) {
        const runPath = path.join(__dirname, 'tasks', 'run.mjs');
        const child = spawn(process.execPath, [runPath, taskId], { detached: true, stdio: 'ignore' });
        child.unref();
        return child.pid;
      }

      function parseRepoPr(parts, wantAction) {
        // ['', 'api', 'prs', owner, repo, n, action]
        if (parts.length !== 7 || parts[6] !== wantAction) return null;
        return { full: `${parts[3]}/${parts[4]}`, pr: parts[5] };
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/close') && req.method === 'POST') {
        const parsed = parseRepoPr(pathname.split('/'), 'close');
        if (!parsed) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/close' }, 400);
        const body = await readJson(req);
        const closeState = body.closeState === 'resolved' ? 'resolved' : 'dismissed';
        try {
          const r = await attemptPrAction({ repo: parsed.full, pr: parsed.pr, action: 'close', opts: { comment: body.comment || null, deleteBranch: !!body.deleteBranch, closeLinkedIssue: !!body.closeLinkedIssue, closeState } });
          return sendJson(res, r);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, e.status || 500);
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/reopen') && req.method === 'POST') {
        const parsed = parseRepoPr(pathname.split('/'), 'reopen');
        if (!parsed) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/reopen' }, 400);
        const body = await readJson(req);
        try {
          const r = await attemptPrAction({ repo: parsed.full, pr: parsed.pr, action: 'reopen', opts: { comment: body.comment || null } });
          return sendJson(res, r);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, e.status || 500);
        }
      }

      if (pathname.startsWith('/api/prs/') && pathname.endsWith('/review') && req.method === 'POST') {
        const parsed = parseRepoPr(pathname.split('/'), 'review');
        if (!parsed) return sendJson(res, { error: 'bad path, expected /api/prs/:owner/:repo/:n/review' }, 400);
        const body = await readJson(req);
        const event = String(body.event || '').toUpperCase();
        if (!['REQUEST_CHANGES', 'APPROVE', 'COMMENT'].includes(event)) return sendJson(res, { error: 'event must be REQUEST_CHANGES|APPROVE|COMMENT', code: 'BAD_EVENT' }, 400);
        try {
          const r = await attemptPrAction({ repo: parsed.full, pr: parsed.pr, action: 'review', opts: { event, body: body.body || '' } });
          return sendJson(res, r);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, e.status || 500);
        }
      }

      if (pathname === '/api/prs/bulk-close' && req.method === 'POST') {
        const body = await readJson(req);
        const items = body.items || body.closes || body.prs || [];
        if (!Array.isArray(items) || !items.length) return sendJson(res, { error: 'items array required (each {repo, pr})' }, 400);
        if (items.length > 50) return sendJson(res, { error: 'too many closes — max 50 per bulk request' }, 400);
        const defaults = { comment: body.comment || null, deleteBranch: !!body.deleteBranch, closeLinkedIssue: !!body.closeLinkedIssue, closeState: body.closeState === 'resolved' ? 'resolved' : 'dismissed' };
        const normalized = items.map(m => {
          if (typeof m === 'string') {
            const parts = m.split(':');
            if (parts.length === 2) return { repo: parts[0], pr: parts[1] };
            return { repo: body.repo || null, pr: m };
          }
          return { repo: m.repo || body.repo || null, pr: m.pr ?? m.number ?? m.id, comment: m.comment ?? defaults.comment, deleteBranch: m.deleteBranch ?? defaults.deleteBranch, closeLinkedIssue: m.closeLinkedIssue ?? defaults.closeLinkedIssue, closeState: m.closeState || defaults.closeState };
        });
        for (const n of normalized) if (!n.repo || !n.pr) return sendJson(res, { error: `each close needs repo and pr — got ${JSON.stringify(n)}` }, 400);
        if (body.background) {
          const { createTask } = await import('./tasks/store.mjs');
          const { id: taskId, job } = createTask('bulk-close', { items: normalized });
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        const results = [];
        for (const item of normalized) {
          try {
            const r = await attemptPrAction({ repo: item.repo, pr: String(item.pr), action: 'close', opts: { comment: item.comment || null, deleteBranch: !!item.deleteBranch, closeLinkedIssue: !!item.closeLinkedIssue, closeState: item.closeState } });
            results.push(r);
          } catch (e) {
            results.push({ ok: false, repo: item.repo, pr: String(item.pr), error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' });
          }
        }
        const okCount = results.filter(r => r.ok).length;
        const failCount = results.length - okCount;
        // "deploy once they're all done": one deploy per repo that merged, after the loop
        let deployRes = null;
        if (body.deploy) {
          const { deployMergedRepos } = await import('./deploy.mjs');
          deployRes = await deployMergedRepos(results.filter(r => r.ok && !r.autoQueued).map(r => ({ repo: r.repo, merged: true })), ensureDefaultConfig());
        }
        return sendJson(res, { ok: failCount === 0, results, summary: { total: results.length, succeeded: okCount, failed: failCount }, ...(deployRes ? { deploy: deployRes } : {}) });
      }

      // attemptSingleMerge lives in lib/tasks/handlers/merge.mjs so the
      // background merge runner shares the exact same gate + 504 handling.

      if (pathname === '/api/merge/bulk' && req.method === 'POST') {
        const body = await readJson(req);
        const merges = body.merges || body.items || body.prs || [];
        if (!Array.isArray(merges) || !merges.length) return sendJson(res, { error: 'merges array required (each {repo, pr})' }, 400);
        if (merges.length > 50) return sendJson(res, { error: 'too many merges — max 50 per bulk request' }, 400);
        const defaults = { strategy: body.strategy || null, force: !!body.force, deleteBranch: !!body.deleteBranch, allowDeleteParentBranch: !!body.allowDeleteParentBranch, auto: !!body.auto, staleBaseReason: body.staleBaseReason || null };
        const normalized = merges.map(m => {
          if (typeof m === 'string') {
            const parts = m.split(':');
            if (parts.length === 2) return { repo: parts[0], pr: parts[1] };
            return { repo: body.repo || null, pr: m };
          }
          return { repo: m.repo || body.repo || null, pr: m.pr ?? m.number ?? m.id, strategy: m.strategy || defaults.strategy, force: m.force ?? defaults.force, deleteBranch: m.deleteBranch ?? defaults.deleteBranch, allowDeleteParentBranch: m.allowDeleteParentBranch ?? defaults.allowDeleteParentBranch, auto: m.auto ?? defaults.auto, staleBaseReason: m.staleBaseReason || defaults.staleBaseReason };
        });
        for (const n of normalized) if (!n.repo || !n.pr) return sendJson(res, { error: `each merge needs repo and pr — got ${JSON.stringify(n)}` }, 400);
        if (body.background) {
          const { createTask } = await import('./tasks/store.mjs');
          const { id: taskId, job } = createTask('bulk-merge', { merges: normalized, ...(body.deploy ? { deploy: true } : {}) });
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        const results = [];
        for (const item of normalized) {
          const r = await attemptSingleMerge({ repo: item.repo, pr: String(item.pr), strategy: item.strategy, force: !!item.force, deleteBranch: !!item.deleteBranch, allowDeleteParentBranch: !!item.allowDeleteParentBranch, auto: !!item.auto, staleBaseReason: item.staleBaseReason || undefined });
          if (r.ok && !r.autoQueued) {
            try {
              const { autoCloseLinkedBug, autoCleanupAfterMerge } = await import('./tasks/handlers/merge.mjs');
              const auto = await autoCloseLinkedBug({ repo: item.repo, pr: String(item.pr) });
              if (auto?.linkedBugId) {
                r.linkedBugId = auto.linkedBugId; r.closeResult = auto.closeResult;
                const cleanup = await autoCleanupAfterMerge({ repo: item.repo, bugId: auto.linkedBugId });
                if (cleanup) r.cleanup = cleanup;
              }
              else if (auto?.closeWarning) r.closeWarning = auto.closeWarning;
            } catch {}
          }
          results.push(r);
        }
        const okCount = results.filter(r => r.ok).length;
        const failCount = results.length - okCount;
        return sendJson(res, { ok: failCount === 0, results, summary: { total: results.length, succeeded: okCount, failed: failCount } });
      }

      if (pathname === '/api/merge' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo, pr, strategy, force, deleteBranch, allowDeleteParentBranch, auto, staleBaseReason } = body;
        if (!repo || !pr) return sendJson(res, { error: 'repo and pr required' }, 400);
        if (body.background) {
          const { createTask } = await import('./tasks/store.mjs');
          const { id: taskId, job } = createTask('merge', { repo, pr: String(pr), strategy: strategy || null, force: !!force, deleteBranch: !!deleteBranch, allowDeleteParentBranch: !!allowDeleteParentBranch, auto: !!auto, ...(body.deploy ? { deploy: true } : {}), ...(staleBaseReason ? { staleBaseReason: String(staleBaseReason).slice(0, 500) } : {}) });
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        const r = await attemptSingleMerge({ repo, pr: String(pr), strategy, force: !!force, deleteBranch: !!deleteBranch, allowDeleteParentBranch: !!allowDeleteParentBranch, auto: !!auto, staleBaseReason });
        if (r.ok) {
          if (!r.autoQueued) {
            try {
              const { autoCloseLinkedBug, autoCleanupAfterMerge } = await import('./tasks/handlers/merge.mjs');
              const auto = await autoCloseLinkedBug({ repo, pr: String(pr) });
              if (auto?.linkedBugId) {
                r.linkedBugId = auto.linkedBugId; r.closeResult = auto.closeResult;
                const cleanup = await autoCleanupAfterMerge({ repo, bugId: auto.linkedBugId });
                if (cleanup) r.cleanup = cleanup;
              }
              else if (auto?.closeWarning) r.closeWarning = auto.closeWarning;
            } catch {}
            if (body.deploy) {
              try {
                const { deployMergedRepos } = await import('./deploy.mjs');
                r.deploy = await deployMergedRepos([{ repo, merged: true }], ensureDefaultConfig());
              } catch (e) { r.deploy = { ok: false, results: [{ repo, env: null, ok: false, error: e.message || String(e) }] }; }
            }
          }
          return sendJson(res, r);
        }
        const status = r.retryable === false && /already closed/i.test(r.error||'') ? 409 : (r.retryable ? 502 : (r.ci ? 409 : 500));
        // keep original 409 for CI/conflict/gated-review cases; use 502 for transient
        let code = 500;
        if (r.code === 'AUTO_MERGE_UNSUPPORTED') code = 400;
        else if (r.code === 'STALE_BASE' || r.code === 'STALE_BASE_REASON_REQUIRED') code = 409;
        else if (r.code === 'DELETE_PARENT_BRANCH') code = 409;
        else if (String(r.code || '').startsWith('APPROVALS_')) code = 409;
        else if (r.code === 'CHANGES_REQUESTED' || (r.error && /requested changes/i.test(r.error))) code = 409;
        else if (r.error && /CI is|conflict/i.test(r.error)) code = 409;
        else if (r.retryable) code = 502;
        else if (/already closed/i.test(r.error||'')) code = 409;
        else code = status;
        return sendJson(res, r, code);
      }

      if (pathname === '/api/deploy' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo } = body;
        if (body.pending) {
          // manual flush of coalesced autopilot deploys (repo optional = all)
          const config = ensureDefaultConfig();
          const { sweepDeployPending } = await import('./deploy.mjs');
          const results = await sweepDeployPending(config, { repo: repo || null, force: true });
          if (body.background && !repo) {
            return sendJson(res, { ok: true, pending: true, results });
          }
          const failed = results.filter((r) => r.ran && r.ok === false);
          return sendJson(res, { ok: failed.length === 0, pending: true, results }, failed.length ? 500 : 200);
        }
        if (!repo) return sendJson(res, { error: 'repo required' }, 400);
        const config = ensureDefaultConfig();
        const { getEnvironments } = await import('./config.mjs');
        const { buildDeployCommands, mergeDeployResultIntoLastRun } = await import('./deploy.mjs');
        const rawWanted = body.envs ?? body.env ?? body.environment ?? body.environments ?? [];
        const wanted = [...new Set((Array.isArray(rawWanted) ? rawWanted.flatMap(v => String(v).split(',')) : String(rawWanted).split(',')).map(s => s.trim()).filter(Boolean))];
        const configured = getEnvironments(repo, config);
        if (wanted.length && configured) {
          const unknown = wanted.filter(e => !configured.includes(e));
          if (unknown.length) return sendJson(res, { error: `Unknown environment(s) ${unknown.join(', ')} for ${repo} (configured: ${configured.join(', ')})` }, 400);
        }
        const hasEnvParam = body.envs !== undefined || body.env !== undefined || body.environment !== undefined || body.environments !== undefined;
        if (!wanted.length && hasEnvParam) return sendJson(res, { error: 'Select at least one environment to deploy.' }, 400);
        const envs = wanted.length ? wanted : (configured || [null]);
        const targets = envs.map(env => ({ env, info: buildDeployCommands(repo, config, env) }));
        const missing = targets.filter(t => !t.info);
        if (missing.length) {
          if (missing.length === targets.length) return sendJson(res, { error: `No deploy configured for ${repo}` }, 400);
          return sendJson(res, { error: `No deploy configured for ${repo} environment(s): ${missing.map(m => m.env).join(', ')}` }, 400);
        }
        const singleLegacy = targets.length === 1 && targets[0].env == null;
        if (body.background) {
          const { createTask } = await import('./tasks/store.mjs');
          const pr = body.pr != null && String(body.pr).trim() !== '' ? String(body.pr) : null;
          const payload = pr ? { repo, pr } : { repo };
          if (!singleLegacy) payload.envs = targets.map(t => t.env);
          else if (targets[0]?.env) payload.envs = [targets[0].env];
          const { id: taskId, job } = createTask('deploy', payload);
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        const wantsStream = url.searchParams.get('stream') === '1';
        if (wantsStream) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          let closed = false;
          req.on('close', () => { closed = true; });
          try {
            const { runDeployStreaming } = await import('./deploy.mjs');
            const results = {};
            for (const t of targets) {
              if (closed) return;
              res.write(`data: ${JSON.stringify({ type: 'start', info: t.info, env: t.env })}\n\n`);
              const result = await runDeployStreaming(repo, config, {
                env: t.env,
                onData: (chunk, stream) => {
                  if (closed) return;
                  res.write(`data: ${JSON.stringify({ type: stream, chunk, env: t.env })}\n\n`);
                },
              });
              if (closed) return;
              mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, t.env, { ok: true, deployType: t.info.type }); });
              results[t.env || 'default'] = { ok: true, env: t.env, info: t.info, result: { stdout: result.stdout.slice(-4000), stderr: result.stderr.slice(-4000), code: result.code } };
            }
            if (closed) return;
            const first = results[targets[0].env || 'default'];
            res.write(`data: ${JSON.stringify({ type: 'done', ok: true, info: first?.info, result: first?.result, results, envs: targets.map(t => t.env) })}\n\n`);
            res.end();
          } catch (e) {
            if (closed) return;
            const failedEnv = targets.find(t => !t._done)?.env ?? null;
            try { mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, failedEnv, { ok: false, error: e.message }); }); } catch {}
            res.write(`data: ${JSON.stringify({ type: 'error', error: e.message, env: failedEnv })}\n\n`);
            res.end();
          }
          return;
        }
        try {
          const results = {};
          for (const t of targets) {
            const result = await runDeploy(repo, config, { env: t.env });
            // record
            mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, t.env, { ok: true, deployType: t.info.type }); });
            results[t.env || 'default'] = { ok: true, env: t.env, info: t.info, result };
            t._done = true;
          }
          const first = results[targets[0].env || 'default'];
          if (singleLegacy) return sendJson(res, { ok: true, info: first.info, result: first.result, results, envs: [null] });
          return sendJson(res, { ok: true, infos: Object.fromEntries(targets.map(t => [t.env, t.info])), results, envs: targets.map(t => t.env) });
        } catch (e) {
          const failed = targets.find(t => !t._done);
          try { mutateState(draft => { mergeDeployResultIntoLastRun(draft, repo, failed?.env ?? null, { ok: false, error: e.message }); }); } catch {}
          return sendJson(res, { ok: false, error: e.message, env: failed?.env ?? null, info: failed?.info ?? null }, 500);
        }
      }

      // --- shell audit log (lib/exec.mjs) ---
      if (pathname === '/api/shell-log' && req.method === 'GET') {
        const { readShellLog } = await import('./exec.mjs');
        const limit = Math.min(1000, Math.max(1, parseInt(url.searchParams.get('limit') || '500', 10) || 500));
        const offset = Math.max(0, parseInt(url.searchParams.get('offset') || '0', 10) || 0);
        const repo = url.searchParams.get('repo') || null;
        const folder = url.searchParams.get('folder') || null;
        const cmd = url.searchParams.get('cmd') || null;
        const q = url.searchParams.get('q') || null;
        return sendJson(res, { ...readShellLog({ limit, offset, repo, folder, cmd, q }), limit, offset });
      }

      // --- cleanup (grom-94): worktree/job plan + execute, opencode sessions ---
      // GROM-98: cached plan (60s TTL, stale-while-revalidate) — the full
      // probe costs ~25s, so the 15s poll must not recompute it. ?live=1
      // bypasses for manual refreshes.
      if (pathname === '/api/clean' && req.method === 'GET') {
        const { getCachedPlan, formatPlan } = await import('./clean.mjs');
        const plan = await getCachedPlan({ force: url.searchParams.get('force') === '1', live: url.searchParams.get('live') === '1' });
        const { lines, wtRemove, wtKeep, jobsRemove, jobsKeep } = formatPlan(plan);
        return sendJson(res, { worktrees: plan.worktrees, jobs: plan.jobs, summary: { wtRemove, wtKeep, jobsRemove, jobsKeep }, lines });
      }

      if (pathname === '/api/clean' && req.method === 'POST') {
        const body = await readJson(req);
        const { planClean, executeClean, removeSingleWorktree, refreshPlanCache } = await import('./clean.mjs');
        if (body.wpath) {
          try {
            const r = await removeSingleWorktree(body.wpath, { bugId: body.bugId || null });
            refreshPlanCache();
            return sendJson(res, { ok: true, ...r });
          } catch (e) {
            return sendJson(res, { error: e.message || String(e) }, 400);
          }
        }
        const plan = await planClean({ force: !!body.force });
        const r = await executeClean(plan);
        refreshPlanCache();
        return sendJson(res, { ok: true, ...r, summary: { worktrees: plan.worktrees.length, jobs: plan.jobs.length } });
      }

      if (pathname === '/api/sessions' && req.method === 'GET') {
        try {
          const { listAgentSessionsCached } = await import('./sessions.mjs');
          const { sessions, notes } = await listAgentSessionsCached({ maxCount: Math.min(Math.max(parseInt(url.searchParams.get('limit') || '100', 10) || 100, 1), 500) });
          return sendJson(res, { sessions, notes });
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: e.code || 'SESSION_LIST_FAILED' }, 502);
        }
      }

      if (pathname.startsWith('/api/sessions/') && req.method === 'DELETE') {
        const sid = decodeURIComponent(pathname.slice('/api/sessions/'.length));
        if (!sid || sid.includes('/')) return sendJson(res, { error: 'no session ' + sid }, 404);
        const agent = url.searchParams.get('agent') || 'opencode';
        try {
          const { deleteAgentSession } = await import('./agent/index.mjs');
          const r = await deleteAgentSession(agent, sid);
          // GROM-98: the list endpoint serves a 45s SWR cache — a deleted
          // session would linger in the panel until it expires. clear it so
          // the next poll (or the post-delete refresh) converges at once.
          if (r.ok) {
            try {
              const { clearSessionsCache } = await import('./sessions.mjs');
              clearSessionsCache();
            } catch {}
            return sendJson(res, { ok: true, id: sid, ...(r.removed === false ? { removed: false } : {}) });
          }
          if (r.unsupported || r.skipped) return sendJson(res, { error: r.error || 'delete not supported', code: 'UNSUPPORTED' }, 400);
          return sendJson(res, { error: r.error || 'delete failed' }, 502);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      // --- server self-restart (grom-106): local operators only. closes the
      // listener first so the child rebinds the same host:port, then exits.
      // remote callers get 403 even with a valid token — restart is never a
      // network capability. `grom serve restart` (CLI, pidfile kill+spawn)
      // stays as the external path for when the server is down.
      if (pathname === '/api/server/restart' && req.method === 'POST') {
        if (!isLoopback(req.socket?.remoteAddress) || hasProxyHeader(req)) {
          return sendJson(res, { error: 'restart is local-only — run this dashboard on the server machine', code: 'FORBIDDEN' }, 403);
        }
        const addr = typeof server.address === 'function' ? server.address() : null;
        const restartPort = addr && addr.port ? addr.port : null;
        const restartHost = addr && addr.address ? addr.address : null;
        if (!restartPort) return sendJson(res, { error: 'server listener unknown — restart with `grom serve restart`', code: 'NO_LISTENER' }, 500);
        sendJson(res, { ok: true, restarting: true, pid: process.pid, port: restartPort, host: restartHost });
        scheduleServerRestart(server, restartPort, restartHost);
        return;
      }

      // --- background task queue (lib/tasks/store.mjs) ---
      if (pathname === '/api/tasks' && req.method === 'GET') {
        kickDeploySweep();
        kickChaperoneSweep();
        const { listTasks } = await import('./tasks/store.mjs');
        return sendJson(res, { tasks: listTasks() });
      }

      if (pathname === '/api/deploy/pending' && req.method === 'GET') {
        const { loadDeployPending } = await import('./state.mjs');
        const pending = loadDeployPending();
        return sendJson(res, { pending: Object.entries(pending).map(([repo, entry]) => ({ repo, ...entry })) });
      }

      if (pathname === '/api/approvals/run' && req.method === 'POST') {
        const body = await readJson(req);
        const repo = String(body.repo || '').trim();
        const pr = body.pr != null ? String(body.pr).trim() : '';
        if (!repo || !pr) return sendJson(res, { error: 'repo and pr are required', code: 'BAD_ARGS' }, 400);
        try {
          const { resolveScmForRepo } = await import('./tasks/handlers/close.mjs');
          const scm = await resolveScmForRepo(repo);
          let view;
          try { view = await scm.provider.getPR(repo, pr); } catch (e) {
            return sendJson(res, { error: e.message || String(e), code: 'PR_NOT_FOUND' }, 404);
          }
          const { runApprover } = await import('./approver.mjs');
          const r = await runApprover({ repo, pr, view, provider: scm.provider, config: scm.config, forceShadow: body.shadow === true });
          return sendJson(res, r);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: e.code || 'APPROVER_ERROR' }, 500);
        }
      }

      if (pathname === '/api/chaperone' && req.method === 'POST') {
        const body = await readJson(req);
        const repo = String(body.repo || '').trim();
        const pr = body.pr != null ? String(body.pr).trim() : '';
        if (!repo || !pr) return sendJson(res, { error: 'repo and pr are required', code: 'BAD_ARGS' }, 400);
        try {
          const { startChaperoneTask } = await import('./chaperone.mjs');
          const r = await startChaperoneTask({ repo, pr, maxRounds: body.maxRounds, trigger: 'api' });
          if (r.alreadyRunning) return sendJson(res, { ok: true, alreadyRunning: true, taskId: r.taskId, task: r.task }, 200);
          return sendJson(res, { ok: true, background: true, taskId: r.taskId, task: r.task }, 202);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: e.code || 'CHAPERONE_ERROR' }, /disabled/.test(e.message || '') ? 400 : 500);
        }
      }

      if (pathname === '/api/chaperone/stop' && req.method === 'POST') {
        const body = await readJson(req);
        const repo = body.repo != null ? String(body.repo).trim() : null;
        const pr = body.pr != null ? String(body.pr).trim() : null;
        const taskId = body.taskId != null ? String(body.taskId).trim() : null;
        if (!taskId && (!repo || !pr)) return sendJson(res, { error: 'taskId or repo+pr required', code: 'BAD_ARGS' }, 400);
        try {
          const { stopChaperoneTask } = await import('./chaperone.mjs');
          const r = await stopChaperoneTask({ repo, pr, taskId });
          return sendJson(res, { ok: true, ...r }, 200);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: e.code || 'CHAPERONE_ERROR' }, 500);
        }
      }

      if (pathname === '/api/tasks/prune' && req.method === 'POST') {
        const body = await readJson(req);
        const maxAgeDays = Math.max(0, Number(body.maxAgeDays ?? 7) || 0);
        const { pruneTasks } = await import('./tasks/store.mjs');
        return sendJson(res, pruneTasks(maxAgeDays));
      }

      if (pathname.startsWith('/api/tasks/') && req.method === 'DELETE') {
        const taskId = decodeURIComponent(pathname.slice('/api/tasks/'.length));
        if (!taskId || taskId.includes('/')) return sendJson(res, { error: 'no task ' + taskId }, 404);
        const { deleteTask } = await import('./tasks/store.mjs');
        const r = deleteTask(taskId);
        if (!r.ok) return sendJson(res, { error: r.error || 'delete failed', ...(r.code ? { code: r.code } : {}) }, r.status || 404);
        return sendJson(res, { ok: true, id: taskId });
      }

      if (pathname.startsWith('/api/tasks/') && pathname.endsWith('/kill') && req.method === 'POST') {
        const raw = pathname.slice('/api/tasks/'.length);
        const taskId = decodeURIComponent(raw.replace(/\/kill\/?$/, ''));
        if (!taskId) return sendJson(res, { error: 'taskId required' }, 400);
        const { killTask, getTask } = await import('./tasks/store.mjs');
        const r = killTask(taskId);
        if (!r.ok) return sendJson(res, { error: r.error || 'kill failed' }, r.status || 404);
        if (r.killed && r.pid) {
          // runner traps SIGTERM and writes cancelled itself; SIGKILL is the fallback
          const pid = r.pid;
          setTimeout(() => { try { process.kill(pid, 0); process.kill(pid, 'SIGKILL'); } catch {} }, 3000);
        }
        return sendJson(res, { ok: true, killed: r.killed, pid: r.pid || null, job: getTask(taskId) });
      }

      if (pathname.startsWith('/api/tasks/') && (pathname.endsWith('/handoff/acknowledge') || pathname.endsWith('/handoff/resolve')) && req.method === 'POST') {
        const raw = pathname.slice('/api/tasks/'.length);
        const resolveMode = raw.endsWith('/handoff/resolve');
        const taskId = decodeURIComponent(raw.replace(/\/handoff\/(?:acknowledge|resolve)\/?$/, ''));
        if (!taskId) return sendJson(res, { error: 'taskId required' }, 400);
        const body = await readJson(req).catch(() => ({}));
        const { acknowledgeTaskHandoff, resolveTaskHandoff } = await import('./tasks/store.mjs');
        const opts = {
          ...(body.by ? { by: String(body.by) } : {}),
          ...(resolveMode && body.resolution ? { resolution: String(body.resolution) } : {}),
        };
        const r = resolveMode ? resolveTaskHandoff(taskId, opts) : acknowledgeTaskHandoff(taskId, opts);
        if (!r.ok) return sendJson(res, { error: r.error || 'handoff update failed', ...(r.code ? { code: r.code } : {}) }, r.status || 400);
        return sendJson(res, { ok: true, changed: !!r.changed, task: r.task });
      }

      if (pathname.startsWith('/api/tasks/') && pathname.endsWith('/log') && req.method === 'GET') {
        const raw = pathname.slice('/api/tasks/'.length);
        const taskId = decodeURIComponent(raw.replace(/\/log\/?$/, ''));
        if (!taskId) return sendJson(res, { error: 'taskId required' }, 400);
        const bytes = Math.min(Math.max(parseInt(url.searchParams.get('bytes') || '200000', 10) || 200000, 1024), 2 * 1024 * 1024);
        const { getTaskLog } = await import('./tasks/store.mjs');
        const r = getTaskLog(taskId, bytes);
        if (!r) return sendJson(res, { error: 'no task ' + taskId }, 404);
        return sendJson(res, { log: r.log, truncated: r.log.startsWith('…[truncated]'), task: r.job });
      }

      if (pathname.startsWith('/api/tasks/') && req.method === 'GET') {
        const taskId = decodeURIComponent(pathname.slice('/api/tasks/'.length));
        // owned task ids are uuids (no slashes); compat ids with slashes
        // (owner/repo#pr) can't arrive via path (# is a fragment) — 404 those.
        if (!taskId || taskId.includes('/')) return sendJson(res, { error: 'no task ' + taskId }, 404);
        const { getTask, getTaskLog } = await import('./tasks/store.mjs');
        const t = getTask(taskId);
        if (!t) return sendJson(res, { error: 'no task ' + taskId }, 404);
        if (url.searchParams.get('includeLog') === '1') {
          const r = getTaskLog(taskId);
          return sendJson(res, { ...t, log: r ? r.log : '' });
        }
        return sendJson(res, t);
      }

      if (pathname === '/api/close' && req.method === 'POST') {
        const body = await readJson(req);
        const { bugId, state: closeState, repo, comment, deleteBranch, branch, background } = body;
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        const { closeBugAndIssues } = await import('./close.mjs');
        const opts = repo ? { repo } : {};
        if (comment) opts.comment = comment;
        if (deleteBranch) opts.deleteBranch = deleteBranch;
        if (branch) opts.branch = branch;
        if (background) {
          const { createTask } = await import('./tasks/store.mjs');
          const { id: taskId, job } = createTask('bug-close', { bugId, closeState: closeState || 'resolved', ...opts });
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        try {
          const result = await closeBugAndIssues(bugId, closeState || 'resolved', opts);
          return sendJson(res, result);
        } catch (e) {
          // grom-54: AMBIGUOUS (bare id multi-homed) / BAD_KEY are caller-fixable
          if (e.code === 'AMBIGUOUS' || e.code === 'BAD_KEY') return sendJson(res, { error: e.message, code: e.code, ...(e.repos ? { repos: e.repos } : {}) }, 400);
          return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, e.code === 'UNSUPPORTED' ? 400 : 500);
        }
      }

      // --- bug lifecycle: bulk close/reopen + single reopen + comments timeline ---
      // POST /api/bugs/bulk-close {items:[{bugId,repo}], closeState, comment, deleteBranch, branch, background}
      if (pathname === '/api/bugs/bulk-close' && req.method === 'POST') {
        const body = await readJson(req);
        const items = body.items || body.bugs || [];
        if (!Array.isArray(items) || !items.length) return sendJson(res, { error: 'items array required (each {bugId, repo})' }, 400);
        if (items.length > 50) return sendJson(res, { error: 'too many closes — max 50 per bulk request' }, 400);
        const defaults = { closeState: body.closeState === 'dismissed' ? 'dismissed' : 'resolved', comment: body.comment || null, deleteBranch: body.deleteBranch ?? false, branch: body.branch || null };
        const normalized = items.map(m => {
          if (typeof m === 'string') return { bugId: m, repo: body.repo || null };
          return { bugId: m.bugId ?? m.id, repo: m.repo || body.repo || null, closeState: m.closeState || defaults.closeState, comment: m.comment ?? defaults.comment, deleteBranch: m.deleteBranch ?? defaults.deleteBranch, branch: m.branch ?? defaults.branch };
        });
        for (const n of normalized) if (!n.bugId) return sendJson(res, { error: `each close needs a bugId — got ${JSON.stringify(n)}` }, 400);
        {
          const infer = id => {
            const v = String(id || '');
            if (v.startsWith('gh-')) return 'github';
            if (v.startsWith('gl-')) return 'gitlab';
            if (v.startsWith('forgejo-')) return 'forgejo';
            if (v.startsWith('grom-')) return 'grom';
            if (v.startsWith('monday-')) return 'monday';
            if (v.startsWith('scan-')) return 'scan';
            if (v.startsWith('bug_')) return 'detail';
            return 'unknown';
          };
          const srcs = new Set(normalized.map(n => infer(n.bugId)));
          if (srcs.size > 1) return sendJson(res, { error: `mixed bug sources in bulk request — ${[...srcs].join(', ')} — filter by source first`, code: 'MIXED_SOURCES' }, 400);
        }
        if (body.background) {
          const { createTask } = await import('./tasks/store.mjs');
          const { id: taskId, job } = createTask('bulk-bug-close', { items: normalized });
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        const { closeBugAndIssues } = await import('./close.mjs');
        const results = [];
        for (const item of normalized) {
          try {
            const r = await closeBugAndIssues(item.bugId, item.closeState || 'resolved', { repo: item.repo || undefined, comment: item.comment || undefined, deleteBranch: item.deleteBranch || undefined, branch: item.branch || undefined });
            results.push({ ok: true, bugId: item.bugId, repo: r.bugRepo || item.repo || null, alreadyClosed: !!(r.detailResult?.alreadyClosed || r.githubResult?.alreadyClosed || r.gitlabResult?.alreadyClosed || r.forgejoResult?.alreadyClosed || r.mondayResult?.alreadyClosed), ...(r.warning ? { warning: r.warning } : {}) });
          } catch (e) {
            results.push({ ok: false, bugId: item.bugId, repo: item.repo || null, error: e.message || String(e), code: e.code || 'PROVIDER_ERROR', ...(e.repos ? { repos: e.repos } : {}) });
          }
        }
        const okCount = results.filter(r => r.ok).length;
        return sendJson(res, { ok: okCount === results.length, results, summary: { total: results.length, succeeded: okCount, failed: results.length - okCount } });
      }

      // POST /api/bugs/bulk-reopen {items:[{bugId,repo}], comment, background}
      if (pathname === '/api/bugs/bulk-reopen' && req.method === 'POST') {
        const body = await readJson(req);
        const items = body.items || body.bugs || [];
        if (!Array.isArray(items) || !items.length) return sendJson(res, { error: 'items array required (each {bugId, repo})' }, 400);
        if (items.length > 50) return sendJson(res, { error: 'too many reopens — max 50 per bulk request' }, 400);
        const defaults = { comment: body.comment || null };
        const normalized = items.map(m => {
          if (typeof m === 'string') return { bugId: m, repo: body.repo || null };
          return { bugId: m.bugId ?? m.id, repo: m.repo || body.repo || null, comment: m.comment ?? defaults.comment };
        });
        for (const n of normalized) if (!n.bugId) return sendJson(res, { error: `each reopen needs a bugId — got ${JSON.stringify(n)}` }, 400);
        {
          const infer = id => {
            const v = String(id || '');
            if (v.startsWith('gh-')) return 'github';
            if (v.startsWith('gl-')) return 'gitlab';
            if (v.startsWith('forgejo-')) return 'forgejo';
            if (v.startsWith('grom-')) return 'grom';
            if (v.startsWith('monday-')) return 'monday';
            if (v.startsWith('scan-')) return 'scan';
            if (v.startsWith('bug_')) return 'detail';
            return 'unknown';
          };
          const srcs = new Set(normalized.map(n => infer(n.bugId)));
          if (srcs.size > 1) return sendJson(res, { error: `mixed bug sources in bulk request — ${[...srcs].join(', ')} — filter by source first`, code: 'MIXED_SOURCES' }, 400);
        }
        if (body.background) {
          const { createTask } = await import('./tasks/store.mjs');
          const { id: taskId, job } = createTask('bulk-bug-reopen', { items: normalized });
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        const { reopenBugAndIssues } = await import('./close.mjs');
        const results = [];
        for (const item of normalized) {
          try {
            const r = await reopenBugAndIssues(item.bugId, { repo: item.repo || undefined, comment: item.comment || undefined });
            results.push({ ok: true, bugId: item.bugId, repo: r.bugRepo || item.repo || null, alreadyOpen: !!r.alreadyOpen });
          } catch (e) {
            results.push({ ok: false, bugId: item.bugId, repo: item.repo || null, error: e.message || String(e), code: e.code || 'PROVIDER_ERROR', ...(e.repos ? { repos: e.repos } : {}) });
          }
        }
        const okCount = results.filter(r => r.ok).length;
        return sendJson(res, { ok: okCount === results.length, results, summary: { total: results.length, succeeded: okCount, failed: results.length - okCount } });
      }

      // POST /api/bugs/:id/reopen {repo?, comment?, background?}
      if (pathname.startsWith('/api/bugs/') && pathname.endsWith('/reopen') && req.method === 'POST') {
        const inner = decodeURIComponent(pathname.slice('/api/bugs/'.length, -'/reopen'.length));
        if (!inner || inner.includes('/')) return sendJson(res, { error: 'bad bug id' }, 400);
        const body = await readJson(req).catch(() => ({}));
        const { reopenBugAndIssues } = await import('./close.mjs');
        if (body.background) {
          const { createTask } = await import('./tasks/store.mjs');
          const { id: taskId, job } = createTask('bug-reopen', { bugId: inner, repo: body.repo || null, comment: body.comment || null });
          spawnTaskRunner(taskId);
          return sendJson(res, { ok: true, background: true, taskId, task: job }, 202);
        }
        try {
          const result = await reopenBugAndIssues(inner, { repo: body.repo || undefined, comment: body.comment || undefined });
          return sendJson(res, result);
        } catch (e) {
          // grom-54: AMBIGUOUS (bare id multi-homed) / BAD_KEY are caller-fixable
          if (e.code === 'AMBIGUOUS' || e.code === 'BAD_KEY') return sendJson(res, { error: e.message, code: e.code, ...(e.repos ? { repos: e.repos } : {}) }, 400);
          return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, e.code === 'UNSUPPORTED' ? 400 : 500);
        }
      }

      // POST /api/bugs/:id/status {repo?, status} — free transition to any of
      // open|in_progress|blocked|in_review|resolved|dismissed (GROM-42).
      // SCM providers use `status:*` labels with a local overlay fallback.
      if (pathname.startsWith('/api/bugs/') && pathname.endsWith('/status') && req.method === 'POST') {
        const inner = decodeURIComponent(pathname.slice('/api/bugs/'.length, -'/status'.length));
        if (!inner || inner.includes('/')) return sendJson(res, { error: 'bad bug id', code: 'BAD_ARGS' }, 400);
        const body = await readJson(req).catch(() => ({}));
        const repo = String(body.repo || url.searchParams.get('repo') || '').trim();
        if (!repo) return sendJson(res, { error: 'repo required', code: 'BAD_ARGS' }, 400);
        let st;
        try {
          const { normalizeStatus } = await import('./issues/status.mjs');
          st = normalizeStatus(body.status);
        } catch (e) { return sendJson(res, { error: e.message || 'bad status', code: 'BAD_STATUS' }, 400); }
        const patch = { status: st };
        // agent:true marks the in_progress claim as agent-made (dashboard
        // renders a working indicator); agent:false clears it. Ignored unless
        // boolean so human dashboard clicks stay human.
        if (body.agent === true) patch.claimedByAgent = true;
        else if (body.agent === false) patch.claimedByAgent = false;
        try {
          const config = ensureDefaultConfig();
          const { getBugSourceForRepo, getBugSource, inferSourceFromBugId } = await import('./bugs/base.mjs');
          // Route by bug id, not repo primary: union-listed bugs (grom ids on
          // a detail-primary repo, gh ids via includeScmIssues, ...) belong
          // to their own provider. Routing grom-42 through detail wrote an
          // overlay the grom store never reads, so the next overview rebuild
          // flipped the status back to open.
          let provider;
          const inferred = inferSourceFromBugId(inner, null);
          if (inferred === 'scan') return sendJson(res, { error: 'scan findings have no status — promote or close them instead', code: 'BAD_ARGS' }, 400);
          if (inferred) provider = getBugSource(inferred, { config, repo });
          else ({ provider } = getBugSourceForRepo(repo, config));
          if (typeof provider.updateBug !== 'function') return sendJson(res, { error: 'provider cannot update status', code: 'NOT_IMPLEMENTED' }, 501);
          const bug = await provider.updateBug(repo, inner, patch, { config });
          const warning = bug?._overlayFallback ? 'tracker update fell back to local overlay' : (bug?.warning || null);
          return sendJson(res, { bug, warning });
        } catch (e) {
          const code = e.code || 'PROVIDER_ERROR';
          let status = e.status || 500;
          if (code === 'NOT_FOUND') status = 404;
          else if (['BAD_ARGS', 'BAD_STATUS', 'BAD_TITLE', 'UNKNOWN_REPO'].includes(code)) status = 400;
          else if (code === 'NOT_IMPLEMENTED') status = 501;
          return sendJson(res, { error: e.message || String(e), code }, status);
        }
      }

      // POST /api/bugs/:id/comments — compose (write side of the timeline)
      if (pathname.startsWith('/api/bugs/') && pathname.endsWith('/comments') && req.method === 'POST') {
        const inner = decodeURIComponent(pathname.slice('/api/bugs/'.length, -'/comments'.length));
        if (!inner || inner.includes('/')) return sendJson(res, { error: 'bad bug id', code: 'BAD_ARGS' }, 400);
        try {
          const b = await readJson(req);
          const config = ensureDefaultConfig();
          let repo = String(b.repo || '').trim() || null;
          try {
            const { resolveRepoArg } = await import('./resolve-repo.mjs');
            repo = await resolveRepoArg(repo, config);
          } catch (e) {
            return sendJson(res, { error: e.message || 'bad repo', code: e.code || 'BAD_ARGS' }, 400);
          }
          const { commentOnBug } = await import('./bugs/base.mjs');
          const out = await commentOnBug({ repo, bugId: inner, body: b.body, agent: b.agent, config });
          return sendJson(res, { ok: true, bugId: inner, repo, ...out }, 201);
        } catch (e) {
          const code = e.code || 'PROVIDER_ERROR';
          const msg = (e.message || String(e)).toString();
          if (/host unknown|refusing to guess|set hosts|fail-closed/i.test(msg)) {
            return sendJson(res, { error: `${msg.slice(0, 400)} — set hosts["<host>"]="forgejo" in config`, code: 'UNKNOWN_HOST' }, 400);
          }
          const status = ['BAD_ARGS', 'SCAN_NO_COMPOSE', 'UNKNOWN_HOST', 'NOT_IMPLEMENTED', 'BAD_KEY', 'AMBIGUOUS'].includes(code) ? 400 : 502;
          return sendJson(res, { error: msg.slice(0, 400), code }, status);
        }
      }

      // GET /api/bugs/:id/comments?repo= — read-only timeline (no compose here)
      if (pathname.startsWith('/api/bugs/') && pathname.endsWith('/comments') && req.method === 'GET') {
        const inner = decodeURIComponent(pathname.slice('/api/bugs/'.length, -'/comments'.length));        if (!inner || inner.includes('/')) return sendJson(res, { error: 'bad bug id' }, 400);
        const repo = url.searchParams.get('repo') || null;
        try {
          const config = ensureDefaultConfig();
          const { listBugComments } = await import('./bugs/base.mjs');
          let out;
          try {
            out = await listBugComments({ repo, bugId: inner, config });
          } catch (e) {
            const msg = (e.message || '').toString();
            if (/host unknown|refusing to guess|set repos|fail-closed/i.test(msg)) {
              return sendJson(res, { error: `${msg.slice(0, 400)} — set hosts["<host>"]="forgejo" in config`, code: 'UNKNOWN_HOST' }, 400);
            }
            return sendJson(res, { bugId: inner, repo, source: 'unknown', comments: [], note: msg.slice(0, 300) });
          }
          if (out.source === 'scan') {
            return sendJson(res, { bugId: inner, repo, source: 'scan', comments: [], note: 'scan findings have no conversation' });
          }
          const cap = 100;
          const all = out.comments || [];
          const sliced = all.slice(0, cap);
          const more = all.length > cap ? all.length - cap : 0;
          const resp = { bugId: inner, repo, source: out.source, comments: sliced };
          if (more) resp.more = more;
          if (!sliced.length) resp.note = 'no comments yet';
          return sendJson(res, resp);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      // --- grom issue attachments (images) ---
      if (pathname === '/api/issues/attachments/stage' && req.method === 'POST') {
        try {
          const b = await readJson(req);
          const repo = String(b.repo || '').trim();
          const filename = String(b.filename || 'image.png').trim();
          const mime = String(b.mime || '').trim();
          const data = b.data || b.base64 || '';
          if (!repo) return sendJson(res, { error: 'repo required', code: 'BAD_ARGS' }, 400);
          if (!data) return sendJson(res, { error: 'data (base64) required', code: 'BAD_ARGS' }, 400);
          const config = ensureDefaultConfig();
          if (!config.repos?.[repo]) return sendJson(res, { error: `unknown repo ${repo}`, code: 'UNKNOWN_REPO' }, 400);
          const { getIssueStore } = await import('./issues/store.mjs');
          const store = getIssueStore(repo);
          const out = store.stageAttachment({ filename, mime, data });
          return sendJson(res, { ok: true, ...out }, 201);
        } catch (e) { return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, e.code === 'CONTENT_TOO_LARGE' ? 413 : e.code === 'BAD_MIME' ? 400 : 400); }
      }

      if (pathname.startsWith('/api/issues/attachments/staged/') && req.method === 'GET') {
        const rest = pathname.slice('/api/issues/attachments/staged/'.length);
        const slash = rest.indexOf('/');
        if (slash === -1) return sendJson(res, { error: 'bad path', code: 'BAD_ARGS' }, 400);
        const stagedId = decodeURIComponent(rest.slice(0, slash));
        const filename = decodeURIComponent(rest.slice(slash + 1));
        if (!stagedId || !filename || stagedId.includes('/') || filename.includes('/') || filename.includes('..')) return sendJson(res, { error: 'bad path', code: 'BAD_ARGS' }, 400);
        try {
          const { getXdgDataHome } = await import('./config.mjs');
          const { getStagedDir, mimeForFilename } = await import('./issues/store.mjs');
          const stagedDir = getStagedDir(null, getXdgDataHome());
          const metaPath = path.join(stagedDir, stagedId + '.json');
          if (!fs.existsSync(metaPath)) return sendJson(res, { error: 'not found', code: 'NOT_FOUND' }, 404);
          let meta;
          try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { return sendJson(res, { error: 'not found', code: 'NOT_FOUND' }, 404); }
          const p = path.join(stagedDir, stagedId + '__' + meta.filename);
          if (!fs.existsSync(p)) return sendJson(res, { error: 'not found', code: 'NOT_FOUND' }, 404);
          const buf = fs.readFileSync(p);
          const mime = meta.mime || mimeForFilename(meta.filename);
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
          res.end(buf);
          return;
        } catch (e) { return sendJson(res, { error: e.message || String(e) }, 500); }
      }

      if (pathname.startsWith('/api/issues/attachments/staged/') && req.method === 'DELETE') {
        const rest = pathname.slice('/api/issues/attachments/staged/'.length);
        const stagedId = decodeURIComponent(rest.split('/')[0]);
        if (!stagedId) return sendJson(res, { error: 'stagedId required', code: 'BAD_ARGS' }, 400);
        try {
          const body = await readJson(req).catch(() => ({}));
          const repo = String(body.repo || url.searchParams.get('repo') || '').trim();
          if (!repo) return sendJson(res, { error: 'repo required', code: 'BAD_ARGS' }, 400);
          const { getIssueStore } = await import('./issues/store.mjs');
          const store = getIssueStore(repo);
          store.removeStaged(stagedId);
          return sendJson(res, { ok: true });
        } catch (e) { return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, e.code === 'NOT_FOUND' ? 404 : 400); }
      }

      if (pathname.startsWith('/api/issues/') && pathname.includes('/attachments/') && req.method === 'GET') {
        // GET /api/issues/:id/attachments/:file
        const m = pathname.match(/^\/api\/issues\/([^/]+)\/attachments\/(.+)$/);
        if (!m) return sendJson(res, { error: 'bad path', code: 'BAD_ARGS' }, 400);
        const issueId = decodeURIComponent(m[1]);
        const filename = decodeURIComponent(m[2]);
        if (!issueId || !filename || filename.includes('/') || filename.includes('..')) return sendJson(res, { error: 'bad path', code: 'BAD_ARGS' }, 400);
        try {
          const cfg = ensureDefaultConfig();
          // find repo for this issue id by scanning tracked repos (fast: config.repos keys first)
          let repoFound = null;
          for (const r of Object.keys(cfg.repos || {})) {
            try {
              const { getIssueStore } = await import('./issues/store.mjs');
              const st = getIssueStore(r);
              try { st.getIssue(issueId); repoFound = r; break; } catch {}
            } catch {}
          }
          if (!repoFound) {
            const lf = await findLocalRepos(cfg.scanRoots, cfg);
            const matched = getTrackedRepos(lf, cfg).matched;
            for (const mm of matched) {
              try {
                const { getIssueStore } = await import('./issues/store.mjs');
                const st = getIssueStore(mm.fullName);
                try { st.getIssue(issueId); repoFound = mm.fullName; break; } catch {}
              } catch {}
            }
          }
          if (!repoFound) return sendJson(res, { error: 'issue not found', code: 'NOT_FOUND' }, 404);
          const { getAttachmentsDir, mimeForFilename } = await import('./issues/store.mjs');
          const { getXdgDataHome } = await import('./config.mjs');
          const attDir = getAttachmentsDir(repoFound, issueId, getXdgDataHome());
          const p = path.join(attDir, filename);
          const resolved = path.resolve(p);
          if (!resolved.startsWith(path.resolve(attDir) + path.sep) && resolved !== path.resolve(attDir)) return sendJson(res, { error: 'bad path', code: 'BAD_ARGS' }, 400);
          if (!fs.existsSync(resolved)) return sendJson(res, { error: 'not found', code: 'NOT_FOUND' }, 404);
          const buf = fs.readFileSync(resolved);
          const mime = mimeForFilename(filename);
          res.writeHead(200, { 'Content-Type': mime, 'Content-Length': buf.length, 'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' });
          res.end(buf);
          return;
        } catch (e) { return sendJson(res, { error: e.message || String(e) }, 500); }
      }

      // grom-113 step 4: slim history for the tag ranker. Deliberately NOT part
      // of /api/overview — hundreds of closed issues would ride every 60s poll
      // and the client diff loop for data only the suggestion chips read.
      if (pathname === '/api/issues/history' && req.method === 'GET') {
        const repo = String(url.searchParams.get('repo') || '').trim();
        const seg = repo.split('/');
        if (seg.length !== 2 || seg.some(s => !/^[A-Za-z0-9._-]+$/.test(s) || s === '.' || s === '..')) {
          return sendJson(res, { ok: false, error: 'repo required as owner/name', code: 'BAD_REPO' }, 400);
        }
        const raw = Number(url.searchParams.get('limit'));
        const limit = Math.min(500, Math.max(1, Number.isFinite(raw) && raw > 0 ? raw : 200));
        let issues = [];
        let note = null;
        try {
          const { getIssueStore } = await import('./issues/store.mjs');
          const all = getIssueStore(repo).listIssues() || [];
          issues = all
            .map(i => ({
              id: i.id,
              labels: (i.labels || []).map(l => (typeof l === 'string' ? l : l?.name || '')).filter(Boolean),
              title: String(i.title || '').slice(0, 120),
              createdAt: i.createdAt || null,
              status: i.status || 'open',
            }))
            .sort((a, b) => (Date.parse(b.createdAt || 0) || 0) - (Date.parse(a.createdAt || 0) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
            .slice(0, limit);
        } catch (e) {
          note = e.message || String(e);
        }
        return sendJson(res, { ok: true, repo, total: issues.length, issues, note });
      }

      if (pathname === '/api/issues/create' && req.method === 'POST') {
        try {
          const b = await readJson(req);
          const repo = String(b.repo || '').trim();
          const title = String(b.title || '').trim();
          if (!repo || !title) return sendJson(res, { error: 'repo and title required', code: 'BAD_ARGS' }, 400);
          if (title.length > 240) return sendJson(res, { error: 'title too long', code: 'BAD_TITLE' }, 400);
          const config = ensureDefaultConfig();
          if (!config.repos?.[repo]) return sendJson(res, { error: `unknown repo ${repo}`, code: 'UNKNOWN_REPO' }, 400);
          if (b.contextBundle?.files && !Array.isArray(b.contextBundle.files)) return sendJson(res, { error: 'contextBundle.files must be array', code: 'BAD_ARGS' }, 400);
          for (const f of (b.contextBundle?.files || [])) { if (String(f).includes('..')) return sendJson(res, { error: 'path traversal', code: 'BAD_ARGS' }, 400); }
          let createStatus = 'open';
          if (b.status !== undefined) {
            try { const { normalizeStatus } = await import('./issues/status.mjs'); createStatus = normalizeStatus(b.status); }
            catch (e) { return sendJson(res, { error: e.message || 'bad status', code: 'BAD_STATUS' }, 400); }
          }
          const { getBugSourceForRepo, getBugSource } = await import('./bugs/base.mjs');
          const { getIssueStore } = await import('./issues/store.mjs');
          const store = getIssueStore(repo);
          const issue = store.createIssue({ title, body: b.body || '', labels: b.labels || [], priority: b.priority, assignee: b.assignee, milestone: b.milestone, prompt: b.prompt, contextBundle: b.contextBundle, stagedIds: b.stagedIds || [], attachments: b.attachments || [], status: createStatus });
          try {
            const { getIssueSync } = await import('./config.mjs');
            const { mode } = getIssueSync(repo, config);
            if (mode === 'in-repo') {
              const { mirrorToInRepo } = await import('./issues/sync.mjs');
              mirrorToInRepo(repo, config, issue);
            } else if (mode === 'sidecar') {
              const { syncSidecar } = await import('./issues/sync.mjs');
              syncSidecar(repo, config).catch(() => {}).then(r => {
                if (r?.pushWarning && !warning) warning = r.pushWarning;
              });
            }
          } catch {}
          let warning = null, promotedTo = null;
          if (b.alsoCreateOnTracker) {
            try {
              const { provider, sourceName } = getBugSourceForRepo(repo, config);
              if (sourceName !== 'detail') {
                const created = await provider.createBug(repo, { title, body: b.body || '', labels: b.labels || [], prompt: b.prompt, contextBundle: b.contextBundle }, { config });
                promotedTo = { source: sourceName, id: created.id, url: created.url || null };
                store.updateIssue(issue.id, { promotedTo });
              }
            } catch (e) { warning = String(e.message || e).slice(0, 300); }
          }
          return sendJson(res, { ok: true, issue: { ...issue, promotedTo }, warning }, 201);
        } catch (e) { return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, 500); }
      }

      if (pathname.startsWith('/api/issues/') && pathname.endsWith('/promote') && req.method === 'POST') {
        try {
          const id = decodeURIComponent(pathname.slice('/api/issues/'.length, -'/promote'.length));
          const b = await readJson(req);
          const repo = String(b.repo || url.searchParams.get('repo') || '').trim();
          if (!repo) return sendJson(res, { error: 'repo required', code: 'BAD_ARGS' }, 400);
          const config = ensureDefaultConfig();
          const { getBugSourceForRepo } = await import('./bugs/base.mjs');
          const { getIssueStore } = await import('./issues/store.mjs');
          const store = getIssueStore(repo);
          const cur = store.getIssue(id);
          if (cur.promotedTo) return sendJson(res, { error: 'already promoted', code: 'ALREADY_PROMOTED', existing: cur.promotedTo }, 409);
          const { provider, sourceName } = getBugSourceForRepo(repo, config);
          const created = await provider.createBug(repo, { title: cur.title, body: cur.body, labels: cur.labels, prompt: cur.prompt, contextBundle: cur.contextBundle }, { config });
          const updated = store.updateIssue(id, { promotedTo: { source: sourceName, id: created.id, url: created.url || null } });
          if (b.closeLocal) store.closeIssue(id, { state: 'resolved', reason: 'promoted' });
          return sendJson(res, { issue: updated, promoted: { id: created.id, url: created.url || null } });
        } catch (e) { const code = e.code === 'ALREADY_PROMOTED' ? 409 : 500; return sendJson(res, { error: e.message || String(e), code: e.code || 'PROVIDER_ERROR' }, code); }
      }

      if (pathname.startsWith('/api/issues/') && req.method === 'PATCH') {
        try {
          const id = decodeURIComponent(pathname.slice('/api/issues/'.length));
          if (id.includes('/') || !id) return sendJson(res, { error: 'bad issue id', code: 'BAD_ARGS' }, 400);
          const b = await readJson(req);
          const repo = String(b.repo || url.searchParams.get('repo') || '').trim();
          if (!repo) return sendJson(res, { error: 'repo required', code: 'BAD_ARGS' }, 400);
          if (b.title !== undefined && !String(b.title).trim()) return sendJson(res, { error: 'title required', code: 'BAD_ARGS' }, 400);
          if (b.title && String(b.title).length > 240) return sendJson(res, { error: 'title too long', code: 'BAD_TITLE' }, 400);
          if (b.labels !== undefined && !Array.isArray(b.labels)) return sendJson(res, { error: 'labels must be array', code: 'BAD_ARGS' }, 400);
          if (b.contextBundle !== undefined && b.contextBundle !== null) {
            if (b.contextBundle.files && !Array.isArray(b.contextBundle.files)) return sendJson(res, { error: 'contextBundle.files must be array', code: 'BAD_ARGS' }, 400);
            for (const f of (b.contextBundle?.files || [])) { if (String(f.path || f).includes('..')) return sendJson(res, { error: 'path traversal', code: 'BAD_ARGS' }, 400); }
          }
          if (b.stagedIds !== undefined && b.stagedIds !== null && !Array.isArray(b.stagedIds)) return sendJson(res, { error: 'stagedIds must be array', code: 'BAD_ARGS' }, 400);
          if (b.removeAttachments !== undefined && b.removeAttachments !== null && !Array.isArray(b.removeAttachments)) return sendJson(res, { error: 'removeAttachments must be array', code: 'BAD_ARGS' }, 400);
          if (b.attachments !== undefined && b.attachments !== null && !Array.isArray(b.attachments)) return sendJson(res, { error: 'attachments must be array', code: 'BAD_ARGS' }, 400);
          let patchStatus = null;
          if (b.status !== undefined) {
            try { const { normalizeStatus } = await import('./issues/status.mjs'); patchStatus = normalizeStatus(b.status); }
            catch (e) { return sendJson(res, { error: e.message || 'bad status', code: 'BAD_STATUS' }, 400); }
          }
          const { getIssueStore } = await import('./issues/store.mjs');
          const { title, body, labels, priority, assignee, milestone, prompt, contextBundle, stagedIds, removeAttachments, attachments } = b;
          const patch = {
            ...(title !== undefined ? { title } : {}),
            ...(body !== undefined ? { body } : {}),
            ...(labels !== undefined ? { labels } : {}),
            ...(priority !== undefined ? { priority } : {}),
            ...(assignee !== undefined ? { assignee } : {}),
            ...(milestone !== undefined ? { milestone } : {}),
            ...(prompt !== undefined ? { prompt } : {}),
            ...(contextBundle !== undefined ? { contextBundle } : {}),
            ...(stagedIds !== undefined ? { stagedIds } : {}),
            ...(removeAttachments !== undefined ? { removeAttachments } : {}),
            ...(attachments !== undefined ? { attachments } : {}),
            ...(patchStatus !== null ? { status: patchStatus } : {}),
          };
          const store = getIssueStore(repo);
          const issue = store.updateIssue(id, patch);
          try {
            const cfg = ensureDefaultConfig();
            const { getIssueSync } = await import('./config.mjs');
            const { mode } = getIssueSync(repo, cfg);
            if (mode === 'in-repo') {
              const { mirrorToInRepo } = await import('./issues/sync.mjs');
              mirrorToInRepo(repo, cfg, issue);
            } else if (mode === 'sidecar') {
              const { syncSidecar } = await import('./issues/sync.mjs');
              syncSidecar(repo, cfg).catch(() => {});
            }
          } catch {}
          return sendJson(res, { issue });
        } catch (e) {
          const code = e.code || 'PROVIDER_ERROR';
          let status = 500;
          if (code === 'NOT_FOUND') status = 404;
          else if (['BAD_ARGS','BAD_TITLE','BAD_STATUS','BAD_MIME','CONTENT_TOO_LARGE'].includes(code)) status = 400;
          return sendJson(res, { error: e.message || String(e), code }, status);
        }
      }

      if (pathname === '/api/onboarding' && req.method === 'GET') {
        try {
          const { buildOnboardingState } = await import('./onboarding.mjs');
          const scanRoots = url.searchParams.getAll('scanRoot').filter(Boolean);
          return sendJson(res, await buildOnboardingState({ cwd: process.cwd(), scanRoots: scanRoots.length ? scanRoots : null }));
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: 'ONBOARDING_FAILED' }, 500);
        }
      }

      if (pathname === '/api/onboarding/checks' && req.method === 'POST') {
        try {
          const body = await readJson(req).catch(() => ({}));
          const providers = body?.providers && typeof body.providers === 'object' ? body.providers : {};
          const { probeTools } = await import('./onboarding.mjs');
          const checks = await probeTools(loadConfig(), { providers });
          return sendJson(res, { checks });
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: 'ONBOARDING_CHECKS_FAILED' }, 500);
        }
      }

      if (pathname === '/api/onboarding/preview' && req.method === 'POST') {
        try {
          const body = await readJson(req).catch(() => ({}));
          const plan = body?.plan || body || {};
          const { previewOnboardingPlan } = await import('./onboarding.mjs');
          const preview = previewOnboardingPlan(plan);
          return sendJson(res, { ok: preview.ok, errors: preview.errors, warnings: preview.warnings, summary: preview.summary });
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: 'ONBOARDING_PREVIEW_FAILED' }, 500);
        }
      }

      if (pathname === '/api/onboarding/save' && req.method === 'POST') {
        try {
          const body = await readJson(req).catch(() => ({}));
          const plan = body?.plan || body || {};
          const { saveOnboardingPlan, redactConfigForOnboarding } = await import('./onboarding.mjs');
          const result = saveOnboardingPlan(plan);
          if (!result.ok) return sendJson(res, { ok: false, errors: result.errors, warnings: result.warnings, summary: result.summary }, 400);
          return sendJson(res, { ok: true, path: result.path, summary: result.summary, warnings: result.warnings, config: redactConfigForOnboarding(result.config) });
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), code: 'ONBOARDING_SAVE_FAILED' }, 500);
        }
      }

      if (pathname === '/api/config' && req.method === 'GET') {
        const config = loadConfig();
        const errors = validateConfig(config);
        return sendJson(res, { config, errors, path: getConfigPath(), env: {
          hasToken: !!process.env.GROM_TOKEN,
          host: process.env.GROM_HOST || null,
          port: process.env.GROM_PORT || null,
        } });
      }

      if (pathname === '/api/agent-presets' && req.method === 'GET') {
        const { AGENT_PRESETS, AGENT_PLACEHOLDERS, AGENT_PLACEHOLDER_HELP, SCAN_PLACEHOLDER_HELP } = await import('./agent/index.mjs');
        return sendJson(res, { presets: AGENT_PRESETS, placeholders: AGENT_PLACEHOLDERS, help: AGENT_PLACEHOLDER_HELP, scanHelp: SCAN_PLACEHOLDER_HELP });
      }

      if (pathname === '/api/skill/install' && req.method === 'POST') {
        // GROM-50: install the grom SKILL.md for the user's chosen agent.
        // Body { agent? } — preset key (opencode|claude|codex|gemini) or omitted
        // to use defaults.agent. Copies .opencode/skills/grom/SKILL.md to the
        // agent's user skill dir. Not a config mutation — no saveConfigGlobal.
        let agent = null;
        try { agent = (await readJson(req))?.agent || null; } catch { agent = null; }
        if (!agent) {
          try {
            const cfg = ensureDefaultConfig();
            const raw = cfg?.defaults?.agent;
            agent = typeof raw === 'string' ? raw : (raw?.command || 'opencode');
          } catch { agent = 'opencode'; }
        }
        try {
          const { installSkillForAgent, normalizeSkillAgent } = await import('./skills.mjs');
          const out = installSkillForAgent(agent);
          return sendJson(res, { ...out, requested: normalizeSkillAgent(agent) });
        } catch (e) {
          if (e?.code === 'NOT_SUPPORTED') return sendJson(res, { error: e.message, code: 'NOT_SUPPORTED' }, 400);
          if (e?.code === 'NO_SOURCE') return sendJson(res, { error: e.message, code: 'NO_SOURCE' }, 500);
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname.startsWith('/api/bugs/') && req.method === 'GET') {
        const bugId = decodeURIComponent(pathname.slice('/api/bugs/'.length));
        if (!bugId || bugId.includes('/')) return sendJson(res, { error: 'bad bug id' }, 400);
        const tryDetail = async () => {
          const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
          const bug = await detailBugShow(bugId);
          try {
            const detailRepos = await detailReposList();
            const match = detailRepos.find(r => r.id === bug.repoId);
            if (match) bug.repo = match.fullName;
          } catch {}
          return bug;
        };
        try {
          // detail ids: single cheap lookup first. The overview fanout below
          // hits listBugs+listPRs on every repo and can take tens of seconds,
          // leaving direct bug links stuck on "Loading…" meanwhile.
          if (bugId.startsWith('bug_')) {
            try { return sendJson(res, await tryDetail()); } catch {}
          }
          // GROM-21: closed grom issues are in no overview (open-only) and no
          // tracker — ask the per-repo grom stores directly, ?repo= first when
          // the client knows it (dashboard bug view passes it). Cheap file
          // reads, so this runs before the overview fanout like bug_ above.
          if (/^grom-\d+$/i.test(bugId)) {
            try {
              const { GromBugs } = await import('./bugs/grom.mjs');
              const gromConfig = ensureDefaultConfig();
              const q = new URL(req.url, 'http://localhost').searchParams.get('repo');
              const gb = new GromBugs({ config: gromConfig });
              if (q && q.includes('/')) {
                try { const b = await gb.getBug(q, bugId); if (b && b.id) return sendJson(res, b); } catch {}
              } else {
                const gromFindings = await findLocalRepos(gromConfig.scanRoots, gromConfig);
                const gromMatched = getTrackedRepos(gromFindings, gromConfig).matched;
                for (const m of gromMatched) {
                  try { const b = await gb.getBug(m.fullName, bugId); if (b && b.id) return sendJson(res, b); } catch {}
                }
              }
            } catch {}
          }
          // try overview (works for both github and detail)
          try {
            const live = await startOverviewBuild();
            for (const r of live.repos) {
              const found = (r.pendingBugs || []).find(b => b.id === bugId);
              if (found) return sendJson(res, found);
            }
          } catch {}
          // try detail if needed
          if (!bugId.startsWith('bug_') && bugId.includes('-')) {
            try { return sendJson(res, await tryDetail()); } catch {}
          }
          // try github as fallback: search matched repos
          const config = ensureDefaultConfig();
          const localFindings = await findLocalRepos(config.scanRoots, config);
          let matched = [];
          if (config.defaults?.bugs === 'detail') {
            try { const { detailReposList } = await import('./bugs/detail.mjs'); const dr = await detailReposList(); matched = matchRepos(dr, localFindings, config).matched; } catch {}
          }
          if (!matched.length) matched = getTrackedRepos(localFindings, config).matched;
          for (const m of matched) {
            try {
              const { getBugSourceForRepo } = await import('./bugs/base.mjs');
              const { provider } = getBugSourceForRepo(m.fullName, config);
              const b = await provider.getBug(m.fullName, bugId);
              if (b) return sendJson(res, b);
            } catch {}
          }
          return sendJson(res, { error: 'bug not found' }, 404);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 404);
        }
      }

      if (pathname === '/api/worktree' && req.method === 'POST') {
        const body = await readJson(req);
        const bugId = body.bugId || body.bug_id || body.id;
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        try {
          const { createWorktree } = await import('./worktree.mjs');
          let bug = null;
          let repoFullName = body.repo || null;
          // try overview first to find repo quickly
          try {
            const live = await startOverviewBuild();
            for (const r of live.repos) {
              const found = (r.pendingBugs || []).find(b => b.id === bugId);
              if (found) { bug = found; repoFullName = r.repo; break; }
            }
          } catch {}
          if (!bug && !repoFullName) {
            // try provider search
            const cfg = ensureDefaultConfig();
            const lf = await findLocalRepos(cfg.scanRoots, cfg);
            let matched = [];
            if (cfg.defaults?.bugs === 'detail') {
              try { const { detailReposList } = await import('./bugs/detail.mjs'); const dr = await detailReposList(); matched = matchRepos(dr, lf, cfg).matched; } catch {}
            }
            if (!matched.length) matched = getTrackedRepos(lf, cfg).matched;
            for (const m of matched) {
              try {
                const { getBugSourceForRepo } = await import('./bugs/base.mjs');
                const { provider } = getBugSourceForRepo(m.fullName, cfg);
                const b = await provider.getBug(m.fullName, bugId);
                if (b) { bug = b; repoFullName = m.fullName; break; }
              } catch {}
            }
            if (!bug) {
              try {
                const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
                bug = await detailBugShow(bugId);
                const dr = await detailReposList();
                const mm = dr.find(r => r.id === bug.repoId);
                if (mm) repoFullName = mm.fullName;
                else repoFullName = bug.repo || bug.fullName;
              } catch {}
            }
          }
          if (!repoFullName) return sendJson(res, { error: `cannot resolve repo for bug ${bugId}` }, 400);
          const config = ensureDefaultConfig();
          const localFindings = await findLocalRepos(config.scanRoots, config);
          let matched = [];
          if (config.defaults?.bugs === 'detail') {
            try { const { detailReposList } = await import('./bugs/detail.mjs'); const dr = await detailReposList(); matched = matchRepos(dr, localFindings, config).matched; } catch {}
          }
          if (!matched.length) matched = getTrackedRepos(localFindings, config).matched;
          const m = matched.find(x => x.fullName === repoFullName);
          if (!m) return sendJson(res, { error: `no local checkout for ${repoFullName} (set repos.${repoFullName}.path)` }, 400);
          const { createWorktree: cw } = await import('./worktree.mjs');
          const resWt = await cw(m.path, repoFullName, bugId);
          return sendJson(res, { ok: true, repo: repoFullName, bugId, path: resWt.path, resumed: resWt.resumed, sync: resWt.sync, message: resWt.message, primary: resWt.primary, ahead: resWt.ahead, behind: resWt.behind, dirty: resWt.dirty, warning: resWt.warning, error: resWt.error, manual: resWt.manual });
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname === '/api/autofix' && req.method === 'POST') {
        const body = await readJson(req);
        const bugId = body.bugId || body.bug_id || body.id;
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        try {
          const { startAutofix } = await import('./autofix.mjs');
          const result = await startAutofix(bugId, body.autonomy ? { autonomy: body.autonomy } : {});
          return sendJson(res, result);
        } catch (e) {
          // grom-54: AMBIGUOUS (bare id multi-homed) / BAD_KEY are caller-fixable
          if (e.code === 'AMBIGUOUS' || e.code === 'BAD_KEY') return sendJson(res, { error: e.message, code: e.code, ...(e.repos ? { repos: e.repos } : {}) }, 400);
          return sendJson(res, { error: e.message || String(e), stack: e.stack }, 500);
        }
      }

      if (pathname === '/api/autofix/batch' && req.method === 'POST') {
        const body = await readJson(req);
        try {
          const { startBatchAutofix, loadOrBuildOverview, resolveSelectedBugs, clampConcurrency } = await import('./autofix/batch.mjs');
          const bugIds = Array.isArray(body.bugIds) ? body.bugIds : (Array.isArray(body.ids) ? body.ids : null);
          if (body.background && bugIds && bugIds.length) {
            const { ensureDefaultConfig } = await import('./config.mjs');
            const { createTask, listTasks } = await import('./tasks/store.mjs');
            const active = listTasks().find((t) => t.type === 'batch-autofix' && (t.status === 'running' || t.status === 'queued' || t.status === 'starting'));
            if (active) return sendJson(res, { ok: true, background: true, alreadyRunning: true, taskId: active.id, total: active.progress?.total || 0 }, 202);
            const overview = await loadOrBuildOverview(ensureDefaultConfig());
            const items = resolveSelectedBugs(bugIds, overview);
            if (!items.length) return sendJson(res, { error: 'none of the selected bugs are in the queue' }, 400);
            const { id: taskId, job } = createTask('batch-autofix', {
              items,
              concurrency: clampConcurrency(body.concurrency),
              ...(body.autonomy ? { autonomy: body.autonomy } : {}),
            });
            spawnTaskRunner(taskId);
            return sendJson(res, { ok: true, background: true, taskId, task: job, total: items.length }, 202);
          }
          const result = await startBatchAutofix({
            bugIds: bugIds && bugIds.length ? bugIds : null,
            filters: body.filters && typeof body.filters === 'object' ? body.filters : {},
            limit: body.limit,
            concurrency: body.concurrency,
            autonomy: body.autonomy || undefined,
            dryRun: !!body.dryRun,
          });
          return sendJson(res, result);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname.startsWith('/api/autofix/') && pathname.endsWith('/kill') && req.method === 'POST') {
        const raw = pathname.slice('/api/autofix/'.length);
        const bugId = decodeURIComponent(raw.replace(/\/kill\/?$/, '').split('/')[0]);
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        try {
          const { killJob } = await import('./autofix.mjs');
          const result = killJob(bugId, { reason: 'killed via API', killedBy: 'api' });
          return sendJson(res, result);
        } catch (e) {
          const code = e.message && e.message.includes('no job') ? 404 : 500;
          return sendJson(res, { error: e.message || String(e) }, code);
        }
      }

      if (pathname.startsWith('/api/jobs/') && pathname.endsWith('/kill') && req.method === 'POST') {
        const raw = pathname.slice('/api/jobs/'.length);
        const jobId = decodeURIComponent(raw.replace(/\/kill\/?$/, ''));
        if (!jobId) return sendJson(res, { error: 'jobId required' }, 400);
        try {
          // try autofix first, then watch via jobs.mjs
          try {
            const { killJob } = await import('./autofix.mjs');
            const r = killJob(jobId, { reason: 'killed via API', killedBy: 'api' });
            return sendJson(res, r);
          } catch (ae) {
            // fallback to generic jobs kill (watch)
            const { listJobs } = await import('./jobs.mjs');
            const { getJob } = await import('./jobs.mjs');
            const job = getJob(jobId);
            if (!job) throw ae;
            // watch jobs are plain files, kill via jobs helper if available
            // try to kill pid
            const pid = job.pid;
            let killed = false;
            if (pid) {
              try { process.kill(pid, 'SIGTERM'); killed = true; } catch {}
              try { process.kill(-pid, 'SIGTERM'); } catch {}
              try {
                if (pid && (() => { try { process.kill(pid, 0); return true; } catch { return false; }})()) {
                  try { process.kill(pid, 'SIGKILL'); } catch {}
                  try { process.kill(-pid, 'SIGKILL'); } catch {}
                }
              } catch {}
            }
            // update job file if possible
            try {
              const watchDir = path.join(os.homedir(), '.cache/grom/watch', jobId.replaceAll('/', '__'));
              // jobId may be encoded as owner__repo__pr — try to find actual watch job
              const base = path.join(os.homedir(), '.cache/grom/watch');
              // if direct path not found, search via listJobs
            } catch {}
            return sendJson(res, { ok: true, killed, job });
          }
        } catch (e) {
          return sendJson(res, { error: e.message || String(e) }, 500);
        }
      }

      if (pathname.startsWith('/api/autofix/') && req.method === 'GET') {
        const bugId = decodeURIComponent(pathname.slice('/api/autofix/'.length).split('/')[0]);
        if (!bugId) return sendJson(res, { error: 'bugId required' }, 400);
        const { getJobWithLog, getMonitorJob } = await import('./autofix.mjs');
        const job = getJobWithLog(bugId);
        if (!job) return sendJson(res, { error: 'no job for ' + bugId }, 404);
        try { job.monitor = getMonitorJob(bugId); } catch {}
        return sendJson(res, job);
      }

      if (pathname === '/api/autofix' && req.method === 'GET') {
        const { listJobs } = await import('./autofix.mjs');
        const jobs = listJobs();
        return sendJson(res, { jobs });
      }

      if (pathname === '/api/autofix-conflict' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo, pr, bugId, baseRef, headRef } = body;
        if (!repo || !pr) return sendJson(res, { error: 'repo and pr required' }, 400);
        try {
          // Fast claim: write the 'starting' record and answer 202 at once.
          // The slow pre-work (gh view, fetch, merge-tree, worktree) plus the
          // agent spawn continue in the background — the PR rail, task bar
          // and log all read the same record, so the run is visible from
          // this response on instead of ~45s later.
          const { startConflictAutofixAsync } = await import('./autofix.mjs');
          const result = startConflictAutofixAsync({ repo, pr, bugId, baseRef, headRef, staleBase: body.staleBase === true ? true : undefined });
          if (result && result.alreadyRunning) return sendJson(res, result, 200);
          return sendJson(res, result, 202);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), stack: e.stack }, 500);
        }
      }

      if (pathname === '/api/autofix-checks' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo, pr, bugId, baseRef, headRef, failingChecks } = body;
        if (!repo || !pr) return sendJson(res, { error: 'repo and pr required' }, 400);
        try {
          // Same fast-claim shape as /api/autofix-conflict: 202 at once, gh
          // view + worktree + agent spawn in the background. Failures land
          // on the job record, duplicates get alreadyRunning.
          const { startChecksAutofixAsync } = await import('./autofix.mjs');
          const result = startChecksAutofixAsync({ repo, pr, bugId, baseRef, headRef, failingChecks });
          if (result && result.alreadyRunning) return sendJson(res, result, 200);
          return sendJson(res, result, 202);
        } catch (e) {
          return sendJson(res, { error: e.message || String(e), stack: e.stack }, 500);
        }
      }

      if ((pathname === '/api/config' && (req.method === 'PUT' || req.method === 'POST'))) {
        const body = await readJson(req);
        // body is expected to be the config object directly or {config: {...}}
        const incoming = body.config || body;
        // normalize: ensure scanRoots is array, repos is object
        if (incoming.scanRoots && typeof incoming.scanRoots === 'string') {
          // allow comma/newline separated string
          incoming.scanRoots = incoming.scanRoots.split(/[\n,]+/).map(s=>s.trim()).filter(Boolean);
        }
        // defensive merge: old dashboard builds sent partial defaults (e.g. only agent) when
        // saving from Scanning/Repos tabs, which wiped bugs/scm back to github+github. Merge
        // with existing so missing keys don't clobber user settings. Client fix in
        // dashboard/index.html now sends full defaults, this is the server-side safety net.
        let toSave = incoming;
        try {
          const existing = loadConfig();
          const hasIncomingDefaults = incoming.defaults && typeof incoming.defaults === 'object';
          const hasIncomingScanRoots = Array.isArray(incoming.scanRoots);
          const hasIncomingRepos = incoming.repos && typeof incoming.repos === 'object';
          const hasIncomingServe = incoming.serve && typeof incoming.serve === 'object';
          const hasIncomingHosts = incoming.hosts && typeof incoming.hosts === 'object';
          const hasIncomingNotify = incoming.notify !== undefined;
          const hasIncomingAuth = incoming.auth && typeof incoming.auth === 'object';
          const hasIncomingScan = incoming.scan && typeof incoming.scan === 'object';
          const hasIncomingMcp = incoming.mcp && typeof incoming.mcp === 'object';
          const hasIncomingUi = incoming.ui && typeof incoming.ui === 'object';
          if (!hasIncomingDefaults || !hasIncomingScanRoots || !hasIncomingRepos || !hasIncomingServe || !hasIncomingHosts || !hasIncomingNotify || !hasIncomingAuth || !hasIncomingScan) {
            toSave = {
              scanRoots: hasIncomingScanRoots ? incoming.scanRoots : existing.scanRoots,
              repos: hasIncomingRepos ? incoming.repos : existing.repos,
              defaults: hasIncomingDefaults ? { ...existing.defaults, ...incoming.defaults } : existing.defaults,
              serve: hasIncomingServe ? { ...existing.serve, ...incoming.serve } : existing.serve,
              hosts: hasIncomingHosts ? incoming.hosts : existing.hosts,
              notify: hasIncomingNotify ? incoming.notify : existing.notify,
              auth: hasIncomingAuth ? { ...existing.auth, ...incoming.auth } : existing.auth,
              scan: hasIncomingScan ? incoming.scan : existing.scan,
              mcp: hasIncomingMcp ? incoming.mcp : existing.mcp,
              ui: hasIncomingUi ? incoming.ui : existing.ui,
            };
            // preserve any extra top-level keys the client sent (future-proof)
            for (const k of Object.keys(incoming)) {
              if (!['scanRoots','repos','defaults','serve','hosts','notify','auth','scan','mcp','ui'].includes(k)) toSave[k] = incoming[k];
            }
          }
        } catch {}
        const errors = validateConfig(toSave);
        if (errors.length) {
          return sendJson(res, { ok: false, errors }, 400);
        }
        saveConfig(toSave);
        return sendJson(res, { ok: true, config: toSave });
      }

      if (pathname === '/api/scan/promote' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo, findingId, target } = body;
        if (!repo || !findingId) return sendJson(res, { error: 'repo and findingId required' }, 400);
        try {
          const { promoteFinding } = await import('./scan/promote.mjs');
          const r = await promoteFinding(repo, findingId, { target });
          try {
            const { pruneClosedBugFromCache } = await import('./close.mjs');
            await pruneClosedBugFromCache(findingId);
          } catch {}
          return sendJson(res, r);
        } catch (e) { return sendJson(res, { error: e.message }, 500); }
      }
      if (pathname === '/api/scan/dismiss' && req.method === 'POST') {
        const body = await readJson(req);
        const { repo, findingId, reason } = body;
        if (!repo || !findingId) return sendJson(res, { error: 'repo and findingId required' }, 400);
        try {
          const { dismissFinding } = await import('./scan/dismiss.mjs');
          const r = dismissFinding(repo, findingId, reason || 'wontfix');
          try {
            const { pruneClosedBugFromCache } = await import('./close.mjs');
            await pruneClosedBugFromCache(findingId);
          } catch {}
          return sendJson(res, { ok: true, finding: r });
        } catch (e) { return sendJson(res, { error: e.message }, 500); }
      }
      if (pathname === '/api/scan' && req.method === 'GET') {
        const repo = new URL(req.url, 'http://localhost').searchParams.get('repo');
        if (!repo) return sendJson(res, { error: 'repo query required' }, 400);
        try {
          const { readFindings, readHistory } = await import('./scan/store.mjs');
          return sendJson(res, { repo, findings: readFindings(repo), history: readHistory(repo) });
        } catch (e) { return sendJson(res, { error: e.message }, 500); }
      }

      // Static assets under dashboard folder
      if (pathname.startsWith('/assets/')) {
        const f = path.join(path.dirname(DASHBOARD_HTML), pathname.slice(1));
        if (fs.existsSync(f)) {
          const ext = path.extname(f);
          const ct = ext === '.css' ? 'text/css' : ext === '.js' ? 'text/javascript' : 'application/octet-stream';
          return sendText(res, fs.readFileSync(f, 'utf8'), ct);
        }
      }

      sendJson(res, { error: 'not found', path: pathname }, 404);
    } catch (e) {
      console.error(e);
      sendJson(res, { error: e.message || String(e), stack: e.stack }, 500);
    }
  });
  return server;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      if (!body) return resolve({});
      try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}
