import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export async function ghPrList(repoFullName) {
  const { stdout } = await execFileAsync('gh', ['pr', 'list', '--repo', repoFullName, '--state', 'all', '--json', 'number,title,headRefName,body,statusCheckRollup,mergeable,reviewDecision,updatedAt,url,state'], { maxBuffer: 10 * 1024 * 1024 });
  const prs = JSON.parse(stdout);
  return prs.map(pr => ({
    ...pr,
    branch: pr.headRefName,
    ci: deriveCi(pr.statusCheckRollup),
    detailBugId: extractBugId(pr.body)
  }));
}

export async function ghPrDiff(repoFullName, prNumber) {
  const { stdout } = await execFileAsync('gh', ['pr', 'diff', String(prNumber), '--repo', repoFullName], { maxBuffer: 20 * 1024 * 1024 });
  return stdout;
}

export async function ghPrView(repoFullName, prNumber) {
  const { stdout } = await execFileAsync('gh', ['pr', 'view', String(prNumber), '--repo', repoFullName, '--json', 'number,title,body,headRefName,baseRefName,mergeable,reviewDecision,statusCheckRollup,url,state'], { maxBuffer: 5 * 1024 * 1024 });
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
  closeIssue: ghIssueClose,
  viewIssue: ghIssueView,
  diffPR: ghPrDiff,
  deriveCi,
  extractBugId,
  extractLinkedIssueIds: extractClosesIssueIds,
};
