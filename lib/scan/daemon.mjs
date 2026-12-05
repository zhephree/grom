import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../exec.mjs';
import { loadConfig, getScanConfig } from '../config.mjs';
import { listTrackedFiles, getNextChunkInfo } from './chunker.mjs';
import { runScan, enrichFindings, buildCanonicalKey } from './runner.mjs';
import { stageFindings, readHistory, getScanPaths, readFindings, updateFindingStatus, readPrState, bumpPrCount, isFingerprintBlocked, isCanonicalBlocked, canonicalKey, advanceHistoryCursor, recordDaemonTick, writeScanHeartbeat } from './store.mjs';
import { findLocalRepos } from '../discover.mjs';
import { getScmProvider, getScmForRepo } from '../scm/base.mjs';
import { verifyCandidates } from './verifier.mjs';
import { meetsMinSeverity } from './risk.mjs';

// Determine if category should run on full (chunked) tick
function shouldRunOnFull(schedule) {
  return schedule === 'full-only' || schedule === 'diff-and-full';
}

function isDue(lastTickAt, intervalMinutes) {
  if (!lastTickAt) return true;
  const elapsed = Date.now() - new Date(lastTickAt).getTime();
  return elapsed >= intervalMinutes * 60 * 1000;
}

export const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1 };
export function confidenceGte(conf, min) {
  const a = CONFIDENCE_RANK[conf] || 2;
  const b = CONFIDENCE_RANK[min] || 2;
  return a >= b;
}
export function sortByConfidenceHighFirst(findings) {
  return [...findings].sort((a, b) => (CONFIDENCE_RANK[b.confidence] || 2) - (CONFIDENCE_RANK[a.confidence] || 2));
}

export const DETECTOR_CATEGORIES = new Set(['doc-drift', 'dead-code', 'security', 'a11y', 'defects']);

