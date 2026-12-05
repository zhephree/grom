import fs from 'node:fs';
import path from 'node:path';
import { getXdgCacheHomeExported } from '../config.mjs';
import { computeEvidenceHash, computeFingerprint, normalizeSummary, buildCanonicalKey } from './runner.mjs';
import { scoreRisk } from './risk.mjs';

const CONF_RANK = { high: 3, medium: 2, low: 1 };
function confRank(c) { return CONF_RANK[c] || 2; }

export function canonicalKey(finding) {
  if (!finding || typeof finding !== 'object') return '';
  return buildCanonicalKey(finding.category, finding.file, finding.summary);
}

export function canonicalFingerprint(finding) {
  if (!finding || typeof finding !== 'object') return '';
  return computeFingerprint(finding.category, finding.file, finding.evidence, finding.summary);
}

function scanDir(repoFullName) {
  const base = getXdgCacheHomeExported();
  const key = repoFullName.replaceAll('/', '__');
  return path.join(base, 'grom/scan', key);
}

export function getScanPaths(repoFullName) {
  const dir = scanDir(repoFullName);
  return {
    dir,
    findingsPath: path.join(dir, 'findings.json'),
    historyPath: path.join(dir, 'history.json'),
    daemonPath: path.join(dir, 'daemon.json'),
    prStatePath: path.join(dir, 'pr-state.json'),
    lockPath: path.join(dir, 'scan.lock'),
    logPath: path.join(dir, 'scan.log'),
    jobsPath: path.join(dir, 'jobs.json'),
  };
}

function todayUTC() {
  return new Date().toISOString().slice(0, 10);
}

export function readPrState(repoFullName) {
  const { prStatePath } = getScanPaths(repoFullName);
  try {
    const raw = JSON.parse(fs.readFileSync(prStatePath, 'utf8'));
    const today = todayUTC();
    if (raw.date !== today) {
      return { date: today, count: 0, updatedAt: new Date().toISOString() };
    }
    return raw;
  } catch {
    return { date: todayUTC(), count: 0, updatedAt: new Date().toISOString() };
  }
}

export function bumpPrCount(repoFullName, n = 1) {
  const { prStatePath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    let cur;
    try {
      cur = JSON.parse(fs.readFileSync(prStatePath, 'utf8'));
    } catch {
      cur = { date: todayUTC(), count: 0, updatedAt: new Date().toISOString() };
    }
    const today = todayUTC();
    if (cur.date !== today) {
      cur = { date: today, count: 0, updatedAt: new Date().toISOString() };
    }
    cur.count = (cur.count || 0) + n;
    cur.updatedAt = new Date().toISOString();
    cur.date = today;
    atomicWrite(prStatePath, JSON.stringify(cur, null, 2) + '\n');
    return cur;
  });
}

export function isFingerprintBlocked(repoFullName, fingerprint) {
  // checks history + findings for pr-open|fixed|dismissed
  try {
    // lazily migrate old evidence-keyed history so alias hits resolve
    try { migrateHistoryToCanonical(repoFullName); } catch {}
    const hist = readHistory(repoFullName);
    const h = hist.fingerprints?.[fingerprint];
    if (h && (h.status === 'pr-open' || h.status === 'fixed' || h.status === 'dismissed')) return { blocked: true, reason: h.status, source: 'history' };
    // alias hit: an old fingerprint whose canonical twin is blocked
    for (const [fp, entry] of Object.entries(hist.fingerprints || {})) {
      if (fp === fingerprint) continue;
      if (entry?.aliasedTo === fingerprint && (entry.status === 'pr-open' || entry.status === 'fixed' || entry.status === 'dismissed')) {
        return { blocked: true, reason: entry.status, source: 'history-alias' };
      }
    }
  } catch {}
  try {
    const findings = readFindings(repoFullName);
    const f = findings.find(x => x.fingerprint === fingerprint && x.status === 'pr-open');
    if (f) return { blocked: true, reason: 'pr-open', source: 'findings' };
  } catch {}
  return { blocked: false };
}

