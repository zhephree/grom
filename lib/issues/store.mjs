import fs from 'node:fs';
import path from 'node:path';
import { getXdgDataHome } from '../config.mjs';

function keyOf(repo) { return String(repo).replaceAll('/', '__'); }
export function getIssuesDir(repo, dataHome) {
	return path.join(dataHome || getXdgDataHome(), 'grom/issues', keyOf(repo));
}
function counterPath(dir) { return path.join(dir, 'counter.json'); }
function issuePath(dir, id) { return path.join(dir, `${id}.json`); }
function numId(id) { const m = String(id || '').match(/(\d+)\s*$/); return m ? parseInt(m[1], 10) : 0; }

function atomicWriteJson(p, obj) {
	fs.mkdirSync(path.dirname(p), { recursive: true });
	const tmp = p + '.tmp.' + process.pid + '.' + Date.now();
	fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
	fs.renameSync(tmp, p);
}

function withLock(lockPath, fn) {
	fs.mkdirSync(path.dirname(lockPath), { recursive: true });
	const staleMs = 2000;
	const deadline = Date.now() + 2000;
	while (true) {
		try {
			const fd = fs.openSync(lockPath, 'wx');
			fs.closeSync(fd);
			break;
		} catch (e) {
			let stale = false;
			try {
				const st = fs.statSync(lockPath);
				if (Date.now() - st.mtimeMs > staleMs) stale = true;
			} catch {}
			if (stale) { try { fs.unlinkSync(lockPath); } catch {} continue; }
			if (Date.now() > deadline) throw new Error(`timeout acquiring lock ${lockPath}`);
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
		}
	}
	try { return fn(); } finally { try { fs.unlinkSync(lockPath); } catch {} }
}

export function getIssueStore(repo, opts = {}) {
	const dataHome = opts.dataHome || getXdgDataHome();
	const dir = getIssuesDir(repo, dataHome);
	const priorityLabels = opts.priorityLabels || null;

	function readAll() {
		let files = [];
		try { files = fs.readdirSync(dir).filter(f => f.startsWith('grom-') && f.endsWith('.json')); } catch { return []; }
		const out = [];
		for (const f of files) {
			try { out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch {}
		}
		out.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || numId(b.id) - numId(a.id));
		return out.slice(0, 200);
	}

	return {
		dir,
		listIssues() { return readAll(); },
		getIssue(id) {
			const p = issuePath(dir, id);
			if (!fs.existsSync(p)) { const e = new Error(`unknown issue ${id}`); e.code = 'NOT_FOUND'; throw e; }
			return JSON.parse(fs.readFileSync(p, 'utf8'));
		},
		createIssue(data = {}) {
			if (!data.title || !String(data.title).trim()) { const e = new Error('title required'); e.code = 'BAD_ARGS'; throw e; }
			return withLock(counterPath(dir) + '.lock', () => {
				let next = 1;
				try { next = (JSON.parse(fs.readFileSync(counterPath(dir), 'utf8')).next || 1); } catch {}
				const id = `grom-${next}`;
				atomicWriteJson(counterPath(dir), { next: next + 1 });
				const now = new Date().toISOString();
				let priority = data.priority || 'none';
				if (!data.priority && data.labels) {
					try {
						const { BugProvider } = { BugProvider: null };
						// lazy to avoid cycle; simple inline derive
						const map = priorityLabels || { p0: 'P1', critical: 'P1', 'priority:high': 'P1', high: 'P1', p1: 'P2', 'priority:medium': 'P2', medium: 'P2', p2: 'P3', 'priority:low': 'P3', low: 'P3' };
						const rank = { P1: 0, P2: 1, P3: 2, none: 3 };
						let best = 'none', br = 3;
						for (const l of (data.labels || [])) {
							const pr = map[String(typeof l === 'string' ? l : l.name || '').toLowerCase()];
							if (pr && rank[pr] < br) { best = pr; br = rank[pr]; }
						}
						priority = best;
					} catch {}
				}
				const issue = { id, repo, title: String(data.title).trim(), body: data.body || '', labels: data.labels || [], priority, assignee: data.assignee || null, milestone: data.milestone || null, prompt: data.prompt || null, contextBundle: data.contextBundle || null, status: 'open', comments: [], createdAt: now, updatedAt: now };
				atomicWriteJson(issuePath(dir, id), issue);
				return issue;
			});
		},
		updateIssue(id, patch = {}) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				const next = { ...cur, ...patch, id: cur.id, repo: cur.repo, updatedAt: new Date().toISOString() };
				atomicWriteJson(issuePath(dir, id), next);
				return next;
			});
		},
		addComment(id, { author, body }) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				cur.comments = cur.comments || [];
				cur.comments.push({ author: author || 'local', body: body || '', createdAt: new Date().toISOString() });
				cur.updatedAt = new Date().toISOString();
				atomicWriteJson(issuePath(dir, id), cur);
				return cur;
			});
		},
		closeIssue(id, { state = 'resolved', reason } = {}) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				cur.status = state === 'dismissed' ? 'dismissed' : 'resolved';
				if (reason) cur.closeReason = reason;
				cur.closedAt = new Date().toISOString();
				cur.updatedAt = cur.closedAt;
				atomicWriteJson(issuePath(dir, id), cur);
				return cur;
			});
		},
		reopenIssue(id) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				cur.status = 'open';
				delete cur.closedAt;
				cur.updatedAt = new Date().toISOString();
				atomicWriteJson(issuePath(dir, id), cur);
				return cur;
			});
		},
	};
}