// Severity floor: drop findings below the category's effective floor before
// staging (per-repo override → global → none). One log line per run so a
// silent drop doesn't look like a detector miss.
function applyMinSeverityFloor(repoFullName, category, findings, catCfg) {
  const min = catCfg?.minSeverity;
  if (!min) return findings;
  const kept = findings.filter(f => meetsMinSeverity(f.severity, min));
  const dropped = findings.length - kept.length;
  if (dropped) {
    try {
      const { logPath } = getScanPaths(repoFullName);
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${category}: dropped ${dropped} finding(s) below minSeverity ${min}\n`);
    } catch {}
  }
  return kept;
}

export async function runDetectors(repoPath, category, scanCfg, opts = {}) {
  const ignorePatterns = scanCfg?.ignorePatterns || [];
  if (opts.findDriftFn && category === 'doc-drift') return opts.findDriftFn(repoPath, ignorePatterns);
  if (opts.findDeadFn && category === 'dead-code') return opts.findDeadFn(repoPath, ignorePatterns);
  if (opts.findSecurityFn && category === 'security') return opts.findSecurityFn(repoPath, ignorePatterns);
  if (opts.findA11yFn && category === 'a11y') return opts.findA11yFn(repoPath, ignorePatterns);
  if (opts.findDefectsFn && category === 'defects') return opts.findDefectsFn(repoPath, ignorePatterns);
  if (category === 'doc-drift') {
    const { findDriftCandidates } = await import('./detectors/doc-drift.mjs');
    return findDriftCandidates(repoPath, ignorePatterns);
  }
  if (category === 'dead-code') {
    const { findUnusedExports } = await import('./detectors/dead-code.mjs');
    return findUnusedExports(repoPath, ignorePatterns);
  }
  if (category === 'security') {
    const { findSecurityCandidates } = await import('./detectors/security.mjs');
    return findSecurityCandidates(repoPath, ignorePatterns);
  }
  if (category === 'a11y') {
    const { findA11yCandidates } = await import('./detectors/a11y.mjs');
    return findA11yCandidates(repoPath, ignorePatterns);
  }
  if (category === 'defects') {
    const { findDefectCandidates } = await import('./detectors/defects.mjs');
    return findDefectCandidates(repoPath, ignorePatterns);
  }
  return [];
}

export function dedupByCanonical(findings) {
  const groups = new Map();
  for (const f of (findings || [])) {
    const key = canonicalKey(f) || buildCanonicalKey(f.category, f.file, f.summary);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  const out = [];
  const dropped = [];
  for (const [, items] of groups.entries()) {
    if (items.length === 1) { out.push(items[0]); continue; }
    const sorted = sortByConfidenceHighFirst(items);
    out.push(sorted[0]);
    for (const extra of sorted.slice(1)) dropped.push(extra);
  }
  return { deduped: out, dropped };
}

async function runForCategoryInner(repoFullName, category, catCfg, scanCfg, expanded, chunkFiles, chunkIndex, totalChunks, opts = {}) {
  const verifyFn = opts.verifyFn || verifyCandidates;
  if (DETECTOR_CATEGORIES.has(category)) {
    // deterministic detectors + batched verifier
    const raw = await runDetectors(expanded, category, scanCfg, opts);
    let candidates = (raw || []).map(c => ({ ...c, repo: repoFullName, category }));
    const vModel = catCfg.verifierModel ?? scanCfg.verifierModel;
    const vBatch = catCfg.verifierBatch ?? scanCfg.verifierBatch;
    const vEndpoint = catCfg.verifierEndpoint ?? scanCfg.verifierEndpoint;
    const vApiKeyEnv = catCfg.verifierApiKeyEnv ?? scanCfg.verifierApiKeyEnv;
    // Jev (Noul) cannot verify dead-code: the evidence is an absence claim
    // ("no imports/refs found") with nothing independently checkable in the
    // state, and Jev has no repo access — so it always hedges (~0.5) and every
    // batch falls back to the generative model (double-pay). The deterministic
    // detector already searched the whole checkout, so for dead-code a Jev
    // verifier adds cost without signal — trust the detector. Generative
    // (non-Jev) verifiers run in the repo worktree and can re-grep, so they
    // still apply.
    const isJevModel = String(vModel || '').toLowerCase().startsWith('jev');
    if (vModel && candidates.length && !(category === 'dead-code' && isJevModel)) {
      const verifyCfg = { model: vModel, batch: vBatch, endpoint: vEndpoint, verifierEndpoint: vEndpoint, apiKeyEnv: vApiKeyEnv, verifierApiKeyEnv: vApiKeyEnv, repo: repoFullName, repoPath: expanded, category, agent: scanCfg.agent };
      const v = await verifyFn(candidates, verifyCfg, scanCfg, { repo: repoFullName, repoPath: expanded, category, scanCfg });
      candidates = v.yes || [];
    } else if (category === 'dead-code' && isJevModel && candidates.length) {
      try {
        const { logPath } = getScanPaths(repoFullName);
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] verifier: skipping jev for dead-code model=${vModel} (noul cannot verify absence claims) trusting ${candidates.length} deterministic candidates\n`);
      } catch {}
    }
    // enrich for staging (fingerprint, id, evidenceHash)
    candidates = applyMinSeverityFloor(repoFullName, category, candidates, catCfg);
    if (!candidates.length) return { findings: [], staged: [] };
    const enriched = enrichFindings(candidates, { repo: repoFullName, category });
    const { deduped } = dedupByCanonical(enriched);
    const { staged } = stageFindings(repoFullName, deduped);
    return { findings: deduped, staged: staged || [] };
  }
  // fallback to LLM scan (runner) for other categories
  const runScanFn = opts.runScanFn || runScan;
  const runRes = await runScanFn({ repo: repoFullName, repoPath: expanded, files: chunkFiles, category, chunkIndex, totalChunks, diffFiles: [], config: opts.config });
  let findings = runRes.findings || [];
  findings = applyMinSeverityFloor(repoFullName, category, findings, catCfg);
  if (findings.length) {
    const { deduped } = dedupByCanonical(findings);
    const { staged } = stageFindings(repoFullName, deduped);
    return { findings: deduped, staged: staged || [] };
  }
  return { findings, staged: [] };
}