export function isCanonicalBlocked(repoFullName, finding) {
  // Primary dedup gate for maybeAutoPR: same file+category+normalized
  // summary already pr-open/fixed/dismissed -> block. Accepts a finding
  // object or { category, file, summary, fingerprint }.
  try { migrateHistoryToCanonical(repoFullName); } catch {}
  const key = finding && typeof finding === 'object' ? canonicalKey(finding) : '';
  const fp = finding && typeof finding === 'object'
    ? (finding.fingerprint || canonicalFingerprint(finding))
    : String(finding || '');
  const canonicalFp = finding && typeof finding === 'object' ? canonicalFingerprint(finding) : fp;
  try {
    const hist = readHistory(repoFullName);
    const h = hist.fingerprints?.[canonicalFp] || (fp && hist.fingerprints?.[fp]);
    if (h && (h.status === 'pr-open' || h.status === 'fixed' || h.status === 'dismissed')) {
      return { blocked: true, reason: h.status, source: 'history' };
    }
  } catch {}
  try {
    const findings = readFindings(repoFullName);
    // exact canonical fingerprint hit
    if (canonicalFp) {
      const exact = findings.find(x => x.fingerprint === canonicalFp && (x.status === 'pr-open' || x.status === 'fixed' || x.status === 'dismissed'));
      if (exact) return { blocked: true, reason: exact.status, source: 'findings' };
    }
    // canonical-key hit (covers pre-migration findings whose fp hasn't rehashed yet)
    if (key) {
      const twin = findings.find(x => canonicalKey(x) === key && (x.status === 'pr-open' || x.status === 'fixed' || x.status === 'dismissed'));
      if (twin) return { blocked: true, reason: twin.status, source: 'findings-canonical' };
    }
    // legacy exact-fp fallback during migration window
    if (fp && fp !== canonicalFp) {
      const legacy = findings.find(x => x.fingerprint === fp && x.status === 'pr-open');
      if (legacy) return { blocked: true, reason: 'pr-open', source: 'findings-legacy' };
    }
  } catch {}
  return { blocked: false };
}

/**
 * Merge old evidence-keyed history/findings into canonical keys.
 * Rehashes findings to summary-stable fingerprints, dedups twins by
 * canonical key (keeping pr-open > fixed > dismissed > staged, then highest
 * confidence, then earliest), and aliases old history entries.
 * Safe to call repeatedly; no-op once migrated.
 */
