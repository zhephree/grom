import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { acknowledgeHandoff, resolveHandoff, isHandoffOpen } from './handoff.mjs';
import { decorateTaskActor } from '../agent/identity.mjs';

export const TASK_TYPES = ['bulk-merge', 'bulk-close', 'merge', 'deploy', 'scan', 'autofix', 'watch', 'chaperone', 'bulk-bug-close', 'bulk-bug-reopen', 'bug-close', 'bug-reopen', 'batch-autofix'];
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'dead', 'waiting-human', 'needs-human']);

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }
export function getTasksBase() { return path.join(cacheHome(), 'grom/tasks'); }
export function getTaskDir(id) { return path.join(getTasksBase(), id); }
export function getTaskJobPath(id) { return path.join(getTaskDir(id), 'job.json'); }
export function getTaskLogPath(id) { return path.join(getTaskDir(id), 'log.txt'); }

export function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function atomicWriteJson(p, obj) {
  const tmp = `${p}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, p);
}

function readJsonSafe(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function normalizeTask(job) {
  if (!job) return null;
  let t = job;
  if ((job.status === 'running' || job.status === 'queued') && job.pid && !isAlive(job.pid)) {
    t = { ...job, status: 'dead', endedAt: job.endedAt || new Date().toISOString(), reason: job.reason || 'pid-dead' };
  }
  return decorateTaskActor(t);
}

function progressFor(type, payload = {}) {
  const items = payload.merges || payload.items || [];
  if (type === 'bulk-merge' || type === 'bulk-close' || type === 'bulk-bug-close' || type === 'bulk-bug-reopen' || type === 'batch-autofix') {
    return { total: items.length, done: 0, succeeded: 0, failed: 0 };
  }
  if (type === 'merge' || type === 'deploy' || type === 'scan' || type === 'bug-close' || type === 'bug-reopen' || type === 'chaperone') {
    return { total: 1, done: 0, succeeded: 0, failed: 0 };
  }
  return { total: 0, done: 0, succeeded: 0, failed: 0 };
}

export function createTask(type, payload = {}) {
  if (!TASK_TYPES.includes(type)) throw new Error(`unknown task type "${type}" (expected ${TASK_TYPES.join('|')})`);
  const id = crypto.randomUUID();
  const dir = getTaskDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const logPath = getTaskLogPath(id);
  const now = new Date().toISOString();
  const job = {
    id,
    type,
    status: 'queued',
    progress: progressFor(type, payload),
    items: [],
    startedAt: now,
    logPath,
    payload,
  };
  if (payload.repo) job.repo = payload.repo;
  if (payload.pr) job.pr = String(payload.pr);
  if (payload.bugId) job.bugId = payload.bugId;
  atomicWriteJson(getTaskJobPath(id), job);
  try { fs.appendFileSync(logPath, `[created ${now}] ${type}\n`); } catch {}
  return { id, dir, job };
}

// Owner pid only. Shallow-merges patch over the stored job (progress merged key-wise).
export function writeTask(id, patch) {
  const jobPath = getTaskJobPath(id);
  const existing = readJsonSafe(jobPath);
  if (!existing) throw new Error(`no task ${id}`);
  const next = { ...existing, ...patch };
  if (patch.progress) next.progress = { ...(existing.progress || {}), ...patch.progress };
  atomicWriteJson(jobPath, next);
  return next;
}

export function appendTaskLog(id, text) {
  try { fs.appendFileSync(getTaskLogPath(id), text); } catch {}
}

export function getTask(id) {
  const job = readJsonSafe(getTaskJobPath(id));
  if (job) return normalizeTask({ source: 'task', ...job });
  // compat ids: autofix bugId, watch repo#pr
  const all = listTasks();
  return all.find(t => t.id === id || t.bugId === id || `${t.repo}#${t.pr}` === id) || null;
}

function adaptAutofixJob(bugId, job) {
  const running = job.status === 'running' && isAlive(job.pid);
  const active = running || job.status === 'starting';
  let status = job.status;
  if (job.status === 'running' && !isAlive(job.pid)) status = 'dead';
  return decorateTaskActor({
    id: bugId,
    type: 'autofix',
    status,
    repo: job.repo || null,
    pr: job.pr != null ? String(job.pr) : null,
    bugId,
    progress: { total: 1, done: active ? 0 : 1, succeeded: status === 'done' ? 1 : 0, failed: status === 'error' || status === 'failed' ? 1 : 0 },
    pid: job.pid,
    startedAt: job.startedAt || null,
    endedAt: job.endedAt || null,
    logPath: job.logPath || null,
    reason: job.reason || (status === 'dead' ? 'pid-dead' : null),
    source: 'autofix',
    ...(job.agent ? { agent: { ...job.agent, role: job.agent.role || 'autofix' } } : {}),
  });
}

