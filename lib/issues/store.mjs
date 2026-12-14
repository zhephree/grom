import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getXdgDataHome } from '../config.mjs';
import { normalizeStatus, coerceStatus, isTerminalStatus } from './status.mjs';
// GROM-GR-115: auto-priority inference lives in the dashboard NLP ranker
// (pure, no DOM — node tests import it directly). Labels always win;
// inference only fills the gap when they yield nothing.
import { inferPriority } from '../../dashboard/js/nlp.js';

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

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
export const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']);
const ALLOWED_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const MIME_BY_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

export function sanitizeFilename(name) {
	let base = String(name || 'image').trim().replace(/\\/g, '/').split('/').pop() || 'image';
	base = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_+/g, '_').slice(0, 100);
	if (!base.includes('.')) base += '.png';
	const ext = path.extname(base).toLowerCase();
	if (!ALLOWED_EXT.has(ext)) {
		base = base.replace(/\.[^.]*$/, '') + '.png';
	}
	if (base.length < 3) base = 'image.png';
	return base;
}

export function mimeForFilename(name, fallback) {
	const ext = path.extname(String(name || '')).toLowerCase();
	return MIME_BY_EXT[ext] || fallback || 'image/png';
}

// GROM-GR-115: normalize a priority input. Concrete tiers (any case) and an
// explicit 'none' pass through; missing/empty/'auto' (the dashboard's auto
// option, the default) returns null so the caller resolves it. Unknown
// strings pass through verbatim — legacy callers, never a new 400.
export function normalizePriority(p) {
	if (p == null) return null;
	const v = String(p).trim().toLowerCase();
	if (!v || v === 'auto') return null;
	if (v === 'p1') return 'P1';
	if (v === 'p2') return 'P2';
	if (v === 'p3') return 'P3';
	if (v === 'none') return 'none';
	return String(p);
}

export function priorityFromLabels(labels, priorityLabels) {
	const map = priorityLabels || { p0: 'P1', critical: 'P1', 'priority:high': 'P1', high: 'P1', p1: 'P2', 'priority:medium': 'P2', medium: 'P2', p2: 'P3', 'priority:low': 'P3', low: 'P3' };
	const rank = { P1: 0, P2: 1, P3: 2, none: 3 };
	let best = 'none', br = 3;
	for (const l of (labels || [])) {
		const pr = map[String(typeof l === 'string' ? l : l.name || '').toLowerCase()];
		if (pr && rank[pr] < br) { best = pr; br = rank[pr]; }
	}
	return best;
}

// Labels first; when they yield nothing, infer from title+body via the NLP
// tiers, P2 fallback when confidence is low. Never throws — resolution must
// not fail an issue create/update.
export function resolveAutoPriority({ title, body, labels, priorityLabels }) {
	const fromLabels = priorityFromLabels(labels, priorityLabels);
	if (fromLabels !== 'none') return fromLabels;
	try {
		return inferPriority(`${title || ''}\n${body || ''}`).priority || 'P2';
	} catch { return 'P2'; }
}

export function getAttachmentsDir(repo, id, dataHome) {
	return path.join(getIssuesDir(repo, dataHome), 'attachments', String(id));
}
export function getStagedDir(repo, dataHome) {
	return path.join(dataHome || getXdgDataHome(), 'grom/issues/.staged');
}

// Advance the per-repo id counter past every issue id in sight (local +
// pulled sidecar). Fresh checkouts start at 1, so without this they re-mint
// ids the shared sidecar repo already holds. Only ever moves forward.
export function seedCounterForIssues(repo, issues, dataHome) {
	const dir = getIssuesDir(repo, dataHome);
	let max = 0;
	for (const i of issues || []) max = Math.max(max, numId(i?.id ?? i));
	if (!max) return null;
	return withLock(counterPath(dir) + '.lock', () => {
		let next = 1;
		try { next = (JSON.parse(fs.readFileSync(counterPath(dir), 'utf8')).next || 1); } catch {}
		if (next <= max) { atomicWriteJson(counterPath(dir), { next: max + 1 }); return max + 1; }
		return next;
	});
}

function stagedMetaPath(stagedDir, stagedId) {
	return path.join(stagedDir, stagedId + '.json');
}
function stagedFilePath(stagedDir, stagedId, filename) {
	return path.join(stagedDir, stagedId + '__' + filename);
}

