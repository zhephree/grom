import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export function deriveCi(statuses) {
  if (!statuses || statuses.length === 0) return 'unknown';
  const states = statuses.map(s => String(s.state || s.conclusion || s.status || '').toUpperCase());
  if (states.some(s => s === 'FAILED' || s === 'FAILURE' || s === 'ERROR')) return 'fail';
  if (states.some(s => s === 'PENDING' || s === 'IN_PROGRESS' || s === 'QUEUED' || s === 'WAITING')) return 'pending';
  if (states.every(s => s === 'SUCCESS' || s === 'SUCCESSFUL' || s === 'SKIPPED' || s === 'NEUTRAL')) return 'pass';
  return 'pending';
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

// Bitbucket Cloud: use `bb` CLI if available, else fall back to `gh`? For now require `bb` or `git` + API.
// We wrap `bb pr list` similar to glab; if `bb` missing, give actionable error.
// Bitbucket Cloud API could also be used via curl, but CLI is simpler for open-source.

export async function bbPrList(repoFullName) {
  // Try `bb` first (https://bitbucket.org/blog/announcing-the-bitbucket-cli)
  try {
    const { stdout } = await execFileAsync('bb', ['pr', 'list', '--repo', repoFullName, '--format', 'json'], { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    const prs = JSON.parse(stdout);
    const arr = Array.isArray(prs) ? prs : (prs.values || prs.data || []);
    return arr.map(pr => ({
      number: pr.id || pr.number,
      title: pr.title || '',
      headRefName: pr.source?.branch?.name || pr.source_branch || '',
      branch: pr.source?.branch?.name || pr.source_branch || '',
      body: pr.description || pr.body || '',
      state: String(pr.state || '').toUpperCase(),
      url: pr.links?.html?.href || pr.url || '',
      statusCheckRollup: pr.buildStatuses || [],
      ci: deriveCi(pr.buildStatuses || []),
      detailBugId: extractBugId(pr.description || pr.body || ''),
      _raw: pr,
    }));
  } catch (e) {
    if (e.code === 'ENOENT' || /not found/i.test(e.message)) {
      throw new Error(`bitbucket provider requires bb CLI (https://support.atlassian.com/bitbucket-cloud/docs/managing-commands/) or configure scm to github/gitlab for this repo; bb not found on PATH`);
    }
    // If bb exists but repo not bitbucket, surface original error with hint
    throw new Error(`bitbucket pr list failed for ${repoFullName}: ${e.message} — ensure bb is authenticated (bb auth login) and repo is on bitbucket.org`);
  }
}

export async function bbPrView(repoFullName, prNumber) {
  const { stdout } = await execFileAsync('bb', ['pr', 'view', String(prNumber), '--repo', repoFullName, '--format', 'json'], { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
  return JSON.parse(stdout);
}

export async function bbPrMerge(repoFullName, prNumber, strategy = 'squash', opts = {}) {
  const flag = strategy === 'rebase' ? '--rebase' : strategy === 'merge' ? '--merge' : '--squash';
  const args = ['pr', 'merge', String(prNumber), '--repo', repoFullName, flag];
  if (opts.dryRun) return { dryRun: true, cmd: `bb ${args.join(' ')}` };
  const { stdout, stderr } = await execFileAsync('bb', args, { maxBuffer: 5 * 1024 * 1024, timeout: 30000 });
  return { stdout, stderr };
}

export async function bbIssueClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `bb ${args.join(' ')}` };
  const { stdout } = await execFileAsync('bb', args, { maxBuffer: 5 * 1024 * 1024 });
  return { stdout, closed: true };
}

export const bitbucketProvider = {
  name: 'bitbucket',
  hosts: ['bitbucket.org'],
  listPRs: bbPrList,
  getPR: bbPrView,
  mergePR: bbPrMerge,
  closeIssue: bbIssueClose,
  deriveCi,
  extractBugId,
  extractLinkedIssueIds,
};