// Scan adapter — active scans only (pid-alive heartbeat in daemon.json).
// Crash residue (pid dead) is hidden and self-heals on the next run;
// the daemon owns the file, the queue only reads it.
export function listScanTasks() {
  const out = [];
  const base = path.join(cacheHome(), 'grom/scan');
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const daemon = readJsonSafe(path.join(base, e.name, 'daemon.json'));
    const hb = daemon?.scan;
    if (!hb || typeof hb !== 'object') continue;
    if (!isAlive(hb.pid)) continue;
    const repo = e.name.replaceAll('__', '/');
    out.push({
      id: `scan:${repo}`,
      type: 'scan',
      status: 'running',
      repo,
      pr: null,
      category: hb.category || null,
      progress: { total: hb.totalChunks || 0, done: hb.chunkIndex || 0, succeeded: 0, failed: 0, current: { repo } },
      pid: hb.pid,
      startedAt: hb.startedAt || null,
      endedAt: null,
      logPath: path.join(base, e.name, 'scan.log'),
      source: 'scan',
    });
  }
  out.sort((a, b) => {
    const at = a.startedAt ? new Date(a.startedAt).getTime() : 0;
    const bt = b.startedAt ? new Date(b.startedAt).getTime() : 0;
    return bt - at;
  });
  return out;
}

function adaptWatchJob(dirName, job) {
  const running = job.status === 'running' && isAlive(job.pid);
  let status = job.status;
  if (job.status === 'running' && !isAlive(job.pid)) status = 'dead';
  if (status === 'error') status = 'failed';
  return {
    id: job.repo && job.pr ? `${job.repo}#${job.pr}` : `watch:${dirName}`,
    type: 'watch',
    status,
    repo: job.repo || null,
    pr: job.pr != null ? String(job.pr) : null,
    progress: { total: 1, done: running ? 0 : 1, succeeded: status === 'done' ? 1 : 0, failed: status === 'failed' ? 1 : 0 },
    pid: job.pid,
    startedAt: job.startedAt || null,
    endedAt: job.endedAt || null,
    logPath: job.logPath || null,
    reason: job.reason || (status === 'dead' ? 'pid-dead' : null),
    source: 'watch',
  };
}

