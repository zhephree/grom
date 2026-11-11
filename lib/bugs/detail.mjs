import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { BugProvider } from './provider.mjs';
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

export class DetailBugs extends BugProvider {
	get name() { return 'detail'; }
	async listRepos(_opts = {}) {
		return detailReposList();
	}
	async listBugs(a, b) {
		const { repo } = this._forRepoList(a, b);
		const r = repo || (typeof a === 'string' && !a.includes('/') ? a : null) || this.repo;
		return detailBugsList(r);
	}
	async getBug(a, b) {
		const bugId = (typeof a === 'string' && a.includes('/')) ? b : a;
		return detailBugShow(bugId ?? b ?? a);
	}
	async closeBug(...args) {
		let bugId = null;
		let state = 'resolved';
		let opts = {};
		for (const arg of args) {
			if (typeof arg === 'string' && arg.includes('/') && !arg.startsWith('bug_')) continue;
			else if (typeof arg === 'string' && arg.startsWith('bug_')) bugId = arg;
			else if (typeof arg === 'string' && ['resolved', 'dismissed', 'open'].includes(arg)) state = arg;
			else if (typeof arg === 'object' && arg !== null) {
				opts = arg;
				if (typeof arg.state === 'string') state = arg.state;
				if (typeof arg.closeState === 'string') state = arg.closeState;
			}
		}
		if (!bugId) bugId = args.find((x) => typeof x === 'string');
		return detailBugsClose(bugId, state, opts);
	}
	async reopenBug(a, b) {
		const bugId = (typeof a === 'string' && a.includes('/')) ? b : a;
		const opts = (typeof a === 'string' && a.includes('/')) ? {} : (b || {});
		const id = typeof bugId === 'string' ? bugId : a;
		return detailBugsReopen(id, opts && typeof opts === 'object' ? opts : {});
	}
	async commentBug(...args) {
		let bugId = null;
		let body = null;
		let opts = {};
		for (const arg of args) {
			if (typeof arg === 'string' && arg.includes('/') && !arg.startsWith('bug_')) continue;
			else if (typeof arg === 'string' && arg.startsWith('bug_') && !bugId) bugId = arg;
			else if (typeof arg === 'string' && bugId && body == null) body = arg;
			else if (typeof arg === 'object' && arg !== null) opts = arg;
		}
		if (bugId == null) bugId = args[0];
		if (body == null) body = args[1];
		return detailBugsComment(bugId, body, opts);
	}
	async listComments(a, b) {
		const bugId = (typeof a === 'string' && a.includes('/')) ? b : a;
		const opts = (typeof a === 'string' && a.includes('/')) ? {} : (b || {});
		const id = typeof bugId === 'string' ? bugId : a;
		return detailBugsComments(id, opts && typeof opts === 'object' ? opts : {});
	}
	parseBugId(body) { return parseBugIdFromBody(body); }
	parseLinkedIssueIds(bug) { return parseLinkedIssueIds(bug); }
	async createBug(repo, data, opts = {}) {
		if (typeof repo === 'object') { opts = data || {}; data = repo; repo = this.repo; }
		const title = String(data.title || '').trim();
		if (!title) throw Object.assign(new Error('title required'), { code: 'BAD_ARGS' });
		try {
			const { stdout } = await execFileAsync('detail', ['bugs', 'create', repo, '--title', title, '--body', data.body || title], { maxBuffer: 5 * 1024 * 1024, timeout: 20000 });
			let id = null, url = '';
			try { const j = JSON.parse(stdout); id = j.id || j.bugId || null; url = j.url || ''; } catch { const m = String(stdout).match(/bug_[0-9a-f-]{8,}/i); if (m) id = m[0]; }
			return { id: id || `bug_pending_${Date.now()}`, repo, title, body: data.body || '', url, source: 'detail', status: 'open', labels: data.labels || [], raw: { stdout } };
		} catch (e) {
			if (e.code === 'ENOENT') throw Object.assign(new Error('detail CLI not found'), { code: 'PROVIDER_MISSING' });
			throw Object.assign(new Error(String(e.stderr || e.message || 'detail create failed').replace(/<[^>]*>/g, '')), { code: 'PROVIDER_ERROR' });
		}
	}
	async updateBug() { throw Object.assign(new Error('detail provider does not implement updateBug'), { code: 'NOT_IMPLEMENTED' }); }
}

export const detailProvider = new DetailBugs();