function migrateNoLock(findings, history) {
  let changed = false;
  const now = new Date().toISOString();
  const STATUS_RANK = { 'pr-open': 4, fixed: 3, dismissed: 2, staged: 1 };
  // group findings by canonical fingerprint
  const groups = new Map();
  for (const f of findings) {
    let canonFp = f.fingerprint;
    try {
      if (f.category && f.file && f.summary) canonFp = computeFingerprint(f.category, f.file, f.evidence, f.summary);
    } catch {}
    if (!groups.has(canonFp)) groups.set(canonFp, []);
    groups.get(canonFp).push({ f, canonFp });
  }
  const deduped = [];
  for (const [canonFp, items] of groups.entries()) {
    if (items.length === 1) {
      const { f } = items[0];
      // back-compat: leave custom (non-sha256:) test fingerprints alone
      if (f.fingerprint !== canonFp && String(f.fingerprint || '').startsWith('sha256:')) {
        const oldFp = f.fingerprint;
        f.fingerprint = canonFp;
        f.id = `scan-${f.category}-${canonFp.slice(7, 13)}`;
        // alias old history entry forward
        const oldHist = history.fingerprints?.[oldFp];
        if (oldHist && !history.fingerprints[canonFp]) {
          history.fingerprints[canonFp] = { ...oldHist, lastSeen: oldHist.lastSeen || now, aliasedFrom: [...(oldHist.aliasedFrom || []), oldFp] };
          changed = true;
        } else if (oldHist && history.fingerprints[canonFp]) {
          const cur = history.fingerprints[canonFp];
          cur.aliasedFrom = [...new Set([...(cur.aliasedFrom || []), ...(oldHist.aliasedFrom || []), oldFp])];
          changed = true;
        } else if (!history.fingerprints[canonFp]) {
          history.fingerprints[canonFp] = { firstSeen: f.createdAt || now, lastSeen: now, status: f.status || 'staged', evidenceHash: f.evidenceHash };
          changed = true;
        }
        // mark old entry as alias so legacy exact checks still resolve
        if (history.fingerprints[oldFp] && oldFp !== canonFp) {
          history.fingerprints[oldFp].aliasedTo = canonFp;
          changed = true;
        }
        changed = true;
      }
      deduped.push(f);
      continue;
    }
    // twins: keep winner, drop rest
    const sorted = [...items].sort((a, b) => {
      const sa = STATUS_RANK[a.f.status] || 0;
      const sb = STATUS_RANK[b.f.status] || 0;
      if (sb !== sa) return sb - sa;
      const ca = confRank(a.f.confidence);
      const cb = confRank(b.f.confidence);
      if (cb !== ca) return cb - ca;
      return String(a.f.createdAt || '').localeCompare(String(b.f.createdAt || ''));
    });
    const winner = sorted[0].f;
    const oldWinnerFp = winner.fingerprint;
    const canRehash = String(winner.fingerprint || '').startsWith('sha256:');
    if (canRehash) {
      winner.fingerprint = canonFp;
      winner.id = `scan-${winner.category}-${canonFp.slice(7, 13)}`;
    }
    winner.lastSeenAt = now;
    // merge history for all old fps in group into canonical
    let merged = history.fingerprints[canonFp] || null;
    const aliasedFrom = new Set(merged?.aliasedFrom || []);
    let bestStatus = merged?.status || winner.status || 'staged';
    let bestRank = STATUS_RANK[bestStatus] || 0;
    const winnerRank = STATUS_RANK[winner.status] || 0;
    if (winnerRank > bestRank) { bestRank = winnerRank; bestStatus = winner.status; }
    let firstSeen = merged?.firstSeen || winner.createdAt || now;
    for (const { f } of items) {
      const oldFp = f === winner ? oldWinnerFp : f.fingerprint;
      const effOldFp = oldFp === canonFp ? null : oldFp;
      // history entry for this twin's old fp
      if (effOldFp && history.fingerprints[effOldFp]) {
        const h = history.fingerprints[effOldFp];
        aliasedFrom.add(effOldFp);
        if (h.firstSeen && (!firstSeen || h.firstSeen < firstSeen)) firstSeen = h.firstSeen;
        const r = STATUS_RANK[h.status] || 0;
        if (r > bestRank) { bestRank = r; bestStatus = h.status; }
      } else if (effOldFp) {
        aliasedFrom.add(effOldFp);
      }
      if (effOldFp && effOldFp !== canonFp) {
        if (!history.fingerprints[effOldFp]) {
          history.fingerprints[effOldFp] = { firstSeen: f.createdAt || now, lastSeen: now, status: f.status || 'staged', evidenceHash: f.evidenceHash, aliasedTo: canonFp };
        } else {
          history.fingerprints[effOldFp].aliasedTo = canonFp;
        }
      }
    }
    history.fingerprints[canonFp] = {
      firstSeen,
      lastSeen: now,
      status: bestStatus,
      evidenceHash: winner.evidenceHash || merged?.evidenceHash,
      aliasedFrom: [...aliasedFrom],
    };
    winner.status = bestStatus === 'staged' ? winner.status : bestStatus;
    deduped.push(winner);
    changed = true;
  }
  return { findings: deduped, changed };
}

export function migrateHistoryToCanonical(repoFullName) {
  const { findingsPath, historyPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    const findings = readFindingsNoLock(findingsPath);
    const history = readHistoryNoLock(historyPath);
    if (!findings.length && !Object.keys(history.fingerprints || {}).length) return { migrated: false };
    const { findings: next, changed } = migrateNoLock(findings, history);
    if (!changed) return { migrated: false };
    atomicWrite(findingsPath, JSON.stringify(next, null, 2) + '\n');
    atomicWrite(historyPath, JSON.stringify(history, null, 2) + '\n');
    return { migrated: true, total: next.length };
  });
}

function atomicWrite(targetPath, data) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = targetPath + '.tmp.' + process.pid;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, targetPath);
}

