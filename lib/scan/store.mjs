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
    lockPath: path.join(dir, 'scan.lock'),
    logPath: path.join(dir, 'scan.log'),
    jobsPath: path.join(dir, 'jobs.json'),
  };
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
      // re-staging if history says dismissed/fixed (even after evidence
      // wording drift), but allow distinct drifts per file (different
      // normalized evidence → different fp).
      if (f.category === 'doc-drift') {
        const hist = history.fingerprints[fp];
        if (hist && (hist.status === 'dismissed' || hist.status === 'fixed')) {
          skipped.push({ ...f, reason: hist.status });
          hist.lastSeen = now;
          historyChanged = true;
          continue;
        }
      }
      const hist = history.fingerprints[fp];
      if (hist && hist.status === 'dismissed') {
        // if evidence same, skip
        if (hist.evidenceHash && hist.evidenceHash === evHash) {
          skipped.push({ ...f, reason: 'dismissed' });
          // update lastSeen
          history.fingerprints[fp].lastSeen = now;
          historyChanged = true;
          continue;
        }
        // evidence diverged -> allow restage (treat as new)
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
