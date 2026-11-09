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

export async function detailBugsComment(bugId, body, opts = {}) {
  const args = ['bugs', 'comment', bugId, '--body', body];
  if (opts.dryRun) return { dryRun: true, cmd: `detail ${args.join(' ')}` };
  const { stdout, stderr } = await execFileAsync('detail', args, { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
  return { stdout, stderr, commented: true };
}

export function isUnknownCommandError(msg) {
  // Missing-subcommand signatures only — never match "bug not found" (a real
  // lookup miss) which would send us down the legacy fallback by mistake.
  return /unknown command|no such (sub)?command|unrecognized subcommand|not recognized|is not a .*command|isn't a .*command/i.test(String(msg || ''));
}

export async function detailBugsReopen(bugId, opts = {}) {
  if (opts.dryRun) return { dryRun: true, cmd: `detail bugs reopen ${bugId}` };
  // newer CLI has `detail bugs reopen`; older ones only `detail bugs update --state open`
  try {
    const { stdout, stderr } = await execFileAsync('detail', ['bugs', 'reopen', bugId], { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
    return { stdout, stderr, reopened: true };
  } catch (e) {
    const msg = e.stderr?.toString() || e.message || '';
    if (isUnknownCommandError(msg)) {
      try {
        const r = await execFileAsync('detail', ['bugs', 'update', bugId, '--state', 'open'], { maxBuffer: 5 * 1024 * 1024, timeout: 15000 });
        return { stdout: r.stdout, stderr: r.stderr, reopened: true, viaFallback: true };
      } catch (e2) {
        const m2 = e2.stderr?.toString() || e2.message || '';
        if (/already open|not closed/i.test(m2)) return { reopened: true, alreadyOpen: true };
        if (isUnknownCommandError(m2)) {
          const err = new Error(`detail CLI too old — update detail (${m2.slice(0, 160)})`);
          err.code = 'UNSUPPORTED';
          throw err;
        }
        throw e2;
      }
    }
    if (/already open|not closed/i.test(msg)) return { reopened: true, alreadyOpen: true };
    throw e;
  }
}

export async function detailBugsComments(bugId, opts = {}) {
  if (opts.dryRun) return { dryRun: true, cmd: `detail bugs comments list ${bugId} --format json` };
  try {
    const { stdout } = await execFileAsync('detail', ['bugs', 'comments', 'list', bugId, '--format', 'json'], { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
    const data = JSON.parse(stdout);
    const raw = Array.isArray(data) ? data : (data.comments || data.items || []);
    return raw.map(c => ({
      id: c.id ?? null,
      author: c.author?.login || c.author?.name || c.author || 'unknown',
      body: c.body || '',
      createdAt: c.createdAt || c.created_at || null,
      url: c.url || null,
      _raw: c,
    }));
  } catch {
    // fallback: `detail bugs show --with-comments`
    try {
      const { stdout } = await execFileAsync('detail', ['bugs', 'show', bugId, '--format', 'json', '--with-comments'], { maxBuffer: 10 * 1024 * 1024, timeout: 15000 });
      const data = JSON.parse(stdout);
      const raw = data.comments || data.timeline || [];
      return raw.map(c => ({
        id: c.id ?? null,
        author: c.author?.login || c.author?.name || c.author || 'unknown',
        body: c.body || '',
        createdAt: c.createdAt || c.created_at || null,
        url: c.url || null,
        _raw: c,
      }));
    } catch {
      return [];
    }
  }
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
  async reopenBug(bugId, opts) {
    return detailBugsReopen(bugId, opts);
  },
  async commentBug(bugId, body, opts) {
    return detailBugsComment(bugId, body, opts);
  },
  async listComments(bugId, opts) {
    return detailBugsComments(bugId, opts);
  },
  parseBugId: parseBugIdFromBody,
  parseLinkedIssueIds,
};