// Heartbeat wrapper: announces active scans in daemon.json so the task queue
// (and `grom jobs`) can show them. Covers daemon ticks and CLI scans —
// both funnel through here. Zero body diff in the inner function.
export async function runForCategory(repoFullName, category, catCfg, scanCfg, expanded, chunkFiles, chunkIndex, totalChunks, opts = {}) {
  const hb = { pid: process.pid, startedAt: new Date().toISOString(), category, chunkIndex, totalChunks };
  try { writeScanHeartbeat(repoFullName, hb); } catch {}
  try {
    return await runForCategoryInner(repoFullName, category, catCfg, scanCfg, expanded, chunkFiles, chunkIndex, totalChunks, opts);
  } finally {
    try { writeScanHeartbeat(repoFullName, null); } catch {}
  }
}

async function fetchPrFilesGithub(repoFullName, prNumber) {
  try {
    const { stdout } = await execFileAsync('gh', ['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'files'], { timeout: 8000, maxBuffer: 5 * 1024 * 1024 });
    const data = JSON.parse(stdout);
    const files = data.files || [];
    // files can be array of {path} or strings
    return files.map(f => typeof f === 'string' ? f : (f.path || f.filename || '')).filter(Boolean).slice(0, 20);
  } catch {
    throw new Error('gh pr view failed');
  }
}

async function fetchPrFilesForgejo(repoFullName, prNumber) {
  try {
    // tea pr view equivalent: tea pr view --repo owner/repo --output json or tea pulls?
    // fallback to gh-like? Use tea if available.
    const { stdout } = await execFileAsync('tea', ['pr', 'view', '--repo', repoFullName, String(prNumber), '--output', 'json'], { timeout: 8000, maxBuffer: 5 * 1024 * 1024 });
    // try parse - tea output varies; if we can't parse, throw to fail-open
    let files = [];
    try {
      const data = JSON.parse(stdout);
      files = data.files || data.changedFiles || [];
      if (Array.isArray(files)) files = files.map(f => typeof f === 'string' ? f : (f.path || f.filename || '')).filter(Boolean);
    } catch {
      // if tea not json, fallback: try list files via tea api? For now return empty to fail-open
      throw new Error('tea parse failed');
    }
    return files.slice(0, 20);
  } catch {
    throw new Error('tea pr view failed');
  }
}

export async function fetchManualPrFiles(repoFullName, scm, opts = {}) {
  const listPRsFn = opts.listPRsFn || null;
  const fetchPrFilesFn = opts.fetchPrFilesFn || null;
  if (fetchPrFilesFn) {
    // used in tests to stub
    try {
      return await fetchPrFilesFn(repoFullName);
    } catch (e) {
      throw e;
    }
  }
  let prs = [];
  try {
    if (listPRsFn) {
      prs = await listPRsFn(repoFullName);
    } else {
      const cfg = loadConfig();
      const { getScmProvider: _get } = await import('../scm/base.mjs');
      const provider = _get(scm || cfg?.defaults?.scm || 'github', { config: cfg, repo: repoFullName });
      prs = await provider.listPRs();
    }
  } catch (e) {
    // fail-open: if listPRs fails, skip overlap check
    try {
      const { logPath } = getScanPaths(repoFullName);
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, `[${new Date().toISOString()}] fetchManualPrFiles listPRs failed: ${e.message}\n`);
    } catch {}
    return { fileSet: new Set(), skippedDueToError: true, prFiles: new Map() };
  }
  const manualPRs = prs.filter(pr => {
    const head = pr.headRefName || pr.branch || pr.head_branch || '';
    // ignore our own scan PRs
    if (String(head).startsWith('fix/scan-')) return false;
    const state = String(pr.state || '').toUpperCase();
    if (state && state !== 'OPEN') return false;
    return true;
  }).slice(0, 5);

  const fileSet = new Set();
  const prFiles = new Map();
  for (const pr of manualPRs) {
    const num = pr.number || pr.id;
    if (!num) continue;
    try {
      let files = [];
      if (scm === 'forgejo' || String(scm).toLowerCase() === 'forgejo') {
        files = await fetchPrFilesForgejo(repoFullName, num);
      } else {
        files = await fetchPrFilesGithub(repoFullName, num);
      }
      // cap 20 already in fetch
      prFiles.set(String(num), files);
      for (const f of files) fileSet.add(f);
    } catch (e) {
      try {
        const { logPath } = getScanPaths(repoFullName);
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] fetchManualPrFiles pr #${num} failed: ${e.message}\n`);
      } catch {}
      // fail-open per-pr: just skip that pr's files
      continue;
    }
  }
  return { fileSet, prFiles, skippedDueToError: false };
}

