import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

export async function detailReposList() {
  const { stdout } = await execFileAsync('detail', ['repos', 'list', '--format', 'json'], { maxBuffer: 10 * 1024 * 1024 });
  const data = JSON.parse(stdout);
  return data.items || data.repos || data;
}

export async function detailBugsList(repoFullName) {
  const { stdout } = await execFileAsync('detail', ['bugs', 'list', repoFullName, '--status', 'pending', '--sort', 'priority', '--format', 'json', '--all'], { maxBuffer: 10 * 1024 * 1024 });
  const data = JSON.parse(stdout);
  const items = data.items || [];
  return items.map(b => ({ ...b, repo: repoFullName }));
}

export async function detailBugShow(bugId) {
  const { stdout } = await execFileAsync('detail', ['bugs', 'show', bugId, '--format', 'json'], { maxBuffer: 10 * 1024 * 1024 });
  return JSON.parse(stdout);
}

export async function detailBugsClose(bugId, state = 'resolved', opts = {}) {
  const args = ['bugs', 'close', bugId, '--state', state];
  if (opts.dryRun) return { dryRun: true, cmd: `detail ${args.join(' ')}` };
  const { stdout, stderr } = await execFileAsync('detail', args, { maxBuffer: 5 * 1024 * 1024 });
  return { stdout, stderr };
}

export function parseBugIdFromBody(body) {
  if (!body) return null;
  const m = body.match(/bug_[0-9a-f-]{8,}/i);
  return m ? m[0] : null;
}

export function parseLinkedIssueIds(bug) {
  if (!bug?.linkedIssues) return [];
  return bug.linkedIssues.map(li => li.issueId?.replace(/^#/, '')).filter(Boolean);
}

export function extractPrLinksFromBugBody(body) {
  if (!body) return { bugId: null, issueIds: [] };
  const bugId = parseBugIdFromBody(body);
  const issueIds = [...body.matchAll(/Closes\s+#(\d+)/gi)].map(m => m[1]);
  return { bugId, issueIds };
}

export const detailProvider = {
  name: 'detail',
  async listRepos() {
    return detailReposList();
  },
  async listBugs(repo) {
    return detailBugsList(repo);
  },
  async getBug(bugId) {
    return detailBugShow(bugId);
  },
  async closeBug(bugId, state, opts) {
    return detailBugsClose(bugId, state, opts);
  },
  parseBugId: parseBugIdFromBody,
  parseLinkedIssueIds,
};
