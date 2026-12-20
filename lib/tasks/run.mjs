// Shared background runner — one detached child per task:
//   node lib/tasks/run.mjs <uuid>
// Owns the loop/signal/log plumbing; per-type work dispatches through the
// same handlers the blocking server routes use (handlers/merge.mjs,
// handlers/close.mjs), so background and blocking behave identically.
import fs from 'node:fs';
import { getTaskJobPath, writeTask, appendTaskLog } from './store.mjs';
import { runWithShellContext } from '../exec.mjs';

const id = process.argv[2];
if (!id) { console.error('Usage: node run.mjs <taskId>'); process.exit(1); }

function readJob() {
  return JSON.parse(fs.readFileSync(getTaskJobPath(id), 'utf8'));
}

let cancelling = false;
let state = { items: [], progress: null, total: 0 };

function markCancelled(reason) {
  if (cancelling) return;
  cancelling = true;
  try {
    const job = readJob();
    const doneCount = state.items.length;
    const remaining = Math.max(0, state.total - doneCount);
    const skipped = [];
    const queue = job.payload?.merges || job.payload?.items || [];
    for (let i = doneCount; i < doneCount + remaining; i++) {
      const q = queue[i];
      if (q) skipped.push({ repo: q.repo || job.payload?.repo || null, pr: q.pr != null ? String(q.pr) : (job.payload?.pr || null), ...(q.bugId || q.id ? { bugId: String(q.bugId || q.id) } : {}), status: 'skipped', error: 'cancelled' });
    }
    appendTaskLog(id, `[cancelled ${new Date().toISOString()}] ${reason} — ${doneCount} done, ${remaining} skipped\n`);
    writeTask(id, {
      status: 'cancelled',
      endedAt: new Date().toISOString(),
      reason: reason || 'killed by user',
      items: [...state.items, ...skipped],
      progress: { ...(state.progress || {}), done: doneCount + remaining },
    });
  } catch {}
  process.exit(0);
}

process.on('SIGTERM', () => markCancelled('SIGTERM'));
process.on('SIGINT', () => markCancelled('SIGINT'));

function log(line) {
  appendTaskLog(id, line + '\n');
}

async function record(item, ok) {
  state.items.push(item);
  const p = state.progress;
  p.done += 1;
  if (ok) p.succeeded += 1; else p.failed += 1;
  writeTask(id, { progress: { ...p }, items: [...state.items] });
}

