import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);

const DEFAULT_PRIORITY_LABELS = {
  'p0': 'P1',
  'critical': 'P1',
  'priority:high': 'P1',
  'high': 'P1',
  'p1': 'P2',
  'priority:medium': 'P2',
  'medium': 'P2',
  'p2': 'P3',
  'priority:low': 'P3',
  'low': 'P3',
};

const PRIORITY_RANK = { P1: 0, P2: 1, P3: 2, none: 3 };

function derivePriorityFromLabels(labels, priorityLabels) {
  if (!labels || !labels.length) return 'none';
  const mapping = priorityLabels || DEFAULT_PRIORITY_LABELS;
  const labelNames = labels.map(l => (typeof l === 'string' ? l : l.name || '').toLowerCase());
  let best = 'none';
  let bestRank = PRIORITY_RANK['none'];
  for (const lbl of labelNames) {
    const prio = mapping[lbl] || mapping[lbl.toLowerCase()];
    if (prio && PRIORITY_RANK[prio] != null && PRIORITY_RANK[prio] < bestRank) {
      best = prio;
      bestRank = PRIORITY_RANK[prio];
    }
  }
  return best;
}

function isSecurityFromLabels(labels) {
  if (!labels) return false;
  return labels.some(l => {
    const n = (typeof l === 'string' ? l : l.name || '').toLowerCase();
    return n === 'security' || n === 'sec' || n === 'vulnerability';
  });
}

function mapIssueToBug(issue, repo, priorityLabels) {
  const labels = issue.labels || [];
  const priority = derivePriorityFromLabels(labels, priorityLabels);
  const isSecurity = isSecurityFromLabels(labels);
  // Use gh-style id: gh-<number> — stable for worktree/branch naming
  const bugId = `gh-${issue.number}`;
  return {
    id: bugId,
    number: issue.number,
    repo,
    title: issue.title || '',
    body: issue.body || '',
    priority,
    isSecurityVulnerability: isSecurity,
    createdAt: issue.createdAt ? new Date(issue.createdAt).getTime() : (issue.created_at ? new Date(issue.created_at).getTime() : Date.now()),
    created_at: issue.createdAt || issue.created_at,
    url: issue.url || '',
    filePath: '',
    summary: issue.body || '',
    labels,
    linkedIssues: [],
    raw: issue,
  };
}

export async function githubBugsList(repoFullName, opts = {}) {
  const priorityLabels = opts.priorityLabels || null;
  const labelFilter = opts.labelFilter || null;
  const args = ['issue', 'list', '--repo', repoFullName, '--state', 'open', '--json', 'number,title,body,labels,url,createdAt,updatedAt,state'];
  if (labelFilter) {
    args.push('--label', labelFilter);
  }
  // Use gh to list issues; if repo has many, limit to 100 for performance
  args.push('--limit', '100');
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
  const issues = JSON.parse(stdout);
  if (!Array.isArray(issues)) return [];
  return issues.map(issue => mapIssueToBug(issue, repoFullName, priorityLabels));
}

export async function githubBugShow(repoFullName, issueNumber) {
  const { stdout } = await execFileAsync('gh', ['issue', 'view', String(issueNumber), '--repo', repoFullName, '--json', 'number,title,body,labels,url,createdAt,updatedAt,state'], { maxBuffer: 5 * 1024 * 1024 });
  const issue = JSON.parse(stdout);
  return mapIssueToBug(issue, repoFullName, null);
}

export async function githubBugsClose(repoFullName, issueNumber, opts = {}) {
  const args = ['issue', 'close', String(issueNumber), '--repo', repoFullName];
  if (opts.dryRun) return { dryRun: true, cmd: `gh ${args.join(' ')}` };
  const { stdout } = await execFileAsync('gh', args, { maxBuffer: 5 * 1024 * 1024 });
  return { stdout, closed: true };
}

export function parseBugIdFromBody(body) {
  if (!body) return null;
  // For github provider, bug ids are gh-<n> — match that plus legacy bug_ pattern
  const m = body.match(/gh-\d+/i) || body.match(/bug_[0-9a-f-]{8,}/i);
  return m ? m[0] : null;
}

export const githubProvider = {
  name: 'github',
  // github issues provider doesn't own the repo list — use discovery+config
  async listRepos() {
    return null;
  },
  async listBugs(repo, opts = {}) {
    // opts may contain priorityLabels from per-repo config
    return githubBugsList(repo, opts);
  },
  async getBug(repo, bugId) {
    // bugId like gh-123 — extract number
    const num = String(bugId).replace(/^gh-/, '');
    return githubBugShow(repo, num);
  },
  async closeBug(repo, bugId, opts = {}) {
    const num = String(bugId).replace(/^gh-/, '');
    return githubBugsClose(repo, num, opts);
  },
  parseBugId: parseBugIdFromBody,
  // github bugs don't have linkedIssues separate — they are the issues
  parseLinkedIssueIds: () => [],
};
