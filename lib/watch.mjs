import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { loadState, mutateState } from './state.mjs';
import { notify, notifySync } from './notify.mjs';
import { normalizePrState } from './scm/base.mjs';


export function parseTimeout(str) {
  if (!str) return 60 * 60 * 1000;
  const m = String(str).trim().match(/^(\d+)(s|m|h)?$/i);
  if (!m) return 60 * 60 * 1000;
  const n = parseInt(m[1], 10);
  const unit = (m[2] || 'm').toLowerCase();
  if (unit === 's') return n * 1000;
  if (unit === 'm') return n * 60 * 1000;
  if (unit === 'h') return n * 60 * 60 * 1000;
  return n * 60 * 1000;
}

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }
export function getWatchDir(repo, pr) {
  const normalized = repo.replaceAll('/', '__');
  const dirName = `${normalized}__${pr}`;
  return path.join(cacheHome(), 'grom/watch', dirName);
}

export function getWatchJobPath(repo, pr) {
  return path.join(getWatchDir(repo, pr), 'job.json');
}

export function getWatchLogPath(repo, pr) {
  return path.join(getWatchDir(repo, pr), 'log.txt');
}

/**
 * Pure helper: should we notify on this transition?
 * - No notify if prev is null/undefined (first observation — we just record)
 * - No notify if same value.
 * - Otherwise notify on any ci change (pending→pass, pending→fail, pass→fail etc)
 * For map variant, we also expose a map helper but spec says pure helper checkTransitions(prev, next).
 */
export function checkTransitions(prev, next) {
  if (prev == null || next == null) return false;
  if (prev === next) return false;
  return true;
}

export function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export async function pollOnce(repo, pr, opts = {}) {
  let { provider, config } = opts;
  if (!provider) {
    const { resolveScmForRepo } = await import('./tasks/handlers/close.mjs');
    ({ provider, config } = await resolveScmForRepo(repo));
  }
  const view = await provider.getPR(repo, pr, { config });
  const raw = Array.isArray(view) ? view[0] : (view || {});
  const state = normalizePrState(raw.state);
  let ci = raw.ci;
  if (!ci && typeof provider.deriveCi === 'function') {
    try { ci = provider.deriveCi(raw.statusCheckRollup ?? raw); } catch {}
  }
  return { state, ci: String(ci || 'unknown').toLowerCase(), raw };
}

export function writeJob(repo, pr, patch) {
  const dir = getWatchDir(repo, pr);
  fs.mkdirSync(dir, { recursive: true });
  const jobPath = path.join(dir, 'job.json');
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch {}
  const next = { ...existing, ...patch };
  fs.writeFileSync(jobPath, JSON.stringify(next, null, 2));
  return next;
}