async function runBulkMerge(job) {
  const { attemptSingleMerge, autoCloseLinkedBug } = await import('./handlers/merge.mjs');
  const merges = job.payload.merges || [];
  state.total = merges.length;
  state.progress = { total: merges.length, done: 0, succeeded: 0, failed: 0 };
  writeTask(id, { status: 'running', pid: process.pid, progress: { ...state.progress } });
  for (let i = 0; i < merges.length; i++) {
    if (cancelling) return;
    const m = merges[i];
    writeTask(id, { progress: { ...state.progress, current: { repo: m.repo, pr: String(m.pr) } } });
    state.progress.current = { repo: m.repo, pr: String(m.pr) };
    log(`[${i + 1}/${merges.length}] merging ${m.repo}#${m.pr}…`);
    try {
      const r = await attemptSingleMerge({ repo: m.repo, pr: String(m.pr), strategy: m.strategy, force: !!m.force, deleteBranch: !!m.deleteBranch, allowDeleteParentBranch: !!m.allowDeleteParentBranch, auto: !!m.auto, staleBaseReason: m.staleBaseReason || undefined });
      let extra = {};
      if (r.ok && !r.autoQueued) {
        try {
          const { autoCleanupAfterMerge } = await import('./handlers/merge.mjs');
          const auto = await autoCloseLinkedBug({ repo: m.repo, pr: String(m.pr) });
          if (auto?.linkedBugId) {
            extra = { linkedBugId: auto.linkedBugId, closeResult: auto.closeResult };
            log(`[${i + 1}/${merges.length}] ${m.repo}#${m.pr} auto-closed ${auto.linkedBugId} ✓`);
            const cleanup = await autoCleanupAfterMerge({ repo: m.repo, bugId: auto.linkedBugId });
            if (cleanup?.removed) log(`[${i + 1}/${merges.length}] worktree cleaned ✓`);
          }
          else if (auto?.closeWarning) extra = { closeWarning: auto.closeWarning };
        } catch {}
      }
      if (r.ok && r.autoQueued) extra.autoQueued = true;
      const item = r.ok
        ? { repo: m.repo, pr: String(m.pr), status: 'done', ...(r.warning ? { warning: r.warning } : {}), ...extra }
        : { repo: m.repo, pr: String(m.pr), status: 'failed', error: r.error || 'merge failed', ...(r.mergeable ? { mergeable: r.mergeable } : {}), ...(r.ci ? { ci: r.ci } : {}), ...(r.state ? { state: r.state } : {}) };
      log(`[${i + 1}/${merges.length}] ${m.repo}#${m.pr} ${r.ok ? 'merged ✓' : 'FAILED: ' + (r.error || 'merge failed')}`);
      await record(item, r.ok);
    } catch (e) {
      const item = { repo: m.repo, pr: String(m.pr), status: 'failed', error: e.message || String(e) };
      log(`[${i + 1}/${merges.length}] ${m.repo}#${m.pr} FAILED: ${item.error}`);
      await record(item, false);
    }
  }
  // optional "deploy once they're all done": one deploy per repo that merged,
  // after the whole batch settled (never per PR).
  if (job.payload.deploy) {
    const mergedRepos = [...new Set(state.items.filter((i) => i.status === 'done' && !i.autoQueued && i.repo).map((i) => i.repo))];
    if (!mergedRepos.length) {
      log('deploy requested but nothing merged — skipped');
    } else {
      log(`deploying ${mergedRepos.join(', ')} once merges finish…`);
      const { ensureDefaultConfig } = await import('../config.mjs');
      const { deployMergedRepos } = await import('../deploy.mjs');
      const dep = await deployMergedRepos(
        mergedRepos.map((repo) => ({ repo, merged: true })),
        ensureDefaultConfig(),
        { onData: (chunk) => appendTaskLog(id, chunk) },
      );
      for (const r of dep.results) {
        log(`deploy ${r.repo}${r.env ? ` [${r.env}]` : ''}: ${r.ok ? 'done ✓' : 'FAILED ' + (r.error || r.skipped || 'failed')}`);
      }
      writeTask(id, { result: { deploy: dep } });
    }
  }
}

async function runBulkClose(job) {
  const { attemptPrAction } = await import('./handlers/close.mjs');
  const items = job.payload.items || [];
  state.total = items.length;
  state.progress = { total: items.length, done: 0, succeeded: 0, failed: 0 };
  writeTask(id, { status: 'running', pid: process.pid, progress: { ...state.progress } });
  for (let i = 0; i < items.length; i++) {
    if (cancelling) return;
    const m = items[i];
    writeTask(id, { progress: { ...state.progress, current: { repo: m.repo, pr: String(m.pr) } } });
    state.progress.current = { repo: m.repo, pr: String(m.pr) };
    log(`[${i + 1}/${items.length}] closing ${m.repo}#${m.pr}…`);
    try {
      await attemptPrAction({ repo: m.repo, pr: String(m.pr), action: 'close', opts: { comment: m.comment || null, deleteBranch: !!m.deleteBranch, closeLinkedIssue: !!m.closeLinkedIssue, closeState: m.closeState || 'dismissed' } });
      const item = { repo: m.repo, pr: String(m.pr), status: 'done' };
      log(`[${i + 1}/${items.length}] ${m.repo}#${m.pr} closed ✓`);
      await record(item, true);
    } catch (e) {
      const item = { repo: m.repo, pr: String(m.pr), status: 'failed', error: e.message || String(e), ...(e.code ? { code: e.code } : {}) };
      log(`[${i + 1}/${items.length}] ${m.repo}#${m.pr} FAILED: ${item.error}`);
      await record(item, false);
    }
  }
}