function withLock(lockPath, fn) {
  const staleMs = 2000;
  const retries = 3;
  const delay = 100;
  for (let attempt = 0; attempt <= retries; attempt++) {
    let locked = false;
    try {
      if (fs.existsSync(lockPath)) {
        const stat = fs.statSync(lockPath);
        const age = Date.now() - stat.mtimeMs;
        if (age < staleMs) {
          if (attempt < retries) {
            const start = Date.now();
            while (Date.now() - start < delay) {}
            continue;
          }
          throw new Error(`lock busy: ${lockPath}`);
        } else {
          try { fs.unlinkSync(lockPath); } catch {}
        }
      }
      fs.mkdirSync(path.dirname(lockPath), { recursive: true });
      fs.writeFileSync(lockPath, String(process.pid));
      locked = true;
      const res = fn();
      return res;
    } finally {
      if (locked) { try { fs.unlinkSync(lockPath); } catch {} }
    }
  }
}

export function readFindings(repoFullName) {
  const { findingsPath } = getScanPaths(repoFullName);
  try { return JSON.parse(fs.readFileSync(findingsPath, 'utf8')); } catch { return []; }
}

export function readHistory(repoFullName) {
  const { historyPath } = getScanPaths(repoFullName);
  try { return JSON.parse(fs.readFileSync(historyPath, 'utf8')); } catch { return { cursor: { chunkIndex: -1, totalChunks: 0, updatedAt: new Date().toISOString() }, fingerprints: {} }; }
}

/**
 * Locked read-modify-write of history.json cursor. Use this (not raw
 * writeFileSync) so concurrent ticks can't clobber fingerprint state.
 */
export function advanceHistoryCursor(repoFullName, chunkIndex, totalChunks) {
  const { historyPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    const history = readHistoryNoLock(historyPath);
    history.cursor = { chunkIndex, totalChunks, updatedAt: new Date().toISOString() };
    atomicWrite(historyPath, JSON.stringify(history, null, 2) + '\n');
    return history.cursor;
  });
}

/**
 * Locked read-modify-write of daemon.json lastTickAt/lastChunk. Use this
 * (not raw writeFileSync) so concurrent ticks can't clobber daemon state.
 */
export function recordDaemonTick(repoFullName, chunkIndex) {
  const { daemonPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    let daemon = {};
    try { daemon = JSON.parse(fs.readFileSync(daemonPath, 'utf8')); } catch {}
    daemon.lastTickAt = new Date().toISOString();
    daemon.lastChunk = chunkIndex;
    atomicWrite(daemonPath, JSON.stringify(daemon, null, 2) + '\n');
    return daemon;
  });
}

// Heartbeat for the task queue: announces a currently-running scan in
// daemon.json so adapters can show it without touching the daemon loop.
// hb is {pid, startedAt, category, chunkIndex, totalChunks} or null to clear.
// Clear is pid-guarded — a finisher never wipes a different process's
// heartbeat when a CLI scan and a daemon tick overlap on one repo.
export function writeScanHeartbeat(repoFullName, hb) {
  const { daemonPath, lockPath } = getScanPaths(repoFullName);
  if (!hb) {
    let daemon = null;
    try { daemon = JSON.parse(fs.readFileSync(daemonPath, 'utf8')); } catch { return null; }
    if (!daemon?.scan || daemon.scan.pid !== process.pid) return daemon;
  }
  return withLock(lockPath, () => {
    let daemon = {};
    try { daemon = JSON.parse(fs.readFileSync(daemonPath, 'utf8')); } catch {}
    if (hb) {
      daemon.scan = { ...hb };
    } else if (daemon.scan?.pid === process.pid) {
      daemon.scan = null;
    } else {
      return daemon;
    }
    atomicWrite(daemonPath, JSON.stringify(daemon, null, 2) + '\n');
    return daemon;
  });
}

// Non-locking internal read for stage (we lock once)
function readFindingsNoLock(findingsPath) {
  try { return JSON.parse(fs.readFileSync(findingsPath, 'utf8')); } catch { return []; }
}
function readHistoryNoLock(historyPath) {
  try { return JSON.parse(fs.readFileSync(historyPath, 'utf8')); } catch { return { cursor: { chunkIndex: -1, totalChunks: 0, updatedAt: new Date().toISOString() }, fingerprints: {} }; }
}

