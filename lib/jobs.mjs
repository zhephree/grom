import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { listScanTasks } from './tasks/store.mjs';
import { parseKeyedId } from './repo-keys.mjs';
import { decorateTaskActor } from './agent/identity.mjs';

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }

// grom-54: autofix job dirs are keyed by the bare id, but jobs started before
// that (or via another entry point) may live under a keyed/qualified string.
// The bare key is tried first, then the verbatim input.
function normalizeAutofixKey(id) {
  try {
    const parsed = parseKeyedId(String(id));
    if (parsed && typeof parsed.bareId === 'string' && parsed.bareId) return parsed.bareId;
  } catch {}
  return String(id);
}

function candidateAutofixKeys(id) {
  const raw = String(id);
  const norm = normalizeAutofixKey(raw);
  return norm === raw ? [raw] : [norm, raw];
}

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function readJobFile(jobPath) {
  try {
    const raw = fs.readFileSync(jobPath, 'utf8');
    return JSON.parse(raw);
  } catch { return null; }
}

function normalizeJob(job, source) {
  if (!job) return null;
  // liveness check: if status running but pid dead → mark done
  if (job.status === 'running' && !isAlive(job.pid)) {
    job = { ...job, status: 'done', endedAt: job.endedAt || new Date().toISOString(), reason: job.reason || 'pid-dead' };
  }
  return decorateTaskActor({ ...job, source });
}

function readMonitorForBug(bugId) {
  const monitorPath = path.join(cacheHome(), 'grom/autofix', bugId, 'monitor.json');
  try {
    const raw = JSON.parse(fs.readFileSync(monitorPath, 'utf8'));
    let status = raw.status;
    let running = false;
    if (status === 'running') {
      running = isAlive(raw.pid);
      if (!running) {
        status = 'dead';
      }
    }
    // normalize to a display status for jobs list
    // running+alive => waiting, dead => dead, handed-off/no-pr/lookup-failed stay as is
    let display = status;
    if (raw.status === 'running' && running) display = 'waiting';
    if (raw.status === 'running' && !running) display = 'dead';
    return { ...raw, status: display, rawStatus: raw.status, running, monitorPath };
  } catch { return null; }
}

export function listJobs() {
  const out = [];

  // autofix jobs: ~/.cache/grom/autofix/<bugId>/job.json
  const autofixBase = path.join(cacheHome(), 'grom/autofix');
  try {
    const entries = fs.readdirSync(autofixBase, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const jobPath = path.join(autofixBase, e.name, 'job.json');
      const job = readJobFile(jobPath);
      if (!job) continue;
      const normalized = normalizeJob({ type: 'autofix', ...job }, 'autofix');
      if (normalized) {
        const monitor = readMonitorForBug(e.name);
        if (monitor) normalized.monitor = monitor;
        out.push(normalized);
      }
    }
  } catch {}

  // watch jobs: ~/.cache/grom/watch/<owner>__<repo>__<pr>/job.json
  const watchBase = path.join(cacheHome(), 'grom/watch');
  try {
    const entries = fs.readdirSync(watchBase, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const jobPath = path.join(watchBase, e.name, 'job.json');
      const job = readJobFile(jobPath);
      if (!job) continue;
      const normalized = normalizeJob({ type: 'watch', ...job }, 'watch');
      if (normalized) out.push(normalized);
    }
  } catch {}

  // background tasks: ~/.cache/grom/tasks/<uuid>/job.json
  // job.type is already bulk-merge|bulk-close|merge|deploy|scan — kept as-is
  // so `grom jobs --json` surfaces them with their real type.
  const tasksBase = path.join(cacheHome(), 'grom/tasks');
  try {
    const entries = fs.readdirSync(tasksBase, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const jobPath = path.join(tasksBase, e.name, 'job.json');
      const job = readJobFile(jobPath);
      if (!job) continue;
      const normalized = normalizeJob({ ...job }, 'task');
      if (normalized) out.push(normalized);
    }
  } catch {}

  // active scans: ~/.cache/grom/scan/<owner__repo>/daemon.json heartbeat
  try {
    for (const t of listScanTasks()) {
      const normalized = normalizeJob({ ...t }, t.source || 'scan');
      if (normalized) out.push(normalized);
    }
  } catch {}

  // sort by startedAt desc
  out.sort((a, b) => {
    const at = a.startedAt ? new Date(a.startedAt).getTime() : 0;
    const bt = b.startedAt ? new Date(b.startedAt).getTime() : 0;
    return bt - at;
  });
  return out;
}