async function runSingleMerge(job) {
  const { attemptSingleMerge, autoCloseLinkedBug } = await import('./handlers/merge.mjs');
  const p = job.payload;
  state.total = 1;
  state.progress = { total: 1, done: 0, succeeded: 0, failed: 0, current: { repo: p.repo, pr: String(p.pr) } };
  writeTask(id, { status: 'running', pid: process.pid, repo: p.repo, pr: String(p.pr), progress: { ...state.progress } });
  log(`merging ${p.repo}#${p.pr}…`);
  const r = await attemptSingleMerge({ repo: p.repo, pr: String(p.pr), strategy: p.strategy, force: !!p.force, deleteBranch: !!p.deleteBranch, allowDeleteParentBranch: !!p.allowDeleteParentBranch, auto: !!p.auto, staleBaseReason: p.staleBaseReason || undefined });
  if (r.ok && !r.autoQueued) {
    try {
      const { autoCleanupAfterMerge } = await import('./handlers/merge.mjs');
      const auto = await autoCloseLinkedBug({ repo: p.repo, pr: String(p.pr) });
      if (auto?.linkedBugId) {
        r.linkedBugId = auto.linkedBugId; r.closeResult = auto.closeResult; log(`auto-closed ${auto.linkedBugId} ✓`);
        const cleanup = await autoCleanupAfterMerge({ repo: p.repo, bugId: auto.linkedBugId });
        if (cleanup?.removed) log(`worktree cleaned ✓`);
      }
      else if (auto?.closeWarning) { r.closeWarning = auto.closeWarning; log(`auto-close warning: ${auto.closeWarning}`); }
    } catch {}
  }
  if (r.ok && r.autoQueued) log(`${p.repo}#${p.pr} auto-merge queued — waiting for checks ✓`);
  if (r.ok && !r.autoQueued && p.deploy) {
    log(`deploying ${p.repo} …`);
    const { ensureDefaultConfig } = await import('../config.mjs');
    const { deployMergedRepos } = await import('../deploy.mjs');
    const dep = await deployMergedRepos([{ repo: p.repo, merged: true }], ensureDefaultConfig(), { onData: (chunk) => appendTaskLog(id, chunk) });
    r.deploy = dep;
    for (const d of dep.results) log(`deploy ${p.repo}${d.env ? ` [${d.env}]` : ''}: ${d.ok ? 'done ✓' : 'FAILED ' + (d.error || d.skipped || 'failed')}`);
  }
  const item = r.ok
    ? { repo: p.repo, pr: String(p.pr), status: 'done', ...(r.warning ? { warning: r.warning } : {}), ...(r.autoQueued ? { autoQueued: true } : {}), ...(r.linkedBugId ? { linkedBugId: r.linkedBugId, closeResult: r.closeResult } : {}), ...(r.closeWarning ? { closeWarning: r.closeWarning } : {}) }
    : { repo: p.repo, pr: String(p.pr), status: 'failed', error: r.error || 'merge failed', ...(r.mergeable ? { mergeable: r.mergeable } : {}), ...(r.ci ? { ci: r.ci } : {}), ...(r.state ? { state: r.state } : {}) };
  log(`${p.repo}#${p.pr} ${r.ok ? 'merged ✓' : 'FAILED: ' + (r.error || 'merge failed')}`);
  await record(item, r.ok);
  if (!r.ok) throw Object.assign(new Error(r.error || 'merge failed'), { taskFailed: true, result: r });
  return r;
}

async function runBulkBugClose(job) {
  const { closeBugAndIssues, pruneClosedBugFromCache } = await import('../close.mjs');
  const items = job.payload.items || [];
  state.total = items.length;
  state.progress = { total: items.length, done: 0, succeeded: 0, failed: 0 };
  writeTask(id, { status: 'running', pid: process.pid, progress: { ...state.progress } });
  for (let i = 0; i < items.length; i++) {
    if (cancelling) return;
    const m = items[i];
    writeTask(id, { progress: { ...state.progress, current: { repo: m.repo, bugId: m.bugId } } });
    state.progress.current = { repo: m.repo, bugId: m.bugId };
    log(`[${i + 1}/${items.length}] closing ${m.bugId}…`);
    try {
      const r = await closeBugAndIssues(m.bugId, m.closeState || 'resolved', { repo: m.repo || undefined, comment: m.comment || undefined, deleteBranch: m.deleteBranch || undefined, branch: m.branch || undefined });
      try { await pruneClosedBugFromCache(m.bugId); } catch {}
      const alreadyClosed = !!(r.detailResult?.alreadyClosed || r.githubResult?.alreadyClosed || r.gitlabResult?.alreadyClosed || r.forgejoResult?.alreadyClosed);
      const item = { bugId: m.bugId, repo: r.bugRepo || m.repo || null, status: 'done', ...(alreadyClosed ? { alreadyClosed: true } : {}), ...(r.warning ? { warning: r.warning } : {}) };
      log(`[${i + 1}/${items.length}] ${m.bugId} closed ✓${alreadyClosed ? ' (already closed)' : ''}`);
      await record(item, true);
    } catch (e) {
      const item = { bugId: m.bugId, repo: m.repo || null, status: 'failed', error: e.message || String(e), ...(e.code ? { code: e.code } : {}) };
      log(`[${i + 1}/${items.length}] ${m.bugId} FAILED: ${item.error}`);
      await record(item, false);
    }
  }
}