/**
 * Stage findings: dedup vs history (dismissed) and existing findings.
 * Canonical dedup: group incoming by file+category+normalized summary,
 * then suppress vs existing pr-open|fixed|dismissed by canonical key.
 * Returns { staged: [...newlyStaged], skipped: [...] }
 */
export function stageFindings(repoFullName, newFindings) {
  const { findingsPath, historyPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    let existing = readFindingsNoLock(findingsPath);
    const history = readHistoryNoLock(historyPath);
    // one-time rehash of legacy evidence-keyed entries (inline, no nested lock)
    try {
      const mig = migrateNoLock(existing, history);
      existing = mig.findings;
    } catch {}
    for (const ef of existing) {
      if (!ef.risk) {
        try {
          const s = scoreRisk(ef, null);
          ef.risk = s.risk;
          ef.riskFactors = s.factors;
          ef.riskSource = 'heuristic';
          ef.riskUpdatedAt = now;
        } catch {}
      }
    }
    const existingByFp = new Map(existing.map(f => [f.fingerprint, f]));
    const existingByCanonical = new Map(existing.map(f => [canonicalKey(f), f]));
    const staged = [];
    const skipped = [];
    let historyChanged = false;
    const now = new Date().toISOString();
    // early group incoming by canonical key; keep highest confidence per group
    const groups = new Map();
    for (const f of (newFindings || [])) {
      const key = canonicalKey(f);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(f);
    }
    const deduped = [];
    for (const [key, items] of groups.entries()) {
      if (items.length === 1) { deduped.push(items[0]); continue; }
      const sorted = [...items].sort((a, b) => confRank(b.confidence) - confRank(a.confidence));
      deduped.push(sorted[0]);
      for (const extra of sorted.slice(1)) {
        skipped.push({ ...extra, reason: 'duplicate-canonical' });
      }
      try {
        const { logPath } = getScanPaths(repoFullName);
        fs.mkdirSync(path.dirname(logPath), { recursive: true });
        fs.appendFileSync(logPath, `[${now}] skipped duplicate-canonical ${key} (${items.length - 1} twin(s))\n`);
      } catch {}
    }
    for (const f of deduped) {
      const fp = f.fingerprint || canonicalFingerprint(f);
      const canonFp = (() => {
        try { return canonicalFingerprint(f); } catch { return fp; }
      })();
      const key = canonicalKey(f);
      const evHash = f.evidenceHash || computeEvidenceHash(f.evidence);
      const normSummary = normalizeSummary(f.summary);
      // canonical history block (pr-open/fixed/dismissed)
      const canonHist = history.fingerprints[canonFp];
      if (canonHist && (canonHist.status === 'dismissed' || canonHist.status === 'fixed' || canonHist.status === 'pr-open')) {
        if (canonHist.status === 'pr-open' || canonHist.status === 'fixed') {
          skipped.push({ ...f, reason: canonHist.status });
          canonHist.lastSeen = now;
          historyChanged = true;
          continue;
        }
        // dismissed: compare normalized summary (not just evidenceHash) so
        // verifier rewording doesn't fork a restage. Evidence-hash match
        // also blocks for back-compat.
        const histSummary = normalizeSummary(canonHist.summary || '');
        if ((histSummary && histSummary === normSummary) || (canonHist.evidenceHash && canonHist.evidenceHash === evHash)) {
          skipped.push({ ...f, reason: 'dismissed' });
          canonHist.lastSeen = now;
          historyChanged = true;
          continue;
        }
        // summary diverged -> allow restage (treat as new)
      }
      // legacy exact-fingerprint fallback during migration window
      if (fp !== canonFp) {
        const legacyHist = history.fingerprints[fp];
        if (legacyHist && (legacyHist.status === 'pr-open' || legacyHist.status === 'fixed')) {
          skipped.push({ ...f, reason: legacyHist.status, alias: true });
          legacyHist.lastSeen = now;
          historyChanged = true;
          continue;
        }
        if (legacyHist?.status === 'dismissed' && legacyHist.evidenceHash && legacyHist.evidenceHash === evHash) {
          skipped.push({ ...f, reason: 'dismissed', alias: true });
          legacyHist.lastSeen = now;
          historyChanged = true;
          continue;
        }
      }
      // block if existing findings already has pr-open/fixed/dismissed with same canonical key
      const twin = existingByCanonical.get(key);
      if (twin && (twin.status === 'pr-open' || twin.status === 'fixed' || twin.status === 'dismissed')) {
        skipped.push({ ...f, reason: twin.status });
        if (history.fingerprints[twin.fingerprint]) {
          history.fingerprints[twin.fingerprint].lastSeen = now;
          historyChanged = true;
        } else if (history.fingerprints[canonFp]) {
          history.fingerprints[canonFp].lastSeen = now;
          historyChanged = true;
        }
        continue;
      }
      // also block if existing findings already has pr-open with same exact fp (restart window)
      if (existingByFp.has(fp)) {
        const exExisting = existingByFp.get(fp);
        if (exExisting.status === 'pr-open') {
          skipped.push({ ...f, reason: 'pr-open' });
          if (history.fingerprints[fp]) {
            history.fingerprints[fp].lastSeen = now;
            historyChanged = true;
          }
          continue;
        }
      }
      // if already staged (same canonical), update lastSeenAt
      const stagedTwin = existingByCanonical.get(key) || existingByFp.get(fp) || existingByFp.get(canonFp);
      if (stagedTwin) {
        stagedTwin.lastSeenAt = now;
        if (f.evidence && f.evidence !== stagedTwin.evidence) {
          stagedTwin.evidence = f.evidence;
          stagedTwin.evidenceHash = evHash;
        }
        if (!stagedTwin.risk) {
          try {
            const scored = f.risk ? { risk: f.risk, factors: f.riskFactors || [] } : scoreRisk(f, null);
            stagedTwin.risk = scored.risk;
            stagedTwin.riskFactors = scored.factors || scored.riskFactors || [];
            stagedTwin.riskSource = f.riskSource || 'heuristic';
            stagedTwin.riskUpdatedAt = now;
          } catch {}
        }
        // refresh summary if incoming has one (keeps canonical stable)
        staged.push(stagedTwin);
        skipped.push({ ...f, reason: 'already-staged' });
        continue;
      }
      // new staged finding — persist under canonical fingerprint/id
      // (preserve custom non-sha test ids/fps for back-compat callers)
      const useCanonicalFp = !fp || String(fp).startsWith('sha256:');
      const storeFp = useCanonicalFp ? canonFp : fp;
      const storeId = (f.id && !String(f.id).startsWith('scan-')) ? f.id
        : `scan-${f.category}-${String(storeFp).slice(7, 13)}`;
      let scoredRisk = null;
      try {
        if (f.risk && String(f.risk).toLowerCase().match(/^(low|medium|high)$/)) {
          scoredRisk = { risk: String(f.risk).toLowerCase(), factors: f.riskFactors || [], reason: f.riskReason || '' };
        } else {
          scoredRisk = scoreRisk(f, null);
        }
      } catch { scoredRisk = { risk: 'medium', factors: [] }; }
      const sev = (f.severity != null ? String(f.severity).trim().toLowerCase() : null);
      const normSev = ['critical','high','medium','low','info'].includes(sev) ? sev : null;
      const entry = {
        id: storeId,
        repo: f.repo,
        category: f.category,
        file: f.file,
        line: f.line,
        fingerprint: storeFp,
        summary: f.summary,
        evidence: f.evidence,
        confidence: f.confidence,
        ...(normSev ? { severity: normSev } : {}),
        evidenceHash: evHash,
        createdAt: now,
        lastSeenAt: now,
        status: 'staged',
        risk: scoredRisk.risk,
        riskFactors: scoredRisk.factors || scoredRisk.riskFactors || [],
        riskSource: f.riskSource || 'heuristic',
        riskUpdatedAt: now,
        ...(scoredRisk.reason ? { riskReason: scoredRisk.reason } : {}),
      };
      existing.push(entry);
      existingByFp.set(storeFp, entry);
      existingByCanonical.set(key, entry);
      staged.push(entry);
      // update history
      if (!history.fingerprints[storeFp]) {
        history.fingerprints[storeFp] = { firstSeen: now, lastSeen: now, status: 'staged', evidenceHash: evHash, summary: f.summary };
        historyChanged = true;
      } else {
        history.fingerprints[storeFp].lastSeen = now;
        history.fingerprints[storeFp].evidenceHash = evHash;
        history.fingerprints[storeFp].summary = f.summary;
        historyChanged = true;
      }
    }
    // persist
    atomicWrite(findingsPath, JSON.stringify(existing, null, 2) + '\n');
    // migrateNoLock may have mutated history even when historyChanged false
    atomicWrite(historyPath, JSON.stringify(history, null, 2) + '\n');
    // return only truly new (not already-staged) for caller? We return staged new entries count
    const trulyNew = staged.filter(s => !skipped.some(k => k.fingerprint === s.fingerprint && k.reason === 'already-staged'));
    return { staged: trulyNew, skipped, total: existing.length };
  });
}