export async function maybeAutoPR(repoFullName, candidates, opts = {}) {
  const startAutofixFn = opts.startAutofixFn || null;
  const scm = opts.scm || 'github';
  const scanCfg = opts.scanCfg || null;
  const logPath = getScanPaths(repoFullName).logPath;
  const log = (msg) => {
    try { fs.mkdirSync(path.dirname(logPath), { recursive: true }); fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${msg}\n`); } catch {}
  };

  // pre-fetch manual PR file overlap (fail-open)
  let overlapFileSet = new Set();
  let prFilesMap = new Map();
  let overlapError = false;
  try {
    const res = await fetchManualPrFiles(repoFullName, scm, opts);
    overlapFileSet = res.fileSet || new Set();
    prFilesMap = res.prFiles || new Map();
    overlapError = !!res.skippedDueToError;
  } catch (e) {
    log(`fetchManualPrFiles failed: ${e.message} — fail-open, skipping overlap check`);
    overlapError = true;
  }

  const opened = [];
  const skipped = [];

  // pre-sort and pre-dedup candidates by file+category+normalized summary
  // (keep best confidence). Prevents twin scan PRs when two staged twins
  // with different fingerprints arrive in one tick.
  const sortedCandidates = sortByConfidenceHighFirst(candidates || []);
  const { deduped: uniqueCandidates, dropped: twinDrops } = dedupByCanonical(sortedCandidates);
  for (const twin of twinDrops) {
    skipped.push({ finding: twin.id, reason: 'duplicate-canonical' });
    log(`auto-PR skipped ${twin.id} (${twin.file}) — duplicate canonical twin in same tick`);
  }

  // layer 3b — scan-PR file overlap: a candidate for a file+category that
  // already has a pr-open scan finding stays staged instead of opening a twin.
  let openScanCanonical = new Set();
  let openScanFiles = new Set();
  try {
    const all = readFindings(repoFullName).filter(f => f.status === 'pr-open');
    for (const f of all) {
      try { openScanCanonical.add(canonicalKey(f)); } catch {}
      if (f.file) openScanFiles.add(String(f.file).trim());
      // also index bare file+category for conservative fallback
      if (f.file && f.category) openScanFiles.add(`${String(f.file).trim()}::${f.category}`);
    }
  } catch (e) {
    log(`openScanFiles read failed: ${e.message} — fail-open`);
  }

  for (const finding of uniqueCandidates) {
    // layer 1+2: canonical exact / inflight pr-open (with legacy fp fallback)
    const blocked = isCanonicalBlocked(repoFullName, finding);
    if (blocked.blocked) {
      skipped.push({ finding: finding.id, reason: blocked.reason });
      continue;
    }
    const legacy = isFingerprintBlocked(repoFullName, finding.fingerprint);
    if (legacy.blocked) {
      skipped.push({ finding: finding.id, reason: legacy.reason });
      continue;
    }
    // also check if still present as pr-open in findings (covers restart window where history not yet updated)
    // isCanonicalBlocked already covers that via findings check

    // layer 3: manual PR file overlap
    if (!overlapError && overlapFileSet.size > 0 && finding.file) {
      const normFile = String(finding.file).trim();
      // check direct match or if finding.file in set
      let overlappingPR = null;
      for (const [prNum, files] of prFilesMap.entries()) {
        if (files.includes(normFile) || overlapFileSet.has(normFile)) {
          // need to find which pr contains it; first match
          if (files.includes(normFile)) { overlappingPR = prNum; break; }
        }
      }
      // fallback: if fileSet has it but we didn't map, pick first
      if (!overlappingPR && overlapFileSet.has(normFile)) {
        // find first pr containing it
        for (const [prNum, files] of prFilesMap.entries()) {
          if (files.includes(normFile)) { overlappingPR = prNum; break; }
        }
        if (!overlappingPR) overlappingPR = [...prFilesMap.keys()][0] || null;
      }
      if (overlapFileSet.has(normFile)) {
        // mark as skippedDueToManualPR, stay staged
        try {
          updateFindingStatus(repoFullName, finding.id, 'staged', { skippedDueToManualPR: overlappingPR ? Number(overlappingPR) || overlappingPR : true, reason: 'manual-pr-overlap' });
          log(`auto-PR skipped ${finding.id} (${finding.file}) — file touched by manual PR #${overlappingPR}`);
        } catch (e) {
          log(`failed to mark skippedDueToManualPR for ${finding.id}: ${e.message}`);
        }
        skipped.push({ finding: finding.id, reason: 'manual-pr-overlap', pr: overlappingPR });
        continue;
      }
    }

    // layer 3b: scan-PR overlap — same canonical issue or same file+category
    // already pr-open from an earlier scan PR. Keep staged, don't twin.
    {
      const normFile = finding.file ? String(finding.file).trim() : '';
      let canon = '';
      try { canon = canonicalKey(finding); } catch {}
      const fileCat = normFile && finding.category ? `${normFile}::${finding.category}` : '';
      if ((canon && openScanCanonical.has(canon)) || (fileCat && openScanFiles.has(fileCat))) {
        try {
          updateFindingStatus(repoFullName, finding.id, 'staged', { skippedDueToScanPR: true, reason: 'scan-pr-overlap' });
          log(`auto-PR skipped ${finding.id} (${finding.file}) — same issue already pr-open from scan`);
        } catch (e) {
          log(`failed to mark skippedDueToScanPR for ${finding.id}: ${e.message}`);
        }
        skipped.push({ finding: finding.id, reason: 'scan-pr-overlap' });
        continue;
      }
    }

    // check daily/tick caps via pr-state (caller already slices by remaining, but double-check fail-open)
    // if remaining handled upstream, we just attempt.

    // idempotency: skip if an autofix job for this finding is already running
    try {
      const { getAutofixJobDir } = await import('../autofix.mjs');
      const jobDir = getAutofixJobDir(finding.id);
      const jobPath = jobDir + '/job.json';
      if (fs.existsSync(jobPath)) {
        try {
          const job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
          const pid = job.pid;
          let alive = false;
          try { if (pid) process.kill(pid, 0); alive = true; } catch {}
          if (job.status === 'running' && alive) {
            log(`auto-PR skipped ${finding.id} — autofix already running (pid ${pid})`);
            skipped.push({ finding: finding.id, reason: 'already-running' });
            continue;
          }
        } catch {}
      }
    } catch {
      // fail-open: if we can't check, proceed to startAutofix
    }

    // attempt auto-PR via startAutofix
    try {
      let res;
      if (startAutofixFn) {
        res = await startAutofixFn(finding.id);
      } else {
        const { startAutofix } = await import('../autofix.mjs');
        res = await startAutofix(finding.id);
      }
      // startAutofix only spawns the agent — the PR number arrives later via
      // the monitor, so res almost never carries pr/number. If the job was
      // already running, leave the finding alone (no status churn, no cap burn).
      if (res?.alreadyRunning) {
        log(`auto-PR skipped ${finding.id} — autofix already running`);
        skipped.push({ finding: finding.id, reason: 'already-running' });
        continue;
      }
      const prNumber = res?.pr ?? res?.number ?? null;
      const prUrl = res?.url ?? null;
      try {
        // prNumber null here is the normal async case, not a ghost yet — flag
        // it pending so reconcilePrOpenOrphans can tell "agent working" apart
        // from abandoned entries and demote the latter back to staged.
        updateFindingStatus(repoFullName, finding.id, 'pr-open', {
          prOpenedAt: new Date().toISOString(),
          prNumber,
          prUrl,
          autoPR: true,
          prPending: !prNumber,
          ...(res?.pid ? { autofixPid: res.pid } : {}),
        });
      } catch (e) {
        log(`updateFindingStatus pr-open failed for ${finding.id}: ${e.message}`);
      }
      try { bumpPrCount(repoFullName, 1); } catch (e) { log(`bumpPrCount failed: ${e.message}`); }
      opened.push({ finding: finding.id, res, pending: !prNumber });
      // intra-tick twin guard: index this finding in-memory so a later
      // candidate for the same canonical issue or file+category in this
      // same tick hits layer 3b instead of opening a duplicate PR.
      try {
        const c = canonicalKey(finding);
        if (c) openScanCanonical.add(c);
      } catch {}
      try {
        const nf = finding.file ? String(finding.file).trim() : '';
        if (nf) openScanFiles.add(nf);
        if (nf && finding.category) openScanFiles.add(`${nf}::${finding.category}`);
      } catch {}
      log(prNumber ? `auto-PR opened for ${finding.id} (${finding.file})` : `auto-PR pending for ${finding.id} (${finding.file}) — agent started, no PR number yet`);
    } catch (e) {
      log(`auto-PR failed for ${finding.id}: ${e.message}`);
      skipped.push({ finding: finding.id, reason: 'autofix-failed', error: e.message });
      // stay staged
    }
  }
  return { opened, skipped };
}

