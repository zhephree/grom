import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export async function ghPrList(repoFullName) {
  const { stdout } = await execFileAsync('gh', ['pr', 'list', '--repo', repoFullName, '--state', 'all', '--json', 'number,title,headRefName,body,statusCheckRollup,mergeable,reviewDecision,updatedAt,url,state,isDraft'], { maxBuffer: 10 * 1024 * 1024 });
  const prs = JSON.parse(stdout);
  return prs.map(pr => ({
    ...pr,
    branch: pr.headRefName,
    ci: deriveCi(pr.statusCheckRollup),
    detailBugId: extractBugId(pr.body)
  }));
}

export async function ghPrReady(repoFullName, prNumber) {
  const { stdout, stderr } = await execFileAsync('gh', ['pr', 'ready', String(prNumber), '--repo', repoFullName], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
  return { stdout, stderr };
}

export async function ghPrDiff(repoFullName, prNumber) {
  const { stdout } = await execFileAsync('gh', ['pr', 'diff', String(prNumber), '--repo', repoFullName], { maxBuffer: 20 * 1024 * 1024 });
  return stdout;
}

export async function ghPrView(repoFullName, prNumber) {
  const { stdout } = await execFileAsync('gh', ['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'number,title,body,headRefName,baseRefName,mergeable,reviewDecision,statusCheckRollup,url,state,isDraft'], { maxBuffer: 5 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function ghPrMerge(repoFullName, prNumber, strategy = 'squash', opts = {}) {
  const flag = strategy === 'merge' ? '--merge' : strategy === 'rebase' ? '--rebase' : '--squash';
  const args = ['pr', 'merge', String(prNumber), '--repo', repoFullName, flag];
  if (opts.deleteBranch) args.push('--delete-branch');
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const attempt = async () => execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024, timeout: 30000 });
  try {
    const { stdout, stderr } = await attempt();
    return { stdout, stderr };
  } catch (e) {
    const msg = e.stderr ? e.stderr.toString() : (e.message || '');
    const isStack = /part of a stack|asynchronous merge/i.test(msg);
    if (isStack) {
      try {
        return await ghPrMergeAsync(repoFullName, prNumber, strategy, opts);
      } catch (ae) {
        // if async fallback also failed, throw the more informative error
        const aMsg = ae.stderr ? ae.stderr.toString() : (ae.message || '');
        // prefer async error if it has detail, otherwise original
        if (aMsg && !/part of a stack/i.test(aMsg)) throw ae;
        throw e;
      }
    }
    if (/504|Unicorn|Gateway Timeout/i.test(msg)) {
      await new Promise(r=> setTimeout(r, 2500));
      try {
        const { stdout, stderr } = await attempt();
        return { stdout, stderr };
      } catch (e2) {
        e2.message = e2.message + ' (after 1 retry for 504)';
        throw e2;
      }
    }
    throw e;
  }
}

async function ghPrMergeAsync(repoFullName, prNumber, strategy = 'squash', opts = {}) {
  const mergeMethod = strategy === 'merge' ? 'merge' : strategy === 'rebase' ? 'rebase' : 'squash';
  const apiArgs = ['api', '--method', 'PUT', `repos/${repoFullName}/pulls/${prNumber}/merge-async`, '-f', `merge_method=${mergeMethod}`];
  let headRef = null;
  let prView = null;
  try {
    prView = await ghPrView(repoFullName, prNumber);
    headRef = prView.headRefName || null;
    if (prView.isDraft) {
      const err = new Error(`PR #${prNumber} is a draft — mark ready for review first (gh pr ready ${prNumber} --repo ${repoFullName})`);
      err.stderr = `PR is draft`;
      throw err;
    }
  } catch (e) {
    if (/is a draft/i.test(e.message || '')) throw e;
  }
  let stdout = '';
  let data = null;
  try {
    const res = await execFileAsync('gh', apiArgs, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
    stdout = res.stdout || '';
    try { data = JSON.parse(stdout); } catch {}
  } catch (e) {
    const out = (e.stdout || '').toString();
    const errStr = (e.stderr || '').toString();
    const combined = (out + '\n' + errStr).trim();
    // try to extract structured message from JSON in stdout
    let parsedMsg = null;
    try { const j = JSON.parse(out); if (j?.details?.message) parsedMsg = j.details.message; else if (j?.message) parsedMsg = j.message; } catch {}
    if (!parsedMsg) try { const je = JSON.parse(errStr); if (je?.details?.message) parsedMsg = je.details.message; else if (je?.message) parsedMsg = je.message; } catch {}
    const m = parsedMsg || combined || e.message || '';
    // 409 means already enqueued — treat as accepted, poll for completion
    if (/409|already.*(merge|enqueued)/i.test(combined) || /409|already.*(merge|enqueued)/i.test(m)) {
      try { data = JSON.parse(out || '{}'); } catch {}
      stdout = out || m;
    } else {
      if (parsedMsg && /draft/i.test(parsedMsg)) {
        const friendly = `PR #${prNumber} is a draft — mark ready for review first (gh pr ready ${prNumber} --repo ${repoFullName})`;
        const err2 = new Error(friendly);
        err2.stderr = friendly + (parsedMsg ? `: ${parsedMsg}` : '');
        err2.stdout = out;
        throw err2;
      }
      const friendly = parsedMsg ? `async merge failed: ${parsedMsg}` : `async merge failed: ${combined.slice(0, 800) || errStr.slice(0,800)}`;
      e.message = friendly;
      e.stderr = friendly;
      e.stdout = out;
      throw e;
    }
  }
  // poll for merged status — async merge runs in background (202) or queue
  for (let i = 0; i < 15; i++) {
    await new Promise(r => setTimeout(r, 2000));
    try {
      const prInfo = await ghPrView(repoFullName, prNumber);
      if (String(prInfo.state).toUpperCase() === 'MERGED') {
        if (opts.deleteBranch && headRef) {
          try { await execFileAsync('gh', ['api', '--method', 'DELETE', `repos/${repoFullName}/git/refs/heads/${headRef}`], { maxBuffer: 2 * 1024 * 1024, timeout: 10000 }); } catch {}
        }
        return { stdout: stdout || 'merged via async API (stack)', stderr: '', async: true, data };
      }
    } catch {}
  }
  // still pending after ~30s — return as accepted; caller/server will re-check via PR view
  return { stdout: stdout || 'merge-async accepted (polling timeout, still pending)', stderr: '', async: true, pending: true, data };
}

export async function ghIssueClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  try {
    const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024 });
    return { stdout, closed: true };
  } catch (e) {
    const msg = e.stderr?.toString() || e.message || '';
    if (/already closed/i.test(msg)) return { stdout: msg, closed: true, alreadyClosed: true };
    throw e;
  }
}

