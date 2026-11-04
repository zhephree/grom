import fs from 'node:fs';
import path from 'node:path';
import { getXdgCacheHomeExported } from '../config.mjs';
import { computeEvidenceHash } from './runner.mjs';

function scanDir(repoFullName) {
  const base = getXdgCacheHomeExported();
  const key = repoFullName.replaceAll('/', '__');
  return path.join(base, 'devflow/scan', key);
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

export function getPrStatePath(repoFullName) {
  return getScanPaths(repoFullName).prStatePath;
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

export function writePrState(repoFullName, state) {
  const { prStatePath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    atomicWrite(prStatePath, JSON.stringify(state, null, 2) + '\n');
    return state;
  });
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

export function canOpenPr(repoFullName, limits) {
  const state = readPrState(repoFullName);
  const maxDay = limits?.maxPRsPerDay ?? 3;
  const remaining = maxDay - (state.count || 0);
  return { state, remaining, canOpen: remaining > 0 };
}

export function isFingerprintBlocked(repoFullName, fingerprint) {
  // checks history + findings for pr-open|fixed|dismissed
  try {
    const hist = readHistory(repoFullName);
    const h = hist.fingerprints?.[fingerprint];
    if (h && (h.status === 'pr-open' || h.status === 'fixed' || h.status === 'dismissed')) return { blocked: true, reason: h.status, source: 'history' };
  } catch {}
  try {
    const findings = readFindings(repoFullName);
    const f = findings.find(x => x.fingerprint === fingerprint && x.status === 'pr-open');
    if (f) return { blocked: true, reason: 'pr-open', source: 'findings' };
  } catch {}
  return { blocked: false };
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

export function writeFindings(repoFullName, findings) {
  const { findingsPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    atomicWrite(findingsPath, JSON.stringify(findings, null, 2) + '\n');
    return findings;
  });
}

export function readHistory(repoFullName) {
  const { historyPath } = getScanPaths(repoFullName);
  try { return JSON.parse(fs.readFileSync(historyPath, 'utf8')); } catch { return { cursor: { chunkIndex: -1, totalChunks: 0, updatedAt: new Date().toISOString() }, fingerprints: {} }; }
}

export function writeHistory(repoFullName, history) {
  const { historyPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    atomicWrite(historyPath, JSON.stringify(history, null, 2) + '\n');
    return history;
  });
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

// Non-locking internal read for stage (we lock once)
function readFindingsNoLock(findingsPath) {
  try { return JSON.parse(fs.readFileSync(findingsPath, 'utf8')); } catch { return []; }
}
function readHistoryNoLock(historyPath) {
  try { return JSON.parse(fs.readFileSync(historyPath, 'utf8')); } catch { return { cursor: { chunkIndex: -1, totalChunks: 0, updatedAt: new Date().toISOString() }, fingerprints: {} }; }
}

/**
 * Stage findings: dedup vs history (dismissed) and existing findings.
 * Returns { staged: [...newlyStaged], skipped: [...] }
 */
export function stageFindings(repoFullName, newFindings) {
  const { findingsPath, historyPath, lockPath } = getScanPaths(repoFullName);
  return withLock(lockPath, () => {
    const existing = readFindingsNoLock(findingsPath);
    const history = readHistoryNoLock(historyPath);
    const existingByFp = new Map(existing.map(f => [f.fingerprint, f]));
    const staged = [];
    const skipped = [];
    let historyChanged = false;
    const now = new Date().toISOString();
    for (const f of newFindings) {
      const fp = f.fingerprint;
      const evHash = f.evidenceHash || computeEvidenceHash(f.evidence);
      // doc-drift: fingerprint is now normalized (line numbers stripped) so
      // same drift re-found with different :line still same fp. Suppress
      // re-staging if history says dismissed/fixed/pr-open (even after evidence
      // wording drift), but allow distinct drifts per file (different
      // normalized evidence → different fp).
      if (f.category === 'doc-drift') {
        const hist = history.fingerprints[fp];
        if (hist && (hist.status === 'dismissed' || hist.status === 'fixed' || hist.status === 'pr-open')) {
          skipped.push({ ...f, reason: hist.status });
          hist.lastSeen = now;
          historyChanged = true;
          continue;
        }
      }
      const hist = history.fingerprints[fp];
      if (hist && (hist.status === 'dismissed' || hist.status === 'pr-open' || hist.status === 'fixed')) {
        // pr-open and fixed always suppress; dismissed only if evidence same
        if (hist.status === 'pr-open' || hist.status === 'fixed') {
          skipped.push({ ...f, reason: hist.status });
          history.fingerprints[fp].lastSeen = now;
          historyChanged = true;
          continue;
        }
        // dismissed with same evidence -> skip
        if (hist.evidenceHash && hist.evidenceHash === evHash) {
          skipped.push({ ...f, reason: 'dismissed' });
          // update lastSeen
          history.fingerprints[fp].lastSeen = now;
          historyChanged = true;
          continue;
        }
        // evidence diverged -> allow restage (treat as new)
      }
      // also block if existing findings already has pr-open with same fp (covers daemon restart window)
      if (existingByFp.has(fp)) {
        const exExisting = existingByFp.get(fp);
        if (exExisting.status === 'pr-open') {
          skipped.push({ ...f, reason: 'pr-open' });
          // update lastSeen in history
          if (history.fingerprints[fp]) {
            history.fingerprints[fp].lastSeen = now;
            historyChanged = true;
          }
          continue;
        }
      }
      // if already staged (same fp), update lastSeenAt
      if (existingByFp.has(fp)) {
        const ex = existingByFp.get(fp);
        ex.lastSeenAt = now;
        // update evidence if new
        if (f.evidence && f.evidence !== ex.evidence) {
          ex.evidence = f.evidence;
          ex.evidenceHash = evHash;
        }
        staged.push(ex);
        skipped.push({ ...f, reason: 'already-staged' });
        continue;
      }
      // new staged finding
      const entry = {
        id: f.id,
        repo: f.repo,
        category: f.category,
        file: f.file,
        line: f.line,
        fingerprint: fp,
        summary: f.summary,
        evidence: f.evidence,
        confidence: f.confidence,
        evidenceHash: evHash,
        createdAt: now,
        lastSeenAt: now,
        status: 'staged',
      };
      existing.push(entry);
      staged.push(entry);
      // update history
      if (!history.fingerprints[fp]) {
        history.fingerprints[fp] = { firstSeen: now, lastSeen: now, status: 'staged', evidenceHash: evHash };
        historyChanged = true;
      } else {
        history.fingerprints[fp].lastSeen = now;
        history.fingerprints[fp].evidenceHash = evHash;
        historyChanged = true;
      }
    }
    // also update history lastSeen for staged that were already there
    // persist
    atomicWrite(findingsPath, JSON.stringify(existing, null, 2) + '\n');
    if (historyChanged) atomicWrite(historyPath, JSON.stringify(history, null, 2) + '\n');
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
    if (history.fingerprints[fp]) {
      history.fingerprints[fp].status = status;
      history.fingerprints[fp].lastSeen = new Date().toISOString();
      if (extra.dismissReason) history.fingerprints[fp].dismissReason = extra.dismissReason;
    } else {
      history.fingerprints[fp] = { firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(), status, evidenceHash: findings[idx].evidenceHash };
    }
    atomicWrite(findingsPath, JSON.stringify(findings, null, 2) + '\n');
    atomicWrite(historyPath, JSON.stringify(history, null, 2) + '\n');
    return findings[idx];
  });
}

export function getStagedFindings(repoFullName) {
  return readFindings(repoFullName).filter(f => f.status === 'staged');
}