async function tickOneRepo(repoFullName, scanCfg, opts = {}) {
  const runScanFn = opts.runScanFn || runScan;
  const listFilesFn = opts.listFilesFn || listTrackedFiles;
  const repoPath = opts.repoPath || null; // if not provided, try to resolve via config then discovery
  let resolvedPath = repoPath;
  if (!resolvedPath) {
    // try to find path from config
    const cfg = opts.config || loadConfig();
    const entry = cfg.repos?.[repoFullName];
    resolvedPath = entry?.path ? entry.path.replace(/^~/, process.env.HOME || '') : null;
    if (!resolvedPath) {
      // fallback: discovered checkout via scanRoots (covers repos like zhephree/504comedy that have no explicit path but have a local clone)
      try {
        if (opts.localByName) {
          resolvedPath = opts.localByName.get(repoFullName) || null;
        } else {
          const findFn = opts.findLocalReposFn || findLocalRepos;
          const locals = await findFn(cfg.scanRoots || [], cfg);
          const filtered = (() => {
            const sorted = [...locals].filter(l => l.fullName).sort((a, b) => a.path.length - b.path.length);
            const kept = [];
            for (const loc of sorted) {
              if (!kept.some(k => loc.path === k.path || loc.path.startsWith(k.path + '/'))) kept.push(loc);
            }
            return kept;
          })();
          const map = new Map(filtered.map(l => [l.fullName, l.path]));
          resolvedPath = map.get(repoFullName) || null;
        }
      } catch {}
    }
    if (!resolvedPath) return { repo: repoFullName, skipped: 'no-path' };
  }
  const expanded = resolvedPath.startsWith('~') ? resolvedPath.replace(/^~/, process.env.HOME || '') : resolvedPath;
  const files = await listFilesFn(expanded, scanCfg.ignorePatterns);
  const history = readHistory(repoFullName);
  const cursor = history.cursor || { chunkIndex: -1, totalChunks: 0 };
  const { chunkIndex, files: chunkFiles, totalChunks } = getNextChunkInfo(files, scanCfg.daemon.chunkSize, cursor);
  // if no files
  if (chunkFiles.length === 0) {
    advanceHistoryCursor(repoFullName, chunkIndex, totalChunks);
    return { repo: repoFullName, chunkIndex, totalChunks, files: [], skipped: 'empty' };
  }
  const results = [];
  let allStagedThisTick = [];
  for (const [cat, catCfg] of Object.entries(scanCfg.categories || {})) {
    if (!catCfg.enabled) continue;
    if (!shouldRunOnFull(catCfg.schedule)) continue;
    try {
      const { findings, staged } = await runForCategory(repoFullName, cat, catCfg, scanCfg, expanded, chunkFiles, chunkIndex, totalChunks, opts);
      if (staged && staged.length) allStagedThisTick.push(...staged);
      results.push({ category: cat, findings: findings?.length || 0, ok: true });
    } catch (e) {
      results.push({ category: cat, ok: false, error: e.message });
      // log to scan.log
      try {
        const { logPath } = getScanPaths(repoFullName);
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, `[${new Date().toISOString()}] daemon ${cat} failed: ${e.message}\n`);
      } catch {}
    }
  }

  // --- auto-PR after staging (per plan) ---
  let autoPR = null;
  try {
    // collect all staged findings that are eligible for auto-PR (action pr + confidence gate)
    const allFindings = readFindings(repoFullName).filter(f => f.status === 'staged');
    // filter by category config action/minConfidence
    const stagedForPr = allFindings.filter(f => {
      const catCfg = scanCfg.categories?.[f.category];
      if (!catCfg) return false;
      if (catCfg.action !== 'pr') return false;
      const minConf = catCfg.minConfidence || 'medium';
      if (!confidenceGte(f.confidence || 'medium', minConf)) return false;
      return meetsMinSeverity(f.severity, catCfg.minSeverity);
    });
    if (stagedForPr.length) {
      const sorted = sortByConfidenceHighFirst(stagedForPr);
      const prState = readPrState(repoFullName);
      const maxDay = scanCfg.limits?.maxPRsPerDay ?? 3;
      const maxTick = scanCfg.limits?.maxPRsPerTick ?? 2;
      const remainingDay = Math.max(0, maxDay - (prState.count || 0));
      if (remainingDay === 0) {
        try {
          const { logPath } = getScanPaths(repoFullName);
          fs.mkdirSync(path.dirname(logPath), { recursive: true });
          fs.appendFileSync(logPath, `[${new Date().toISOString()}] pr cap hit (daily ${prState.count}/${maxDay}) — ${stagedForPr.length} staged remain\n`);
        } catch {}
        autoPR = { skipped: 'daily-cap', count: stagedForPr.length };
      } else {
        const remainingTick = Math.min(maxTick, remainingDay);
        const slice = sorted.slice(0, remainingTick);
        if (slice.length) {
          const scm = opts.scm || (opts.config?.repos?.[repoFullName]?.scm) || 'github';
          // allow injection of scm via resolved provider? prefer global config
          let effectiveScm = scm;
          try {
            const cfgForScm = opts.config || loadConfig();
            effectiveScm = cfgForScm.repos?.[repoFullName]?.scm || cfgForScm.defaults?.scm || scm;
          } catch {}
          const res = await maybeAutoPR(repoFullName, slice, { scm: effectiveScm, scanCfg, ...opts });
          autoPR = res;
          // GROM-44: creation watcher for scan PRs that already have a number
          // (prPending ones are covered by the overview backfill when the
          // monitor records prNumber). Fail-open, never fails the tick.
          try {
            const mergeFn = opts.maybeAutoMergeFn || null;
            const openedWithNum = (res?.opened || []).filter((o) => o && !o.pending);
            if (openedWithNum.length) {
              const cfgForMerge = opts.config || loadConfig();
              const { maybeAutoMergeByRisk: _autoMerge } = mergeFn ? { maybeAutoMergeByRisk: mergeFn } : await import('../tasks/handlers/merge.mjs');
              for (const o of openedWithNum) {
                try {
                  let risk = null;
                  try {
                    const all = readFindings(repoFullName);
                    const f = all.find((x) => x.id === (o.finding || o.id));
                    if (f?.risk) risk = f.risk;
                  } catch {}
                  const prNum = o?.res?.pr ?? o?.res?.number ?? o?.prNumber ?? o?.pr ?? null;
                  if (prNum == null) continue;
                  await _autoMerge(repoFullName, { number: prNum, headRefName: `fix/${o.finding || o.id || ''}`, state: 'OPEN', risk }, cfgForMerge, { ...opts });
                } catch {}
              }
            }
          } catch {}
        }
      }
    }
  } catch (e) {
    try {
      const { logPath } = getScanPaths(repoFullName);
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.appendFileSync(logPath, `[${new Date().toISOString()}] auto-PR error: ${e.message}\n`);
    } catch {}
  }

  // advance cursor after all categories for this chunk (locked RMW so
  // concurrent ticks can't clobber fingerprint state)
  advanceHistoryCursor(repoFullName, chunkIndex, totalChunks);
  // update daemon.json lastTick (locked RMW)
  try {
    recordDaemonTick(repoFullName, chunkIndex);
  } catch {}
  return { repo: repoFullName, chunkIndex, totalChunks, results, autoPR };
}