async function runBulkBugReopen(job) {
  const { reopenBugAndIssues } = await import('../close.mjs');
  const items = job.payload.items || [];
  state.total = items.length;
  state.progress = { total: items.length, done: 0, succeeded: 0, failed: 0 };
  writeTask(id, { status: 'running', pid: process.pid, progress: { ...state.progress } });
  for (let i = 0; i < items.length; i++) {
    if (cancelling) return;
    const m = items[i];
    writeTask(id, { progress: { ...state.progress, current: { repo: m.repo, bugId: m.bugId } } });
    state.progress.current = { repo: m.repo, bugId: m.bugId };
    log(`[${i + 1}/${items.length}] reopening ${m.bugId}…`);
    try {
      const r = await reopenBugAndIssues(m.bugId, { repo: m.repo || undefined, comment: m.comment || undefined });
      const item = { bugId: m.bugId, repo: r.bugRepo || m.repo || null, status: 'done', ...(r.alreadyOpen ? { alreadyOpen: true } : {}) };
      log(`[${i + 1}/${items.length}] ${m.bugId} reopened ✓${r.alreadyOpen ? ' (already open)' : ''}`);
      await record(item, true);
    } catch (e) {
      const item = { bugId: m.bugId, repo: m.repo || null, status: 'failed', error: e.message || String(e), ...(e.code ? { code: e.code } : {}) };
      log(`[${i + 1}/${items.length}] ${m.bugId} FAILED: ${item.error}`);
      await record(item, false);
    }
  }
}

async function runBugClose(job) {
  const { closeBugAndIssues, pruneClosedBugFromCache } = await import('../close.mjs');
  const p = job.payload;
  state.total = 1;
  state.progress = { total: 1, done: 0, succeeded: 0, failed: 0, current: { bugId: p.bugId, repo: p.repo } };
  writeTask(id, { status: 'running', pid: process.pid, bugId: p.bugId, ...(p.repo ? { repo: p.repo } : {}), progress: { ...state.progress } });
  log(`closing ${p.bugId}…`);
  try {
    const r = await closeBugAndIssues(p.bugId, p.closeState || 'resolved', { repo: p.repo || undefined, comment: p.comment || undefined, deleteBranch: p.deleteBranch || undefined, branch: p.branch || undefined });
    try { await pruneClosedBugFromCache(p.bugId); } catch {}
    const alreadyClosed = !!(r.detailResult?.alreadyClosed || r.githubResult?.alreadyClosed || r.gitlabResult?.alreadyClosed || r.forgejoResult?.alreadyClosed);
    const item = { bugId: p.bugId, repo: r.bugRepo || p.repo || null, status: 'done', ...(alreadyClosed ? { alreadyClosed: true } : {}), ...(r.warning ? { warning: r.warning } : {}) };
    log(`${p.bugId} closed ✓${alreadyClosed ? ' (already closed)' : ''}`);
    await record(item, true);
    writeTask(id, { result: r });
  } catch (e) {
    const item = { bugId: p.bugId, repo: p.repo || null, status: 'failed', error: e.message || String(e) };
    log(`${p.bugId} FAILED: ${item.error}`);
    await record(item, false);
    throw Object.assign(new Error(e.message || String(e)), { taskFailed: true });
  }
}

async function runBugReopen(job) {
  const { reopenBugAndIssues } = await import('../close.mjs');
  const p = job.payload;
  state.total = 1;
  state.progress = { total: 1, done: 0, succeeded: 0, failed: 0, current: { bugId: p.bugId, repo: p.repo } };
  writeTask(id, { status: 'running', pid: process.pid, bugId: p.bugId, ...(p.repo ? { repo: p.repo } : {}), progress: { ...state.progress } });
  log(`reopening ${p.bugId}…`);
  try {
    const r = await reopenBugAndIssues(p.bugId, { repo: p.repo || undefined, comment: p.comment || undefined });
    const item = { bugId: p.bugId, repo: r.bugRepo || p.repo || null, status: 'done', ...(r.alreadyOpen ? { alreadyOpen: true } : {}) };
    log(`${p.bugId} reopened ✓${r.alreadyOpen ? ' (already open)' : ''}`);
    await record(item, true);
    writeTask(id, { result: r });
  } catch (e) {
    const item = { bugId: p.bugId, repo: p.repo || null, status: 'failed', error: e.message || String(e) };
    log(`${p.bugId} FAILED: ${item.error}`);
    await record(item, false);
    throw Object.assign(new Error(e.message || String(e)), { taskFailed: true });
  }
}

