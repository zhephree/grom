import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileLogged as execFileAsync, spawnLogged as spawn, runWithShellContext } from './exec.mjs';
import { fileURLToPath } from 'node:url';
import { loadConfig, ensureDefaultConfig, getXdgCacheHomeExported, normalizeAutonomy } from './config.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos } from './discover.mjs';
import { buildOverview } from './overview.mjs';
import { createWorktree } from './worktree.mjs';
import { getAgentConfig, buildAgentInvocation, withScanModel, withEphemeralSession, deleteAgentSession } from './agent/index.mjs';
import { getBugSource, getBugSourceForRepo, inferSourceFromBugId } from './bugs/base.mjs';
import { parseKeyedId, buildKeyTable, ambiguousBugError, holdersOfBugInOverview } from './repo-keys.mjs';
import { notify } from './notify.mjs';
import { reportActionRequiredFromText } from './notifications/index.mjs';
import { loadOverview, loadOverviewIfFresh, loadBugRepoHint, saveBugRepoHint } from './state.mjs';
import { parseRiskFooter } from './scan/risk.mjs';
import { readRepoConventions, conventionsBlock } from './autofix/context.mjs';
import { mergeBaseWithFallback } from './git/merge-base.mjs';


function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function reportAutofixBlocker(job, bugId, extraText = '') {
  try {
    const key = bugId || job?.bugId || '';
    const lp = job?.logPath || (key ? path.join(getAutofixJobDir(key), 'log.txt') : null);
    let logText = '';
    if (lp) {
      try { logText = fs.readFileSync(lp, 'utf8'); } catch {}
    }
    const text = [extraText, job?.error || '', logText.slice(-16000)].filter(Boolean).join('\n');
    const tid = key && !String(key).includes('__') ? key : null;
    return reportActionRequiredFromText(text, {
      source: 'autofix',
      repo: job?.repo || null,
      taskId: tid,
      eventId: `autofix:${key}:${job?.startedAt || job?.endedAt || ''}`,
    });
  } catch { return null; }
}

// A 'starting' record means the slow pre-work (gh view, fetch, worktree)
// is still running in the background — the pid only exists once the agent
// spawns. Fresh ones block duplicate claims; ones older than the autofix
// timeout are orphans (server restarted mid-start) and may be replaced.
function startingAgeMs(job) {
  const t = Date.parse(job?.startedAt || '');
  return Number.isFinite(t) ? Date.now() - t : Infinity;
}

function startingTimeoutMs(repoFullName) {
  try {
    const ms = getAutofixTimeoutMs(repoFullName || '', ensureDefaultConfig());
    if (ms) return ms;
  } catch {}
  return 15 * 60 * 1000;
}

function isStaleStarting(job, repoFullName) {
  if (!job || job.status !== 'starting') return false;
  return startingAgeMs(job) > startingTimeoutMs(repoFullName || job.repo);
}

function reapStaleStarting(job, jobPath) {
  if (!isStaleStarting(job, job.repo)) return job;
  const done = { ...job, status: 'failed', endedAt: new Date().toISOString(), reason: 'start-timeout', error: 'autofix start timed out — the server may have restarted mid-start; retry' };
  try { fs.writeFileSync(jobPath, JSON.stringify(done, null, 2)); } catch {}
  try { fs.appendFileSync(job.logPath, '[start-timeout] pre-work never finished — retry\n'); } catch {}
  return done;
}

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }

// PR repair runs in a detached worktree checked out at origin/<headRef>: the
// branch may already be checked out in the user's main checkout (or another
// tool's worktree), and checking it out here would reset/duplicate that ref.
async function ensureIsolatedPrWorktree(mainRepoPath, repoFullName, pr, headRef) {
  const baseWT = path.join(cacheHome(), 'grom/worktrees', repoFullName.replaceAll('/', '__'), `pr-${pr}`);
  if (!fs.existsSync(baseWT)) {
    try {
      await execFileAsync('git', ['-C', mainRepoPath, 'fetch', 'origin', headRef], { timeout: 30000 });
    } catch {}
    try {
      await execFileAsync('git', ['-C', mainRepoPath, 'worktree', 'add', '--detach', baseWT, `origin/${headRef}`], { timeout: 30000 });
    } catch (e) {
      throw new Error(`cannot create isolated worktree for ${repoFullName}#${pr} (${headRef}): ${e.message || e}`);
    }
  }
  return baseWT;
}

// grom-54: autofix job dirs are keyed by the bare id so keyed
// (`KEY-gh-12`) and qualified (`owner/repo#gh-12`) forms resolve to the same
// on-disk job as the bare form. New dirs are always created under the bare
// id; reads check the bare key first, then the verbatim input, so jobs
// started before this normalization (under a keyed/qualified string) stay
// reachable.
function normalizeAutofixKey(bugId) {
  try {
    const parsed = parseKeyedId(String(bugId));
    if (parsed && typeof parsed.bareId === 'string' && parsed.bareId) return parsed.bareId;
  } catch {}
  return String(bugId);
}

function candidateAutofixKeys(bugId) {
  const raw = String(bugId);
  const norm = normalizeAutofixKey(raw);
  return norm === raw ? [raw] : [norm, raw];
}

function existingAutofixDir(bugId) {
  for (const k of candidateAutofixKeys(bugId)) {
    const d = path.join(cacheHome(), 'grom/autofix', k);
    try {
      if (fs.existsSync(path.join(d, 'job.json')) || fs.existsSync(path.join(d, 'monitor.json'))) return d;
    } catch {}
  }
  const found = scanAutofixDirFor(bugId);
  return found;
}

// miss-only scan: match an on-disk dir by normalized key, so a bare lookup
// finds a legacy keyed dir (`GROM-gh-12/`) and any id form finds a legacy
// nested qualified dir (`autofix/owner/repo#gh-12/`). Depth ≤ 2, read-only.
function scanAutofixDirFor(bugId) {
  const want = normalizeAutofixKey(bugId);
  try {
    const base = path.join(cacheHome(), 'grom/autofix');
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (normalizeAutofixKey(e.name) === want) {
        const d = path.join(base, e.name);
        try {
          if (fs.existsSync(path.join(d, 'job.json')) || fs.existsSync(path.join(d, 'monitor.json'))) return d;
        } catch {}
        continue;
      }
      // one level down: legacy nested qualified dirs
      try {
        const sub = fs.readdirSync(path.join(base, e.name), { withFileTypes: true });
        for (const s of sub) {
          if (!s.isDirectory()) continue;
          if (normalizeAutofixKey(`${e.name}/${s.name}`) !== want) continue;
          const d = path.join(base, e.name, s.name);
          try {
            if (fs.existsSync(path.join(d, 'job.json')) || fs.existsSync(path.join(d, 'monitor.json'))) return d;
          } catch {}
        }
      } catch {}
    }
  } catch {}
  return null;
}

function resolveAutofixDir(bugId) {
  return existingAutofixDir(bugId) || getAutofixJobDir(bugId);
}

export function getAutofixJobDir(bugId) {
  return path.join(cacheHome(), 'grom/autofix', normalizeAutofixKey(bugId));
}

function getAutofixJobPath(bugId) {
  return path.join(getAutofixJobDir(bugId), 'job.json');
}

