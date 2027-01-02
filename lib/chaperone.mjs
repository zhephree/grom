import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { ensureDefaultConfig, getChaperoneConfig } from './config.mjs';
import { normalizePrState } from './scm/base.mjs';
import { readRepoConventions, conventionsBlock } from './autofix/context.mjs';
import { execFileLogged as execFileAsync, spawnLogged } from './exec.mjs';
import { getAgentConfig, buildAgentInvocation, withScanModel, withEphemeralSession, deleteAgentSession } from './agent/index.mjs';
import { agentIdentityFromConfig, agentLabel } from './agent/identity.mjs';
import { createTask, writeTask, listTasks, getTaskLogPath } from './tasks/store.mjs';
import { createHandoff, normalizeHandoff } from './tasks/handoff.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_MAX_ROUNDS = 3;
export const DEFAULT_CHAPERONE_INTERVAL_MS = 30 * 1000;
export const DEFAULT_CHAPERONE_TIMEOUT_MS = 60 * 60 * 1000;
const ACTIVE = new Set(['running', 'queued', 'starting']);

function cacheHome() { return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'); }

export function isChaperoneTaskActive(t) {
  return !!t && t.type === 'chaperone' && ACTIVE.has(t.status);
}

export function flakyCheckMatches(pattern, name) {
  const p = String(pattern || '').trim().toLowerCase();
  const n = String(name || '').trim().toLowerCase();
  if (!p || !n) return false;
  if (!p.includes('*')) return n === p || n.includes(p);
  const src = p.split('*').map((s) => s.replace(/[.+^${}()|[\]\\]/g, '\\$&')).join('.*');
  try { return new RegExp(`^${src}$`).test(n); } catch { return false; }
}

export function failingChecksFrom(view) {
  const rollup = Array.isArray(view?.statusCheckRollup) ? view.statusCheckRollup : [];
  return rollup
    .filter(c => ['FAILURE', 'FAILED', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(String(c?.conclusion ?? c?.state ?? '').toUpperCase()))
    .map(c => ({
      name: c.name || c.workflowName || 'check',
      conclusion: c.conclusion || c.state || '',
      detailsUrl: c.detailsUrl || c.targetUrl || c.url || '',
    }));
}

export function reviewKey(r) {
  if (!r) return '';
  if (r.id != null) return String(r.id);
  return `${r.author || ''}:${r.state || ''}:${r.submittedAt || ''}:${String(r.body || '').slice(0, 80)}`;
}

const AGENT_COMMENT_RE = /Posted automatically by grom/i;

export function classifyBlockers(view, opts = {}) {
  const state = normalizePrState(view?.state);
  if (state !== 'OPEN') return { blockers: [], waitingOn: [] };
  const blockers = [];
  const mergeable = String(view?.mergeable ?? '').toUpperCase();
  if (mergeable === 'CONFLICTING' || view?.mergeable === false) blockers.push({ type: 'conflict' });
  const failingChecks = failingChecksFrom(view);
  const ci = String(view?.ci ?? 'unknown').toLowerCase();
  if (ci === 'fail' || failingChecks.length) blockers.push({ type: 'checks', failingChecks });
  const handledComments = new Set((opts.handledCommentIds || []).map(String));
  const comments = (opts.comments || []).filter(c =>
    c && c.id != null && String(c.body || '').trim() &&
    !handledComments.has(String(c.id)) && !AGENT_COMMENT_RE.test(String(c.body || '')));
  if (comments.length) blockers.push({ type: 'comments', comments });
  const handledReviews = new Set((opts.handledReviewIds || []).map(String));
  const decision = String(view?.reviewDecision || '').toUpperCase();
  const changeReviews = (opts.reviews || []).filter(r => String(r?.state || '').toUpperCase() === 'CHANGES_REQUESTED');
  const unhandled = changeReviews.filter(r => !handledReviews.has(reviewKey(r)));
  const waitingOn = [];
  if (unhandled.length) blockers.push({ type: 'review', reviews: unhandled });
  else if (decision === 'CHANGES_REQUESTED') {
    if (handledReviews.has('decision:CHANGES_REQUESTED')) waitingOn.push('review');
    else blockers.push({ type: 'review', reviews: [], decision });
  }
  // stale-base gate verdict (from lib/git/stale-base.mjs): the PR looks
  // mergeable but its branch reverts target commits, so the merge gate refuses it
  if (opts.staleBase && opts.staleBase.ok === false) {
    const flagged = Array.isArray(opts.staleBase.flagged) ? opts.staleBase.flagged : [];
    const files = Array.isArray(opts.staleBase.files) && opts.staleBase.files.length
      ? opts.staleBase.files
      : flagged.map(f => f?.file).filter(Boolean);
    blockers.push({ type: 'stale-base', files, flagged });
  }
  return { blockers, waitingOn };
}

export function reviewResponders(reviews = []) {
  const names = [];
  for (const r of reviews || []) {
    if (String(r?.state || '').toUpperCase() !== 'CHANGES_REQUESTED') continue;
    const author = typeof r.author === 'string' ? r.author : r?.author?.login || r?.author?.name || '';
    const name = String(author || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names.join(', ');
}

export function defaultResponder(view) {
  const a = view?.author;
  const login = typeof a === 'string' ? a : a?.login || a?.name || '';
  return String(login || '').trim() || 'human';
}

export function decideChaperoneStep(input = {}) {
  const view = input.view || {};
  const state = normalizePrState(view.state);
  if (state === 'MERGED') return { action: 'done', reason: 'merged', blockers: [] };
  if (state === 'CLOSED') return { action: 'done', reason: 'closed', blockers: [] };
  const { blockers, waitingOn } = classifyBlockers(view, input);
  const rounds = Number(input.rounds) || 0;
  const maxRounds = Number(input.maxRounds) > 0 ? Number(input.maxRounds) : DEFAULT_MAX_ROUNDS;
  if (!blockers.length) {
    if (waitingOn.length) {
      return {
        action: 'needs-human',
        reason: `${waitingOn.join(', ')} addressed — waiting for a human re-review`,
        blockers: [],
        handoff: {
          decision: `Re-review the PR — ${waitingOn.join(', ')} was addressed and the run is waiting on a person.`,
          responder: reviewResponders(input.reviews) || 'human reviewer',
        },
      };
    }
    const ci = String(view.ci ?? 'unknown').toLowerCase();
    if (ci === 'pending') return { action: 'wait', reason: 'waiting on checks', blockers: [] };
    return { action: 'done', reason: 'ready', blockers: [] };
  }
  const types = blockers.map(b => b.type);
  if (rounds >= maxRounds) {
    return {
      action: 'needs-human',
      reason: `max rounds (${maxRounds}) reached — still blocked by ${types.join(', ')}`,
      blockers,
      handoff: {
        decision: `Decide how to proceed: the PR is still blocked by ${types.join(', ')} after ${maxRounds} fix rounds.`,
        responder: reviewResponders(input.reviews) || defaultResponder(view),
      },
    };
  }
  if (blockers.some(b => b.type === 'conflict')) return { action: 'conflict', blockers, round: rounds + 1 };
  const checks = blockers.find(b => b.type === 'checks');
  if (checks) return { action: 'checks', blockers, failingChecks: checks.failingChecks || [], round: rounds + 1 };
  const review = blockers.find(b => b.type === 'review');
  if (review) return { action: 'agent', kind: 'review', blockers, reviews: review.reviews || [], round: rounds + 1 };
  const comments = blockers.find(b => b.type === 'comments');
  if (comments) return { action: 'agent', kind: 'comments', blockers, comments: comments.comments || [], round: rounds + 1 };
  const stale = blockers.find(b => b.type === 'stale-base');
  if (stale) return { action: 'stale-base', blockers, files: stale.files || [], round: rounds + 1 };
  return { action: 'needs-human', reason: `unhandled blocker: ${types.join(', ')}`, blockers };
}

export function buildChaperonePrompt({ repoFullName, pr, baseRef, headRef, worktreePath, kind, reviews = [], comments = [], conventions = '' }) {
  const sections = [];
  if (kind === 'review') {
    if (reviews.length) {
      sections.push('Review feedback (changes requested):\n' + reviews.slice(0, 8).map(r =>
        `- ${r.author || 'reviewer'} (${r.state || 'CHANGES_REQUESTED'}): ${String(r.body || '(no body)').slice(0, 1200)}`).join('\n'));
    } else {
      sections.push('Review feedback: changes were requested, but review bodies were not returned by the SCM API — inspect the PR reviews on the host.');
    }
  }
  if (comments.length) {
    sections.push('Comments to address:\n' + comments.slice(0, 10).map(c =>
      `- ${c.author || 'commenter'}: ${String(c.body || '').slice(0, 1200)}`).join('\n'));
  }
  const branch = headRef || 'HEAD';
  return `Address PR feedback for PR #${pr} in ${repoFullName} (${baseRef || 'main'} ← ${branch}).

Worktree at ${worktreePath} is checked out at PR #${pr}'s head (${branch}). The PR has review feedback to address.

Do all work inside that worktree, not the original checkout.${conventionsBlock(conventions)}

${sections.join('\n\n')}

Steps:
1. In the worktree at ${worktreePath}, run git fetch origin and read the feedback above.
2. Fix the underlying issues in the code (do not just reply). Follow the repo's AGENTS.md; run the MINIMAL test for your changed files — never default to full npm test.
3. If feedback asks a question that needs no code change, answer it with: grom pr comment ${repoFullName} ${pr} -m "<reply>" --agent chaperone --yes
4. Commit and push any code changes:
   git add -A
   git commit -m "<fix>"
   git push origin HEAD:${branch}
   (plain push — do not force-push)
5. Do not merge, deploy, or close the bug — just address the feedback and push. If nothing needs changing, say why in the log.`;
}

async function resolveMainRepoPath(repo, config) {
  const raw = config?.repos?.[repo]?.path;
  if (raw) {
    const expanded = String(raw).replace(/^~(?=$|\/)/, os.homedir());
    if (fs.existsSync(expanded)) return expanded;
  }
  try {
    const { findLocalRepos } = await import('./discover.mjs');
    const locals = await findLocalRepos(config?.scanRoots || [], config);
    return locals.find(f => f.fullName === repo)?.path || null;
  } catch {
    return null;
  }
}

async function ensureChaperoneWorktree(repo, pr, headRef, config) {
  const mainRepoPath = await resolveMainRepoPath(repo, config);
  if (!mainRepoPath) throw new Error('no local checkout for ' + repo);
  const branch = String(headRef || '').trim();
  if (!branch) throw new Error('missing head ref');
  const wtPath = path.join(cacheHome(), 'grom/worktrees', repo.replaceAll('/', '__'), `chaperone-${pr}`);
  try { await execFileAsync('git', ['-C', mainRepoPath, 'fetch', 'origin', branch], { timeout: 30000 }); } catch {}
  if (!fs.existsSync(wtPath)) {
    // Detached at origin/<branch>: the branch may already be checked out in the
    // user's main checkout, so never reset/duplicate it with checkout -B; the
    // prompt pushes HEAD:<branch> explicitly.
    await execFileAsync('git', ['-C', mainRepoPath, 'worktree', 'add', '--detach', wtPath, `origin/${branch}`], { timeout: 30000 });
  } else {
    try { await execFileAsync('git', ['-C', wtPath, 'fetch', 'origin', branch], { timeout: 30000 }); } catch {}
  }
  if (path.resolve(wtPath) === path.resolve(mainRepoPath)) throw new Error('refusing to run chaperone agent in main checkout');
  return { mainRepoPath, worktreePath: wtPath };
}

export async function runChaperoneAgent({ repo, pr, view, kind, reviews = [], comments = [], config, logPath = null, log = () => {}, timeoutMs = 15 * 60 * 1000 }) {
  const { mainRepoPath, worktreePath } = await ensureChaperoneWorktree(repo, pr, view.headRefName, config);
  const conventions = readRepoConventions(mainRepoPath);
  const prompt = buildChaperonePrompt({ repoFullName: repo, pr, baseRef: view.baseRefName, headRef: view.headRefName, worktreePath, kind, reviews, comments, conventions });
  let agentCfg = getAgentConfig(repo, config);
  const rawModel = (typeof config?.repos?.[repo]?.autofixModel === 'string' && config.repos[repo].autofixModel.trim()) || (typeof config?.defaults?.autofixModel === 'string' && config.defaults.autofixModel.trim()) || null;
  if (rawModel) agentCfg = withScanModel(agentCfg, rawModel);
  const { agent, sessionId } = withEphemeralSession(agentCfg, undefined, { model: rawModel || undefined });
  const invocation = buildAgentInvocation(agent, {
    title: `chaperone ${repo}#${pr}`, prompt, worktree: worktreePath, bugId: `chaperone-${pr}`, repo, issueId: '', model: rawModel || '',
  });
  let outFd = null;
  let stdio = 'ignore';
  if (logPath) {
    try { fs.mkdirSync(path.dirname(logPath), { recursive: true }); outFd = fs.openSync(logPath, 'a'); stdio = ['ignore', outFd, outFd]; } catch {}
  }
  log(`chaperone agent: ${invocation.command} ${invocation.args.map(a => JSON.stringify(a)).join(' ').slice(0, 400)} (cwd ${invocation.cwd || worktreePath})`);
  const child = spawnLogged(invocation.command, invocation.args, { stdio, ...(invocation.cwd ? { cwd: invocation.cwd } : { cwd: worktreePath }) });
  const result = await new Promise((resolve) => {
    let settled = false;
    const done = (v) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch {}
      setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 2000);
      done({ ok: false, timedOut: true, exitCode: null, signal: 'SIGTERM', error: 'agent timed out' });
    }, Math.max(1000, Number(timeoutMs) || 15 * 60 * 1000));
    child.once('error', (e) => done({ ok: false, error: e.message || String(e) }));
    child.once('close', (code, signal) => done({ ok: code === 0, exitCode: code, signal }));
  });
  try { if (outFd != null) fs.closeSync(outFd); } catch {}
  if (sessionId) {
    try { await deleteAgentSession(invocation.command, sessionId); } catch {}
  }
  return { ...result, worktreePath, sessionId: sessionId || null };
}

function makeTimeoutError(msg) {
  const e = new Error(msg);
  e.code = 'CHAPERONE_ERROR';
  return e;
}

async function doAutofixRound({ repo, pr, view, step, provider, config, log, sleep, deps }) {
  let linkedBugId = null;
  try { linkedBugId = provider?.prLinkedBugId ? provider.prLinkedBugId(view, { config, repo }) : null; } catch {}
  if (linkedBugId && String(view.headRefName || '') !== `fix/${linkedBugId}`) linkedBugId = null;
  let res;
  if (step.action === 'conflict' || step.action === 'stale-base') {
    const start = deps.startConflict || (await import('./autofix.mjs')).startConflictAutofixAsync;
    res = await start({ repo, pr, bugId: linkedBugId || undefined, baseRef: view.baseRefName || undefined, headRef: view.headRefName || undefined, ...(step.action === 'stale-base' ? { staleBase: true } : {}) }, {});
  } else {
    const start = deps.startChecks || (await import('./autofix.mjs')).startChecksAutofixAsync;
    res = await start({ repo, pr, bugId: linkedBugId || undefined, baseRef: view.baseRefName || undefined, headRef: view.headRefName || undefined, failingChecks: step.failingChecks || [] }, {});
  }
  if (!res || res.alreadyRunning) log(`${step.action} autofix already running`);
  else log(`${step.action} autofix started: ${res.bugId || ''}`);
  const jobKey = res?.bugId || linkedBugId || `${repo.replaceAll('/', '__')}__${pr}`;
  const getJob = deps.getAutofixJob || (await import('./autofix.mjs')).getJob;
  const waitStart = Date.now();
  while (true) {
    await sleep(3000);
    let job = null;
    try { job = getJob(jobKey); } catch {}
    if (!job) return;
    if (job.running || job.status === 'starting') {
      if (Date.now() - waitStart > 30 * 60 * 1000) { log('autofix wait timed out'); return; }
      continue;
    }
    log(`autofix job ${jobKey}: ${job.status}${job.error || job.reason ? ` (${job.error || job.reason})` : ''}`);
    return;
  }
}

function makeLogger(taskId, deps) {
  if (deps.log) return deps.log;
  const lp = getTaskLogPath(taskId);
  return (line) => {
    try { fs.mkdirSync(path.dirname(lp), { recursive: true }); fs.appendFileSync(lp, `[${new Date().toISOString()}] ${line}\n`); } catch {}
  };
}

function taskAgentIdentity(repo, config) {
  try {
    const cfg = getAgentConfig(repo, config);
    const model = (typeof config?.repos?.[repo]?.autofixModel === 'string' && config.repos[repo].autofixModel.trim())
      || (typeof config?.defaults?.autofixModel === 'string' && config.defaults.autofixModel.trim())
      || null;
    return agentIdentityFromConfig(cfg, { role: 'chaperone', model });
  } catch {
    return { name: 'chaperone', command: null, role: 'chaperone', model: null };
  }
}

export async function runChaperoneTask(taskId, job, deps = {}) {
  const log = makeLogger(taskId, deps);
  // Keep the wait timer referenced: an unref'd timer lets Node exit silently
  // when the only other work was a handed-off async autofix job.
  const sleep = deps.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const payload = job?.payload || {};
  const repo = payload.repo || job?.repo || null;
  const pr = String(payload.pr ?? job?.pr ?? '');
  const maxRounds = Number(payload.maxRounds) > 0 ? Number(payload.maxRounds) : DEFAULT_MAX_ROUNDS;
  const intervalMs = Number(payload.intervalMs) > 0 ? Number(payload.intervalMs) : DEFAULT_CHAPERONE_INTERVAL_MS;
  const timeoutMs = Number(payload.timeoutMs) > 0 ? Number(payload.timeoutMs) : DEFAULT_CHAPERONE_TIMEOUT_MS;
  const startedAt = Date.parse(job?.startedAt || '') || Date.now();
  let rounds = Number(payload.rounds) || 0;
  let handledCommentIds = Array.isArray(payload.handledCommentIds) ? [...payload.handledCommentIds] : [];
  let handledReviewIds = Array.isArray(payload.handledReviewIds) ? [...payload.handledReviewIds] : [];
  let flakyRetried = Array.isArray(payload.flakyRetried) ? [...payload.flakyRetried] : [];
  let agentIdentity = null;
  const currentPayload = () => ({ ...payload, repo, pr, rounds, maxRounds, handledCommentIds, handledReviewIds, flakyRetried });
  const persist = (extra = {}) => {
    writeTask(taskId, {
      status: 'running', pid: process.pid,
      progress: { total: 1, done: 0, succeeded: 0, failed: 0, current: { repo, pr } },
      payload: currentPayload(),
      ...(agentIdentity ? { agent: agentIdentity } : {}),
      ...extra,
    });
  };
  const finish = (status, outcome, reason, extra = {}) => {
    const endedAt = new Date().toISOString();
    const { handoff: rawHandoff, ...rest } = extra;
    const handoff = rawHandoff ? normalizeHandoff(rawHandoff) : null;
    const waiting = status === 'waiting-human' || status === 'needs-human';
    const patch = {
      status, endedAt, reason, outcome,
      payload: currentPayload(),
      result: { outcome, reason, rounds, maxRounds, ...rest },
      progress: { total: 1, done: waiting ? 0 : 1, succeeded: status === 'done' ? 1 : 0, failed: status === 'failed' ? 1 : 0 },
      ...(agentIdentity ? { agent: agentIdentity } : {}),
    };
    if (handoff) patch.handoff = handoff;
    writeTask(taskId, patch);
    log(`chaperone ${status}: ${reason}${handoff ? ` — ${agentLabel(agentIdentity) || 'chaperone'} waiting on ${handoff.responder}: ${handoff.decision}` : ''}`);
    return { status, outcome, reason, ...(agentIdentity ? { agent: agentIdentity } : {}), ...(handoff ? { handoff } : {}), ...rest };
  };
  if (!repo || !pr) return finish('failed', 'failed', 'chaperone task missing repo/pr');
  let provider;
  let config;
  if (deps.provider) {
    provider = deps.provider;
    config = deps.config || { repos: {} };
  } else {
    try {
      const { resolveScmForRepo } = await import('./tasks/handlers/close.mjs');
      const scm = await resolveScmForRepo(repo);
      provider = scm.provider;
      config = scm.config;
    } catch (e) {
      return finish('failed', 'failed', `cannot resolve SCM: ${e.message || e}`);
    }
  }
  agentIdentity = deps.agentIdentity || taskAgentIdentity(repo, config);
  const chaperoneCfg = getChaperoneConfig(repo, config);
  const poll = deps.pollOnce || (await import('./watch.mjs')).pollOnce;
  const notify = deps.notify || (await import('./notify.mjs')).notify;
  const rerunChecks = deps.recheck || (async () => { const { runRecheck } = await import('./pr-recheck.mjs'); return runRecheck(provider, repo, pr); });
  const staleBaseGateFn = deps.staleBaseGate || (await import('./git/stale-base.mjs')).staleBaseGate;
  let staleRepoPath;
  let staleRepoPathDone = false;
  const probeStaleBase = async (view) => {
    try {
      if (!staleRepoPathDone) {
        staleRepoPathDone = true;
        staleRepoPath = deps.repoPath || (await resolveMainRepoPath(repo, config));
      }
      return await staleBaseGateFn({ repo, pr, base: view.baseRefName, head: view.headRefName, config, repoPath: staleRepoPath });
    } catch {
      return null;
    }
  };
  let failures = 0;
  let lastView = null;
  persist();
  while (true) {
    if (Date.now() - startedAt > timeoutMs) {
      return finish('waiting-human', 'waiting-human', 'timed out waiting for the PR to clear', {
        handoff: createHandoff({
          decision: 'Decide whether to extend the timeout, stop, or intervene: the chaperone timed out waiting for the PR to clear.',
          responder: defaultResponder(lastView),
          requestedBy: agentLabel(agentIdentity) || 'chaperone',
        }),
      });
    }
    let view;
    try {
      const polled = await poll(repo, pr, { provider, config });
      failures = 0;
      view = { ...(polled.raw || {}), state: polled.state, ci: polled.ci };
      lastView = view;
    } catch (e) {
      failures++;
      log(`poll failed (${failures}/10): ${e.message || e}`);
      if (failures >= 10) {
        return finish('waiting-human', 'waiting-human', `could not poll PR: ${String(e.message || e).slice(0, 200)}`, {
          handoff: createHandoff({
            decision: 'Check the PR and provider credentials, then decide whether to retry: the chaperone could not read the PR after repeated poll failures.',
            responder: defaultResponder(lastView),
            requestedBy: agentLabel(agentIdentity) || 'chaperone',
          }),
        });
      }
      await sleep(intervalMs);
      continue;
    }
    let reviews = [];
    let comments = [];
    try { const r = await provider.listReviews?.(repo, pr, { config }); if (Array.isArray(r)) reviews = r; } catch {}
    try { const c = await provider.listComments?.(repo, pr, { config }); if (Array.isArray(c)) comments = c; } catch {}
    let step = decideChaperoneStep({ view, reviews, comments, handledCommentIds, handledReviewIds, rounds, maxRounds });
    // a green-looking PR can still be refused at merge because its branch
    // reverts target commits — probe only when nothing else blocks, then hand
    // it to the stale-base repair (same path as the rail's Repair branch)
    if (step.action === 'done' && step.reason === 'ready' && normalizePrState(view.state) === 'OPEN') {
      const staleBase = await probeStaleBase(view);
      if (staleBase && staleBase.ok === false) {
        step = decideChaperoneStep({ view, reviews, comments, handledCommentIds, handledReviewIds, rounds, maxRounds, staleBase });
        if (step.action === 'stale-base') log(`stale base: ${(step.files || []).join(', ') || 'branch reverts target'}`);
      }
    }
    log(`step=${step.action}${step.reason ? ` (${step.reason})` : ''}${step.kind ? ` ${step.kind}` : ''} rounds=${rounds}/${maxRounds}`);
    if (step.action === 'checks') {
      const failing = Array.isArray(step.failingChecks) ? step.failingChecks : [];
      const patterns = Array.isArray(chaperoneCfg.flakyChecks) ? chaperoneCfg.flakyChecks : [];
      const matched = [...new Set(failing.map((c) => c.name).filter((n) => !flakyRetried.includes(n) && patterns.some((p) => flakyCheckMatches(p, n))))];
      if (matched.length) {
        flakyRetried = [...flakyRetried, ...matched];
        persist();
        try {
          await rerunChecks();
          log(`flaky checks matched (${matched.join(', ')}) — reran checks once`);
          await sleep(intervalMs);
          continue;
        } catch (e) {
          log(`flaky rerun failed: ${e.message || e} — continuing with checks autofix`);
        }
      }
    }
    if (step.action === 'done') {
      const reason = step.reason || 'ready';
      if (reason === 'ready') { try { await notify({ title: 'chaperone ready', message: `${repo}#${pr} is green — ready to merge`, repo, pr }); } catch {} }
      return finish('done', 'done', reason);
    }
    if (step.action === 'needs-human') {
      const handoff = createHandoff({
        decision: step.handoff?.decision || step.reason,
        responder: step.handoff?.responder || defaultResponder(lastView),
        requestedBy: agentLabel(agentIdentity) || 'chaperone',
      });
      try { await notify({ title: 'chaperone waiting on human', message: `${repo}#${pr}: ${agentLabel(agentIdentity) || 'chaperone'} waiting on ${handoff.responder} — ${handoff.decision}`, repo, pr }); } catch {}
      return finish('waiting-human', 'waiting-human', step.reason, { handoff });
    }
    if (step.action === 'wait') { await sleep(intervalMs); continue; }
    if (step.action === 'conflict' || step.action === 'checks' || step.action === 'stale-base') {
      rounds++;
      persist();
      try {
        await doAutofixRound({ repo, pr, view, step, provider, config, log, sleep, deps });
      } catch (e) {
        log(`${step.action} autofix failed: ${e.message || e}`);
      }
      continue;
    }
    if (step.action === 'agent') {
      rounds++;
      if (step.kind === 'review') {
        for (const r of step.reviews || []) handledReviewIds.push(reviewKey(r));
        handledReviewIds.push('decision:CHANGES_REQUESTED');
      } else {
        for (const c of step.comments || []) handledCommentIds.push(String(c.id));
      }
      persist();
      const runAgent = deps.runAgent || runChaperoneAgent;
      let result;
      try {
        result = await runAgent({ repo, pr, view, kind: step.kind, reviews: step.reviews || [], comments: step.comments || [], config, logPath: getTaskLogPath(taskId), log, timeoutMs: Math.min(timeoutMs, 15 * 60 * 1000) });
      } catch (e) {
        result = { ok: false, error: e.message || String(e) };
      }
      log(`chaperone agent ${result?.ok ? 'done' : `failed: ${result?.error || result?.exitCode || 'unknown'}`}`);
      persist();
      await sleep(2000);
      continue;
    }
    return finish('failed', 'failed', `unknown chaperone step ${step.action}`);
  }
}

async function spawnChaperoneRunner(taskId) {
  const runPath = path.join(__dirname, 'tasks', 'run.mjs');
  const child = spawnLogged(process.execPath, [runPath, taskId], { detached: true, stdio: 'ignore' });
  try { child.unref(); } catch {}
  return child.pid;
}

export async function startChaperoneTask({ repo, pr, maxRounds, trigger = 'manual', sweepSig = null, timeoutMs, intervalMs } = {}, opts = {}) {
  const config = opts.config || ensureDefaultConfig();
  const repoCfg = config.repos?.[repo];
  if (repoCfg?.enabled === false) throw makeTimeoutError(`repo ${repo} is disabled`);
  const st = getChaperoneConfig(repo, config);
  const cap = Number(maxRounds) > 0 ? Math.min(10, Math.floor(Number(maxRounds))) : st.maxRounds;
  const active = listTasks().find(t => isChaperoneTaskActive(t) && t.repo === repo && String(t.pr) === String(pr));
  if (active) return { ok: true, alreadyRunning: true, taskId: active.id, task: active };
  const { id, job } = createTask('chaperone', {
    repo, pr: String(pr), rounds: 0, maxRounds: cap, handledCommentIds: [], handledReviewIds: [], trigger, sweepSig,
    ...(Number(timeoutMs) > 0 ? { timeoutMs: Number(timeoutMs) } : {}),
    ...(Number(intervalMs) > 0 ? { intervalMs: Number(intervalMs) } : {}),
  });
  const agent = taskAgentIdentity(repo, config);
  writeTask(id, { agent });
  job.agent = agent;
  const spawnFn = opts.spawnRunner || spawnChaperoneRunner;
  try { await spawnFn(id); } catch (e) {
    writeTask(id, { status: 'failed', endedAt: new Date().toISOString(), reason: `runner spawn failed: ${e.message || e}` });
    throw e;
  }
  return { ok: true, taskId: id, task: job };
}

export async function stopChaperoneTask({ repo = null, pr = null, taskId = null } = {}, opts = {}) {
  const tasks = (opts.listTasks || listTasks)();
  const target = tasks.find(t => {
    if (t.type !== 'chaperone' || !isChaperoneTaskActive(t)) return false;
    if (taskId) return t.id === taskId;
    return t.repo === repo && String(t.pr) === String(pr);
  });
  if (!target) return { ok: true, stopped: false };
  const { killTask } = await import('./tasks/store.mjs');
  const r = killTask(target.id);
  return { ...r, taskId: target.id, stopped: r.ok !== false };
}

export async function sweepChaperones(opts = {}) {
  const config = opts.config || ensureDefaultConfig();
  const loadOverview = opts.loadOverview || (async () => (await import('./state.mjs')).loadOverview());
  let overview = null;
  try { overview = await loadOverview(); } catch {}
  if (!overview || !Array.isArray(overview.repos)) return { ok: true, started: [] };
  const tasks = (opts.listTasks || listTasks)();
  const gateFn = opts.staleBaseGate || (await import('./git/stale-base.mjs')).staleBaseGate;
  const started = [];
  for (const r of overview.repos) {
    const repo = r?.repo;
    if (!repo) continue;
    if (config.repos?.[repo]?.enabled === false) continue;
    if (!getChaperoneConfig(repo, config).enabled) continue;
    let repoPath;
    let repoPathDone = false;
    for (const pr of (r.openPRs || [])) {
      if (!pr || normalizePrState(pr.state) !== 'OPEN' || pr.isDraft) continue;
      const num = pr.number ?? pr.id;
      if (num == null) continue;
      const sig = `${pr.updatedAt || ''}:${pr.ci || ''}:${pr.mergeable || ''}:${pr.reviewDecision || ''}`;
      const forPr = tasks.filter(t => t.type === 'chaperone' && t.repo === repo && String(t.pr) === String(num));
      if (forPr.some(isChaperoneTaskActive)) continue;
      // A dead/failed task shouldn't wedge the sweep for this PR forever.
      if (forPr.some(t => t.payload?.sweepSig === sig && ['done', 'waiting-human', 'needs-human', 'cancelled', 'failed'].includes(t.status))) continue;
      let { blockers } = classifyBlockers({ ...pr, state: 'OPEN' }, {});
      // a PR with no view blockers can still be refused at merge because the
      // branch reverts target commits — check the stale-base gate too
      if (!blockers.length) {
        try {
          if (!repoPathDone) {
            repoPathDone = true;
            repoPath = await resolveMainRepoPath(repo, config);
          }
          const gate = await gateFn({ repo, pr: num, base: pr.baseRefName, head: pr.headRefName, config, repoPath });
          if (gate && gate.ok === false) blockers = classifyBlockers({ ...pr, state: 'OPEN' }, { staleBase: gate }).blockers;
        } catch {}
      }
      if (!blockers.length) continue;
      try {
        const res = await startChaperoneTask({ repo, pr: String(num), trigger: 'sweep', sweepSig: sig }, { ...opts, config });
        if (res?.taskId) started.push(res.taskId);
      } catch {}
    }
  }
  return { ok: true, started };
}