export function getJob(id) {
  // id can be repo#pr (watch) or bugId (autofix)
  // Try watch first if contains #
  if (id.includes('#')) {
    const [repoPart, prPart] = id.split('#');
    // repoPart is like owner/repo
    const normalized = repoPart.replaceAll('/', '__');
    const dirName = `${normalized}__${prPart}`;
    const jobPath = path.join(cacheHome(), 'grom/watch', dirName, 'job.json');
    const job = readJobFile(jobPath);
    if (job) return normalizeJob({ type: 'watch', ...job }, 'watch');
  }
  // try autofix (bare key first, then verbatim for pre-normalization dirs —
  // reads only, so a qualified raw key resolving to a nested path is fine;
  // new dirs are always created under the bare key via getAutofixJobDir)
  for (const key of candidateAutofixKeys(id)) {
    const jobPath = path.join(cacheHome(), 'grom/autofix', key, 'job.json');
    const job = readJobFile(jobPath);
    if (job) {
      const normalized = normalizeJob({ type: 'autofix', ...job }, 'autofix');
      if (normalized) {
        const monitor = readMonitorForBug(key);
        if (monitor) normalized.monitor = monitor;
        return normalized;
      }
      return normalized;
    }
  }
  // fallback: search all jobs for matching id/bugId/pr. listJobs is
  // depth-1, so also probe one level down for legacy nested qualified dirs
  // (autofix/owner/repo#gh-12/) which only miss when the lookup form differs
  // from the stored raw string.
  const all = listJobs();
  // watch jobs may be looked up as owner__repo__pr encoding too
  const want = normalizeAutofixKey(id);
  const hit = all.find(j => (j.bugId && (j.bugId === id || normalizeAutofixKey(j.bugId) === want)) || `${j.repo}#${j.pr}` === id || j.id === id);
  if (hit) return hit;
  try {
    const base = path.join(cacheHome(), 'grom/autofix');
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      let sub;
      try { sub = fs.readdirSync(path.join(base, e.name), { withFileTypes: true }); } catch { continue; }
      for (const s of sub) {
        if (!s.isDirectory()) continue;
        if (normalizeAutofixKey(`${e.name}/${s.name}`) !== want) continue;
        const jobPath = path.join(base, e.name, s.name, 'job.json');
        const job = readJobFile(jobPath);
        if (!job) continue;
        const normalized = normalizeJob({ type: 'autofix', ...job }, 'autofix');
        if (normalized) {
          const monitor = readMonitorForBug(`${e.name}/${s.name}`);
          if (monitor) normalized.monitor = monitor;
          return normalized;
        }
        return normalized;
      }
    }
  } catch {}
  return null;
}

export function getJobLog(id, maxBytes = 200 * 1024) {
  const job = getJob(id);
  if (!job) return null;
  const logPath = job.logPath;
  if (!logPath) return { job, log: '' };
  try {
    const stat = fs.statSync(logPath);
    if (stat.size > maxBytes) {
      const fd = fs.openSync(logPath, 'r');
      const buf = Buffer.alloc(maxBytes);
      fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
      fs.closeSync(fd);
      return { job, log: '…[truncated]\n' + buf.toString('utf8') };
    } else {
      return { job, log: fs.readFileSync(logPath, 'utf8') };
    }
  } catch {
    return { job, log: '' };
  }
}