function existingAutofixJobPath(bugId) {
  for (const k of candidateAutofixKeys(bugId)) {
    const p = path.join(cacheHome(), 'grom/autofix', k, 'job.json');
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  const d = scanAutofixDirFor(bugId);
  if (d) {
    const p = path.join(d, 'job.json');
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

function existingMonitorPath(bugId) {
  for (const k of candidateAutofixKeys(bugId)) {
    const p = path.join(cacheHome(), 'grom/autofix', k, 'monitor.json');
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  const d = scanAutofixDirFor(bugId);
  if (d) {
    const p = path.join(d, 'monitor.json');
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

export function getMonitorPath(bugId) {
  return path.join(getAutofixJobDir(bugId), 'monitor.json');
}

export function getMonitorJob(bugId) {
  const monitorPath = existingMonitorPath(bugId) || getMonitorPath(bugId);
  try {
    const raw = JSON.parse(fs.readFileSync(monitorPath, 'utf8'));
    // liveness normalization
    if (raw.status === 'running' && !isAlive(raw.pid)) {
      return { ...raw, status: 'dead', running: false, reason: 'monitor-dead' };
    }
    if (raw.status === 'running') {
      return { ...raw, running: isAlive(raw.pid) };
    }
    return { ...raw, running: false };
  } catch { return null; }
}

export function matchAutofixPr(prs, bugId) {
  const head = `fix/${bugId}`;
  return (Array.isArray(prs) ? prs : []).find((pr) => String(pr?.headRefName || pr?.branch || '') === head) || null;
}

function spawnWatcher(repo, pr) {
  const watchPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'watch.mjs');
  const args = [watchPath, '--internal-watch', repo, String(pr), '--timeout', '60m'];
  const dir = path.join(cacheHome(), 'grom/watch', `${repo.replaceAll('/', '__')}__${pr}`);
  fs.mkdirSync(dir, { recursive: true });
  const logPath = path.join(dir, 'log.txt');
  try { fs.writeFileSync(logPath, `[watch spawn ${new Date().toISOString()}] ${repo}#${pr} (via monitor)\n`, { flag: 'a' }); } catch {}
  const outFd = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, args, { stdio: ['ignore', outFd, outFd], detached: true });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const jobPath = path.join(dir, 'job.json');
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch {}
  const timeoutMs = 60 * 60 * 1000;
  const job = {
    type: 'watch',
    repo,
    pr: String(pr),
    pid: child.pid,
    status: 'running',
    startedAt: new Date().toISOString(),
    timeoutAt: new Date(Date.now() + timeoutMs).toISOString(),
    lastCi: existing.lastCi || null,
    notified: existing.notified || [],
    logPath,
  };
  try { fs.writeFileSync(jobPath, JSON.stringify(job, null, 2)); } catch {}
  return job;
}

export function spawnMonitor(bugId, repoFullName, autofixPid, opts = {}) {
  const dir = getAutofixJobDir(bugId);
  fs.mkdirSync(dir, { recursive: true });
  const monitorPath = getMonitorPath(bugId);
  // cross-form dedup: a monitor started under another id form counts too
  const monitorCandidates = [monitorPath, existingMonitorPath(bugId)].filter(Boolean);
  for (const mp of [...new Set(monitorCandidates)]) {
    if (!fs.existsSync(mp)) continue;
    try {
      const existing = JSON.parse(fs.readFileSync(mp, 'utf8'));
      if (existing.status === 'running' && isAlive(existing.pid)) {
        return { alreadyRunning: true, ...existing };
      }
    } catch {}
  }
  const logPath = path.join(dir, 'log.txt');
  try { fs.appendFileSync(logPath, `[monitor queued ${new Date().toISOString()}] for ${bugId} watching pid ${autofixPid}\n`); } catch {}
  const modulePath = fileURLToPath(import.meta.url);
  const args = [modulePath, '--internal-monitor', bugId, repoFullName, String(autofixPid)];
  const outFd = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, args, { stdio: ['ignore', outFd, outFd], detached: true });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const timeoutMs = opts.timeoutMs ?? null;
  const timeoutAt = opts.timeoutAt ?? null;
  const job = { bugId, repo: repoFullName, autofixPid: Number(autofixPid), pid: child.pid, status: 'running', startedAt: new Date().toISOString(), prFound: null, handedOff: false, logPath, ...(timeoutMs != null ? { timeoutMs } : {}), ...(timeoutAt ? { timeoutAt } : {}) };
  try { fs.writeFileSync(monitorPath, JSON.stringify(job, null, 2)); } catch {}
  return { ok: true, ...job };
}

export async function runMonitor(bugId, repoFullName, autofixPid, opts = {}) {
  const pollIntervalMs = opts.pollIntervalMs ?? 15_000;
  const maxAttempts = opts.maxAttempts ?? 6;
  const retryDelayMs = opts.retryDelayMs ?? 20_000;
  const spawnWatchFn = opts.spawnWatchFn || spawnWatcher;
  let scmResolved = null;
  const resolveScm = async () => {
    if (scmResolved) return scmResolved;
    const fn = opts.resolveScmForRepo || (!opts.testMode ? (await import('./tasks/handlers/close.mjs')).resolveScmForRepo : null);
    if (!fn) return null;
    scmResolved = await fn(repoFullName);
    return scmResolved;
  };
  // grom-94: delete the ephemeral opencode session once the agent is done so
  // finished autofix runs don't linger in `opencode session list`.
  const cleanupSession = async () => {
    try {
      const jp = existingAutofixJobPath(bugId) || getAutofixJobPath(bugId);
      let sid = null;
      let cmd = 'opencode';
      try {
        const j = JSON.parse(fs.readFileSync(jp, 'utf8'));
        sid = j.sessionId || null;
        if (j.agent && j.agent.command) cmd = j.agent.command;
      } catch {}
      if (!sid) return;
      const del = opts.deleteSessionFn || ((id) => deleteAgentSession(cmd, id));
      const r = await del(sid);
      if (r && r.ok === false && !r.skipped && !r.unsupported) log(`session cleanup failed ${sid}: ${r.error || 'unknown'}`);
      else log(`session cleanup ok ${sid}`);
    } catch (e) {
      try { log(`session cleanup failed: ${e.message || e}`); } catch {}
    }
  };

  const dir = resolveAutofixDir(bugId);
  const monitorPath = path.join(dir, 'monitor.json');
  const logPath = path.join(dir, 'log.txt');
  const log = (msg) => {
    const line = `[${new Date().toISOString()}] [monitor] ${msg}\n`;
    try { fs.appendFileSync(logPath, line); } catch {}
  };
  const writeMonitor = (patch) => {
    let existing = {};
    try { existing = JSON.parse(fs.readFileSync(monitorPath, 'utf8')); } catch {}
    const next = { ...existing, ...patch };
    try { fs.writeFileSync(monitorPath, JSON.stringify(next, null, 2)); } catch {}
    return next;
  };
  const readMonitor = () => {
    try { return JSON.parse(fs.readFileSync(monitorPath, 'utf8')); } catch { return null; }
  };

  if (!fs.existsSync(monitorPath)) {
    writeMonitor({ bugId, repo: repoFullName, autofixPid: Number(autofixPid), pid: process.pid, status: 'running', startedAt: new Date().toISOString(), prFound: null, handedOff: false, logPath });
  } else {
    const m = readMonitor();
    if (m && m.pid !== process.pid) {
      writeMonitor({ pid: process.pid });
    }
  }

  log(`monitor started for ${bugId} repo=${repoFullName} watching pid=${autofixPid}`);

  // timeout handling: read job's timeoutAt (15m default)
  let timeoutAt = null;
  try {
    const j = JSON.parse(fs.readFileSync(existingAutofixJobPath(bugId) || getAutofixJobPath(bugId), 'utf8'));
    if (j.timeoutAt) timeoutAt = new Date(j.timeoutAt).getTime();
    if (!timeoutAt && j.timeoutMs) timeoutAt = new Date(new Date(j.startedAt).getTime() + j.timeoutMs).getTime();
  } catch {}
  if (!timeoutAt) {
    try {
      const mon = readMonitor();
      if (mon?.timeoutAt) timeoutAt = new Date(mon.timeoutAt).getTime();
      else if (mon?.timeoutMs) timeoutAt = new Date(new Date(mon.startedAt).getTime() + mon.timeoutMs).getTime();
    } catch {}
  }
  let timedOut = false;
  let lastLogSize = -1;
  let lastLogChangeAt = Date.now();
  let stallWarned = false;
  while (isAlive(Number(autofixPid))) {
    if (timeoutAt && Date.now() > timeoutAt) {
      log(`timeout reached (15m) — killing autofix pid ${autofixPid}`);
      try { process.kill(Number(autofixPid), 'SIGTERM'); } catch {}
      try { process.kill(-Number(autofixPid), 'SIGTERM'); } catch {}
      await new Promise(r => setTimeout(r, 2000));
      if (isAlive(Number(autofixPid))) {
        try { process.kill(Number(autofixPid), 'SIGKILL'); } catch {}
        try { process.kill(-Number(autofixPid), 'SIGKILL'); } catch {}
      }
      try {
        const jp = existingAutofixJobPath(bugId) || getAutofixJobPath(bugId);
        let j = JSON.parse(fs.readFileSync(jp, 'utf8'));
        if (j.status === 'running') {
          j.status = 'killed';
          j.reason = 'timeout';
          j.endedAt = new Date().toISOString();
          fs.writeFileSync(jp, JSON.stringify(j, null, 2));
        }
      } catch {}
      try {
        let mon = readMonitor();
        if (mon && mon.status === 'running') {
          writeMonitor({ status: 'killed', reason: 'timeout', endedAt: new Date().toISOString() });
        }
      } catch {}
      try { fs.appendFileSync(logPath, `[timeout ${new Date().toISOString()}] autofix pid ${autofixPid} killed after timeout\n`); } catch {}
      try { notify({title:'autofix timeout', message:`autofix for ${bugId} timed out after 15m`, bugId, repo: repoFullName}); } catch {}
      timedOut = true;
      break;
    }
    await new Promise(r => setTimeout(r, pollIntervalMs));
    // stall heartbeat: agent hung (e.g. stuck finalizer) with no log output
    try {
      const st = fs.statSync(logPath);
      if (st.size !== lastLogSize) { lastLogSize = st.size; lastLogChangeAt = Date.now(); stallWarned = false; }
      else if (!stallWarned && Date.now() - lastLogChangeAt > 5 * 60 * 1000) {
        stallWarned = true;
        log(`stall warning: no log output for 5m (pid ${autofixPid} still alive — possible agent hang)`);
      }
    } catch {}
  }

  if (timedOut) {
    log(`autofix pid ${autofixPid} killed due to timeout — skipping PR check`);
    writeMonitor({ status: 'killed', handedOff: false, prFound: null, endedAt: new Date().toISOString(), reason: 'timeout' });
    await cleanupSession();
    if (!opts.testMode) process.exit(0);
    return { status: 'killed', reason: 'timeout' };
  }

  log(`autofix pid ${autofixPid} dead — checking for PR`);
  notify({title:'autofix done', message:`autofix for ${bugId} finished — checking for PR`, bugId, repo: repoFullName});
  // PR lookup with retries
  let lastError = null;
  let foundPr = null;
  let lookupSucceeded = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      const scm = await resolveScm();
      const provider = scm?.provider;
      if (!provider?.listPRs) throw new Error(`SCM provider ${scm?.scmName || 'unknown'} cannot list PRs`);
      const prs = await provider.listPRs(repoFullName, { openOnly: true });
      const hit = matchAutofixPr(prs, bugId);
      foundPr = hit ? (hit.number != null ? String(hit.number) : (hit.id != null ? String(hit.id) : null)) : null;
      lookupSucceeded = true;
      log(`PR lookup attempt ${attempt + 1}: ${foundPr ? `found #${foundPr}` : 'no PR found'}`);
      break;
    } catch (e) {
      lastError = e;
      log(`PR lookup attempt ${attempt + 1} failed: ${e.message || e}`);
      if (attempt < maxAttempts - 1) {
        await new Promise(r => setTimeout(r, retryDelayMs));
      }
    }
  }

  if (!lookupSucceeded) {
    log(`PR lookup failed after retries: ${lastError?.message || lastError}`);
    notify({title:'autofix done', message:`${bugId} finished — couldn't check for a PR`, bugId, repo: repoFullName});
    writeMonitor({ status: 'lookup-failed', handedOff: false, prFound: null, endedAt: new Date().toISOString(), error: lastError?.message || String(lastError) });
    await cleanupSession();
    if (!opts.testMode) process.exit(1);
    return { status: 'lookup-failed', error: lastError };
  }

    if (foundPr) {
    log(`handing off to watcher for ${repoFullName}#${foundPr}`);
    if (String(bugId).startsWith('scan-')) {
      try {
        let body = null;
        try {
          if (opts.fetchPrBodyFn) body = await opts.fetchPrBodyFn(repoFullName, foundPr);
          else {
            const scm = await resolveScm().catch(() => null);
            if (scm?.provider?.getPR) {
              const view = await scm.provider.getPR(repoFullName, foundPr);
              body = view?.body || view?.description || '';
            } else {
              const { stdout } = await execFileAsync('gh', ['pr', 'view', String(foundPr), '--repo', repoFullName, '--json', 'body'], { timeout: 8000, maxBuffer: 2 * 1024 * 1024 });
              const parsed = JSON.parse(stdout);
              body = parsed.body || parsed.description || '';
            }
          }
        } catch (e) { log(`risk footer fetch failed: ${e.message || e}`); }
        const parsedRisk = parseRiskFooter(body);
        if (parsedRisk) {
          try {
            const { updateFindingStatus } = await import('./scan/store.mjs');
            updateFindingStatus(repoFullName, bugId, 'pr-open', { risk: parsedRisk.risk, riskReason: parsedRisk.reason, riskSource: 'llm', riskUpdatedAt: new Date().toISOString() });
            log(`risk parsed from PR body: ${parsedRisk.risk} — ${parsedRisk.reason}`);
          } catch (e) { log(`updateFindingStatus risk failed: ${e.message || e}`); }
        }
      } catch (e) { log(`risk parse failed: ${e.message || e}`); }
    }
    // dedup: if we already handed off this exact PR, don't re-notify or re-spawn
    let shouldNotify = true;
    // use the monitor file we just read via readMonitor helper if available
    try {
      const { getMonitorJob } = await import('./autofix.mjs');
      const existingMon = getMonitorJob(bugId);
      if (existingMon && existingMon.handedOff && String(existingMon.prFound) === String(foundPr)) {
        shouldNotify = false;
        log(`already handed off ${foundPr}, skipping duplicate notify/spawn`);
      }
    } catch {}
    try {
      // only spawn if not already handed off same PR
      if (shouldNotify) {
        await spawnWatchFn(repoFullName, foundPr);
      } else {
        // ensure watcher still exists, but don't respawn
      }
      writeMonitor({ status: 'handed-off', handedOff: true, prFound: foundPr, endedAt: new Date().toISOString() });
      if (shouldNotify) notify({title:'PR opened', message:`${repoFullName}#${foundPr} — watching CI`, repo: repoFullName, pr: foundPr, bugId});
      log(`watcher ${shouldNotify?'spawned':'already exists'} for ${repoFullName}#${foundPr}`);

    } catch (e) {
      log(`watcher spawn failed: ${e.message || e}`);
      writeMonitor({ status: 'handed-off', handedOff: false, prFound: foundPr, error: e.message || String(e), endedAt: new Date().toISOString() });
      notify({title:'autofix done', message:`${bugId} finished — PR #${foundPr} found but watcher failed`, bugId, repo: repoFullName, pr: foundPr});
    }
    try {
      const scm = await resolveScm();
      const provider = scm?.provider;
      if (provider?.addPrLabels) {
        const res = await provider.addPrLabels(repoFullName, foundPr, ['grom-generated']);
        if (res && res.applied === false && res.note) log(`label not applied: ${res.note}`);
      }
    } catch (e) { log(`label apply failed: ${e.message || e}`); }
    await cleanupSession();
    if (!opts.testMode) process.exit(0);
    return { status: 'handed-off', pr: foundPr };
  } else {
    log(`no PR found for fix/${bugId}`);
    notify({title:'autofix done', message:`${bugId} finished — no PR found`, bugId, repo: repoFullName});
    writeMonitor({ status: 'no-pr', handedOff: false, prFound: null, endedAt: new Date().toISOString() });
    await cleanupSession();
    if (!opts.testMode) process.exit(0);
    return { status: 'no-pr' };
  }
}

function applyMonitorOutcome(job, bugId, jobPath) {
  // the monitor owns timeout kills — if it marked killed/timeout while the
  // agent pid simply went away, job.json would otherwise flip to done/pid-dead
  // and the UI would think it succeeded. monitor wins. the same collapse
  // hides PR-less runs, so handed-off/no-pr/lookup-failed promote too —
  // otherwise a crash and a success share one indistinguishable state.
  try {
    const mon = getMonitorJob(bugId);
    if (!mon) return job;
    const resolvedPath = jobPath || getAutofixJobPath(bugId);
    const persist = (next) => {
      job = next;
      try { fs.writeFileSync(resolvedPath, JSON.stringify(job, null, 2)); } catch {}
    };
    if (mon.status === 'killed' || mon.status === 'timeout') {
      if (job.status === 'running' || job.status === 'done') {
        if (job.status !== 'killed' || !job.reason) {
          persist({ ...job, status: 'killed', reason: mon.reason || 'timeout', endedAt: mon.endedAt || job.endedAt || new Date().toISOString() });
        }
      }
    } else if (mon.status === 'handed-off' && (job.status === 'running' || job.status === 'done')) {
      if (mon.prFound && (job.status === 'running' || !job.pr)) {
        persist({ ...job, status: 'done', reason: job.reason && job.reason !== 'pid-dead' ? job.reason : 'handed-off', pr: String(mon.prFound), endedAt: mon.endedAt || job.endedAt || new Date().toISOString() });
      }
    } else if (mon.status === 'no-pr' && (job.status === 'running' || job.status === 'done')) {
      if (job.reason !== 'no-pr' && job.reason !== 'already-fixed') {
        const logPath = job.logPath || path.join(getAutofixJobDir(bugId), 'log.txt');
        persist({ ...job, status: 'done', reason: isAlreadyFixedLog(logPath) ? 'already-fixed' : 'no-pr', endedAt: mon.endedAt || job.endedAt || new Date().toISOString() });
      }
    } else if (mon.status === 'lookup-failed' && (job.status === 'running' || job.status === 'done')) {
      persist({ ...job, status: 'failed', reason: 'lookup-failed', error: mon.error || job.error || 'PR lookup failed', endedAt: mon.endedAt || job.endedAt || new Date().toISOString() });
    }
  } catch {}
  return job;
}

// same phrases bug-detail.js uses to tell "already fixed" apart from a
// PR-less run, so the ambient signal agrees with the detail view.
function isAlreadyFixedLog(logPath) {
  try {
    const raw = fs.readFileSync(logPath, 'utf8').toLowerCase();
    return raw.includes('already fixed on') || raw.includes('nothing to change') || raw.includes('nothing to commit') || raw.includes('no changes to commit') || raw.includes('nothing to commit, working tree clean');
  } catch { return false; }
}

function monitorStillPending(bugId) {
  try {
    const mon = getMonitorJob(bugId);
    return !!mon && mon.status === 'running' && isAlive(mon.pid);
  } catch { return false; }
}

export function getJob(bugId) {
  const jobPath = existingAutofixJobPath(bugId) || getAutofixJobPath(bugId);
  let job = null;
  try { job = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch { return null; }
  job = reapStaleStarting(job, jobPath);
  job = applyMonitorOutcome(job, bugId, jobPath);
  if (job.status === 'running') {
    if (!isAlive(job.pid)) {
      if (monitorStillPending(bugId)) {
        // agent gone but the monitor is still checking for a PR — stay
        // running so the UI keeps polling instead of announcing completion.
      } else {
        job.status = 'failed';
        job.endedAt = new Date().toISOString();
        job.reason = job.reason || 'pid-dead';
        try { fs.writeFileSync(jobPath, JSON.stringify(job, null, 2)); } catch {}
        // hook notification on pid death — a classified human-action blocker
        // owns the external alert; otherwise fall back to the generic toast
        const blocker = reportAutofixBlocker(job, bugId);
        if (!blocker) notify({title:'autofix failed', message:`autofix for ${bugId} stopped unexpectedly — no PR was opened`, bugId});
      }
    }
  }
  const running = job.status === 'running' && isAlive(job.pid);
  return { ...job, running };
}

// per-issue autonomy override stored on the job (null = resolve from config).
export function getJobAutonomy(bugId) {
  const p = existingAutofixJobPath(bugId);
  if (!p) return null;
  try {
    const job = JSON.parse(fs.readFileSync(p, 'utf8'));
    return job?.autonomy || null;
  } catch { return null; }
}

// side-effect-free running check for the merge/cleanup path (getJob() may
// notify on pid death; that's not wanted from a background gate).
export function isJobRunning(bugId) {
  const p = existingAutofixJobPath(bugId);
  if (!p) return false;
  try {
    const job = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (job.status === 'running' && isAlive(job.pid)) return true;
    return monitorStillPending(bugId);
  } catch { return false; }
}

export function listJobs() {
  const base = path.join(cacheHome(), 'grom/autofix');
  let jobs = [];
  try {
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const jobPath = path.join(base, e.name, 'job.json');
      try {
        let job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
        job = reapStaleStarting(job, jobPath);
        job = applyMonitorOutcome(job, e.name, jobPath);
        if (job.status === 'running' && !isAlive(job.pid)) {
          if (monitorStillPending(e.name)) {
            // monitor still checking for a PR — leave running (see getJob).
          } else {
            job.status = 'failed';
            job.endedAt = new Date().toISOString();
            job.reason = job.reason || 'pid-dead';
            try { fs.writeFileSync(jobPath, JSON.stringify(job, null, 2)); } catch {}
            const blocker = reportAutofixBlocker(job, e.name);
            if (!blocker) notify({title:'autofix failed', message:`autofix for ${e.name} stopped unexpectedly — no PR was opened`, bugId: e.name});
          }
        }
        const running = job.status === 'running' && isAlive(job.pid);
        jobs.push({ ...job, running });
      } catch {}
    }
  } catch {}
  return jobs;
}

export function killJob(bugId, opts = {}) {
  const jobPath = existingAutofixJobPath(bugId) || getAutofixJobPath(bugId);
  let job = null;
  try { job = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch { throw new Error('no job for ' + bugId); }
  const wasRunning = job.status === 'running' && isAlive(job.pid);
  const monitor = getMonitorJob(bugId);
  const monitorPid = monitor?.pid;
  const monitorRunning = monitor?.status === 'running' && isAlive(monitorPid);
  let killedPids = [];
  let errors = [];
  function tryKill(pid, label) {
    if (!pid || !isAlive(pid)) return false;
    try {
      process.kill(pid, 'SIGTERM');
      killedPids.push(`${label}:${pid}:SIGTERM`);
      try { process.kill(-pid, 'SIGTERM'); } catch {}
      return true;
    } catch (e) {
      errors.push(`${label}:${pid}:SIGTERM failed ${e.message}`);
      return false;
    }
  }
  function tryKill9(pid, label) {
    if (!pid || !isAlive(pid)) return false;
    try {
      process.kill(pid, 'SIGKILL');
      killedPids.push(`${label}:${pid}:SIGKILL`);
      try { process.kill(-pid, 'SIGKILL'); } catch {}
      return true;
    } catch (e) {
      errors.push(`${label}:${pid}:SIGKILL failed ${e.message}`);
      return false;
    }
  }
  if (wasRunning) {
    tryKill(job.pid, 'autofix');
    if (isAlive(job.pid)) tryKill9(job.pid, 'autofix');
  }
  if (monitorRunning) {
    tryKill(monitorPid, 'monitor');
    if (isAlive(monitorPid)) tryKill9(monitorPid, 'monitor');
  }
  const now = new Date().toISOString();
  const reason = opts.reason || 'killed by user';
  if (job.status === 'running' || job.status === 'starting') {
    job.status = 'killed';
    job.endedAt = now;
    job.reason = reason;
    job.killedAt = now;
    job.killedBy = opts.killedBy || 'user';
    try { fs.writeFileSync(jobPath, JSON.stringify(job, null, 2)); } catch {}
  }
  try {
    const monitorPath = existingMonitorPath(bugId) || getMonitorPath(bugId);
    if (fs.existsSync(monitorPath)) {
      let mon = JSON.parse(fs.readFileSync(monitorPath, 'utf8'));
      if (mon.status === 'running') {
        mon.status = 'killed';
        mon.endedAt = now;
        mon.reason = reason;
        mon.killedAt = now;
        try { fs.writeFileSync(monitorPath, JSON.stringify(mon, null, 2)); } catch {}
      }
    }
  } catch {}
  try {
    const logPath = job.logPath || path.join(getAutofixJobDir(bugId), 'log.txt');
    fs.appendFileSync(logPath, `[killed ${now}] pid ${job.pid} killed by user (${killedPids.join(', ') || 'no pid'})${errors.length ? ' errors:' + errors.join(';') : ''}\n`);
  } catch {}
  // grom-94: best-effort delete of the ephemeral opencode session on kill
  try {
    if (job.sessionId && !opts.keepSession) {
      const cmd = (job.agent && job.agent.command) || 'opencode';
      const del = opts.deleteSessionFn || ((id) => deleteAgentSession(cmd, id));
      Promise.resolve(del(job.sessionId)).then(
        (r) => { try { fs.appendFileSync(job.logPath || path.join(getAutofixJobDir(bugId), 'log.txt'), `[session cleanup ${job.sessionId}: ${r && r.ok ? 'ok' : (r && r.error) || 'failed'}]\n`); } catch {} },
        (e) => { try { fs.appendFileSync(job.logPath || path.join(getAutofixJobDir(bugId), 'log.txt'), `[session cleanup failed ${job.sessionId}: ${e.message || e}]\n`); } catch {} },
      );
    }
  } catch {}
  try { notify({title:'autofix killed', message:`autofix for ${bugId} killed`, bugId, repo: job.repo}); } catch {}
  return { ok: true, killed: wasRunning || monitorRunning, killedPids, errors, job, monitor: getMonitorJob(bugId) };
}

function getAutofixModel(repoFullName, config) {
  const perRepo = config?.repos?.[repoFullName]?.autofixModel;
  if (typeof perRepo === 'string' && perRepo.trim()) return perRepo.trim();
  const def = config?.defaults?.autofixModel;
  if (typeof def === 'string' && def.trim()) return def.trim();
  return null;
}

function parseAutofixTimeout(val) {
  if (val == null) return 15 * 60 * 1000;
  const s = String(val).trim();
  if (!s || s === '0') return 0;
  const m = s.match(/^(\d+)(s|m|h)?$/i);
  if (!m) return 15 * 60 * 1000;
  const n = parseInt(m[1], 10);
  const unit = (m[2] || 'm').toLowerCase();
  if (unit === 's') return n * 1000;
  if (unit === 'h') return n * 60 * 60 * 1000;
  return n * 60 * 1000;
}

function getAutofixTimeoutMs(repoFullName, config) {
  const perRepo = config?.repos?.[repoFullName]?.autofixTimeout;
  if (perRepo !== undefined && perRepo !== null && String(perRepo).trim() !== '') {
    return parseAutofixTimeout(perRepo);
  }
  const def = config?.defaults?.autofixTimeout;
  if (def !== undefined && def !== null && String(def).trim() !== '') {
    return parseAutofixTimeout(def);
  }
  return 15 * 60 * 1000;
}

// ---- autofix speed helpers ----

function timingLog(logPath, label, ms) {
  const line = `[timing] ${label}: ${ms}ms\n`;
  if (logPath) {
    try { fs.appendFileSync(logPath, line); } catch {}
  }
  if (process.env.DEBUG && process.env.DEBUG.includes('grom')) {
    console.log(`[grom timing] ${label}: ${ms}ms`);
  }
}

async function withTiming(label, fn, logPath) {
  const start = Date.now();
  try {
    return await fn();
  } finally {
    const ms = Date.now() - start;
    timingLog(logPath, label, ms);
  }
}

async function resolveAndMatch(config, logPath) {
  const localFindings = await withTiming('findLocalRepos', () => findLocalRepos(config.scanRoots, config), logPath);
  let matched = [];
  let detailRepos = [];
  if (config.defaults?.bugs === 'detail') {
    try {
      const { detailReposList } = await import('./bugs/detail.mjs');
      detailRepos = await withTiming('detailReposList', () => detailReposList(), logPath);
      const res = matchRepos(detailRepos, localFindings, config);
      matched = res.matched;
    } catch {}
  }
  if (!matched.length) {
    const res = getTrackedRepos(localFindings, config);
    matched = res.matched;
  }
  return { localFindings, matched, detailRepos };
}

// scan findings resolve from the local store, not a BugProvider — shared by
// the fast paths and keyed pinning
function scanBugFromFinding(repoFullName, f) {
	return {
		id: f.id,
		repo: repoFullName,
		filePath: f.file,
		file: f.file,
		line: f.line || 0,
		priority: 'none',
		summary: f.summary,
		title: `[scan:${f.category}] ${f.summary}`,
		body: f.summary + "\n\nEvidence: " + f.evidence,
		evidence: f.evidence,
		category: f.category,
		confidence: f.confidence,
		fingerprint: f.fingerprint,
		fixHint: f.fixHint || undefined,
		testHint: f.testHint || undefined,
		isSecurityVulnerability: false,
		linkedIssues: [],
		source: 'scan',
		raw: f,
	};
}

// grom-54: resolve a keyed/qualified ref inside its pinned repo. The id
// prefix routes to the bug's own provider (GH #117 parity — a gh- issue in a
// detail-primary repo must not go through detail). The hint cache gets the
// keyed/qualified form only — never the bare id, so a keyed lookup can't
// launder a multi-homed bare id into a sticky wrong-repo hint.
async function resolvePinnedBug(repoFullName, parsed, opts, logPath) {
 	const config = opts.config || ensureDefaultConfig();
 	const bareId = parsed.bareId;
	const src = inferSourceFromBugId(bareId, null);
	let bug = null;
	if (src === 'scan') {
		try {
			const { readFindings } = await import('./scan/store.mjs');
			const f = readFindings(repoFullName).find(x => x.id === bareId);
			if (f) bug = scanBugFromFinding(repoFullName, f);
		} catch {}
	} else {
		const { provider } = src ? { provider: getBugSource(src, { config, repo: repoFullName }) } : getBugSourceForRepo(repoFullName, config);
		if (typeof provider?.getBug === 'function') {
			try { bug = await provider.getBug(repoFullName, bareId); } catch {}
		}
	}
 	if (!bug) throw new Error(`bug ${bareId} not found in ${repoFullName} (from ${parsed.raw || bareId})`);
 	if (!bug.repo) bug.repo = repoFullName;
 	const { matched, localFindings } = opts.matched ? { matched: opts.matched, localFindings: opts.localFindings } : await resolveAndMatch(config, logPath);
	try { saveBugRepoHint(parsed.raw || bareId, repoFullName); } catch {}
 	return { bug, repoFullName, matched, localFindings, config };
 }

export async function resolveBugRepo(bugId, opts = {}) {
  const logPath = opts.logPath || null;
  const idStr = String(bugId);
  const parsedId = parseKeyedId(idStr);

  // grom-54: a bare id multi-homed in the cached overview fails loudly before
  // any hint short-circuit — the old first-match resolution plus the sticky
  // hint cache could pin the wrong repo and keep hitting it forever.
  if (parsedId.kind !== 'detail') {
    try {
      const holders = holdersOfBugInOverview(loadOverview(), idStr);
      if (holders.length > 1) throw ambiguousBugError(idStr, holders);
    } catch (e) {
      if (e?.code === 'AMBIGUOUS') throw e;
    }
  }

  // grom-54: keyed (MBED-GH-12) and qualified (o/repo#gh-12) refs pin the repo
  // before any discovery. Explicit config keys resolve with zero discovery;
  // derived keys need the tracked repo list and re-check after resolveAndMatch.
  if (parsedId.kind === 'keyed' || parsedId.kind === 'qualified') {
    const configFast = opts.config || ensureDefaultConfig();
    const pinnedRepo = parsedId.kind === 'qualified'
      ? parsedId.repo
      : buildKeyTable(Object.keys(configFast.repos || {}), configFast).byKey.get(parsedId.key) || null;
    if (pinnedRepo) return await resolvePinnedBug(pinnedRepo, parsedId, opts, logPath);
  }

  // P2: bug→repo hint cache — one file read to avoid overview/discovery
  try {
    const hintRepo = loadBugRepoHint(bugId);
    if (hintRepo) {
      // grom-54: keyed/qualified hints store the original form — resolve the
      // bare id against the hinted repo
      const hintBugId = (parsedId.kind === 'keyed' || parsedId.kind === 'qualified') ? parsedId.bareId : bugId;
      if (hintBugId.startsWith('scan-')) {
        try {
          const { readFindings } = await import('./scan/store.mjs');
          const findings = readFindings(hintRepo);
          const f = findings.find(x => x.id === hintBugId);
          if (f) {
            const bug = {
              id: f.id,
              repo: hintRepo,
              filePath: f.file,
              file: f.file,
              line: f.line || 0,
              priority: 'none',
              summary: f.summary,
              title: `[scan:${f.category}] ${f.summary}`,
              body: f.summary + "\n\nEvidence: " + f.evidence,
              evidence: f.evidence,
              category: f.category,
              confidence: f.confidence,
              fingerprint: f.fingerprint,
              fixHint: f.fixHint || undefined,
              testHint: f.testHint || undefined,
              isSecurityVulnerability: false,
              linkedIssues: [],
              source: 'scan',
              raw: f,
            };
            const configHint = opts.config || ensureDefaultConfig();
            const { matched, localFindings } = opts.matched ? { matched: opts.matched, localFindings: opts.localFindings } : await resolveAndMatch(configHint, logPath);
            if (matched.find(m => m.fullName === hintRepo)) {
              return { bug, repoFullName: hintRepo, matched, localFindings, config: configHint };
            }
          }
        } catch {}
      } else {
        try {
          const configHint = opts.config || ensureDefaultConfig();
          const srcHint = inferSourceFromBugId(hintBugId, null);
          const provider = srcHint && srcHint !== 'scan' ? getBugSource(srcHint, { config: configHint, repo: hintRepo }) : getBugSourceForRepo(hintRepo, configHint).provider;
          const b = await withTiming('getBug:hint', () => provider.getBug(hintRepo, hintBugId), logPath);
          if (b) {
            if (!b.repo) b.repo = hintRepo;
            const { matched, localFindings } = opts.matched ? { matched: opts.matched, localFindings: opts.localFindings } : await resolveAndMatch(configHint, logPath);
            if (matched.find(m => m.fullName === hintRepo)) {
              return { bug: b, repoFullName: hintRepo, matched, localFindings, config: configHint };
            }
          }
        } catch {}
      }
    }
  } catch {}

  const cacheHint = (repo) => { try { saveBugRepoHint(bugId, repo); } catch {} };

  // fast-path: scan- findings via store and cached overview (no discovery if possible, but we still need matched for checkout)
  // grom-54: keyed scan refs (MBED-scan-x) use the bare id here
  if (idStr.startsWith('scan-') || parsedId.sourceTag === 'scan') {
    const scanId = parsedId.sourceTag === 'scan' && (parsedId.kind === 'keyed' || parsedId.kind === 'qualified') ? parsedId.bareId : idStr;
    // check cached overview first (within TTL or stale if fast mode)
    try {
      const ov = loadOverviewIfFresh(60_000) || loadOverview();
      if (ov) {
        for (const r of ov.repos || []) {
          const f = (r.pendingBugs || []).find(b => b.id === scanId);
          if (f) {
            const config = opts.config || ensureDefaultConfig();
            const { matched, localFindings } = opts.matched ? { matched: opts.matched, localFindings: opts.localFindings } : await resolveAndMatch(config, logPath);
            cacheHint(r.repo);
            return { bug: f, repoFullName: r.repo, matched, localFindings, config };
          }
        }
      }
    } catch {}
    // direct scan store lookup — collect every repo holding the id (grom-54:
    // two stores can carry the same hash; first-match would silently pick one)
    try {
      const cfg = opts.config || ensureDefaultConfig();
      const { readFindings } = await import('./scan/store.mjs');
      const scanHits = [];
      // check known repos first
      for (const repoFullName of Object.keys(cfg.repos || {})) {
        try {
          const f = readFindings(repoFullName).find(x => x.id === scanId);
          if (f) scanHits.push({ repoFullName, bug: scanBugFromFinding(repoFullName, f) });
        } catch {}
      }
      // also check filesystem scan cache for auto-discovered repos not in config
      try {
        const base = path.join(getXdgCacheHomeExported(), 'grom/scan');
        if (fs.existsSync(base)) {
          const entries = fs.readdirSync(base, { withFileTypes: true });
          for (const e of entries) {
            if (!e.isDirectory()) continue;
            const repoFullName = e.name.replaceAll('__', '/');
            if (cfg.repos?.[repoFullName]) continue;
            try {
              const f = readFindings(repoFullName).find(x => x.id === scanId);
              if (f) scanHits.push({ repoFullName, bug: scanBugFromFinding(repoFullName, f) });
            } catch {}
          }
        }
      } catch {}
      if (scanHits.length === 1) {
        const { matched, localFindings } = opts.matched ? { matched: opts.matched, localFindings: opts.localFindings } : await resolveAndMatch(cfg, logPath);
        cacheHint(scanHits[0].repoFullName);
        return { bug: scanHits[0].bug, repoFullName: scanHits[0].repoFullName, matched, localFindings, config: cfg };
      }
      if (scanHits.length > 1) throw ambiguousBugError(scanId, scanHits.map(h => h.repoFullName));
    } catch (e) {
      if (e?.code === 'AMBIGUOUS') throw e;
    }
    // fall through to full path if not found via fast scan lookup
  }

  // fast-path: detail bug_ -> direct show + repo mapping before overview fanout
  if (idStr.startsWith('bug_')) {
    try {
      const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
      const b = await withTiming('detailBugShow', () => detailBugShow(bugId), logPath);
      let repoFullName = b.repo || b.fullName || null;
      if (!repoFullName && b.repoId) {
        try {
          const dr = await withTiming('detailReposList', () => detailReposList(), logPath);
          const mm = dr.find(x => x.id === b.repoId);
          repoFullName = mm?.fullName || null;
        } catch {}
      }
      if (repoFullName) {
        const config = opts.config || ensureDefaultConfig();
        const { matched, localFindings } = opts.matched ? { matched: opts.matched, localFindings: opts.localFindings } : await resolveAndMatch(config, logPath);
        cacheHint(repoFullName);
        return { bug: b, repoFullName, matched, localFindings, config };
      }
    } catch {}
    // if fast path failed, continue to general resolution
  }

  // fast-path: gh- / gl- / monday- / scan- via cached overview before live fetch
  if (idStr.startsWith('gh-') || idStr.startsWith('gl-') || idStr.startsWith('monday-') || idStr.startsWith('scan-')) {
    try {
      const ov = loadOverviewIfFresh(60_000) || (process.env.GROM_FAST_AUTOFIX !== '0' ? loadOverview() : null);
      if (ov) {
        for (const r of ov.repos || []) {
          const f = (r.pendingBugs || []).find(b => b.id === bugId);
          if (f) {
            const config = opts.config || ensureDefaultConfig();
            const { matched, localFindings } = opts.matched ? { matched: opts.matched, localFindings: opts.localFindings } : await resolveAndMatch(config, logPath);
            cacheHint(r.repo);
            return { bug: f, repoFullName: r.repo, matched, localFindings, config };
          }
        }
      }
    } catch {}
  }

  // general path: discovery + live overview + parallel getBug fallback
  const config = opts.config || ensureDefaultConfig();
  const resolved = opts.matched && opts.localFindings ? { matched: opts.matched, localFindings: opts.localFindings, detailRepos: opts.detailRepos || [] } : await resolveAndMatch(config, logPath);
  const { matched, localFindings } = resolved;
  const detailReposForBaseline = resolved.detailRepos || opts.detailRepos || [];

  // grom-54: keyed refs whose key only exists in the discovered set (derived
  // chips for auto-discovered repos) pin here, before any overview fanout —
  // a keyed id must never fall through to bare-id resolution.
  if (parsedId.kind === 'keyed') {
    const pinnedRepo = buildKeyTable(matched.map(m => m.fullName), config).byKey.get(parsedId.key) || null;
    if (pinnedRepo) {
      return await resolvePinnedBug(pinnedRepo, parsedId, { ...opts, matched, localFindings }, logPath);
    }
    const keyErr = new Error(`unknown repo key "${parsedId.key}" in ${idStr} — set repos[repo].key or use owner/repo#${parsedId.bareId}`);
    keyErr.code = 'BAD_KEY';
    throw keyErr;
  }

  // try live overview (skipDeployProbe) limited to matched set
  try {
    const live = await withTiming('buildOverview', () => buildOverview(matched, config, { skipDeployProbe: true, baseline: { detailMode: config?.defaults?.bugs === 'detail' }, detailRepos: detailReposForBaseline }), logPath);
    const holders = holdersOfBugInOverview(live, bugId);
    if (holders.length === 1) {
      const r = (live.repos || []).find(x => x.repo === holders[0]);
      const f = (r?.pendingBugs || []).find(b => b.id === bugId);
      if (f) { cacheHint(holders[0]); return { bug: f, repoFullName: holders[0], matched, localFindings, config }; }
    } else if (holders.length > 1) {
      throw ambiguousBugError(bugId, holders);
    }
  } catch (e) {
    if (e?.code === 'AMBIGUOUS') throw e;
  }

  // fallback: per-repo direct fetch via provider — parallelize, then decide on
  // ALL hits (grom-54: multiple hits are an error, not first-match-wins)
  if (matched.length) {
    const results = await withTiming('getBug:parallel', async () => {
      const settled = await Promise.allSettled(matched.map(async m => {
        const { provider } = getBugSourceForRepo(m.fullName, config);
        const b = await provider.getBug(m.fullName, bugId);
        if (b) {
          if (!b.repo) b.repo = m.fullName;
          return { bug: b, repoFullName: m.fullName };
        }
        return null;
      }));
      return settled;
    }, logPath);
    const hits = results.filter(r => r.status === 'fulfilled' && r.value).map(r => r.value);
    if (hits.length === 1) {
      cacheHint(hits[0].repoFullName);
      return { bug: hits[0].bug, repoFullName: hits[0].repoFullName, matched, localFindings, config };
    }
    if (hits.length > 1) throw ambiguousBugError(bugId, hits.map(h => h.repoFullName));
  }

  // last resort for detail (if not already tried)
  if (config.defaults?.bugs === 'detail') {
    try {
      const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
      const b = await detailBugShow(bugId);
      const dr = await detailReposList();
      const mm = dr.find(x => x.id === b.repoId);
      const repoFullName = mm?.fullName || b.repo || b.fullName;
      if (repoFullName) { cacheHint(repoFullName); return { bug: b, repoFullName, matched, localFindings, config }; }
    } catch {}
  }
  throw new Error('cannot resolve repo for bug ' + bugId);
}

// GROM-g-83: claim a bug when autofix starts, mirroring an MCP agent claim
// (status in_progress + agent flag) so the queue shows the work. Scan
// findings have no status and skip the claim. Throws when no provider can
// take the claim — callers log and still start the agent.
export async function claimBugForAutofix(repoFullName, bugId, cfg, opts = {}) {
  const id = String(bugId);
  if (id.startsWith('scan-')) return { claimed: false, reason: 'scan-readonly' };
  const forRepo = opts.getBugSourceForRepo || getBugSourceForRepo;
  const byName = opts.getBugSource || getBugSource;
  const infer = opts.inferSourceFromBugId || inferSourceFromBugId;
  const primary = forRepo(repoFullName, cfg);
  const inferred = infer(id);
  let provider = primary?.provider;
  if (inferred && inferred !== primary?.sourceName) {
    try {
      provider = byName(inferred, { config: cfg, repo: repoFullName });
    } catch {
      provider = primary?.provider;
    }
  }
  if (!provider || typeof provider.updateBug !== 'function') {
    const e = new Error(`cannot claim ${id}: no bug provider for ${repoFullName}`);
    e.code = 'NO_PROVIDER';
    throw e;
  }
  await provider.updateBug(repoFullName, id, { status: 'in_progress', claimedByAgent: true }, { config: cfg });
  return { claimed: true, repo: repoFullName, bugId: id };
}

export function prCreateInstructions(scmName, repoFullName, bugId) {
  const head = `fix/${bugId}`;
  const push = `Commit on branch ${head}, then push FIRST via 'git push -u origin ${head}' from inside the worktree`;
  const delegate = 'Delegate prose to the @git subagent per global rule.';
  switch (scmName) {
    case 'gitlab':
      return `${push} (glab mr create fails if the branch is not on the remote - never run glab mr create before pushing). Then create a merge request via glab from inside the worktree. ${delegate}`;
    case 'bitbucket':
      return `${push} (bkt pr create fails if the branch is not on the remote - never run bkt pr create before pushing). Then create a PR via bkt from inside the worktree. ${delegate}`;
    case 'forgejo':
      return `${push}. Then create a PR on Forgejo for head branch ${head} (Forgejo API POST /api/v1/repos/${repoFullName}/pulls with FORGEJO_TOKEN if set, or the Forgejo web UI). ${delegate}`;
    default:
      return `${push} (gh pr create fails if the head is not on the remote - never run gh pr create before pushing). Then create a PR via gh from inside the worktree. ${delegate}`;
  }
}

export async function startAutofix(bugId, opts = {}) {
  const jobDir = getAutofixJobDir(bugId);
  fs.mkdirSync(jobDir, { recursive: true });
  const logPath = path.join(jobDir, 'log.txt');
  const jobPath = path.join(jobDir, 'job.json');

  // cross-form dedup: a running job started under another id form counts too
  for (const jp of [...new Set([jobPath, existingAutofixJobPath(bugId)].filter(Boolean))]) {
    if (!fs.existsSync(jp)) continue;
    try {
      const existing = JSON.parse(fs.readFileSync(jp, 'utf8'));
      if (existing.status === 'running') {
        try { process.kill(existing.pid, 0); return { ok: true, alreadyRunning: true, ...existing }; } catch {}
      }
    } catch {}
  }

  const resolved = await withTiming('resolveBugRepo', () => resolveBugRepo(bugId, { logPath }), logPath);
  const { bug, repoFullName, matched, localFindings, config: cfgFromResolve } = resolved;
  const cfg = cfgFromResolve || ensureDefaultConfig();
  // reuse matched/localFindings from resolveBugRepo — no second discovery
  const effectiveMatched = matched || (() => { const r = getTrackedRepos(localFindings || [], cfg); return r.matched; })();
  const m = effectiveMatched.find(x => x.fullName === repoFullName);
  if (!m) throw new Error('no local checkout for ' + repoFullName);
  if (m.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled (enabled:false) — not scanning/watching');
  // also check per-repo enabled flag directly from config (for Detail gaps with no local)
  if (cfg.repos?.[repoFullName]?.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');

  const wt = await withTiming('createWorktree', () => createWorktree(m.path, repoFullName, bugId, { ...opts, logPath }), logPath);
  const worktreePath = wt.path;

  if (opts.dryRun) {
    // preserve timing logs already written before dry-run return
    try {
      const existing = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
      if (existing && !existing.includes('[autofix started')) {
        fs.writeFileSync(logPath, `[autofix started ${new Date().toISOString()}]\nWorktree: ${worktreePath}\nRepo: ${repoFullName}\nBug: ${bugId}\n(dry-run)\n\n` + existing);
      }
    } catch {}
    return { dryRun: true, bugId, repo: repoFullName, worktreePath, logPath };
  }

  const isScan = String(bugId).startsWith('scan-') || bug.source === 'scan';
  // GROM-g-83: claim the bug like an MCP agent start would — autofix is an
  // agent starting work, so the queue should show it. Best-effort: a claim
  // failure is logged and the agent still starts.
  if (!isScan) {
    try {
      await claimBugForAutofix(repoFullName, bug.id || bugId, cfg, { logPath });
    } catch (e) {
      try { fs.appendFileSync(logPath, `[claim failed: ${e.message || e}]\n`); } catch {}
    }
  }
  let prScmName = cfg.repos?.[repoFullName]?.scm || m.scm || null;
  if (!prScmName) {
    try {
      const resolve = opts.resolveScmForRepo || (await import('./tasks/handlers/close.mjs')).resolveScmForRepo;
      prScmName = (await resolve(repoFullName)).scmName;
    } catch {}
  }
  prScmName = prScmName || cfg.defaults?.scm || 'github';
  const { sourceName } = getBugSourceForRepo(repoFullName, cfg);
  const isGithub = sourceName === 'github';
  const isGitlab = sourceName === 'gitlab';
  const isScmIssue = isGithub || isGitlab;
  const issue = bug.linkedIssues?.[0];
  const scmLabel = isGithub ? 'GitHub' : 'GitLab';
  const scmNumber = String(bugId).replace(/^(?:gh|gl)-/, '');
  const scmReadCmd = isGithub
    ? `gh issue view ${scmNumber} --repo ${repoFullName} --json number,title,body,labels`
    : `glab issue view ${scmNumber} --repo ${repoFullName}`;
  const issueId = isScmIssue ? (bug.number ? `#${bug.number}` : (issue?.issueId || '')) : (issue?.issueId || '');
  const issueUrl = isScmIssue ? (bug.url || issue?.url || '') : (issue?.url || '');
  const bugUrl = isScmIssue ? (bug.url || issue?.url || '') : `https://detail.dev/bugs/${bugId}`;
  const summarySnippet = (bug.summary || bug.title || bug.body || '').slice(0, 4000);
  let ctx = { fileSlice: '', testCmd: 'npm test', relatedFiles: [] };
  let promptTokensEst = 0;
  let testGuide = '';
  try {
    const { testSelectionPrompt } = await import('./autofix/test-map.mjs');
    testGuide = testSelectionPrompt();
  } catch {}
  try {
    const { buildAutofixContext, estimateTokens } = await import('./autofix/context.mjs');
    const t0 = Date.now();
    ctx = buildAutofixContext({ repoPath: m.path, file: bug.filePath || bug.file || '', line: bug.line || 0 });
    timingLog(logPath, 'buildContext', Date.now() - t0);
    promptTokensEst = estimateTokens(ctx.fileSlice || '');
  } catch (e) {
    try { fs.appendFileSync(logPath, `[buildContext failed: ${e.message || e}]\n`); } catch {}
  }
  const fixHint = bug.fixHint || bug.raw?.fixHint || '';
  const testHint = bug.testHint || bug.raw?.testHint || '';
  const hintSection = fixHint ? `Scan suggested: ${String(fixHint).slice(0, 500)} (confidence ${bug.confidence || 'n/a'}). Prefer this unless evidence contradicts it.\n` : '';
  const fileSection = ctx.fileSlice ? `File slice (${bug.filePath || bug.file || 'unknown'} ±60 lines):\n${String(ctx.fileSlice).slice(0, 12000)}\n` : '';
  const relatedSection = ctx.relatedFiles?.length ? `Related files: ${ctx.relatedFiles.join(', ')}\n` : '';
  const verifyHint = testHint || ctx.testCmd || 'npm test';
  let prompt;
  if (isScan) {
    prompt = `Fix scan finding ${bugId} for ${repoFullName}.\n\nWorktree already created at ${worktreePath} (branch fix/${bugId}, from origin/main). Do all work inside that worktree, not the original checkout.\n\nFinding details:\n- id: ${bugId}\n- repo: ${repoFullName}\n- category: ${bug.category || ''}\n- file: ${bug.filePath || ''}\n- fingerprint: ${bug.fingerprint || ''}\n- confidence: ${bug.confidence || ''}\n\n${hintSection}Summary:\n${summarySnippet}\n\nEvidence:\n${bug.evidence || ''}\n\n${fileSection}${relatedSection}Verify with: ${verifyHint}\n\nSteps (follow AGENTS.md in the worktree):\n1. Read the file at ${bug.filePath || 'unknown'} and verify the finding.\n2. Fix the issue in the worktree at ${worktreePath}. Follow the repo's AGENTS.md. ${testGuide} Run the MINIMAL test for your changed files before claiming done — never default to full npm test.\n3. ${prCreateInstructions(prScmName, repoFullName, bugId)} PR body MUST include scan finding id ${bugId} and fingerprint ${bug.fingerprint || ''} and MUST include a risk assessment footer on its own line before the final footer: \`Risk: low|medium|high — <one sentence why>\` (low = doc/comment/isolated deletion with tests, medium = shared util with several consumers, high = auth/db/migration/broad deletion/no tests). The PR body MUST end with footer at the very bottom: \`---\\n*Risk: <level> — <reason>*\\n*Created automatically by grom scan*\`.\n4. Print the PR link, worktree path, and "Review in the dashboard to merge." Stop after PR — do not merge, deploy, or close.`;
  } else {
    prompt = isScmIssue
      ? `Fix ${scmLabel} issue ${bugId} for ${repoFullName}.\n\nWorktree already created at ${worktreePath} (branch fix/${bugId}, from origin/main). Do all work inside that worktree, not the original checkout.\n\nIssue details:\n- id: ${bugId}\n- repo: ${repoFullName}\n- file: ${bug.filePath || ''}\n- priority: ${bug.priority || 'none'}${bug.isSecurityVulnerability ? ' SECURITY' : ''}\n- issue: ${issueId} ${issueUrl}\n- issue URL: ${bugUrl}\n\nSummary:\n${summarySnippet}\n\nSteps (follow AGENTS.md in the worktree):\n1. Read the ${scmLabel} issue fully (${scmReadCmd}) and the file at ${bug.filePath || 'unknown'}.\n2. Fix the bug in the worktree at ${worktreePath}. Follow the repo's AGENTS.md. Run the MINIMAL test for your changed files (git diff --name-only → dashboard/** only means node --check, no npm test; *.md only means no tests) — never default to full npm test.\n3. ${prCreateInstructions(prScmName, repoFullName, bugId)} PR body MUST include the issue URL (${bugUrl} / ${bugId}) and "Closes ${issueId}" if an issue exists. The PR body MUST end with footer at the very bottom: \`---\\n*Created automatically by grom autofix*\`.\n4. Print the PR link, worktree path, and "Review in the dashboard to merge." Stop after PR — do not merge, deploy, or close.`
      : `Fix Detail bug ${bugId} for ${repoFullName}.\n\nWorktree already created at ${worktreePath} (branch fix/${bugId}, from origin/main). Do all work inside that worktree, not the original checkout.\n\nBug details:\n- id: ${bugId}\n- repo: ${repoFullName}\n- file: ${bug.filePath || ''}\n- priority: ${bug.priority || 'none'}${bug.isSecurityVulnerability ? ' SECURITY' : ''}\n- linked issue: ${issueId} ${issueUrl}\n- bug URL: ${bugUrl}\n- introducedIn: ${JSON.stringify(bug.introducedIn || {})}\n\nSummary:\n${summarySnippet}\n\nSteps (follow AGENTS.md in the worktree):\n1. Read the Detail bug report fully (detail bugs show ${bugId} --format json) and the file at ${bug.filePath || 'unknown'}.\n2. Fix the bug in the worktree at ${worktreePath}. Follow the repo's AGENTS.md. Run the MINIMAL test for your changed files (git diff --name-only → dashboard/** only means node --check, no npm test; *.md only means no tests) — never default to full npm test.\n3. ${prCreateInstructions(prScmName, repoFullName, bugId)} PR body MUST include the Detail bug URL (${bugUrl} / ${bugId}) and "Closes ${issueId}" if an issue exists. The PR body MUST end with footer at the very bottom: \`---\\n*Created automatically by grom autofix*\`.\n4. Print the PR link, worktree path, and "Review in the dashboard to merge." Stop after PR — do not merge, deploy, or close.`;
  }
  const title = `autofix ${bugId.slice(0, 8)} ${repoFullName}`;
  let agent = getAgentConfig(repoFullName, cfg);
  const autofixModel = getAutofixModel(repoFullName, cfg);
  if (autofixModel) agent = withScanModel(agent, autofixModel);
  // ephemeral opencode session so detached autofix runs don't leak into
  // `opencode session list` (grom-94) — stored on the job, deleted by the
  // monitor when the agent exits (see runMonitor) and by killJob/clean.
  const { agent: ephemeral, sessionId } = withEphemeralSession(agent, undefined, { model: autofixModel || undefined });
  agent = ephemeral;
  const invocation = buildAgentInvocation(agent, {
    title, prompt, worktree: worktreePath, bugId, repo: repoFullName, issueId, model: autofixModel || '',
  });
  // don't dump the full prompt (contains "Print the PR link" / "detail bugs show" which pollutes dashboard step detection) — truncate args
  const prettyArgs = invocation.args.map(a => { const s = JSON.stringify(a); return s.length > 360 ? s.slice(0, 360) + '…"' : s; }).join(' ');
  let priorTimings = '';
  try { priorTimings = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : ''; } catch {}
  fs.writeFileSync(logPath, `[autofix started ${new Date().toISOString()}]\nWorktree: ${worktreePath}\nRepo: ${repoFullName}\nBug: ${bugId}\nAgent: ${invocation.command} ${prettyArgs}${invocation.cwd ? ` (cwd ${invocation.cwd})` : ''}\n\n` + priorTimings);
  const outFd = fs.openSync(logPath, 'a');
  const spawnOpts = { stdio: ['ignore', outFd, outFd], detached: true };
  if (invocation.cwd) spawnOpts.cwd = invocation.cwd;
  const child = spawn(invocation.command, invocation.args, spawnOpts);
  child.on('error', (e) => {
    try { fs.appendFileSync(logPath, `[agent spawn failed: ${e.message || e}]\n`); } catch {}
    let failedJob = null;
    try {
      const j = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      failedJob = { ...j, status: 'failed', error: e.message || String(e), endedAt: new Date().toISOString() };
      fs.writeFileSync(jobPath, JSON.stringify(failedJob, null, 2));
    } catch {}
    const blocker = reportAutofixBlocker(failedJob || { repo: repoFullName, logPath, error: e.message || String(e) }, bugId, e.message || String(e));
    if (!blocker) notify({title:'autofix failed', message:`agent ${invocation.command} could not start for ${bugId}`, bugId, repo: repoFullName});
  });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const timeoutMs = getAutofixTimeoutMs(repoFullName, cfg);
  const timeoutAt = timeoutMs > 0 ? new Date(Date.now() + timeoutMs).toISOString() : null;
  if (timeoutAt) {
    try { fs.appendFileSync(logPath, `[timeout] autofix will be killed after ${timeoutMs}ms (at ${timeoutAt})\n`); } catch {}
  }
  const autonomyOverride = opts.autonomy != null && opts.autonomy !== '' ? normalizeAutonomy(opts.autonomy) : null;
  const job = { bugId, repo: repoFullName, worktreePath, pid: child.pid, status: 'running', startedAt: new Date().toISOString(), logPath, title, issueId, issueUrl, sessionId: sessionId || null, agent: { command: invocation.command, args: invocation.args, cwd: invocation.cwd || '', role: 'autofix', model: autofixModel || null }, ...(autonomyOverride ? { autonomy: autonomyOverride } : {}), ...(timeoutMs ? { timeoutMs } : {}), ...(timeoutAt ? { timeoutAt } : {}) };
  fs.writeFileSync(jobPath, JSON.stringify(job, null, 2));
  // spawn monitor alongside the agent (detached)
  try {
    spawnMonitor(bugId, repoFullName, child.pid, { timeoutMs, timeoutAt });
  } catch (e) {
    // monitor failure never blocks autofix start
    try { fs.appendFileSync(logPath, `[monitor spawn failed: ${e.message || e}]\n`); } catch {}
  }
  return { ok: true, ...job };
}

// Only github has a PR-view command grom can name here. Other forges get a
// neutral instruction rather than an invented CLI flag.
function prMergeableHint(scmName, pr, repoFullName) {
  return scmName === 'github'
    ? `gh pr view ${pr} --repo ${repoFullName} --json mergeable should be MERGEABLE`
    : `the PR should read MERGEABLE on ${scmName || 'the SCM'}`;
}

/**
 * Build the conflict-autofix agent prompt. Exported for tests.
 * proseOnly (all conflicted files are markdown) skips the test suite —
 * a prose merge can't break code, and `npm test` costs minutes.
 */
export function buildConflictPrompt({ pr, repoFullName, baseRef, headRef, resolvedBugId, worktreePath, filesList, hunkSection, proseOnly, scmName = 'github', conventions = '' }) {
  const mergeable = prMergeableHint(scmName, pr, repoFullName);
  const verifyStep = proseOnly
    ? `Verify with: git -C ${worktreePath} merge-tree \\$(git -C ${worktreePath} merge-base HEAD origin/${baseRef || 'main'}) HEAD origin/${baseRef || 'main'} should have no <<<<<<< markers (plus grep -r '<<<<<<<' --include='*.md' . to be sure), and ${mergeable}. Prose-only conflict — do NOT run the test suite.`
    : `Verify with: git -C ${worktreePath} merge-tree \\$(git -C ${worktreePath} merge-base HEAD origin/${baseRef || 'main'}) HEAD origin/${baseRef || 'main'} should have no <<<<<<< markers, run the repo's test suite (e.g. npm test) since code may be affected, and ${mergeable}.`;
  return `Resolve merge conflicts for PR #${pr} in ${repoFullName} (${baseRef || 'main'} ← ${headRef || 'HEAD'}).\n\nWorktree at ${worktreePath} is checked out at PR #${pr}'s head (${headRef || 'fix/'+resolvedBugId}). The PR is CONFLICTING and cannot be merged.\n\nDo all work inside that worktree, not the original checkout.${conventionsBlock(conventions)}\n\nConflicted files (from git merge-tree): ${filesList}${hunkSection}\nSteps:\n1. In the worktree at ${worktreePath}, run:\n   git fetch origin\n   git rebase origin/${baseRef || 'main'}\n   (or git merge origin/${baseRef || 'main'} if rebase is not desired — prefer rebase to keep history linear)\n2. Resolve the conflict markers in ${filesList} — keep both sides' intent. For FIXES.md, keep both sections (do not drop either fix write-up) and ensure no <<<<<<< markers remain.\n3. After resolving, run:\n   git add ${filesList}\n   git rebase --continue  (or git commit if you merged)\n   git push --force-with-lease origin HEAD:${headRef || 'fix/'+resolvedBugId}\n4. ${verifyStep}\n5. Do not merge, deploy, or close the bug — just fix the conflict and push. Delegate prose to @git if you need to amend the commit message.`;
}

/**
 * Build the stale-base repair prompt. Exported for tests.
 * The files listed here hold no branch-specific content (grom verified their
 * blob is an old target version), so restoring the target's copy cannot lose
 * the branch's own work — that is what makes the repair mechanical.
 */
export function buildStaleBasePrompt({ pr, repoFullName, baseRef, headRef, resolvedBugId, worktreePath, files, detail, conventions = '' }) {
  const base = baseRef || 'main';
  const branch = headRef || 'fix/' + resolvedBugId;
  const filesList = files.join(' ');
  const dropped = (Array.isArray(detail) ? detail : [])
    .map((f) => {
      const commits = (f.discarded?.commits || []).map((c) => `${c.sha} ${c.subject}`.trim()).join('; ');
      return `  ${f.file}${commits ? ` — drops ${commits}${f.discarded.count > f.discarded.commits.length ? ` (+${f.discarded.count - f.discarded.commits.length} more)` : ''}` : ''}`;
    })
    .join('\n');
  return `Repair PR #${pr} in ${repoFullName}: its branch reverts work already merged into ${base}.

Worktree at ${worktreePath} is checked out at PR #${pr}'s head (${branch}). The PR reports as mergeable, but these files are byte-identical to a version ${base} already replaced, so merging would drop already-landed commits:

${dropped || `  ${filesList}`}

Do all work inside that worktree, not the original checkout.${conventionsBlock(conventions)}

Steps:
1. git fetch origin
   git rebase origin/${base}   (or git merge origin/${base} if rebase is not desired)
2. Restore ${base}'s version of each file above — they hold no branch-specific content, so this loses none of the branch's own work:
   git checkout origin/${base} -- ${filesList}
   If you have evidence the branch genuinely means to revert one of them, stop and say which and why instead of guessing.
3. Verify nothing on ${base} is still reverted:
   git diff origin/${base} -- ${filesList}   (must print nothing)
   git diff --stat origin/${base}...HEAD    (only files this PR means to change)
4. Commit and push:
   git add ${filesList}
   git commit -m "restore ${base} content for ${files.length} file${files.length === 1 ? '' : 's'} a stale merge reverted"
   git push --force-with-lease origin HEAD:${branch}
5. Do not merge, deploy, or close anything — just repair the branch and push.
`;
}

/**
 * Build the failing-checks fix prompt. Exported for tests.
 */
export function buildChecksPrompt({ pr, repoFullName, baseRef, headRef, resolvedBugId, worktreePath, fails = [], scmName = 'github', conventions = '' }) {
  const failsList = fails.length
    ? fails.map(f => `- ${f.name || 'check'} (${f.conclusion || f.state || 'failed'})${f.detailsUrl || f.targetUrl || f.url ? ' ' + (f.detailsUrl || f.targetUrl || f.url) : ''}`).join('\n')
    : '- unknown (see the PR checks)';
  const scm = scmName || 'github';
  const inspect = scm === 'github'
    ? `gh pr checks ${pr} --repo ${repoFullName}\n   gh pr view ${pr} --repo ${repoFullName} --json statusCheckRollup\n   For each failing check, fetch its logs (gh run view --log-failed --repo ${repoFullName} or the details URL above).`
    : `Use the failing-check details URLs above and the repo's CI logs on ${scm} to inspect each failure.`;
  const verify = scm === 'github'
    ? `gh pr checks ${pr} --repo ${repoFullName} should show no failures`
    : `the PR's checks should be green on ${scm}`;
  return `Fix failing PR checks for PR #${pr} in ${repoFullName} (${baseRef || 'main'} ← ${headRef || 'HEAD'}).\n\nWorktree at ${worktreePath} is checked out at PR #${pr}'s head (${headRef || 'fix/'+resolvedBugId}). The PR has red checks and cannot be merged.\n\nDo all work inside that worktree, not the original checkout.${conventionsBlock(conventions)}\n\nFailing checks:\n${failsList}\n\nSteps:\n1. In the worktree at ${worktreePath}, run:\n   git fetch origin\n2. Inspect the failures:\n   ${inspect}\n3. Fix the root cause in the worktree. Follow the repo's AGENTS.md. Run the MINIMAL test for your changed files (git diff --name-only → dashboard/** only means node --check, no npm test; *.md only means no tests) — never default to full npm test.\n4. Commit and push to update the PR:\n   git add -A\n   git commit -m "<fix>"\n   git push origin HEAD:${headRef || 'fix/'+resolvedBugId}\n   (no force-push unless you rebased — prefer a plain push so checks just re-run)\n5. Verify with: ${verify}.\n6. Do not merge, deploy, or close the bug — just fix the checks and push. Delegate prose to @git if you need to amend the commit message.`;
}

// ---- conflict autofix async claim (dashboard fast-start) ----
//
// POST /api/autofix-conflict used to do all of the slow pre-work (gh view,
// repo discovery, git fetch, merge-tree, worktree) before answering — ~44s
// of "starting…" with no job row anywhere. Now the endpoint claims a
// pid-less 'starting' record and answers 202 at once; the pre-work + agent
// spawn continue in the background. Readers must treat 'starting' as active
// (it has no pid yet, so the running+isAlive checks all stay false for it)
// and only 'running' records get pid-liveness reaping.
function blockingAutofixRecord(key, repo) {
  for (const jp of [...new Set([getAutofixJobPath(key), existingAutofixJobPath(key)].filter(Boolean))]) {
    if (!fs.existsSync(jp)) continue;
    try {
      const existing = JSON.parse(fs.readFileSync(jp, 'utf8'));
      if (existing.status === 'running') {
        try { process.kill(existing.pid, 0); return existing; } catch {}
      } else if (existing.status === 'starting' && !isStaleStarting(existing, repo)) {
        return existing;
      }
    } catch {}
  }
  return null;
}

export function claimConflictAutofix({ repo, pr, bugId, baseRef, headRef }) {
  return claimAutofixRecord({
    repo, pr, bugId, baseRef, headRef,
    title: `autofix-conflict ${repo}#${pr}`,
  });
}

// Shared claim core: pid-less 'starting' record written synchronously so
// the dashboard (rail, task bar, log) sees the run from the POST response
// on. The claim needs no head ref — pre-work resolves it through the SCM
// provider seam; startConflictAutofix/startChecksAutofix still require one
// before creating the isolated worktree, so no agent can touch the main
// checkout. Kind-specific wrappers only supply the title.
function claimAutofixRecord({ repo, pr, bugId, baseRef, headRef, title }) {
  const key = bugId || `${repo.replaceAll('/', '__')}__${pr}`;
  const jobDir = getAutofixJobDir(key);
  fs.mkdirSync(jobDir, { recursive: true });
  const logPath = path.join(jobDir, 'log.txt');
  const jobPath = path.join(jobDir, 'job.json');
  const blocking = blockingAutofixRecord(key, repo);
  if (blocking) return { alreadyRunning: true, existing: blocking };
  const record = {
    bugId: key, repo, pr: String(pr), worktreePath: null, pid: null, status: 'starting',
    startedAt: new Date().toISOString(), logPath, title,
    conflictedFiles: [], headRef: headRef || null, baseRef: baseRef || null,
  };
  fs.writeFileSync(jobPath, JSON.stringify(record, null, 2));
  try { fs.appendFileSync(logPath, `[autofix queued ${record.startedAt}] ${repo}#${pr} — resolving base, head and failure list…\n`); } catch {}
  return { key, jobDir, logPath, jobPath, record };
}

export function claimChecksAutofix({ repo, pr, bugId, headRef }) {
  return claimAutofixRecord({
    repo, pr, bugId, headRef,
    title: `autofix-checks ${repo}#${pr}`,
  });
}

// Autofix pre-work reads the PR through the SCM provider seam. All four
// providers normalize getPR to headRefName/baseRefName/statusCheckRollup, so
// conflict + checks repair never hardcode the gh CLI. opts.resolveScmForRepo
// is the test seam (same shape as resolveScmForRepo in tasks/handlers/close).
async function autofixPrView(repo, pr, opts = {}) {
  const resolve = opts.resolveScmForRepo || (await import('./tasks/handlers/close.mjs')).resolveScmForRepo;
  const { provider, scmName } = await resolve(repo);
  const raw = await provider.getPR(repo, pr);
  return { view: Array.isArray(raw) ? (raw[0] || {}) : (raw || {}), scmName: scmName || provider.name };
}

export function failClaimedAutofix(claim, err) {
  const msg = (err?.message || String(err)).slice(0, 500);
  try { fs.appendFileSync(claim.logPath, `[autofix start failed: ${msg}]\n`); } catch {}
  try {
    const cur = JSON.parse(fs.readFileSync(claim.jobPath, 'utf8'));
    // only touch it when pre-work never finished — never clobber a record
    // the run already advanced (running agent, done, killed).
    if (cur && cur.status === 'starting') {
      fs.writeFileSync(claim.jobPath, JSON.stringify({ ...cur, status: 'failed', error: msg, endedAt: new Date().toISOString(), reason: err?.code === 'NOT_STALE' ? 'not-stale' : 'start-failed' }, null, 2));
      try {
        const key = claim.record?.bugId || cur.bugId || '';
        const tid = key && !String(key).includes('__') ? key : null;
        reportActionRequiredFromText(`${err?.code || ''} ${msg}`, {
          source: 'autofix', repo: cur.repo || claim.record?.repo || null, taskId: tid,
          eventId: `autofix:${key}:${cur.startedAt || ''}`,
        });
      } catch {}
    }
  } catch {}
}

// Slow half of the old /api/autofix-conflict handler: resolve base/head,
// fetch, and the merge-tree conflict list. Runs in the background after the
// 202 — failures surface as a failed job record, not a POST error.
export async function prepareConflictAutofixInput({ repo, pr, bugId, baseRef, headRef, staleBase }, opts = {}) {
  const logPath = opts.logPath || null;
  // local checkout first: an unknown repo fails here with no network at all.
  const config = ensureDefaultConfig();
  const { matched } = await resolveAndMatch(config, logPath);
  const m = matched.find(x => x.fullName === repo);
  const repoPath = m?.path || null;
  // fail here, before any network: startConflictAutofix would throw the same
  // for a repo with no checkout, after doing its own (redundant) discovery.
  if (!repoPath || !fs.existsSync(repoPath)) throw new Error('no local checkout for ' + repo);
  // discovery already gave us the host + checkout; reuse it instead of a
  // second findLocalRepos pass, but still resolve through the provider seam.
  const { getScmForRepo } = await import('./scm/base.mjs');
  const { view: prInfo, scmName } = await autofixPrView(repo, pr, {
    ...opts,
    resolveScmForRepo: opts.resolveScmForRepo || (() => {
      const provider = getScmForRepo(repo, config, { host: m?.host || null, path: repoPath });
      return { provider, scmName: provider.name };
    }),
  });
  const base = baseRef || prInfo.baseRefName || 'main';
  const head = headRef || prInfo.headRefName;
  // stale-base repair: the PR merges cleanly but its content reverts the
  // target. Never trust a client file list — recompute it here.
  if (staleBase === true) {
    const { staleBaseGate } = await import('./git/stale-base.mjs');
    const gate = await staleBaseGate({ repo, pr, base, head, config, repoPath });
    if (gate.ok === true) {
      const why = gate.skipped ? ` (${gate.skipped})` : '';
      const err = new Error(`PR #${pr} does not revert ${base} — nothing to repair${why}.`);
      err.code = 'NOT_STALE';
      throw err;
    }
    return { resolvedBase: base, resolvedHead: head, conflictedFiles: [], conflictFileDetails: [], staleBase: { files: gate.files, detail: (gate.flagged || []).slice(0, 20) }, scmName };
  }
  let conflictedFiles = [];
  let conflictFileDetails = [];
  let mergeTreeOut = '';
  await execFileAsync('git', ['-C', repoPath, 'fetch', 'origin'], { timeout: 15000 }).catch(() => {});
  let baseSha = '';
  baseSha = await mergeBaseWithFallback(repoPath, base, head);
  const { stdout } = await execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, `origin/${head}`, `origin/${base}`], { maxBuffer: 10 * 1024 * 1024, timeout: 20000 }).catch(async () => {
    return execFileAsync('git', ['-C', repoPath, 'merge-tree', baseSha, head, base], { maxBuffer: 10 * 1024 * 1024, timeout: 20000 });
  });
  mergeTreeOut = stdout;
  const blocks = stdout.split('changed in both');
  for (let i = 1; i < blocks.length; i++) {
    const block = blocks[i];
    if (block.includes('<<<<<<<')) {
      const mm = block.match(/^\s*base\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
      if (mm) conflictedFiles.push(mm[1].trim());
    }
  }
  try {
    const blocks2 = mergeTreeOut.split('changed in both');
    const fds = [];
    for (let i = 1; i < blocks2.length; i++) {
      const block = blocks2[i];
      const hasConflicts = block.includes('<<<<<<<');
      let file = null;
      const mmB = block.match(/^\s*base\s+\d+\s+[0-9a-f]+\s+(.+)$/m);
      if (mmB) file = mmB[1].trim();
      if (file) fds.push({ file, hasConflicts, preview: block.trim().slice(0, 6000) });
    }
    conflictFileDetails = fds;
  } catch {}
  return { resolvedBase: base, resolvedHead: head, conflictedFiles, conflictFileDetails, staleBase: null, scmName };
}

export function startConflictAutofixAsync(params, opts = {}) {
  // dryRun stays fully synchronous (tests/CLI) — no record is written.
  if (opts.dryRun) return startConflictAutofix(params, opts);
  const claim = claimConflictAutofix(params);
  if (claim.alreadyRunning) return { ok: true, alreadyRunning: true, ...claim.existing };
  runWithShellContext({ trigger: 'autofix-conflict', repo: params.repo || null }, () =>
    (async () => {
      const input = await prepareConflictAutofixInput(params, { ...opts, logPath: claim.logPath });
      // a kill landing during pre-work must win — never spawn over it.
      let queued = false;
      try {
        const cur = JSON.parse(fs.readFileSync(claim.jobPath, 'utf8'));
        queued = !!cur && cur.status === 'starting';
      } catch {}
      if (!queued) {
        try { fs.appendFileSync(claim.logPath, '[autofix-conflict] pre-work done but the job was killed meanwhile — not spawning\n'); } catch {}
        return;
      }
      await startConflictAutofix(
        { repo: params.repo, pr: params.pr, bugId: params.bugId, baseRef: input.resolvedBase, headRef: input.resolvedHead, conflictedFiles: input.conflictedFiles, conflictFileDetails: input.conflictFileDetails, staleBase: input.staleBase, scmName: input.scmName },
        { ...opts, _claimed: claim.key },
      );
    })().catch(err => failClaimedAutofix(claim, err)),
  );
  return { ok: true, started: true, ...claim.record };
}

// Light half of the old /api/autofix-checks handler: resolve base/head and
// the failing-check list through the provider seam. Runs in the background
// after the 202 — failures surface as a failed job record, not a POST error.
export async function prepareChecksAutofixInput({ repo, pr, bugId, baseRef, headRef, failingChecks }, opts = {}) {
  const { view: prInfo, scmName } = await autofixPrView(repo, pr, opts);
  const resolvedBase = baseRef || prInfo.baseRefName || 'main';
  const resolvedHead = headRef || prInfo.headRefName;
  let resolvedFailing = Array.isArray(failingChecks) ? failingChecks : [];
  if (!resolvedFailing.length && Array.isArray(prInfo.statusCheckRollup)) {
    resolvedFailing = prInfo.statusCheckRollup
      .filter(c => ['FAILURE', 'FAILED', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(String(c.conclusion || c.state || '').toUpperCase()))
      .map(c => ({ name: c.name || c.workflowName || 'check', conclusion: c.conclusion || c.state || '', detailsUrl: c.detailsUrl || c.targetUrl || c.url || '' }));
  }
  return { resolvedBase, resolvedHead, resolvedFailing, scmName };
}

export function startChecksAutofixAsync(params, opts = {}) {
  // dryRun stays fully synchronous (tests/CLI) — no record is written.
  if (opts.dryRun) return startChecksAutofix(params, opts);
  const claim = claimChecksAutofix(params);
  if (claim.alreadyRunning) return { ok: true, alreadyRunning: true, ...claim.existing };
  runWithShellContext({ trigger: 'autofix-checks', repo: params.repo || null }, () =>
    (async () => {
      const input = await prepareChecksAutofixInput(params, opts);
      // a kill landing during pre-work must win — never spawn over it.
      let queued = false;
      try {
        const cur = JSON.parse(fs.readFileSync(claim.jobPath, 'utf8'));
        queued = !!cur && cur.status === 'starting';
      } catch {}
      if (!queued) {
        try { fs.appendFileSync(claim.logPath, '[autofix-checks] pre-work done but the job was killed meanwhile — not spawning\n'); } catch {}
        return;
      }
      await startChecksAutofix(
        { repo: params.repo, pr: params.pr, bugId: params.bugId, baseRef: input.resolvedBase, headRef: input.resolvedHead, failingChecks: input.resolvedFailing, scmName: input.scmName },
        { ...opts, _claimed: claim.key },
      );
    })().catch(err => failClaimedAutofix(claim, err)),
  );
  return { ok: true, started: true, ...claim.record };
}

export async function startConflictAutofix({ repo, pr, bugId, baseRef, headRef, conflictedFiles, conflictFileDetails, staleBase, scmName }, opts = {}) {
  // fail fast: without bugId we need headRef to build an isolated worktree.
  // never fall back to the user's main checkout — the agent rebases + force-pushes.
  if (!bugId && (!headRef || typeof headRef !== 'string' || !headRef.trim())) {
    throw new Error(`cannot autofix conflict for ${repo}#${pr}: missing head ref`);
  }
  // reuses the autofix job dir keyed by bugId if available, otherwise by pr
  const key = bugId || `${repo.replaceAll('/', '__')}__${pr}`;
  const jobDir = getAutofixJobDir(key);
  fs.mkdirSync(jobDir, { recursive: true });
  const logPath = path.join(jobDir, 'log.txt');
  const jobPath = path.join(jobDir, 'job.json');
  // A claim written by startConflictAutofixAsync bypasses its own block;
  // anything else live (running agent or fresh starting pre-work) means a
  // duplicate click landed here and must not spawn a second agent.
  if (!opts._claimed || opts._claimed !== key) {
    const blocking = blockingAutofixRecord(key, repo);
    if (blocking) return { ok: true, alreadyRunning: true, ...blocking };
  }
  let repoFullName = repo;
  let worktreePath = null;
  let resolvedBugId = bugId;
  let mainRepoPath = null;
  // try to resolve worktree via bugId if we have it
  if (bugId) {
    try {
      const { bug, repoFullName: rfn, matched } = await resolveBugRepo(bugId, { logPath });
      repoFullName = rfn || repo;
      const m = matched?.find(x => x.fullName === repoFullName);
      if (m) {
        mainRepoPath = m.path;
        const wt = await withTiming('createWorktree:conflict', () => createWorktree(m.path, repoFullName, bugId, { ...opts, logPath, branch: headRef, startPoint: headRef }), logPath);
        if (wt.path && path.resolve(wt.path) !== path.resolve(m.path)) worktreePath = wt.path;
      }
    } catch {}
  }
  if (!worktreePath) {
    // fallback: try to find worktree by pr head ref or create a temp one
    // use the main repo path for that repo
    const cfg = ensureDefaultConfig();
    const { matched } = await resolveAndMatch(cfg, logPath);
    const m = matched.find(x => x.fullName === repoFullName);
    if (!m) throw new Error('no local checkout for ' + repoFullName);
    if (m.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');
    if (cfg.repos?.[repoFullName]?.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');
    mainRepoPath = m.path;
    // if bugId exists, createWorktree will resume existing or create new
    if (bugId) {
      const wt = await withTiming('createWorktree', () => createWorktree(m.path, repoFullName, bugId, { ...opts, logPath, branch: headRef, startPoint: headRef }), logPath);
      if (wt.path && path.resolve(wt.path) !== path.resolve(m.path)) worktreePath = wt.path;
    }
    if (!worktreePath) {
      // never operate in the user's main checkout or reuse a branch checked out
      // elsewhere: create a detached worktree at origin/<headRef> and push HEAD:<headRef>.
      if (!headRef || typeof headRef !== 'string' || !headRef.trim()) {
        throw new Error(`cannot autofix conflict for ${repoFullName}#${pr}: missing head ref`);
      }
      worktreePath = await ensureIsolatedPrWorktree(m.path, repoFullName, pr, headRef);
      if (!resolvedBugId) resolvedBugId = key;
    }
    if (path.resolve(worktreePath) === path.resolve(m.path)) {
      throw new Error(`refusing to run conflict autofix in main checkout for ${repoFullName}#${pr}`);
    }
  }
  if (opts.dryRun) {
    return { dryRun: true, bugId: resolvedBugId, repo: repoFullName, worktreePath, logPath, conflictedFiles };
  }
  const conventions = readRepoConventions(mainRepoPath);
  const filesList = (conflictedFiles||[]).join(', ') || 'unknown files';
  const filesArr = Array.isArray(conflictedFiles) ? conflictedFiles.filter(f => typeof f === 'string' && f.trim()) : [];
  const staleFiles = Array.isArray(staleBase?.files) ? staleBase.files.filter(f => typeof f === 'string' && f.trim()) : [];
  const staleMode = staleFiles.length > 0;
  const proseOnly = !staleMode && filesArr.length > 0 && filesArr.every(f => /\.md$/i.test(f.trim()));
  // deterministic .md fast-path: try union-merge before spawning agent
  if (proseOnly) {
    try {
      const { tryMdResolve } = await import('./autofix/md-resolve.mjs');
      const mdRes = await tryMdResolve({ worktreePath, baseRef, mainCheckoutPath: mainRepoPath, pr, repoFullName, conflictedFiles: filesArr, logPath });
      if (mdRes.ok) {
        const jobDone = { bugId: resolvedBugId, repo: repoFullName, pr: String(pr), worktreePath, pid: null, status: 'done', deterministic: true, startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), logPath, title: `autofix-conflict ${String(resolvedBugId).slice(0,8)} ${repoFullName}#${pr}`, conflictedFiles, headRef, baseRef };
        try { fs.writeFileSync(jobPath, JSON.stringify(jobDone, null, 2)); } catch {}
        try { fs.appendFileSync(logPath, `[md-resolve] deterministic push succeeded for PR #${pr}\n`); } catch {}
        return { ok: true, deterministic: true, ...jobDone };
      } else if (mdRes.code === 'STALE_BASE') {
        // Do not fall through to the agent: it would re-derive the same stale
        // resolution and push it. The worktree keeps the un-pushed resolution.
        const jobFailed = { bugId: resolvedBugId, repo: repoFullName, pr: String(pr), worktreePath, pid: null, status: 'failed', error: mdRes.error, staleBase: { files: mdRes.files || [] }, deterministic: true, startedAt: new Date().toISOString(), endedAt: new Date().toISOString(), logPath, title: `autofix-conflict ${String(resolvedBugId).slice(0,8)} ${repoFullName}#${pr}`, conflictedFiles, headRef, baseRef };
        try { fs.writeFileSync(jobPath, JSON.stringify(jobFailed, null, 2)); } catch {}
        try { fs.appendFileSync(logPath, `[md-resolve] refused stale-base resolution — nothing pushed\n`); } catch {}
        return { ok: false, code: 'STALE_BASE', error: mdRes.error, files: mdRes.files || [], ...jobFailed };
      } else {
        try { fs.appendFileSync(logPath, `[md-resolve] fallback: ${mdRes.reason || 'unknown'}\n`); } catch {}
      }
    } catch (e) {
      if (/refusing/.test(e.message || '')) throw e;
      try { fs.appendFileSync(logPath, `[md-resolve] fallback: ${e.message || e}\n`); } catch {}
    }
  }
  let hunkSection = '';
  if (!staleMode) {
    try {
      // enrich with full ours/theirs sides where available (deterministic prep)
      try {
        const { buildConflictContext } = await import('./autofix/context.mjs');
        const t0 = Date.now();
        const { sides } = await buildConflictContext({ worktreePath, baseRef, headRef, conflictedFiles: filesArr });
        timingLog(logPath, 'buildContext:conflict', Date.now() - t0);
        const nonEmpty = (sides || []).filter(s => String(s.ours || '').trim() || String(s.theirs || '').trim());
        if (nonEmpty.length) {
          const parts = nonEmpty.slice(0, 8).map(s => `--- ${s.file} ---\n--- ours(head) ---\n${String(s.ours || '').slice(0, 4500)}\n--- theirs(origin/${baseRef || 'main'}) ---\n${String(s.theirs || '').slice(0, 4500)}`);
          hunkSection = `\n\nConflict sides (ours vs theirs, truncated — full markers in worktree):\n${parts.join('\n\n')}\n`;
        }
      } catch {}
      if (!hunkSection) {
        const details = Array.isArray(conflictFileDetails) ? conflictFileDetails.filter(d => d && d.file) : [];
        const withConflicts = details.filter(d => d.hasConflicts);
        const list = (withConflicts.length ? withConflicts : details).slice(0, 8);
        if (list.length) {
          const parts = list.map(d => `--- ${d.file} ---\n${String(d.preview || '').slice(0, 3000)}`);
          hunkSection = `\n\nConflict hunks (from git merge-tree, truncated — read full markers in the worktree):\n${parts.join('\n\n')}\n`;
        }
      }
    } catch {}
  }
  const prompt = staleMode
    ? buildStaleBasePrompt({ pr, repoFullName, baseRef, headRef, resolvedBugId, worktreePath, files: staleFiles, detail: staleBase?.detail, conventions })
    : buildConflictPrompt({ pr, repoFullName, baseRef, headRef, resolvedBugId, worktreePath, filesList, hunkSection, proseOnly, scmName: scmName || 'github', conventions });
  const title = `${staleMode ? 'autofix-stale-base' : 'autofix-conflict'} ${resolvedBugId.slice(0,8)} ${repoFullName}#${pr}`;
  const cfgForModel = ensureDefaultConfig();
  let agentCfg = getAgentConfig(repoFullName, cfgForModel);
  const autofixModelConflict = getAutofixModel(repoFullName, cfgForModel);
  if (autofixModelConflict) agentCfg = withScanModel(agentCfg, autofixModelConflict);
  const ephConflict = withEphemeralSession(agentCfg, undefined, { model: autofixModelConflict || undefined });
  agentCfg = ephConflict.agent;
  const conflictSessionId = ephConflict.sessionId;
  const invocation = buildAgentInvocation(agentCfg, {
    title, prompt, worktree: worktreePath, bugId: resolvedBugId, repo: repoFullName, issueId: '', model: autofixModelConflict || '',
  });
  const prettyArgs2 = invocation.args.map(a => { const s = JSON.stringify(a); return s.length > 360 ? s.slice(0, 360) + '…"' : s; }).join(' ');
  let prior2 = '';
  try { prior2 = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : ''; } catch {}
  fs.writeFileSync(logPath, `[conflict-autofix started ${new Date().toISOString()}]\nWorktree: ${worktreePath}\nRepo: ${repoFullName} PR #${pr} ${headRef || ''} → ${baseRef || 'main'}\n${staleMode ? `Stale files: ${staleFiles.join(', ')}` : `Conflicts: ${filesList}`}\nAgent: ${invocation.command} ${prettyArgs2}${invocation.cwd ? ` (cwd ${invocation.cwd})` : ''}\n\n` + prior2);
  const outFd = fs.openSync(logPath, 'a');
  const spawnOpts = { stdio: ['ignore', outFd, outFd], detached: true };
  if (invocation.cwd) spawnOpts.cwd = invocation.cwd;
  const child = spawn(invocation.command, invocation.args, spawnOpts);
  child.on('error', (e) => {
    try { fs.appendFileSync(logPath, `[agent spawn failed: ${e.message || e}]\n`); } catch {}
    let failedJob = null;
    try {
      const j = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      failedJob = { ...j, status: 'failed', error: e.message || String(e), endedAt: new Date().toISOString() };
      fs.writeFileSync(jobPath, JSON.stringify(failedJob, null, 2));
    } catch {}
    const blocker = reportAutofixBlocker(failedJob || { repo: repoFullName, logPath, error: e.message || String(e) }, resolvedBugId, e.message || String(e));
    if (!blocker) notify({title:'autofix failed', message:`agent ${invocation.command} could not start for ${resolvedBugId}`, bugId: resolvedBugId, repo: repoFullName});
  });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const timeoutMsConflict = getAutofixTimeoutMs(repoFullName, cfgForModel);
  const timeoutAtConflict = timeoutMsConflict > 0 ? new Date(Date.now() + timeoutMsConflict).toISOString() : null;
  if (timeoutAtConflict) {
    try { fs.appendFileSync(logPath, `[timeout] autofix will be killed after ${timeoutMsConflict}ms (at ${timeoutAtConflict})\n`); } catch {}
  }
  const job = { bugId: resolvedBugId, repo: repoFullName, pr: String(pr), worktreePath, pid: child.pid, status: 'running', startedAt: new Date().toISOString(), logPath, title, conflictedFiles, headRef, baseRef, ...(staleMode ? { staleBase: true, staleFiles } : {}), sessionId: conflictSessionId || null, agent: { command: invocation.command, args: invocation.args, cwd: invocation.cwd || '', role: 'autofix', model: autofixModelConflict || null }, ...(timeoutMsConflict ? { timeoutMs: timeoutMsConflict } : {}), ...(timeoutAtConflict ? { timeoutAt: timeoutAtConflict } : {}) };
  fs.writeFileSync(jobPath, JSON.stringify(job, null, 2));
  try { spawnMonitor(key, repoFullName, child.pid, { timeoutMs: timeoutMsConflict, timeoutAt: timeoutAtConflict }); } catch {}
  return { ok: true, ...job };
}

export async function startChecksAutofix({ repo, pr, bugId, baseRef, headRef, failingChecks, scmName }, opts = {}) {
  // Same isolation guarantee as conflict autofix: without bugId we need headRef
  // to build an isolated worktree, never the user's main checkout.
  if (!bugId && (!headRef || typeof headRef !== 'string' || !headRef.trim())) {
    throw new Error(`cannot autofix checks for ${repo}#${pr}: missing head ref`);
  }
  const key = bugId || `${repo.replaceAll('/', '__')}__${pr}`;
  const jobDir = getAutofixJobDir(key);
  fs.mkdirSync(jobDir, { recursive: true });
  const logPath = path.join(jobDir, 'log.txt');
  const jobPath = path.join(jobDir, 'job.json');
  // A claim written by startChecksAutofixAsync bypasses its own block;
  // anything else live (running agent or fresh starting pre-work) means a
  // duplicate click landed here and must not spawn a second agent.
  if (!opts._claimed || opts._claimed !== key) {
    const blocking = blockingAutofixRecord(key, repo);
    if (blocking) return { ok: true, alreadyRunning: true, ...blocking };
  }
  let repoFullName = repo;
  let worktreePath = null;
  let resolvedBugId = bugId;
  let mainRepoPath = null;
  if (bugId) {
    try {
      const { bug, repoFullName: rfn, matched } = await resolveBugRepo(bugId, { logPath });
      repoFullName = rfn || repo;
      const m = matched?.find(x => x.fullName === repoFullName);
      if (m) {
        mainRepoPath = m.path;
        const wt = await withTiming('createWorktree:checks', () => createWorktree(m.path, repoFullName, bugId, { ...opts, logPath, branch: headRef, startPoint: headRef }), logPath);
        if (wt.path && path.resolve(wt.path) !== path.resolve(m.path)) worktreePath = wt.path;
      }
    } catch {}
  }
  if (!worktreePath) {
    const cfg = ensureDefaultConfig();
    const { matched } = await resolveAndMatch(cfg, logPath);
    const m = matched.find(x => x.fullName === repoFullName);
    if (!m) throw new Error('no local checkout for ' + repoFullName);
    if (m.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');
    if (cfg.repos?.[repoFullName]?.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');
    mainRepoPath = m.path;
    if (bugId) {
      const wt = await withTiming('createWorktree', () => createWorktree(m.path, repoFullName, bugId, { ...opts, logPath, branch: headRef, startPoint: headRef }), logPath);
      if (wt.path && path.resolve(wt.path) !== path.resolve(m.path)) worktreePath = wt.path;
    }
    if (!worktreePath) {
      if (!headRef || typeof headRef !== 'string' || !headRef.trim()) {
        throw new Error(`cannot autofix checks for ${repoFullName}#${pr}: missing head ref`);
      }
      worktreePath = await ensureIsolatedPrWorktree(m.path, repoFullName, pr, headRef);
      if (!resolvedBugId) resolvedBugId = key;
    }
    if (path.resolve(worktreePath) === path.resolve(m.path)) {
      throw new Error(`refusing to run checks autofix in main checkout for ${repoFullName}#${pr}`);
    }
  }
  if (opts.dryRun) {
    return { dryRun: true, bugId: resolvedBugId, repo: repoFullName, worktreePath, logPath, failingChecks };
  }
  const fails = Array.isArray(failingChecks) ? failingChecks : [];
  const prompt = buildChecksPrompt({ pr, repoFullName, baseRef, headRef, resolvedBugId, worktreePath, fails, scmName: scmName || 'github', conventions: readRepoConventions(mainRepoPath) });
  const title = `autofix-checks ${String(resolvedBugId).slice(0,8)} ${repoFullName}#${pr}`;
  const cfgForModel = ensureDefaultConfig();
  let agentCfg = getAgentConfig(repoFullName, cfgForModel);
  const autofixModelChecks = getAutofixModel(repoFullName, cfgForModel);
  if (autofixModelChecks) agentCfg = withScanModel(agentCfg, autofixModelChecks);
  const ephChecks = withEphemeralSession(agentCfg, undefined, { model: autofixModelChecks || undefined });
  agentCfg = ephChecks.agent;
  const checksSessionId = ephChecks.sessionId;
  const invocation = buildAgentInvocation(agentCfg, {
    title, prompt, worktree: worktreePath, bugId: resolvedBugId, repo: repoFullName, issueId: '', model: autofixModelChecks || '',
  });
  const prettyArgs3 = invocation.args.map(a => { const s = JSON.stringify(a); return s.length > 360 ? s.slice(0, 360) + '…"' : s; }).join(' ');
  let prior3 = '';
  try { prior3 = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : ''; } catch {}
  fs.writeFileSync(logPath, `[checks-autofix started ${new Date().toISOString()}]\nWorktree: ${worktreePath}\nRepo: ${repoFullName} PR #${pr} ${headRef || ''} → ${baseRef || 'main'}\nFailing: ${fails.map(f => f.name || 'check').join(', ') || 'unknown'}\nAgent: ${invocation.command} ${prettyArgs3}${invocation.cwd ? ` (cwd ${invocation.cwd})` : ''}\n\n` + prior3);
  const outFd = fs.openSync(logPath, 'a');
  const spawnOpts = { stdio: ['ignore', outFd, outFd], detached: true };
  if (invocation.cwd) spawnOpts.cwd = invocation.cwd;
  const child = spawn(invocation.command, invocation.args, spawnOpts);
  child.on('error', (e) => {
    try { fs.appendFileSync(logPath, `[agent spawn failed: ${e.message || e}]\n`); } catch {}
    let failedJob = null;
    try {
      const j = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      failedJob = { ...j, status: 'failed', error: e.message || String(e), endedAt: new Date().toISOString() };
      fs.writeFileSync(jobPath, JSON.stringify(failedJob, null, 2));
    } catch {}
    const blocker = reportAutofixBlocker(failedJob || { repo: repoFullName, logPath, error: e.message || String(e) }, resolvedBugId, e.message || String(e));
    if (!blocker) notify({title:'autofix failed', message:`agent ${invocation.command} could not start for ${resolvedBugId}`, bugId: resolvedBugId, repo: repoFullName});
  });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const timeoutMsChecks = getAutofixTimeoutMs(repoFullName, cfgForModel);
  const timeoutAtChecks = timeoutMsChecks > 0 ? new Date(Date.now() + timeoutMsChecks).toISOString() : null;
  if (timeoutAtChecks) {
    try { fs.appendFileSync(logPath, `[timeout] autofix will be killed after ${timeoutMsChecks}ms (at ${timeoutAtChecks})\n`); } catch {}
  }
  const job = { bugId: resolvedBugId, repo: repoFullName, pr: String(pr), worktreePath, pid: child.pid, status: 'running', startedAt: new Date().toISOString(), logPath, title, failingChecks: fails, headRef, baseRef, kind: 'checks', sessionId: checksSessionId || null, agent: { command: invocation.command, args: invocation.args, cwd: invocation.cwd || '', role: 'autofix', model: autofixModelChecks || null }, ...(timeoutMsChecks ? { timeoutMs: timeoutMsChecks } : {}), ...(timeoutAtChecks ? { timeoutAt: timeoutAtChecks } : {}) };
  fs.writeFileSync(jobPath, JSON.stringify(job, null, 2));
  try { spawnMonitor(key, repoFullName, child.pid, { timeoutMs: timeoutMsChecks, timeoutAt: timeoutAtChecks }); } catch {}
  return { ok: true, ...job };
}

// helper to get log tail
export function getJobWithLog(bugId, maxBytes = 200 * 1024) {
  const job = getJob(bugId);
  if (!job) return null;
  let log = '';
  try {
    const stat = fs.statSync(job.logPath);
    if (stat.size > maxBytes) {
      const fd = fs.openSync(job.logPath, 'r');
      const buf = Buffer.alloc(maxBytes);
      fs.readSync(fd, buf, 0, maxBytes, stat.size - maxBytes);
      fs.closeSync(fd);
      log = '…[truncated]\n' + buf.toString('utf8');
    } else {
      log = fs.readFileSync(job.logPath, 'utf8');
    }
  } catch {}
  return { ...job, log };
}

// CLI entry for internal monitor
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const idx = process.argv.indexOf('--internal-monitor');
  if (idx !== -1) {
    const bugId = process.argv[idx + 1];
    const repo = process.argv[idx + 2];
    const autofixPid = process.argv[idx + 3];
    if (!bugId || !repo || !autofixPid) {
      console.error('Usage: node autofix.mjs --internal-monitor <bugId> <repo> <autofixPid>');
      process.exit(1);
    }
    runMonitor(bugId, repo, autofixPid).catch(e => {
      console.error(e);
      process.exit(1);
    });
  }
}