export function readJob(repo, pr) {
  const jobPath = getWatchJobPath(repo, pr);
  try { return JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch { return null; }
}

/**
 * The detached poll loop. Designed to be invoked as:
 *   node lib/watch.mjs --internal-watch <repo> <pr> --timeout 60m
 * It writes job.json and log.txt under ~/.cache/grom/watch/<owner>__<repo>__<pr>/
 */
export async function runWatchLoop(repo, pr, opts = {}) {
  // honour per-repo enabled:false — don't watch disabled repos at all
  try {
    const { loadConfig } = await import('./config.mjs');
    const cfg = loadConfig();
    if (cfg.repos?.[repo]?.enabled === false) {
      const dir = getWatchDir(repo, pr);
      const logPath = getWatchLogPath(repo, pr);
      try { require('node:fs').mkdirSync(dir, {recursive:true}); require('node:fs').appendFileSync(logPath, `[${new Date().toISOString()}] repo ${repo} is disabled — not watching\n`); } catch {}
      process.exit(0);
    }
  } catch {}
  let provider = null;
  let watchConfig = null;
  try {
    const { resolveScmForRepo } = await import('./tasks/handlers/close.mjs');
    const scm = await resolveScmForRepo(repo);
    provider = scm.provider;
    watchConfig = scm.config;
  } catch {}
  const timeoutMs = opts.timeoutMs ?? 60 * 60 * 1000;
  const intervalMs = opts.intervalMs ?? 30 * 1000;
  const maxNotifications = 4;
  const maxFailures = 10;

  const dir = getWatchDir(repo, pr);
  const logPath = getWatchLogPath(repo, pr);
  fs.mkdirSync(dir, { recursive: true });

  const startedAt = new Date().toISOString();
  const timeoutAt = new Date(Date.now() + timeoutMs).toISOString();

  // initial job write
  writeJob(repo, pr, {
    type: 'watch',
    repo,
    pr: String(pr),
    pid: process.pid,
    status: 'running',
    startedAt,
    timeoutAt,
    lastCi: null,
    notified: [],
    logPath,
    intervalMs,
  });

  const log = (msg) => {
    const line = `[${new Date().toISOString()}] ${msg}\n`;
    try { fs.appendFileSync(logPath, line); } catch {}
  };

  log(`watch started for ${repo}#${pr} pid=${process.pid} timeoutAt=${timeoutAt}`);

  // load initial prCi and set lastCi without notifying (first observation)
  let failures = 0;
  let notifiedCount = 0;

  // we need to set initial lastCi from persisted prCi if exists, to allow restart dedup
  const state = loadState();
  const prKey = `${repo}#${pr}`;
  let lastCi = state.prCi?.[prKey] || null;
  // but also update job with that
  if (lastCi) writeJob(repo, pr, { lastCi });

  while (true) {
    // timeout guard
    if (Date.now() > new Date(timeoutAt).getTime()) {
      log(`timeout reached, exiting`);
      writeJob(repo, pr, { status: 'done', endedAt: new Date().toISOString(), reason: 'timeout' });
      try {
        await notifySync({ outcome: 'watch timeout', message: `watch for #${pr} timed out`, repo, pr });
      } catch {}
      process.exit(0);
    }
    if (notifiedCount >= maxNotifications) {
      log(`flap guard (${maxNotifications} notifications), exiting`);
      writeJob(repo, pr, { status: 'done', endedAt: new Date().toISOString(), reason: 'flap-guard' });
      process.exit(0);
    }

    try {
      const { state: prState, ci } = await pollOnce(repo, pr, { provider, config: watchConfig });
      failures = 0;

      // exit on merged/closed
      if (prState === 'MERGED' || prState === 'CLOSED') {
        log(`PR ${prState}, exiting`);
        writeJob(repo, pr, { status: 'done', endedAt: new Date().toISOString(), reason: prState.toLowerCase(), lastCi: ci });
        // persist prCi final
        mutateState(draft => { draft.prCi[prKey] = ci; });
        process.exit(0);
      }

      // transition check
      const prevCi = lastCi;
      // if prevCi is null and we have no history, just record without notify (first poll)
      // However if watcher started after PR already green and we have no prev, we still want to record.
      // We only notify when prevCi !== null and changed.
      if (prevCi !== null && checkTransitions(prevCi, ci)) {
        const msg = `CI ${prevCi} → ${ci}`;
        notify({ outcome: msg, message: msg, repo, pr, ci });
        notifiedCount++;
        const job = readJob(repo, pr);
        const notified = [...(job?.notified || []), { at: new Date().toISOString(), from: prevCi, to: ci }];
        writeJob(repo, pr, { notified });
        log(`notify: ${prevCi} → ${ci}`);
      } else if (prevCi === null) {
        log(`initial ci=${ci}`);
      }

      // persist — only touch prCi, don't clobber overview or other keys
      lastCi = ci;
      writeJob(repo, pr, { lastCi });
      mutateState(draft => { draft.prCi[prKey] = ci; });

    } catch (e) {
      failures++;
      log(`poll failed (${failures}/${maxFailures}): ${e.message || e}`);
      if (failures >= maxFailures) {
        writeJob(repo, pr, { status: 'error', endedAt: new Date().toISOString(), reason: 'gh-failures', error: e.message || String(e) });
        try {
          await notifySync({ outcome: 'watch failed', message: `watch for #${pr} failed (${maxFailures} gh errors)`, repo, pr });
        } catch {}
        process.exit(1);
      }
    }

    await new Promise(r => setTimeout(r, intervalMs));
  }
}

// CLI entry when run directly: node lib/watch.mjs --internal-watch owner/repo 42 --timeout 60m
if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  const idx = process.argv.indexOf('--internal-watch');
  if (idx !== -1) {
    const repo = process.argv[idx + 1];
    const pr = process.argv[idx + 2];
    let timeoutStr = '60m';
    const tIdx = process.argv.indexOf('--timeout');
    if (tIdx !== -1) timeoutStr = process.argv[tIdx + 1] || '60m';
    let intervalStr = null;
    const iIdx = process.argv.indexOf('--interval');
    if (iIdx !== -1) intervalStr = process.argv[iIdx + 1];
    const timeoutMs = parseTimeout(timeoutStr);
    const intervalMs = intervalStr ? parseTimeout(intervalStr) : 30 * 1000;
    if (!repo || !pr) {
      console.error('Usage: node watch.mjs --internal-watch <repo> <pr> [--timeout 60m]');
      process.exit(1);
    }
    runWatchLoop(repo, pr, { timeoutMs, intervalMs }).catch(e => {
      console.error(e);
      process.exit(1);
    });
  }
}