// Drains a bulk selection in queue order: start the next bug whenever a
// per-repo autofix slot frees. The selection lives on this task's payload,
// so closing the dashboard tab doesn't drop the rest of the batch.
async function runBatchAutofix(job) {
  const { listJobs, startAutofix } = await import('../autofix.mjs');
  const { selectAutofixCandidates } = await import('../autofix/batch.mjs');
  const p = job.payload || {};
  let items = [...(p.items || [])];
  state.total = items.length;
  state.progress = { total: items.length, done: 0, succeeded: 0, failed: 0 };
  writeTask(id, { status: 'running', pid: process.pid, progress: { ...state.progress } });
  log(`draining ${items.length} selected bugs, ${p.concurrency || 2} per repo…`);
  while (items.length && !cancelling) {
    const { picked, skipped } = selectAutofixCandidates({
      overview: { queue: items },
      jobs: listJobs(),
      selectedIds: items.map((b) => b.id),
      concurrency: p.concurrency,
    });
    // blocked / already-running never become startable — retire them so
    // the drain can finish. concurrency-cap ones wait for the next sweep.
    const drop = new Set(skipped.filter((s) => s.reason !== 'concurrency-cap').map((s) => String(s.bugId)));
    for (const bugId of drop) {
      const why = skipped.find((s) => String(s.bugId) === bugId)?.reason || 'skipped';
      const repo = items.find((b) => String(b.id) === bugId)?.repo || null;
      log(`skipping ${bugId} (${why})`);
      await record({ bugId, repo, status: 'skipped', error: why }, true);
    }
    if (drop.size) items = items.filter((b) => !drop.has(String(b.id)));
    for (const b of picked) {
      if (cancelling) return;
      state.progress.current = { repo: b.repo, bugId: b.id };
      writeTask(id, { progress: { ...state.progress } });
      log(`[${state.progress.done + 1}/${state.total}] starting autofix ${b.id} (${b.repo})…`);
      try {
        const r = await startAutofix(b.id, p.autonomy ? { autonomy: p.autonomy } : {});
        log(`[${state.progress.done + 1}/${state.total}] ${b.id} ${r.alreadyRunning ? 'already running' : 'started ✓'}`);
        await record({ bugId: b.id, repo: b.repo, status: 'done', ...(r.alreadyRunning ? { alreadyRunning: true } : {}) }, true);
      } catch (e) {
        log(`[${state.progress.done + 1}/${state.total}] ${b.id} FAILED: ${e.message || e}`);
        await record({ bugId: b.id, repo: b.repo, status: 'failed', error: e.message || String(e) }, false);
      }
      items = items.filter((x) => String(x.id) !== String(b.id));
    }
    if (items.length && !cancelling) await new Promise((r) => setTimeout(r, 3000));
  }
}

