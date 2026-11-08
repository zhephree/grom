import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

export async function cmdWatch(repo, pr, flags, timeout, interval) {
  if (!repo || !pr) { console.error('Usage: devflow watch <repo> <pr> [--foreground] [--timeout 60m]'); process.exit(1); }
  if (!repo.includes('/')) { console.error('repo must be owner/repo'); process.exit(1); }
  if (flags.foreground) {
    const { runWatchLoop, parseTimeout } = await import('../watch.mjs');
    const timeoutMs = parseTimeout(timeout);
    const intervalMs = interval ? parseTimeout(interval) : 30 * 1000;
    console.log(`Watching ${repo}#${pr} in foreground (timeout ${timeout}, interval ${intervalMs/1000}s) — Ctrl+C to stop`);
    await runWatchLoop(repo, pr, { timeoutMs, intervalMs });
    return;
  }
  const watchPath = path.join(__dirname, '..', 'watch.mjs');
  const args = [watchPath, '--internal-watch', repo, String(pr), '--timeout', timeout];
  if (interval) args.push('--interval', interval);
  const cacheHome = process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
  const logDir = path.join(cacheHome, 'devflow/watch', `${repo.replaceAll('/', '__')}__${pr}`);
  fs.mkdirSync(logDir, { recursive: true });
  const jobPath = path.join(logDir, 'job.json');
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch {}
  if (existing.status === 'running' && isAlive(existing.pid)) {
    console.log(`Watch already running for ${repo}#${pr} (pid ${existing.pid}, log ${existing.logPath})`);
    if (flags.json) console.log(JSON.stringify({ alreadyRunning: true, ...existing }, null, 2));
    return;
  }
  const logPath = path.join(logDir, 'log.txt');
  fs.writeFileSync(logPath, `[watch spawn ${new Date().toISOString()}] ${repo}#${pr}\n`, { flag: 'a' });
  const outFd = fs.openSync(logPath, 'a');
  const child = spawn(process.execPath, args, { stdio: ['ignore', outFd, outFd], detached: true });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const timeoutMs = (await import('../watch.mjs')).parseTimeout(timeout);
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
  fs.writeFileSync(jobPath, JSON.stringify(job, null, 2));
  console.log(`Watching ${repo}#${pr} (pid ${child.pid}, log ${logPath})`);
  console.log(`  timeout ${timeout}  —  devflow jobs / devflow logs ${repo}#${pr}`);
  if (flags.json) console.log(JSON.stringify(job, null, 2));
}
