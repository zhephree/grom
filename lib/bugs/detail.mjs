import { execFileLogged as execFileAsync } from '../exec.mjs';
import { BugProvider } from './provider.mjs';
import { normalizeStatus, coerceStatus, isTerminalStatus } from '../issues/status.mjs';
import { writeOverlay, clearOverlay, readOverlay, resolveScmStatus } from '../issues/overlay.mjs';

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

// grom-110: under full-suite parallelism the `detail bugs create` probe can
// hit its 20s exec timeout (spawn storm starves the child). Node reports that
// as killed:true + SIGTERM with a generic "Command failed" message — no
// "unrecognized subcommand" text — so the MCP fallback misses it and the
// handler throws PROVIDER_ERROR. A killed/timed-out probe means "detail never
// answered", which for a subcommand that does not exist is equivalent to
// command-missing: fall back to a local grom-N rather than fail the suite.
export function isExecTimeoutError(e) {
  if (!e || typeof e !== 'object') return false;
  if (e.timedOut === true) return true;
  if (e.code === 'ETIMEDOUT' || e.code === 'ESOCKETTIMEDOUT') return true;
  if (e.killed === true) return true;
  const msg = String(e.stderr || e.message || '');
  if (/timed out|timedout|timeout of \d+\s*ms exceeded|ETIMEDOUT/i.test(msg)) return true;
  return false;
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

// Overlay merge for detail bugs: the CLI has no active non-open states, so a
// remembered overlay wins whenever the provider state is open-ish or the
// overlay itself is terminal (dismissed-vs-resolved memory).
function withOverlay(repo, bug, opts) {
  try {
    const { status, overlay, claimedByAgent } = resolveScmStatus(repo, bug.id || 'unknown', { status: bug.status, labels: [], dataHome: opts?.dataHome });
    const out = { ...bug, status, claimedByAgent: claimedByAgent === true };
    if (overlay) out._overlay = overlay;
    return out;
  } catch { return bug; }
}

export class DetailBugs extends BugProvider {
	get name() { return 'detail'; }
	async listRepos(_opts = {}) {
		return detailReposList();
	}
	async listBugs(a, b) {
		const { repo, opts } = this._forRepoList(a, b);
		const r = repo || (typeof a === 'string' && !a.includes('/') ? a : null) || this.repo;
		const bugs = await detailBugsList(r);
		return bugs.map(b => withOverlay(b.repo || r, b, opts));
	}
	async getBug(a, b) {
		const bugId = (typeof a === 'string' && a.includes('/')) ? b : a;
		const repo = (typeof a === 'string' && a.includes('/')) ? a : this.repo;
		const bug = await detailBugShow(bugId ?? b ?? a);
		return withOverlay(bug.repo || repo, bug, {});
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
		const out = await detailBugsClose(bugId, state, opts);
		try { clearOverlay(opts.repo || this.repo || 'unknown', bugId, { dataHome: opts.dataHome }); } catch {}
		return out;
	}
	async reopenBug(a, b) {
		const bugId = (typeof a === 'string' && a.includes('/')) ? b : a;
		const opts = (typeof a === 'string' && a.includes('/')) ? {} : (b || {});
		const id = typeof bugId === 'string' ? bugId : a;
		const out = await detailBugsReopen(id, opts && typeof opts === 'object' ? opts : {});
		try { clearOverlay(opts.repo || this.repo || 'unknown', id, { dataHome: opts.dataHome }); } catch {}
		return out;
	}
	async commentBug(a, b, c, d) {
		const { bugId, body, opts } = this._forRepoComment(a, b, c, d);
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
			// grom-110: preserve timeout/killed signals on the wrapped error —
			// the handler treats a timed-out probe like a missing subcommand
			// (fallback to local grom-N). Without this the generic
			// "Command failed" message bypasses the fallback.
			const timedOut = isExecTimeoutError(e);
			const err = Object.assign(new Error(String(e.stderr || e.message || 'detail create failed').replace(/<[^>]*>/g, '')), { code: 'PROVIDER_ERROR' });
			if (timedOut) err.timedOut = true;
			if (e && typeof e.killed !== 'undefined') err.killed = e.killed;
			if (e && e.signal) err.signal = e.signal;
			throw err;
		}
	}
	async updateBug(repo, bugId, patch, opts = {}) {
		if (typeof repo !== 'string' || !repo.includes('/')) { opts = patch || {}; patch = bugId; bugId = repo; repo = this.repo; }
		const r = repo || this.repo;
		const id = String(bugId);
		patch = patch || {};
		const rest = Object.keys(patch).filter(k => k !== 'status' && k !== 'claimedByAgent' && patch[k] !== undefined);
		if (rest.length) throw Object.assign(new Error(`detail updateBug does not support: ${rest.join(', ')}`), { code: 'NOT_IMPLEMENTED' });
		if (patch.status === undefined) return this.getBug(r, id);
		const st = normalizeStatus(patch.status);
		if (opts.dryRun) return { dryRun: true, status: st, claimedByAgent: patch.claimedByAgent === true && st === 'in_progress' };
		if (isTerminalStatus(st)) {
			await detailBugsClose(id, st, opts);
			try { clearOverlay(r, id, { dataHome: opts.dataHome }); } catch {}
			const bug = await this.getBug(r, id).catch(() => null);
			return { ...(bug || { id, repo: r }), status: st, claimedByAgent: false };
		}
		if (st === 'open') {
			await detailBugsReopen(id, opts);
			try { clearOverlay(r, id, { dataHome: opts.dataHome }); } catch {}
			const bug = await this.getBug(r, id).catch(() => null);
			return { ...(bug || { id, repo: r }), status: 'open', claimedByAgent: false };
		}
		// The detail CLI has no in_progress/blocked/in_review states — the
		// overlay is the sanctioned fallback, and list/get merge it back in.
		// The agent claim rides in the overlay beside the status.
		const wantAgent = st === 'in_progress' && patch.claimedByAgent === true;
		writeOverlay(r, id, st, { dataHome: opts.dataHome, claimedByAgent: wantAgent });
		const bug = await this.getBug(r, id).catch(() => ({ id, repo: r }));
		return { ...bug, status: st, _overlayFallback: true };
	}
}

export const detailProvider = new DetailBugs();
