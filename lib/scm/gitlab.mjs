import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

function deriveCiFromGitlab(pipelines) {
  if (!pipelines || pipelines.length === 0) return 'unknown';
  const statuses = pipelines.map(p => String(p.status || p.conclusion || '').toUpperCase());
  if (statuses.some(s => s === 'FAILED' || s === 'FAILURE' || s === 'ERROR')) return 'fail';
  if (statuses.some(s => s === 'RUNNING' || s === 'PENDING' || s === 'CREATED' || s === 'WAITING')) return 'pending';
  if (statuses.every(s => s === 'SUCCESS' || s === 'PASSED' || s === 'SKIPPED' || s === 'NEUTRAL' || s === 'MANUAL')) return 'pass';
  return 'pending';
}

export function deriveCi(rollup) {
  return deriveCiFromGitlab(rollup);
}

export function extractBugId(body) {
  if (!body) return null;
  let m = body.match(/bug_[0-9a-f-]{8,}/i);
  if (m) return m[0];
  m = body.match(/scan-[a-z0-9-]+/i) || body.match(/gh-\d+/i);
  return m ? m[0] : null;
}

export function extractLinkedIssueIds(body) {
  if (!body) return [];
  return [...body.matchAll(/Closes\s+#(\d+)/gi)].map(m => m[1]);
}

export async function glabMrList(repoFullName) {
  try {
    const { stdout } = await execFileAsync('glab', ['mr', 'list', '--repo', repoFullName, '--all', '--output', 'json'], { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    const mrs = JSON.parse(stdout);
    const arr = Array.isArray(mrs) ? mrs : (mrs.data || []);
    return arr.map(mr => ({
      number: mr.iid || mr.number || mr.id,
      title: mr.title || '',
      headRefName: mr.source_branch || mr.sourceBranch || '',
      branch: mr.source_branch || mr.sourceBranch || '',
      body: mr.description || mr.body || '',
      state: String(mr.state || '').toUpperCase(),
      url: mr.web_url || mr.webUrl || mr.url || '',
      statusCheckRollup: mr.pipelines || mr.pipeline || [],
      ci: deriveCiFromGitlab(mr.pipelines || mr.pipeline || []),
      detailBugId: extractBugId(mr.description || mr.body || ''),
      _raw: mr,
    }));
  } catch (e) {
    // glab not installed or repo not gitlab — surface actionable error
    if (e.code === 'ENOENT' || /not found/i.test(e.message)) {
      throw new Error(`gitlab provider requires glab CLI (https://gitlab.com/gitlab-org/cli) — not found on PATH; install glab or set scm to github for this repo`);
    }
    throw e;
  }
}

export async function glabMrView(repoFullName, mrNumber) {
  const { stdout } = await execFileAsync('glab', ['mr', 'view', String(mrNumber), '--repo', repoFullName, '--output', 'json'], { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
  return JSON.parse(stdout);
}

export async function glabMrMerge(repoFullName, mrNumber, strategy = 'squash', opts = {}) {
  // glab mr merge <id> --squash / --rebase / default merge
  const flag = strategy === 'rebase' ? '--rebase' : strategy === 'merge' ? '--merge' : '--squash';
  const args = ['mr', 'merge', String(mrNumber), '--repo', repoFullName, flag];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  const { stdout, stderr } = await execFileAsync('glab', args, { maxBuffer: 5 * 1024 * 1024, timeout: 30000 });
  return { stdout, stderr };
}

export async function glabIssueClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `glab ${args.join(' ')}` };
  const { stdout } = await execFileAsync('glab', args, { maxBuffer: 5 * 1024 * 1024 });
  return { stdout, closed: true };
}

export const gitlabProvider = {
  name: 'gitlab',
  hosts: ['gitlab.com'],
  listPRs: glabMrList,
  getPR: glabMrView,
  mergePR: glabMrMerge,
  closeIssue: glabIssueClose,
  deriveCi,
  extractBugId,
  extractLinkedIssueIds,
};
