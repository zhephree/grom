import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadConfig, ensureDefaultConfig } from './config.mjs';
import { findLocalRepos, matchRepos, getTrackedRepos } from './discover.mjs';
import { buildOverview } from './overview.mjs';
import { createWorktree } from './worktree.mjs';
import { getAgentConfig, buildAgentInvocation } from './agent/index.mjs';
import { getBugSourceForRepo } from './bugs/base.mjs';
import { notify } from './notify.mjs';

const execFileAsync = promisify(execFile);

function isAlive(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }
export function getAutofixJobDir(bugId) {
  return path.join(cacheHome(), 'devflow/autofix', bugId);
}

export function getAutofixJobPath(bugId) {
  return path.join(getAutofixJobDir(bugId), 'job.json');
}

export function getMonitorPath(bugId) {
  return path.join(getAutofixJobDir(bugId), 'monitor.json');
}

export function getMonitorJob(bugId) {
  const monitorPath = getMonitorPath(bugId);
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

export function buildPrLookupArgs(repo, bugId) {
  return ['pr', 'list', '--repo', repo, '--head', `fix/${bugId}`, '--state', 'open', '--json', 'number,url,headRefName'];
}

function spawnWatcher(repo, pr) {
  const watchPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'watch.mjs');
  const args = [watchPath, '--internal-watch', repo, String(pr), '--timeout', '60m'];
  const dir = path.join(cacheHome(), 'devflow/watch', `${repo.replaceAll('/', '__')}__${pr}`);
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

export function spawnMonitor(bugId, repoFullName, autofixPid) {
  const dir = getAutofixJobDir(bugId);
  fs.mkdirSync(dir, { recursive: true });
  const monitorPath = getMonitorPath(bugId);
  if (fs.existsSync(monitorPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(monitorPath, 'utf8'));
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
  const job = { bugId, repo: repoFullName, autofixPid: Number(autofixPid), pid: child.pid, status: 'running', startedAt: new Date().toISOString(), prFound: null, handedOff: false, logPath };
  try { fs.writeFileSync(monitorPath, JSON.stringify(job, null, 2)); } catch {}
  return { ok: true, ...job };
}

export async function runMonitor(bugId, repoFullName, autofixPid, opts = {}) {
  const pollIntervalMs = opts.pollIntervalMs ?? 15_000;
  const maxAttempts = opts.maxAttempts ?? 6;
  const retryDelayMs = opts.retryDelayMs ?? 20_000;
  const execFn = opts.execFn || null;
  const spawnWatchFn = opts.spawnWatchFn || spawnWatcher;

  const dir = getAutofixJobDir(bugId);
  const monitorPath = getMonitorPath(bugId);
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

  while (isAlive(Number(autofixPid))) {
    await new Promise(r => setTimeout(r, pollIntervalMs));
  }

  log(`autofix pid ${autofixPid} dead — checking for PR`);
  notify({title:'autofix done', message:`autofix for ${bugId} finished — checking for PR`, bugId, repo: repoFullName});
  // PR lookup with retries
  const argsBase = buildPrLookupArgs(repoFullName, bugId);
  let lastError = null;
  let foundPr = null;
  let lookupSucceeded = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      let stdout;
      if (execFn) {
        const res = await execFn('gh', argsBase);
        stdout = res.stdout;
      } else {
        const res = await execFileAsync('gh', argsBase, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
        stdout = res.stdout;
      }
      const data = JSON.parse(stdout);
      if (Array.isArray(data) && data.length > 0) {
        // prefer number field
        const first = data[0];
        foundPr = first.number != null ? String(first.number) : (first.id != null ? String(first.id) : null);
        if (!foundPr && first.number) foundPr = String(first.number);
      } else {
        foundPr = null;
      }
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
    if (!opts.testMode) process.exit(1);
    return { status: 'lookup-failed', error: lastError };
  }

    if (foundPr) {
    log(`handing off to watcher for ${repoFullName}#${foundPr}`);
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
    if (!opts.testMode) process.exit(0);
    return { status: 'handed-off', pr: foundPr };
  } else {
    log(`no PR found for fix/${bugId}`);
    notify({title:'autofix done', message:`${bugId} finished — no PR found`, bugId, repo: repoFullName});
    writeMonitor({ status: 'no-pr', handedOff: false, prFound: null, endedAt: new Date().toISOString() });
    if (!opts.testMode) process.exit(0);
    return { status: 'no-pr' };
  }
}

export function getJob(bugId) {
  const jobPath = getAutofixJobPath(bugId);
  let job = null;
  try { job = JSON.parse(fs.readFileSync(jobPath, 'utf8')); } catch { return null; }
  if (job.status === 'running') {
    if (!isAlive(job.pid)) {
      job.status = 'done';
      job.endedAt = new Date().toISOString();
      job.reason = job.reason || 'pid-dead';
      try { fs.writeFileSync(jobPath, JSON.stringify(job, null, 2)); } catch {}
      // hook notification on pid death
      notify({title:'autofix done', message:`autofix for ${bugId} finished`, bugId});
    }
  }
  const running = job.status === 'running' && isAlive(job.pid);
  return { ...job, running };
}

export function listJobs() {
  const base = path.join(cacheHome(), 'devflow/autofix');
  let jobs = [];
  try {
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      const jobPath = path.join(base, e.name, 'job.json');
      try {
        let job = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
        if (job.status === 'running' && !isAlive(job.pid)) {
          job.status = 'done';
          job.endedAt = new Date().toISOString();
          job.reason = job.reason || 'pid-dead';
          try { fs.writeFileSync(jobPath, JSON.stringify(job, null, 2)); } catch {}
          notify({title:'autofix done', message:`autofix for ${e.name} finished`, bugId: e.name});
        }
        const running = job.status === 'running' && isAlive(job.pid);
        jobs.push({ ...job, running });
      } catch {}
    }
  } catch {}
  return jobs;
}

async function resolveBugRepo(bugId) {
  // check scan findings first (local bugs)
  if (String(bugId).startsWith('scan-')) {
    try {
      const cfg = ensureDefaultConfig();
      for (const repoFullName of Object.keys(cfg.repos || {})) {
        try {
          const { readFindings } = await import('./scan/store.mjs');
          const findings = readFindings(repoFullName);
          const f = findings.find(x => x.id === bugId);
          if (f) {
            const bug = {
              id: f.id,
              repo: repoFullName,
              filePath: f.file,
              priority: 'none',
              summary: f.summary,
              title: `[scan:${f.category}] ${f.summary}`,
              body: f.summary + "\n\nEvidence: " + f.evidence,
              category: f.category,
              confidence: f.confidence,
              fingerprint: f.fingerprint,
              isSecurityVulnerability: false,
              linkedIssues: [],
              source: 'scan',
              raw: f,
            };
            return { bug, repoFullName };
          }
        } catch {}
      }
    } catch {}
  }
  const config = ensureDefaultConfig();
  const localFindings = await findLocalRepos(config.scanRoots, config);
  let matched = [];
  // build matched list depending on bug source preference
  if (config.defaults?.bugs === 'detail') {
    try {
      const { detailReposList } = await import('./bugs/detail.mjs');
      const detailRepos = await detailReposList();
      const res = matchRepos(detailRepos, localFindings, config);
      matched = res.matched;
    } catch {}
  }
  if (!matched.length) {
    const res = getTrackedRepos(localFindings, config);
    matched = res.matched;
  }
  // try overview fast path first
  try {
    const live = await buildOverview(matched, config, { skipDeployProbe: true });
    for (const r of live.repos) {
      const f = (r.pendingBugs || []).find(b => b.id === bugId);
      if (f) return { bug: f, repoFullName: r.repo };
    }
  } catch {}
  // fallback: per-repo direct fetch via provider
  for (const m of matched) {
    const { provider } = getBugSourceForRepo(m.fullName, config);
    try {
      const b = await provider.getBug(m.fullName, bugId);
      if (b) {
        if (!b.repo) b.repo = m.fullName;
        return { bug: b, repoFullName: m.fullName };
      }
    } catch {}
  }
  // last resort for detail (if not already tried)
  if (config.defaults?.bugs === 'detail') {
    try {
      const { detailBugShow, detailReposList } = await import('./bugs/detail.mjs');
      const b = await detailBugShow(bugId);
      const dr = await detailReposList();
      const mm = dr.find(x => x.id === b.repoId);
      const repoFullName = mm?.fullName || b.repo || b.fullName;
      if (repoFullName) return { bug: b, repoFullName };
    } catch {}
  }
  throw new Error('cannot resolve repo for bug ' + bugId);
}

export async function startAutofix(bugId, opts = {}) {
  const jobDir = getAutofixJobDir(bugId);
  fs.mkdirSync(jobDir, { recursive: true });
  const logPath = path.join(jobDir, 'log.txt');
  const jobPath = path.join(jobDir, 'job.json');

  if (fs.existsSync(jobPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      if (existing.status === 'running') {
        try { process.kill(existing.pid, 0); return { ok: true, alreadyRunning: true, ...existing }; } catch {}
      }
    } catch {}
  }

  const { bug, repoFullName } = await resolveBugRepo(bugId);

  const cfg = ensureDefaultConfig();
  const localFindings = await findLocalRepos(cfg.scanRoots, cfg);
  let matched = [];
  if (cfg.defaults?.bugs === 'detail') {
    try {
      const { detailReposList } = await import('./bugs/detail.mjs');
      const detailRepos = await detailReposList();
      const res = matchRepos(detailRepos, localFindings, cfg);
      matched = res.matched;
    } catch {}
  }
  if (!matched.length) {
    const res = getTrackedRepos(localFindings, cfg);
    matched = res.matched;
  }
  const m = matched.find(x => x.fullName === repoFullName);
  if (!m) throw new Error('no local checkout for ' + repoFullName);
  if (m.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled (enabled:false) — not scanning/watching');
  // also check per-repo enabled flag directly from config (for Detail gaps with no local)
  if (cfg.repos?.[repoFullName]?.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');

  const wt = await createWorktree(m.path, repoFullName, bugId);
  const worktreePath = wt.path;

  if (opts.dryRun) {
    return { dryRun: true, bugId, repo: repoFullName, worktreePath, logPath };
  }

  const isScan = String(bugId).startsWith('scan-') || bug.source === 'scan';
  const { sourceName } = getBugSourceForRepo(repoFullName, cfg);
  const isGithub = sourceName === 'github';
  const issue = bug.linkedIssues?.[0];
  const issueId = isGithub ? (bug.number ? `#${bug.number}` : (issue?.issueId || '')) : (issue?.issueId || '');
  const issueUrl = isGithub ? (bug.url || issue?.url || `https://github.com/${repoFullName}/issues/${String(bugId).replace(/^gh-/, '')}`) : (issue?.url || '');
  const bugUrl = isGithub ? `https://github.com/${repoFullName}/issues/${String(bugId).replace(/^gh-/, '')}` : `https://detail.dev/bugs/${bugId}`;
  const summarySnippet = (bug.summary || bug.title || bug.body || '').slice(0, 4000);
  let prompt;
  if (isScan) {
    prompt = `Fix scan finding ${bugId} for ${repoFullName}.\n\nWorktree already created at ${worktreePath} (branch fix/${bugId}, from origin/main). Do all work inside that worktree, not the original checkout.\n\nFinding details:\n- id: ${bugId}\n- repo: ${repoFullName}\n- category: ${bug.category || ''}\n- file: ${bug.filePath || ''}\n- fingerprint: ${bug.fingerprint || ''}\n- confidence: ${bug.confidence || ''}\n\nSummary:\n${summarySnippet}\n\nEvidence:\n${bug.evidence || ''}\n\nSteps (follow AGENTS.md in the worktree):\n1. Read the file at ${bug.filePath || 'unknown'} and verify the finding.\n2. Fix the issue in the worktree at ${worktreePath}. Follow the repo's AGENTS.md. Run its test suite before claiming done.\n3. Commit on branch fix/${bugId} and create a PR via gh from inside the worktree. Delegate prose to the @git subagent per global rule. PR body MUST include scan finding id ${bugId} and fingerprint ${bug.fingerprint || ''}.\n4. Print the PR link, worktree path, and "Review in the dashboard to merge." Stop after PR — do not merge, deploy, or close.`;
  } else {
    prompt = isGithub
      ? `Fix GitHub issue ${bugId} for ${repoFullName}.\n\nWorktree already created at ${worktreePath} (branch fix/${bugId}, from origin/main). Do all work inside that worktree, not the original checkout.\n\nIssue details:\n- id: ${bugId}\n- repo: ${repoFullName}\n- file: ${bug.filePath || ''}\n- priority: ${bug.priority || 'none'}${bug.isSecurityVulnerability ? ' SECURITY' : ''}\n- issue: ${issueId} ${issueUrl}\n- issue URL: ${bugUrl}\n\nSummary:\n${summarySnippet}\n\nSteps (follow AGENTS.md in the worktree):\n1. Read the GitHub issue fully (gh issue view ${String(bugId).replace(/^gh-/, '')} --repo ${repoFullName} --json number,title,body,labels) and the file at ${bug.filePath || 'unknown'}.\n2. Fix the bug in the worktree at ${worktreePath}. Follow the repo's AGENTS.md. Run its test suite before claiming done.\n3. Commit on branch fix/${bugId} and create a PR via gh from inside the worktree. Delegate prose to the @git subagent per global rule. PR body MUST include the issue URL (${bugUrl} / ${bugId}) and "Closes ${issueId}" if an issue exists.\n4. Print the PR link, worktree path, and "Review in the dashboard to merge." Stop after PR — do not merge, deploy, or close.`
      : `Fix Detail bug ${bugId} for ${repoFullName}.\n\nWorktree already created at ${worktreePath} (branch fix/${bugId}, from origin/main). Do all work inside that worktree, not the original checkout.\n\nBug details:\n- id: ${bugId}\n- repo: ${repoFullName}\n- file: ${bug.filePath || ''}\n- priority: ${bug.priority || 'none'}${bug.isSecurityVulnerability ? ' SECURITY' : ''}\n- linked issue: ${issueId} ${issueUrl}\n- bug URL: ${bugUrl}\n- introducedIn: ${JSON.stringify(bug.introducedIn || {})}\n\nSummary:\n${summarySnippet}\n\nSteps (follow AGENTS.md in the worktree):\n1. Read the Detail bug report fully (detail bugs show ${bugId} --format json) and the file at ${bug.filePath || 'unknown'}.\n2. Fix the bug in the worktree at ${worktreePath}. Follow the repo's AGENTS.md. Run its test suite before claiming done.\n3. Commit on branch fix/${bugId} and create a PR via gh from inside the worktree. Delegate prose to the @git subagent per global rule. PR body MUST include the Detail bug URL (${bugUrl} / ${bugId}) and "Closes ${issueId}" if an issue exists.\n4. Print the PR link, worktree path, and "Review in the dashboard to merge." Stop after PR — do not merge, deploy, or close.`;
  }
  const title = `autofix ${bugId.slice(0, 8)} ${repoFullName}`;
  const agent = getAgentConfig(repoFullName, cfg);
  const invocation = buildAgentInvocation(agent, {
    title, prompt, worktree: worktreePath, bugId, repo: repoFullName, issueId,
  });
  // don't dump the full prompt (contains "Print the PR link" / "detail bugs show" which pollutes dashboard step detection) — truncate args
  const prettyArgs = invocation.args.map(a => { const s = JSON.stringify(a); return s.length > 360 ? s.slice(0, 360) + '…"' : s; }).join(' ');
  fs.writeFileSync(logPath, `[autofix started ${new Date().toISOString()}]\nWorktree: ${worktreePath}\nRepo: ${repoFullName}\nBug: ${bugId}\nAgent: ${invocation.command} ${prettyArgs}${invocation.cwd ? ` (cwd ${invocation.cwd})` : ''}\n\n`);
  const outFd = fs.openSync(logPath, 'a');
  const spawnOpts = { stdio: ['ignore', outFd, outFd], detached: true };
  if (invocation.cwd) spawnOpts.cwd = invocation.cwd;
  const child = spawn(invocation.command, invocation.args, spawnOpts);
  child.on('error', (e) => {
    try { fs.appendFileSync(logPath, `[agent spawn failed: ${e.message || e}]\n`); } catch {}
    try {
      const j = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      fs.writeFileSync(jobPath, JSON.stringify({ ...j, status: 'failed', error: e.message || String(e), endedAt: new Date().toISOString() }, null, 2));
    } catch {}
    notify({title:'autofix failed', message:`agent ${invocation.command} could not start for ${bugId}`, bugId, repo: repoFullName});
  });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const job = { bugId, repo: repoFullName, worktreePath, pid: child.pid, status: 'running', startedAt: new Date().toISOString(), logPath, title, issueId, issueUrl, agent: { command: invocation.command, args: invocation.args, cwd: invocation.cwd || '' } };
  fs.writeFileSync(jobPath, JSON.stringify(job, null, 2));
  // spawn monitor alongside the agent (detached)
  try {
    spawnMonitor(bugId, repoFullName, child.pid);
  } catch (e) {
    // monitor failure never blocks autofix start
    try { fs.appendFileSync(logPath, `[monitor spawn failed: ${e.message || e}]\n`); } catch {}
  }
  return { ok: true, ...job };
}

export async function startConflictAutofix({ repo, pr, bugId, baseRef, headRef, conflictedFiles }, opts = {}) {
  // reuses the autofix job dir keyed by bugId if available, otherwise by pr
  const key = bugId || `${repo.replaceAll('/', '__')}__${pr}`;
  const jobDir = getAutofixJobDir(key);
  fs.mkdirSync(jobDir, { recursive: true });
  const logPath = path.join(jobDir, 'log.txt');
  const jobPath = path.join(jobDir, 'job.json');
  if (fs.existsSync(jobPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      if (existing.status === 'running') {
        try { process.kill(existing.pid, 0); return { ok: true, alreadyRunning: true, ...existing }; } catch {}
      }
    } catch {}
  }
  let repoFullName = repo;
  let worktreePath = null;
  let resolvedBugId = bugId;
  // try to resolve worktree via bugId if we have it
  if (bugId) {
    try {
      const { bug, repoFullName: rfn } = await resolveBugRepo(bugId);
      repoFullName = rfn || repo;
      const cfg = ensureDefaultConfig();
      const localFindings = await findLocalRepos(cfg.scanRoots, cfg);
      let matched = [];
      if (cfg.defaults?.bugs === 'detail') {
        try { const { detailReposList } = await import('./bugs/detail.mjs'); const detailRepos = await detailReposList(); matched = matchRepos(detailRepos, localFindings, cfg).matched; } catch {}
      }
      if (!matched.length) matched = getTrackedRepos(localFindings, cfg).matched;
      const m = matched.find(x => x.fullName === repoFullName);
      if (m) {
        const wt = await createWorktree(m.path, repoFullName, bugId);
        worktreePath = wt.path;
      }
    } catch {}
  }
  if (!worktreePath) {
    // fallback: try to find worktree by pr head ref or create a temp one
    // use the main repo path for that repo
    const cfg = ensureDefaultConfig();
    const localFindings = await findLocalRepos(cfg.scanRoots, cfg);
    let matched = [];
    if (cfg.defaults?.bugs === 'detail') {
      try { const { detailReposList } = await import('./bugs/detail.mjs'); const detailRepos = await detailReposList(); matched = matchRepos(detailRepos, localFindings, cfg).matched; } catch {}
    }
    if (!matched.length) matched = getTrackedRepos(localFindings, cfg).matched;
    const m = matched.find(x => x.fullName === repoFullName);
    if (!m) throw new Error('no local checkout for ' + repoFullName);
    if (m.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');
    if (cfg.repos?.[repoFullName]?.enabled === false) throw new Error('repo ' + repoFullName + ' is disabled');
    // if bugId exists, createWorktree will resume existing or create new
    if (bugId) {
      const wt = await createWorktree(m.path, repoFullName, bugId);
      worktreePath = wt.path;
    } else {
      // no bugId — use headRef as branch name, create a worktree for it
      const branch = headRef || `pr-${pr}`;
      const safeBranch = branch.replace(/[^a-zA-Z0-9-_\/]/g, '-');
      // create a worktree directory similar to fix/ branches
      const baseWT = path.join(cacheHome(), 'devflow/worktrees', repoFullName.replaceAll('/', '__'), `pr-${pr}`);
      if (!fs.existsSync(baseWT)) {
        // try to create via git worktree add
        try {
          await execFileAsync('git', ['-C', m.path, 'worktree', 'add', baseWT, headRef], { timeout: 10000 });
          worktreePath = baseWT;
        } catch {
          worktreePath = m.path;
        }
      } else {
        worktreePath = baseWT;
      }
      resolvedBugId = `pr-${pr}`;
    }
  }
  if (opts.dryRun) {
    return { dryRun: true, bugId: resolvedBugId, repo: repoFullName, worktreePath, logPath, conflictedFiles };
  }
  const filesList = (conflictedFiles||[]).join(', ') || 'unknown files';
  const prompt = `Resolve merge conflicts for PR #${pr} in ${repoFullName} (${baseRef || 'main'} ← ${headRef || 'HEAD'}).\n\nWorktree at ${worktreePath} is on branch ${headRef || 'fix/'+resolvedBugId}. The PR is CONFLICTING and cannot be merged.\n\nConflicted files (from git merge-tree): ${filesList}\n\nSteps:\n1. In the worktree at ${worktreePath}, ensure you are on branch ${headRef || 'fix/'+resolvedBugId} and run:\n   git fetch origin\n   git rebase origin/${baseRef || 'main'}\n   (or git merge origin/${baseRef || 'main'} if rebase is not desired — prefer rebase to keep history linear)\n2. Resolve the conflict markers in ${filesList} — keep both sides' intent. For FIXES.md, keep both sections (do not drop either fix write-up) and ensure no <<<<<<< markers remain.\n3. After resolving, run:\n   git add ${filesList}\n   git rebase --continue  (or git commit if you merged)\n   git push --force-with-lease\n4. Verify with: git -C ${worktreePath} merge-tree \$(git -C ${worktreePath} merge-base HEAD origin/${baseRef || 'main'}) HEAD origin/${baseRef || 'main'} should have no <<<<<<< markers, and gh pr view ${pr} --repo ${repoFullName} --json mergeable should be MERGEABLE.\n5. Do not merge, deploy, or close the bug — just fix the conflict and push. Delegate prose to @git if you need to amend the commit message.`;
  const title = `autofix-conflict ${resolvedBugId.slice(0,8)} ${repoFullName}#${pr}`;
  const agentCfg = getAgentConfig(repoFullName, ensureDefaultConfig());
  const invocation = buildAgentInvocation(agentCfg, {
    title, prompt, worktree: worktreePath, bugId: resolvedBugId, repo: repoFullName, issueId: '',
  });
  const prettyArgs2 = invocation.args.map(a => { const s = JSON.stringify(a); return s.length > 360 ? s.slice(0, 360) + '…"' : s; }).join(' ');
  fs.writeFileSync(logPath, `[conflict-autofix started ${new Date().toISOString()}]\nWorktree: ${worktreePath}\nRepo: ${repoFullName} PR #${pr} ${headRef || ''} → ${baseRef || 'main'}\nConflicts: ${filesList}\nAgent: ${invocation.command} ${prettyArgs2}${invocation.cwd ? ` (cwd ${invocation.cwd})` : ''}\n\n`);
  const outFd = fs.openSync(logPath, 'a');
  const spawnOpts = { stdio: ['ignore', outFd, outFd], detached: true };
  if (invocation.cwd) spawnOpts.cwd = invocation.cwd;
  const child = spawn(invocation.command, invocation.args, spawnOpts);
  child.on('error', (e) => {
    try { fs.appendFileSync(logPath, `[agent spawn failed: ${e.message || e}]\n`); } catch {}
    try {
      const j = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
      fs.writeFileSync(jobPath, JSON.stringify({ ...j, status: 'failed', error: e.message || String(e), endedAt: new Date().toISOString() }, null, 2));
    } catch {}
    notify({title:'autofix failed', message:`agent ${invocation.command} could not start for ${resolvedBugId}`, bugId: resolvedBugId, repo: repoFullName});
  });
  child.unref();
  try { fs.closeSync(outFd); } catch {}
  const job = { bugId: resolvedBugId, repo: repoFullName, pr: String(pr), worktreePath, pid: child.pid, status: 'running', startedAt: new Date().toISOString(), logPath, title, conflictedFiles, headRef, baseRef, agent: { command: invocation.command, args: invocation.args, cwd: invocation.cwd || '' } };
  fs.writeFileSync(jobPath, JSON.stringify(job, null, 2));
  try { spawnMonitor(resolvedBugId, repoFullName, child.pid); } catch {}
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