export function updateFindingStatus(repoFullName, findingId, status, extra = {}) {
  const { findingsPath, historyPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    const findings = readFindingsNoLock(findingsPath);
    const history = readHistoryNoLock(historyPath);
    const idx = findings.findIndex(f => f.id === findingId);
    if (idx === -1) throw new Error(`finding ${findingId} not found`);
    findings[idx].status = status;
    findings[idx].updatedAt = new Date().toISOString();
    Object.assign(findings[idx], extra);
    const fp = findings[idx].fingerprint;
    let canonFp = fp;
    try { canonFp = canonicalFingerprint(findings[idx]); } catch {}
    for (const key of new Set([fp, canonFp])) {
      if (history.fingerprints[key]) {
        history.fingerprints[key].status = status;
        history.fingerprints[key].lastSeen = new Date().toISOString();
        if (extra.dismissReason) history.fingerprints[key].dismissReason = extra.dismissReason;
        if (findings[idx].summary) history.fingerprints[key].summary = findings[idx].summary;
      } else {
        history.fingerprints[key] = { firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(), status, evidenceHash: findings[idx].evidenceHash, summary: findings[idx].summary };
      }
    }
    // keep alias pointer so legacy exact checks resolve post-rehash
    if (fp !== canonFp && history.fingerprints[fp] && !history.fingerprints[fp].aliasedTo) {
      history.fingerprints[fp].aliasedTo = canonFp;
    }
    atomicWrite(findingsPath, JSON.stringify(findings, null, 2) + '\n');
    atomicWrite(historyPath, JSON.stringify(history, null, 2) + '\n');
    return findings[idx];
  });
}