export async function ghIssueView(repoFullName, issueNumber) {
  const { stdout } = await execFileAsync('gh', ['issue', 'view', String(issueNumber), '--repo', repoFullName, '--json', 'number,title,state,url'], { maxBuffer: 5 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export function deriveCi(rollup) {
  if (!rollup || rollup.length === 0) return 'unknown';
  const states = rollup.map(r => (r.conclusion || r.state || '').toUpperCase());
  if (states.some(s => s === 'FAILURE' || s === 'FAILED' || s === 'ERROR' || s === 'TIMED_OUT' || s === 'STARTUP_FAILURE' || s === 'STALE' || s === 'CANCELLED')) return 'fail';
  if (states.some(s => s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING' || s === 'ACTION_REQUIRED')) return 'pending';
  if (states.every(s => s === 'SUCCESS' || s === 'SKIPPED' || s === 'NEUTRAL')) return 'pass';
  return 'pending';
}

export function extractBugId(body) {
  if (!body) return null;
  let m = body.match(/bug_[0-9a-f-]{8,}/i);
  if (m) return m[0];
  m = body.match(/scan-[a-z0-9-]+/i) || body.match(/gh-\d+/i);
  return m ? m[0] : null;
}

export function extractClosesIssueIds(body) {
  if (!body) return [];
  return [...body.matchAll(/Closes\s+#(\d+)/gi)].map(m => m[1]);
}

// Provider shape for the SCM abstraction — github is the reference implementation
export const githubProvider = {
  name: 'github',
  hosts: ['github.com'],
  listPRs: ghPrList,
  getPR: ghPrView,
  mergePR: ghPrMerge,
  readyPR: ghPrReady,
  closeIssue: ghIssueClose,
  viewIssue: ghIssueView,
  diffPR: ghPrDiff,
  deriveCi,
  extractBugId,
  extractLinkedIssueIds: extractClosesIssueIds,
};