// In-flight flag for tick(). Module-level so concurrent callers (e.g. two
// scheduler firings) share it.
let tickInFlight = false;

export async function tick(globalConfig, opts = {}) {
  // reentrancy guard: the serve scheduler fires every 30s but a scan cycle
  // takes minutes — skip overlapping ticks instead of running duplicate scans
  if (tickInFlight) return [{ skipped: 'in-flight' }];
  tickInFlight = true;
  try {
    return await tickInner(globalConfig, opts);
  } finally {
    tickInFlight = false;
  }
}

async function tickInner(globalConfig, opts = {}) {
  const config = globalConfig || loadConfig();
  const daemonResults = [];
  // lazily-built local checkout map for fallback path resolution (avoid scanning on every repo)
  let localByName = opts.localByName || null;
  const findFn = opts.findLocalReposFn || findLocalRepos;
  async function ensureLocalMap() {
    if (localByName) return localByName;
    try {
      const locals = await findFn(config.scanRoots || [], config);
      // filter out nested checkouts (e.g. submodules like micropython/lib/mbedtls inside micropython)
      // keep outermost only so we don't scan dependencies as top-level repos
      const filtered = (() => {
        const sorted = [...locals].filter(l => l.fullName).sort((a, b) => a.path.length - b.path.length);
        const kept = [];
        for (const loc of sorted) {
          if (!kept.some(k => loc.path === k.path || loc.path.startsWith(k.path + '/'))) kept.push(loc);
        }
        return kept;
      })();
      localByName = new Map(filtered.map(l => [l.fullName, l.path]));
    } catch {
      localByName = new Map();
    }
    return localByName;
  }
  for (const repoFullName of Object.keys(config.repos || {})) {
    if (config.repos[repoFullName]?.enabled === false) continue;
    const scanCfg = getScanConfig(repoFullName, config);
    if (!scanCfg.enabled) continue;
    // check if any category wants full
    const wantsFull = Object.values(scanCfg.categories || {}).some(c => c.enabled && shouldRunOnFull(c.schedule));
    if (!wantsFull) continue;
    // check interval
    const { daemonPath } = getScanPaths(repoFullName);
    let lastTickAt = null;
    try { lastTickAt = JSON.parse(fs.readFileSync(daemonPath, 'utf8')).lastTickAt; } catch {}
    if (!isDue(lastTickAt, scanCfg.daemon.intervalMinutes)) {
      daemonResults.push({ repo: repoFullName, skipped: 'interval' });
      continue;
    }
    // resolve path via opts/config/discovery — share local map across repos in this tick
    let map = localByName;
    if (!opts.repoPath) {
      const entry = config.repos?.[repoFullName];
      const hasExplicitPath = !!(entry?.path && entry.path.trim());
      if (!hasExplicitPath) map = await ensureLocalMap();
    } else {
      map = localByName; // already set if needed
    }
    const r = await tickOneRepo(repoFullName, scanCfg, { ...opts, config, localByName: map });
    daemonResults.push(r);
  }
  return daemonResults;
}