export function getStagedFindings(repoFullName) {
  return readFindings(repoFullName).filter(f => f.status === 'staged');
}

/**
 * Demote `pr-open` findings that never got a PR number and have no matching
 * open PR head back to `staged` so they stop blocking canonical dedup and
 * confusing the queue. Numbered PRs are left alone (overview auto-close owns
 * those). Default threshold 6h — long enough for the autofix agent to open
 * the PR, short enough that ghosts don't linger for days.
 * Returns the demoted finding ids.
 */
export function reconcilePrOpenOrphans(repoFullName, openPRs = [], opts = {}) {
  const thresholdMs = opts.thresholdMs ?? 6 * 60 * 60 * 1000;
  const now = opts.now ?? Date.now();
  const prs = openPRs || [];
  const heads = new Set(prs.map(p => p.headRefName || p.branch || p.head_branch || '').filter(Boolean));
  const demoted = [];
  let findings = [];
  try { findings = readFindings(repoFullName); } catch { return []; }
  for (const f of findings) {
    if (f.status !== 'pr-open') continue;
    if (f.prNumber) continue;
    const ts = f.prOpenedAt || f.updatedAt || f.createdAt;
    if (!ts) continue;
    const age = now - new Date(ts).getTime();
    if (!Number.isFinite(age) || age < thresholdMs) continue;
    if (heads.has(`fix/${f.id}`) || heads.has(f.id)) continue;
    try {
      updateFindingStatus(repoFullName, f.id, 'staged', {
        orphanedAt: new Date(now).toISOString(),
        reason: 'pr-missing-reconciled',
        prPending: false,
      });
      demoted.push(f.id);
    } catch {}
  }
  return demoted;
}