export function pruneStaged(repo, opts = {}) {
	const dataHome = opts.dataHome || getXdgDataHome();
	const stagedDir = getStagedDir(repo, dataHome);
	let files = [];
	try { files = fs.readdirSync(stagedDir); } catch { return 0; }
	const maxAgeMs = opts.maxAgeMs ?? 24 * 60 * 60 * 1000;
	const now = Date.now();
	let pruned = 0;
	for (const f of files) {
		const p = path.join(stagedDir, f);
		try {
			const st = fs.statSync(p);
			if (now - st.mtimeMs > maxAgeMs) {
				fs.unlinkSync(p);
				pruned++;
				// if it's a meta json, also try to remove companion file
				if (f.endsWith('.json')) {
					try {
						const meta = JSON.parse(fs.readFileSync(p, 'utf8'));
						// companion already deleted if we deleted json? Actually file is separate.
					} catch {}
				}
			}
		} catch {}
	}
	// also clean staged files whose meta expired but file remains (both have same mtime)
	return pruned;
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
			try {
				const o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
				if (o && typeof o === 'object') o.status = coerceStatus(o.status);
				out.push(o);
			} catch {}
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
			const o = JSON.parse(fs.readFileSync(p, 'utf8'));
			if (o && typeof o === 'object') o.status = coerceStatus(o.status);
			return o;
		},
		createIssue(data = {}) {
			if (!data.title || !String(data.title).trim()) { const e = new Error('title required'); e.code = 'BAD_ARGS'; throw e; }
			return withLock(counterPath(dir) + '.lock', () => {
				let next = 1;
				try { next = (JSON.parse(fs.readFileSync(counterPath(dir), 'utf8')).next || 1); } catch {}
				// never mint an id whose file already exists locally
				// (counter loss / restore races) — skip past taken ids.
				while (fs.existsSync(issuePath(dir, `grom-${next}`))) next++;
				const id = `grom-${next}`;
				atomicWriteJson(counterPath(dir), { next: next + 1 });
				const now = new Date().toISOString();
				// GROM-GR-115: explicit tiers (and explicit none) pass through;
				// auto (missing/empty/'auto') resolves labels-first, then NLP.
				let priority = normalizePriority(data.priority);
				if (priority == null) {
					priority = resolveAutoPriority({ title: data.title, body: data.body, labels: data.labels, priorityLabels });
				}
				// handle staged attachments if provided
				let attachments = [];
				let body = data.body || '';
				if (Array.isArray(data.stagedIds) && data.stagedIds.length) {
					const stagedDir = getStagedDir(repo, dataHome);
					let total = 0;
					for (const sid of data.stagedIds) {
						const metaPath = stagedMetaPath(stagedDir, sid);
						if (!fs.existsSync(metaPath)) continue;
						let meta;
						try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { continue; }
						if (meta.repo !== repo) continue;
						const src = stagedFilePath(stagedDir, sid, meta.filename);
						if (!fs.existsSync(src)) continue;
						const st = fs.statSync(src);
						total += st.size;
						if (total > MAX_TOTAL_BYTES) {
							const e = new Error('total attachments too large (max 20MB)');
							e.code = 'CONTENT_TOO_LARGE';
							throw e;
						}
					}
					// now move
					for (const sid of data.stagedIds) {
						const metaPath = stagedMetaPath(stagedDir, sid);
						if (!fs.existsSync(metaPath)) continue;
						let meta;
						try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { continue; }
						if (meta.repo !== repo) continue;
						const src = stagedFilePath(stagedDir, sid, meta.filename);
						if (!fs.existsSync(src)) continue;
						const sanitized = sanitizeFilename(meta.filename);
						const destDir = getAttachmentsDir(repo, id, dataHome);
						fs.mkdirSync(destDir, { recursive: true });
						const destName = sid.slice(0, 8) + '__' + sanitized;
						const dest = path.join(destDir, destName);
						try { fs.renameSync(src, dest); } catch { try { fs.copyFileSync(src, dest); fs.unlinkSync(src); } catch {} }
						try { fs.unlinkSync(metaPath); } catch {}
						const url = `/api/issues/${encodeURIComponent(id)}/attachments/${encodeURIComponent(destName)}`;
						attachments.push({ id: sid, filename: sanitized, storedAs: destName, mime: meta.mime, size: meta.size, url, createdAt: now });
						// rewrite body staged url to final url
						const stagedUrl = `/api/issues/attachments/staged/${sid}/${encodeURIComponent(meta.filename)}`;
						const stagedUrlEnc = `/api/issues/attachments/staged/${sid}/${encodeURIComponent(sanitized)}`;
						if (body) {
							body = body.split(stagedUrl).join(url);
							body = body.split(stagedUrlEnc).join(url);
						}
					}
				} else if (Array.isArray(data.attachments) && data.attachments.length) {
					// direct base64 attachments (fallback for tests without staging)
					let total = 0;
					const destDir = getAttachmentsDir(repo, id, dataHome);
					for (const a of data.attachments) {
						if (String(a.filename || '').toLowerCase().endsWith('.svg') || String(a.mime || '').toLowerCase().includes('svg')) { const e = new Error('svg not allowed'); e.code = 'BAD_MIME'; throw e; }
						const filename = sanitizeFilename(a.filename || 'image.png');
						let mime = String(a.mime || mimeForFilename(filename)).toLowerCase();
						if (!ALLOWED_MIME.has(mime)) mime = mimeForFilename(filename);
						if (!ALLOWED_MIME.has(mime)) { const e = new Error(`unsupported image type ${mime}`); e.code = 'BAD_MIME'; throw e; }
						let buf;
						try { buf = Buffer.from(String(a.data || ''), 'base64'); } catch { const e = new Error('invalid base64'); e.code = 'BAD_ARGS'; throw e; }
						if (!buf.length) continue;
						if (buf.length > MAX_FILE_BYTES) { const e = new Error(`file too large: ${filename} (${buf.length} bytes, max 5MB)`); e.code = 'CONTENT_TOO_LARGE'; throw e; }
						total += buf.length;
						if (total > MAX_TOTAL_BYTES) { const e = new Error('total attachments too large (max 20MB)'); e.code = 'CONTENT_TOO_LARGE'; throw e; }
						fs.mkdirSync(destDir, { recursive: true });
						const sid = crypto.randomUUID();
						const destName = sid.slice(0, 8) + '__' + filename;
						fs.writeFileSync(path.join(destDir, destName), buf);
						const url = `/api/issues/${encodeURIComponent(id)}/attachments/${encodeURIComponent(destName)}`;
						attachments.push({ id: sid, filename, storedAs: destName, mime, size: buf.length, url, createdAt: now });
					}
				}
				const issue = { id, repo, title: String(data.title).trim(), body: body || '', labels: data.labels || [], priority, assignee: data.assignee || null, milestone: data.milestone || null, prompt: data.prompt || null, contextBundle: data.contextBundle || null, attachments, status: normalizeStatus(data.status ?? 'open'), claimedByAgent: data.claimedByAgent === true, comments: [], createdAt: now, updatedAt: now };
				atomicWriteJson(issuePath(dir, id), issue);
				return issue;
			});
		},
		updateIssue(id, patch = {}) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				const next = { ...cur };
				if (patch.title !== undefined) {
					if (!String(patch.title).trim()) { const e = new Error('title required'); e.code = 'BAD_ARGS'; throw e; }
					if (String(patch.title).length > 240) { const e = new Error('title too long'); e.code = 'BAD_TITLE'; throw e; }
					next.title = String(patch.title).trim();
				}
				if (patch.body !== undefined) next.body = String(patch.body || '');
				if (patch.labels !== undefined) {
					if (!Array.isArray(patch.labels)) { const e = new Error('labels must be array'); e.code = 'BAD_ARGS'; throw e; }
					next.labels = patch.labels || [];
				}
				if (patch.priority !== undefined) {
					// GROM-GR-115: explicit tiers (and explicit none) win; auto
					// (including ''/null) re-resolves labels-first, then NLP.
					const p = normalizePriority(patch.priority);
					if (p == null) {
						next.priority = resolveAutoPriority({ title: patch.title !== undefined ? patch.title : cur.title, body: patch.body !== undefined ? patch.body : cur.body, labels: patch.labels !== undefined ? patch.labels : next.labels, priorityLabels });
					} else next.priority = p;
				} else if (patch.labels !== undefined) {
					// Label-only edit with no explicit priority reads as auto:
					// labels first, NLP fallback instead of dropping to none.
					next.priority = resolveAutoPriority({ title: next.title, body: next.body, labels: next.labels, priorityLabels });
				}
				if (patch.assignee !== undefined) next.assignee = patch.assignee || null;
				if (patch.milestone !== undefined) next.milestone = patch.milestone || null;
			if (patch.status !== undefined) {
				const st = normalizeStatus(patch.status);
				next.status = st;
				// free transitions, but keep closedAt consistent with terminality.
				// The agent claim only survives on in_progress — any other
				// status (or an explicit claimedByAgent:false) drops it.
				if (isTerminalStatus(st)) next.closedAt = cur.closedAt || new Date().toISOString();
				else delete next.closedAt;
				if (st !== 'in_progress') next.claimedByAgent = false;
			}
			if (patch.claimedByAgent !== undefined && next.status === 'in_progress') {
				next.claimedByAgent = patch.claimedByAgent === true;
			}
				if (patch.prompt !== undefined) next.prompt = patch.prompt || null;
				if (patch.contextBundle !== undefined) {
					if (patch.contextBundle !== null && typeof patch.contextBundle === 'object' && patch.contextBundle.files) {
						if (!Array.isArray(patch.contextBundle.files)) { const e = new Error('contextBundle.files must be array'); e.code = 'BAD_ARGS'; throw e; }
						for (const f of patch.contextBundle.files) if (String(f.path || f).includes('..')) { const e = new Error('path traversal'); e.code = 'BAD_ARGS'; throw e; }
					}
					next.contextBundle = patch.contextBundle;
				}
				// attachments: remove first, then add staged / direct
				let attachments = Array.isArray(cur.attachments) ? [...cur.attachments] : [];
				let body = patch.body !== undefined ? String(patch.body || '') : (cur.body || '');
				if (Array.isArray(patch.removeAttachments) && patch.removeAttachments.length) {
					const toRemove = new Set(patch.removeAttachments.map(s => String(s)));
					const attDir = getAttachmentsDir(repo, id, dataHome);
					const resolvedDir = path.resolve(attDir);
					for (const name of toRemove) {
						if (!name || name.includes('/') || name.includes('\\') || name.includes('..')) { const e = new Error('bad attachment name'); e.code = 'BAD_ARGS'; throw e; }
						if (!path.resolve(path.join(attDir, name)).startsWith(resolvedDir + path.sep)) { const e = new Error('bad attachment name'); e.code = 'BAD_ARGS'; throw e; }
						try { fs.unlinkSync(path.join(attDir, name)); } catch {}
					}
					attachments = attachments.filter(a => !toRemove.has(a.storedAs) && !toRemove.has(a.filename));
				}
				if (Array.isArray(patch.stagedIds) && patch.stagedIds.length) {
					const stagedDir = getStagedDir(repo, dataHome);
					let total = attachments.reduce((s, a) => s + (a.size || 0), 0);
					for (const sid of patch.stagedIds) {
						const metaPath = stagedMetaPath(stagedDir, sid);
						if (!fs.existsSync(metaPath)) continue;
						let meta;
						try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { continue; }
						if (meta.repo !== repo) continue;
						const src = stagedFilePath(stagedDir, sid, meta.filename);
						if (!fs.existsSync(src)) continue;
						const st = fs.statSync(src);
						total += st.size;
						if (total > MAX_TOTAL_BYTES) { const e = new Error('total attachments too large (max 20MB)'); e.code = 'CONTENT_TOO_LARGE'; throw e; }
					}
					const now = new Date().toISOString();
					for (const sid of patch.stagedIds) {
						const metaPath = stagedMetaPath(stagedDir, sid);
						if (!fs.existsSync(metaPath)) continue;
						let meta;
						try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch { continue; }
						if (meta.repo !== repo) continue;
						const src = stagedFilePath(stagedDir, sid, meta.filename);
						if (!fs.existsSync(src)) continue;
						const sanitized = sanitizeFilename(meta.filename);
						const destDir = getAttachmentsDir(repo, id, dataHome);
						fs.mkdirSync(destDir, { recursive: true });
						const destName = sid.slice(0, 8) + '__' + sanitized;
						const dest = path.join(destDir, destName);
						try { fs.renameSync(src, dest); } catch { try { fs.copyFileSync(src, dest); fs.unlinkSync(src); } catch {} }
						try { fs.unlinkSync(metaPath); } catch {}
						const url = `/api/issues/${encodeURIComponent(id)}/attachments/${encodeURIComponent(destName)}`;
						attachments.push({ id: sid, filename: sanitized, storedAs: destName, mime: meta.mime, size: meta.size, url, createdAt: now });
						const stagedUrl = `/api/issues/attachments/staged/${sid}/${encodeURIComponent(meta.filename)}`;
						const stagedUrlEnc = `/api/issues/attachments/staged/${sid}/${encodeURIComponent(sanitized)}`;
						if (body) { body = body.split(stagedUrl).join(url); body = body.split(stagedUrlEnc).join(url); }
					}
					next.body = body;
				} else if (Array.isArray(patch.attachments) && patch.attachments.length) {
					let total = attachments.reduce((s, a) => s + (a.size || 0), 0);
					const destDir = getAttachmentsDir(repo, id, dataHome);
					for (const a of patch.attachments) {
						if (String(a.filename || '').toLowerCase().endsWith('.svg') || String(a.mime || '').toLowerCase().includes('svg')) { const e = new Error('svg not allowed'); e.code = 'BAD_MIME'; throw e; }
						const filename = sanitizeFilename(a.filename || 'image.png');
						let mime = String(a.mime || mimeForFilename(filename)).toLowerCase();
						if (!ALLOWED_MIME.has(mime)) mime = mimeForFilename(filename);
						if (!ALLOWED_MIME.has(mime)) { const e = new Error(`unsupported image type ${mime}`); e.code = 'BAD_MIME'; throw e; }
						let buf;
						try { buf = Buffer.from(String(a.data || ''), 'base64'); } catch { const e = new Error('invalid base64'); e.code = 'BAD_ARGS'; throw e; }
						if (!buf.length) continue;
						if (buf.length > MAX_FILE_BYTES) { const e = new Error(`file too large: ${filename} (${buf.length} bytes, max 5MB)`); e.code = 'CONTENT_TOO_LARGE'; throw e; }
						total += buf.length;
						if (total > MAX_TOTAL_BYTES) { const e = new Error('total attachments too large (max 20MB)'); e.code = 'CONTENT_TOO_LARGE'; throw e; }
						fs.mkdirSync(destDir, { recursive: true });
						const sid = crypto.randomUUID();
						const destName = sid.slice(0, 8) + '__' + filename;
						fs.writeFileSync(path.join(destDir, destName), buf);
						const url = `/api/issues/${encodeURIComponent(id)}/attachments/${encodeURIComponent(destName)}`;
						attachments.push({ id: sid, filename, storedAs: destName, mime, size: buf.length, url, createdAt: new Date().toISOString() });
					}
				}
				next.attachments = attachments;
				if (patch.body !== undefined || patch.stagedIds) next.body = body;
				next.id = cur.id;
				next.repo = cur.repo;
				next.updatedAt = new Date().toISOString();
				atomicWriteJson(issuePath(dir, id), next);
				return next;
			});
		},
		addComment(id, { author, body, agent }) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				cur.comments = cur.comments || [];
				const comment = { author: author || 'local', body: body || '', createdAt: new Date().toISOString() };
				const agentName = agent ? String(agent) : '';
				if (agentName) comment.agent = agentName;
				cur.comments.push(comment);
				cur.updatedAt = new Date().toISOString();
				atomicWriteJson(issuePath(dir, id), cur);
				return cur;
			});
		},
		closeIssue(id, { state = 'resolved', reason } = {}) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				const st = normalizeStatus(state);
				cur.status = st;
				cur.claimedByAgent = false;
				if (reason) cur.closeReason = reason;
				if (isTerminalStatus(st)) cur.closedAt = cur.closedAt || new Date().toISOString();
				else delete cur.closedAt;
				cur.updatedAt = cur.closedAt || new Date().toISOString();
				atomicWriteJson(issuePath(dir, id), cur);
				return cur;
			});
		},
		reopenIssue(id) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				cur.status = 'open';
				cur.claimedByAgent = false;
				delete cur.closedAt;
				cur.updatedAt = new Date().toISOString();
				atomicWriteJson(issuePath(dir, id), cur);
				return cur;
			});
		},
		deleteIssue(id) {
			return withLock(issuePath(dir, id) + '.lock', () => {
				const cur = JSON.parse(fs.readFileSync(issuePath(dir, id), 'utf8'));
				try { fs.unlinkSync(issuePath(dir, id)); } catch {}
				try { fs.rmSync(getAttachmentsDir(repo, id, dataHome), { recursive: true, force: true }); } catch {}
				return cur;
			});
		},
		stageAttachment({ filename, mime, data }) {
			const stagedDir = getStagedDir(repo, dataHome);
			fs.mkdirSync(stagedDir, { recursive: true });
			// opportunistic prune
			try { pruneStaged(repo, { dataHome }); } catch {}
			if (String(filename).toLowerCase().endsWith('.svg') || String(mime || '').toLowerCase().includes('svg')) { const e = new Error('svg not allowed'); e.code = 'BAD_MIME'; throw e; }
			const sanitized = sanitizeFilename(filename);
			let normMime = String(mime || mimeForFilename(sanitized)).toLowerCase();
			if (!ALLOWED_MIME.has(normMime)) normMime = mimeForFilename(sanitized);
			if (!ALLOWED_MIME.has(normMime)) { const e = new Error(`unsupported image type ${normMime}`); e.code = 'BAD_MIME'; throw e; }
			let buf;
			try { buf = Buffer.from(String(data || ''), 'base64'); } catch { const e = new Error('invalid base64'); e.code = 'BAD_ARGS'; throw e; }
			if (!buf.length) { const e = new Error('empty image'); e.code = 'BAD_ARGS'; throw e; }
			if (buf.length > MAX_FILE_BYTES) { const e = new Error(`file too large: ${sanitized} (${buf.length} bytes, max 5MB)`); e.code = 'CONTENT_TOO_LARGE'; throw e; }
			// check total staged for this repo doesn't exceed 20MB (approx)
			try {
				let total = buf.length;
				const files = fs.readdirSync(stagedDir);
				for (const f of files) {
					if (f.endsWith('.json')) continue;
					// staged file pattern: <uuid>__<name>
					try { total += fs.statSync(path.join(stagedDir, f)).size; } catch {}
				}
				if (total > MAX_TOTAL_BYTES) { const e = new Error('total staged attachments too large (max 20MB)'); e.code = 'CONTENT_TOO_LARGE'; throw e; }
			} catch (e) { if (e.code === 'CONTENT_TOO_LARGE') throw e; }
			const stagedId = crypto.randomUUID();
			const dest = stagedFilePath(stagedDir, stagedId, sanitized);
			fs.writeFileSync(dest, buf);
			const meta = { stagedId, repo, filename: sanitized, mime: normMime, size: buf.length, createdAt: new Date().toISOString() };
			atomicWriteJson(stagedMetaPath(stagedDir, stagedId), meta);
			const url = `/api/issues/attachments/staged/${stagedId}/${encodeURIComponent(sanitized)}`;
			return { stagedId, filename: sanitized, mime: normMime, size: buf.length, url };
		},
		removeStaged(stagedId) {
			const stagedDir = getStagedDir(repo, dataHome);
			const metaPath = stagedMetaPath(stagedDir, stagedId);
			let meta = null;
			try { meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')); } catch {}
			if (!meta || meta.repo !== repo) { const e = new Error('unknown staged id'); e.code = 'NOT_FOUND'; throw e; }
			try { fs.unlinkSync(stagedFilePath(stagedDir, stagedId, meta.filename)); } catch {}
			try { fs.unlinkSync(metaPath); } catch {}
			return meta;
		},
		listAttachments(id) {
			const attDir = getAttachmentsDir(repo, id, dataHome);
			let files = [];
			try { files = fs.readdirSync(attDir); } catch { return []; }
			const out = [];
			for (const f of files) {
				try {
					const st = fs.statSync(path.join(attDir, f));
					if (!st.isFile()) continue;
					const mime = mimeForFilename(f);
					out.push({ storedAs: f, filename: f.includes('__') ? f.slice(f.indexOf('__') + 2) : f, mime, size: st.size, url: `/api/issues/${encodeURIComponent(id)}/attachments/${encodeURIComponent(f)}`, mtime: st.mtimeMs });
				} catch {}
			}
			out.sort((a, b) => a.mtime - b.mtime);
			return out;
		},
	};
}