export function listTasks() {
  const out = [];
  try {
    const entries = fs.readdirSync(getTasksBase(), { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const job = readJsonSafe(path.join(getTasksBase(), e.name, 'job.json'));
      if (!job) continue;
      const t = normalizeTask({ source: 'task', ...job });
      if (t) out.push(t);
    }
  } catch {}
  for (const t of listScanTasks()) out.push(t);
  // adapters — read-only, no migration
  try {
    const base = path.join(cacheHome(), 'grom/autofix');
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const job = readJsonSafe(path.join(base, e.name, 'job.json'));
      if (!job) continue;
      out.push(adaptAutofixJob(e.name, job));
    }
  } catch {}
  try {
    const base = path.join(cacheHome(), 'grom/watch');
    for (const e of fs.readdirSync(base, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const job = readJsonSafe(path.join(base, e.name, 'job.json'));
      if (!job) continue;
      out.push(adaptWatchJob(e.name, job));
    }
  } catch {}
  out.sort((a, b) => {
    const at = a.startedAt ? new Date(a.startedAt).getTime() : 0;
    const bt = b.startedAt ? new Date(b.startedAt).getTime() : 0;
    return bt - at;
  });
  return out;
}

// Signal only — the runner owns the cancelled write (marks remaining skipped).
// Returns { ok, killed, pid }. Terminal or missing jobs return ok:true killed:false.
export function killTask(id) {
  const t = getTask(id);
  if (!t) return { ok: false, error: `no task ${id}` };
  // scans are driven by the scan daemon / CLI — and a daemon tick's pid IS the
  // server pid, so signalling it would suicide the server. Not killable here.
  if (t.source === 'scan') return { ok: false, error: 'scan tasks stop with the scanner — not killable from the queue', status: 400 };
  if (TERMINAL.has(t.status)) return { ok: true, killed: false, pid: t.pid || null, status: t.status };
  if (!t.pid) {
    // queued but never spawned — mark cancelled directly (only for owned task dirs)
    if (t.source === 'task') {
      try {
        const next = writeTask(id, { status: 'cancelled', endedAt: new Date().toISOString(), reason: 'killed before start' });
        return { ok: true, killed: false, pid: null, job: next };
      } catch (e) { return { ok: false, error: e.message }; }
    }
    return { ok: true, killed: false, pid: null };
  }
  try {
    process.kill(t.pid, 'SIGTERM');
    try { process.kill(-t.pid, 'SIGTERM'); } catch {}
    return { ok: true, killed: true, pid: t.pid };
  } catch {
    return { ok: false, error: `pid ${t.pid} not signalable (already dead?)`, pid: t.pid };
  }
}

// Human-waiting handoff lifecycle (GROM-GR-144). Owned task jobs only; a
// legacy needs-human task without a handoff object is not addressable.
function handoffTarget(id) {
  const t = getTask(id);
  if (!t) return { error: { ok: false, error: `no task ${id}`, status: 404 } };
  if (t.source !== 'task') return { error: { ok: false, error: 'handoff lives on owned task jobs only', code: 'NOT_HANDOFF', status: 409 } };
  const job = readJsonSafe(getTaskJobPath(t.id));
  if (!job?.handoff) return { error: { ok: false, error: 'task is not waiting on a handoff', code: 'NOT_WAITING', status: 409 } };
  return { t, job };
}

export function acknowledgeTaskHandoff(id, opts = {}) {
  const target = handoffTarget(id);
  if (target.error) return target.error;
  const { handoff, changed } = acknowledgeHandoff(target.job.handoff, opts);
  if (!changed) return { ok: true, changed: false, task: getTask(target.t.id) };
  writeTask(target.t.id, { handoff });
  appendTaskLog(target.t.id, `[handoff ${handoff.acknowledgedAt}] acknowledged by ${handoff.acknowledgedBy}\n`);
  return { ok: true, changed: true, task: getTask(target.t.id) };
}

export function resolveTaskHandoff(id, opts = {}) {
  const target = handoffTarget(id);
  if (target.error) return target.error;
  const { handoff, changed } = resolveHandoff(target.job.handoff, opts);
  if (!changed) return { ok: true, changed: false, task: getTask(target.t.id) };
  const endedAt = handoff.resolvedAt || new Date().toISOString();
  writeTask(target.t.id, {
    status: 'done',
    endedAt,
    reason: 'handoff-resolved',
    outcome: 'handoff-resolved',
    handoff,
    result: { ...(target.job.result || {}), outcome: 'handoff-resolved', resolution: handoff.resolution || null },
    progress: { total: 1, done: 1, succeeded: 1, failed: 0 },
  });
  appendTaskLog(target.t.id, `[handoff ${endedAt}] resolved by ${handoff.resolvedBy}${handoff.resolution ? `: ${handoff.resolution}` : ''}\n`);
  return { ok: true, changed: true, task: getTask(target.t.id) };
}

export function getTaskLog(id, maxBytes = 200 * 1024) {
  const t = getTask(id);
  if (!t) return null;
  if (!t.logPath) return { job: t, log: '' };
  try {
    const stat = fs.statSync(t.logPath);
    if (stat.size > maxBytes) {
      const fd = fs.openSync(t.logPath, 'r');
      const buf = Buffer.alloc(maxBytes);
      fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
      fs.closeSync(fd);
      return { job: t, log: '…[truncated]\n' + buf.toString('utf8') };
    }
    return { job: t, log: fs.readFileSync(t.logPath, 'utf8') };
  } catch {
    return { job: t, log: '' };
  }
}

// Delete a single owned task dir. Only terminal jobs can be deleted —
// kill a running task first. Adapters (scan/autofix/watch) are read-only.
export function deleteTask(id) {
	if (!id || typeof id !== 'string' || id.includes('/') || id.includes('..'))
		return { ok: false, error: `no task ${id}` };
	const job = readJsonSafe(getTaskJobPath(id));
	if (!job) return { ok: false, error: `no task ${id}` };
	const norm = normalizeTask({ source: 'task', ...job });
	if (!TERMINAL.has(norm.status))
		return { ok: false, error: 'task still running — kill it first', status: 400 };
	if (isHandoffOpen(job.handoff))
		return { ok: false, error: 'task is waiting on a handoff — resolve it first', code: 'HANDOFF_OPEN', status: 409 };
	try {
		fs.rmSync(getTaskDir(id), { recursive: true, force: true });
		return { ok: true, id };
	} catch (e) {
		return { ok: false, error: e.message || 'delete failed' };
	}
}

// Prune owned task dirs whose terminal state is older than maxAgeDays (default 7).
// Running/queued jobs are always kept. Returns { removed, kept }.
export function pruneTasks(maxAgeDays = 7) {
	const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
	let removed = 0;
	let kept = 0;
	let entries = [];
	try { entries = fs.readdirSync(getTasksBase(), { withFileTypes: true }); } catch { return { removed, kept }; }
	for (const e of entries) {
		if (!e.isDirectory()) continue;
		const job = readJsonSafe(path.join(getTasksBase(), e.name, 'job.json'));
		const status = job?.status;
		const end = job?.endedAt ? new Date(job.endedAt).getTime() : 0;
		// An unresolved handoff is still waiting on a person — never prune the
		// ask out from under them.
		if (job && TERMINAL.has(status) && !isHandoffOpen(job?.handoff) && end && end < cutoff) {
			try { fs.rmSync(path.join(getTasksBase(), e.name), { recursive: true, force: true }); removed++; } catch { kept++; }
		} else {
			kept++;
		}
	}
	return { removed, kept };
}