async function runDeploy(job) {
  const { ensureDefaultConfig, getEnvironments } = await import('../config.mjs');
  const { buildDeployCommands, mergeDeployResultIntoLastRun, runDeployStreaming } = await import('../deploy.mjs');
  const { mutateState } = await import('../state.mjs');
  const p = job.payload;
  const config = ensureDefaultConfig();
  const rawEnvs = p.envs ?? p.env ?? [];
  const wanted = [...new Set((Array.isArray(rawEnvs) ? rawEnvs.flatMap(v => String(v).split(',')) : String(rawEnvs).split(',')).map(s => s.trim()).filter(Boolean))];
  const configured = getEnvironments(p.repo, config);
  const envs = wanted.length ? wanted : (configured || [null]);
  for (const e of envs) {
    if (!buildDeployCommands(p.repo, config, e)) throw Object.assign(new Error(`No deploy configured for ${p.repo}${e ? ` environment "${e}"` : ''}`), { taskFailed: true });
  }
  state.total = envs.length;
  state.progress = { total: envs.length, done: 0, succeeded: 0, failed: 0, current: { repo: p.repo } };
  writeTask(id, { status: 'running', pid: process.pid, repo: p.repo, progress: { ...state.progress } });
  log(`deploying ${p.repo}${envs.some(Boolean) ? ` [${envs.filter(Boolean).join(', ')}]` : ''}…`);
  const results = {};
  try {
    for (const env of envs) {
      const info = buildDeployCommands(p.repo, config, env);
      log(`deploy ${p.repo}${env ? ` [${env}]` : ''}…`);
      try {
        const result = await runDeployStreaming(p.repo, config, {
          env,
          onData: (chunk) => appendTaskLog(id, env ? `[${env}] ${chunk}` : chunk),
        });
        log(`deploy ${p.repo}${env ? ` [${env}]` : ''} done ✓`);
        try { mutateState(draft => { mergeDeployResultIntoLastRun(draft, p.repo, env, { ok: true, deployType: info.type }); }); } catch {}
        results[env || 'default'] = { ok: true, stdout: (result.stdout || '').slice(-4000), stderr: (result.stderr || '').slice(-4000), code: result.code };
        state.progress.done++; state.progress.succeeded++;
      } catch (e) {
        try { mutateState(draft => { mergeDeployResultIntoLastRun(draft, p.repo, env, { ok: false, deployType: info.type, error: e.message }); }); } catch {}
        results[env || 'default'] = { ok: false, error: e.message };
        state.progress.done++; state.progress.failed++;
        throw Object.assign(new Error(e.message), { taskFailed: true, results });
      }
      writeTask(id, { progress: { ...state.progress } });
    }
    await record({ repo: p.repo, pr: null, status: 'done' }, true);
    writeTask(id, { result: { results } });
  } catch (e) {
    log(`deploy ${p.repo} FAILED: ${e.message}`);
    await record({ repo: p.repo, pr: null, status: 'failed', error: e.message }, false);
    if (!e.taskFailed) Object.assign(e, { taskFailed: true });
    if (!e.results) e.results = results;
    throw e;
  }
}

async function main() {
  const job = readJob();
  writeTask(id, { status: 'running', pid: process.pid, startedAt: job.startedAt || new Date().toISOString() });
  log(`[start ${new Date().toISOString()}] ${job.type} pid=${process.pid}`);
  if (job.type === 'bulk-merge') await runBulkMerge(job);
  else if (job.type === 'bulk-close') await runBulkClose(job);
  else if (job.type === 'bulk-bug-close') await runBulkBugClose(job);
  else if (job.type === 'bulk-bug-reopen') await runBulkBugReopen(job);
  else if (job.type === 'bug-close') await runBugClose(job);
  else if (job.type === 'bug-reopen') await runBugReopen(job);
  else if (job.type === 'merge') await runSingleMerge(job);
  else if (job.type === 'batch-autofix') await runBatchAutofix(job);
  else if (job.type === 'deploy') await runDeploy(job);
  else if (job.type === 'chaperone') {
    const { runChaperoneTask } = await import('../chaperone.mjs');
    await runChaperoneTask(id, job);
    process.exit(0);
  }
  else throw new Error(`unsupported background task type "${job.type}"`);
  if (cancelling) return;
  const final = readJob();
  const failed = final.progress?.failed || 0;
  const done = final.progress?.done || 0;
  writeTask(id, {
    status: 'done',
    endedAt: new Date().toISOString(),
    result: { ...(final.result || {}), summary: { total: final.progress?.total || 0, succeeded: final.progress?.succeeded || 0, failed } },
  });
  log(`[done ${new Date().toISOString()}] ${done} done · ${failed} failed`);
  // settle trigger for the autopilot deploy batch: this task is terminal now,
  // so tryDeployPending can run once the repo is quiet.
  try {
    const { sweepDeployPending } = await import('../deploy.mjs');
    await sweepDeployPending(null, {});
  } catch {}
  process.exit(0);
}

let _initialRepo = null;
try { _initialRepo = JSON.parse(fs.readFileSync(getTaskJobPath(id), 'utf8'))?.payload?.repo || null; } catch {}
runWithShellContext({ trigger: 'task', taskId: id, repo: _initialRepo }, () => main()).catch(e => {
  if (cancelling) return;
  try {
    if (e?.taskFailed) {
      writeTask(id, { status: 'failed', endedAt: new Date().toISOString(), reason: e.message });
    } else {
      appendTaskLog(id, `[error ${new Date().toISOString()}] ${e.message || e}\n`);
      writeTask(id, { status: 'failed', endedAt: new Date().toISOString(), reason: (e.message || String(e)).slice(0, 500) });
    }
  } catch {}
  process.exit(e?.taskFailed ? 0 : 1);
});
