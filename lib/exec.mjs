// Central shell audit seam — every spawned command flows through here.
// Log is command-line-only (no stdout/stderr) with aggressive redaction.
// File: ~/.cache/grom/shell-audit.log (XDG_CACHE_HOME respected), JSONL.
// prevHash reserved for future tamper-evidence (Option C) — additive field.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const shellContext = new AsyncLocalStorage();

export function runWithShellContext(ctx, fn) {
	return shellContext.run(normalizeCtx(ctx), fn);
}

function normalizeCtx(ctx) {
	const base = { trigger: 'unknown', repo: null, taskId: null };
	if (!ctx || typeof ctx !== 'object') return base;
	return {
		trigger:
			typeof ctx.trigger === 'string' && ctx.trigger
				? ctx.trigger
				: 'unknown',
		repo: typeof ctx.repo === 'string' && ctx.repo ? ctx.repo : null,
		taskId:
			typeof ctx.taskId === 'string' && ctx.taskId
				? ctx.taskId
				: ctx.taskId != null
					? String(ctx.taskId)
					: null,
	};
}

export function getShellContext() {
	try {
		const ctx = shellContext.getStore();
		if (ctx && typeof ctx === 'object')
			return {
				trigger: ctx.trigger || 'unknown',
				repo: ctx.repo || null,
				taskId: ctx.taskId || null,
			};
	} catch {}
	return { trigger: 'unknown', repo: null, taskId: null };
}

function cacheHome() {
	return process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache');
}

export function getShellLogPath() {
	return path.join(cacheHome(), 'grom/shell-audit.log');
}

const SECRET_FLAG_RE =
	/^(--token|--api-key|--apikey|--secret|--password|--client-secret|authorization|bearer|.*token.*|.*secret.*|.*password.*|.*api[-_]?key.*)$/i;
const ENV_SECRET_RE =
	/^(github_token|gh_token|forgejo_token|gitea_token|api_key|.*token.*|.*secret.*)$/i;

function isSecretFlag(s) {
	const v = String(s || '').trim();
	if (!v) return false;
	// --flag=value form: test the flag part
	const eq = v.indexOf('=');
	const flag = eq === -1 ? v : v.slice(0, eq);
	if (SECRET_FLAG_RE.test(flag)) return true;
	if (ENV_SECRET_RE.test(flag)) return true;
	return false;
}

export function redactArgs(cmd, args) {
	const list = Array.isArray(args) ? args : [];
	const out = [];
	const truncated = [];
	let maskNext = false;
	for (let i = 0; i < list.length; i++) {
		let a = String(list[i]);
		if (maskNext) {
			out.push('[redacted]');
			truncated.push(false);
			maskNext = false;
			continue;
		}
		const eq = a.indexOf('=');
		if (eq > 0) {
			const flag = a.slice(0, eq);
			if (isSecretFlag(flag)) {
				out.push(`${flag}=[redacted]`);
				truncated.push(false);
				continue;
			}
		}
		if (isSecretFlag(a)) {
			out.push(a);
			truncated.push(false);
			maskNext = true;
			continue;
		}
		if (a.length > 512) {
			let hash = '';
			try {
				hash = crypto
					.createHash('sha256')
					.update(a)
					.digest('hex')
					.slice(0, 8);
			} catch {
				hash = 'unknown';
			}
			out.push(`<${a.length} chars:sha256:${hash}…>`);
			truncated.push(true);
			continue;
		}
		out.push(a);
		truncated.push(false);
	}
	return { args: out, truncated };
}

function appendShellLine(entry) {
	try {
		const p = getShellLogPath();
		fs.mkdirSync(path.dirname(p), { recursive: true });
		fs.appendFileSync(p, JSON.stringify(entry) + '\n');
	} catch {}
	try {
		schedulePrune();
	} catch {}
}

let _lastPruneCheck = 0;

function schedulePrune() {
	const now = Date.now();
	if (now - _lastPruneCheck < 60000) return;
	_lastPruneCheck = now;
	try {
		const p = getShellLogPath();
		let stat = null;
		try {
			stat = fs.statSync(p);
		} catch {
			return;
		}
		if (!stat || stat.size < 1024 * 1024) return;
		// defer so the child is never blocked
		setImmediate(() => {
			try {
				pruneIfNeeded();
			} catch {}
		});
	} catch {}
}

export function pruneIfNeeded() {
	const p = getShellLogPath();
	let stat = null;
	try {
		stat = fs.statSync(p);
	} catch {
		return { pruned: false };
	}
	if (!stat) return { pruned: false };
	const overSize = stat.size > 5 * 1024 * 1024;
	let lines = null;
	if (!overSize) {
		// only count when big enough to matter
		if (stat.size < 1024 * 1024) return { pruned: false };
		try {
			const raw = fs.readFileSync(p, 'utf8');
			let count = 0;
			for (let i = 0; i < raw.length; i++) if (raw[i] === '\n') count++;
			if (count <= 20000) return { pruned: false };
			lines = raw.split('\n');
		} catch {
			return { pruned: false };
		}
	} else {
		try {
			lines = fs.readFileSync(p, 'utf8').split('\n');
		} catch {
			return { pruned: false };
		}
	}
	try {
		const nonEmpty = lines.filter((l) => l.length);
		if (nonEmpty.length <= 10000) return { pruned: false };
		const keep = nonEmpty.slice(-10000);
		const tmp = `${p}.${process.pid}.tmp`;
		fs.writeFileSync(tmp, keep.join('\n') + '\n');
		fs.renameSync(tmp, p);
		return { pruned: true, kept: keep.length };
	} catch {
		return { pruned: false };
	}
}

export async function execFileLogged(cmd, args, opts) {
	const start = Date.now();
	const rawCtx = getShellContext();
	const ctx = {
		trigger: rawCtx.trigger,
		repo: rawCtx.repo,
		taskId: rawCtx.taskId,
	};
	const list = Array.isArray(args) ? args.map(String) : [];
	const options = opts && typeof opts === 'object' ? opts : {};
	let cwd = null;
	try {
		cwd = options.cwd || process.cwd();
	} catch {
		cwd = null;
	}
	try {
		const { stdout, stderr } = await execFileAsync(cmd, list, options);
		const { args: redacted, truncated } = redactArgs(cmd, list);
		appendShellLine({
			ts: new Date().toISOString(),
			pid: process.pid,
			trigger: ctx.trigger,
			repo: ctx.repo,
			taskId: ctx.taskId,
			cmd: String(cmd),
			args: redacted,
			cwd,
			durationMs: Date.now() - start,
			exit: 0,
			signal: null,
			detached: false,
			truncated,
		});
		return { stdout, stderr };
	} catch (e) {
		const exit = e && typeof e.code === 'number' ? e.code : null;
		const signal =
			(e && e.signal) ||
			(e && typeof e.code === 'string' ? e.code : null) ||
			(e && e.killed ? 'KILLED' : null);
		const { args: redacted, truncated } = redactArgs(cmd, list);
		appendShellLine({
			ts: new Date().toISOString(),
			pid: process.pid,
			trigger: ctx.trigger,
			repo: ctx.repo,
			taskId: ctx.taskId,
			cmd: String(cmd),
			args: redacted,
			cwd,
			durationMs: Date.now() - start,
			exit,
			signal,
			detached: false,
			truncated,
		});
		throw e;
	}
}

export function spawnLogged(cmd, args, opts) {
	const start = Date.now();
	const rawCtx = getShellContext();
	const ctx = {
		trigger: rawCtx.trigger,
		repo: rawCtx.repo,
		taskId: rawCtx.taskId,
	};
	const list = Array.isArray(args) ? args.map(String) : [];
	const options = opts && typeof opts === 'object' ? opts : {};
	const detached = !!options.detached;
	let cwd = null;
	try {
		cwd = options.cwd || process.cwd();
	} catch {
		cwd = null;
	}
	const child = spawn(cmd, list, options);
	if (detached) {
		const { args: redacted, truncated } = redactArgs(cmd, list);
		appendShellLine({
			ts: new Date().toISOString(),
			pid: process.pid,
			trigger: ctx.trigger,
			repo: ctx.repo,
			taskId: ctx.taskId,
			cmd: String(cmd),
			args: redacted,
			cwd,
			durationMs: 0,
			exit: null,
			signal: null,
			detached: true,
			truncated,
		});
		return child;
	}
	let closeFired = false;
	child.once('close', (code, sig) => {
		closeFired = true;
		try {
			const { args: redacted, truncated } = redactArgs(cmd, list);
			appendShellLine({
				ts: new Date().toISOString(),
				pid: process.pid,
				trigger: ctx.trigger,
				repo: ctx.repo,
				taskId: ctx.taskId,
				cmd: String(cmd),
				args: redacted,
				cwd,
				durationMs: Date.now() - start,
				exit: typeof code === 'number' ? code : null,
				signal: typeof sig === 'string' ? sig : null,
				detached: false,
				truncated,
			});
		} catch {}
	});
	child.once('error', (e) => {
		// swallow to avoid unhandled error; close is authoritative.
		// if close never fires, log the spawn error on next tick.
		setImmediate(() => {
			if (closeFired) return;
			try {
				const { args: redacted, truncated } = redactArgs(cmd, list);
				appendShellLine({
					ts: new Date().toISOString(),
					pid: process.pid,
					trigger: ctx.trigger,
					repo: ctx.repo,
					taskId: ctx.taskId,
					cmd: String(cmd),
					args: redacted,
					cwd,
					durationMs: Date.now() - start,
					exit: null,
					signal: (e && e.code) || 'SPAWN_ERROR',
					detached: false,
					truncated,
				});
			} catch {}
		});
	});
	return child;
}

export function readShellLog(opts = {}) {
	const limitRaw = opts.limit != null ? Number(opts.limit) : 500;
	const limit = Number.isFinite(limitRaw)
		? Math.min(1000, Math.max(1, Math.floor(limitRaw)))
		: 500;
	const offsetRaw = opts.offset != null ? Number(opts.offset) : 0;
	const offset = Number.isFinite(offsetRaw)
		? Math.max(0, Math.floor(offsetRaw))
		: 0;
	const repoFilter =
		opts.repo != null && String(opts.repo).trim()
			? String(opts.repo)
			: null;
	const folderFilter =
		opts.folder != null && String(opts.folder).trim()
			? String(opts.folder).trim().toLowerCase()
			: null;
	const cmdFilter =
		opts.cmd != null && String(opts.cmd).trim() ? String(opts.cmd) : null;
	const qFilter =
		opts.q != null && String(opts.q).trim() ? String(opts.q).trim() : null;
	const p = getShellLogPath();
	let content = '';
	try {
		const stat = fs.statSync(p);
		const MAX_TAIL = 512 * 1024;
		if (stat.size > MAX_TAIL) {
			const fd = fs.openSync(p, 'r');
			try {
				const buf = Buffer.alloc(MAX_TAIL);
				fs.readSync(fd, buf, 0, MAX_TAIL, stat.size - MAX_TAIL);
				content = buf.toString('utf8');
				// drop first partial line (cut mid-line)
				const nl = content.indexOf('\n');
				if (nl !== -1) content = content.slice(nl + 1);
			} finally {
				try {
					fs.closeSync(fd);
				} catch {}
			}
		} else {
			content = fs.readFileSync(p, 'utf8');
		}
	} catch {
		return {
			entries: [],
			total: 0,
			failedTotal: 0,
			logTotal: 0,
			commands: [],
			offset,
			hasMore: false,
			truncated: false,
		};
	}
	const matches = [];
	const commands = new Set();
	let failedTotal = 0;
	let logTotal = 0;
	for (const line of content.split('\n')) {
		if (!line.trim()) continue;
		let e = null;
		try {
			e = JSON.parse(line);
		} catch {
			continue;
		}
		if (!e || typeof e.cmd !== 'string') continue;
		logTotal++;
		commands.add(e.cmd);
		if (repoFilter && !(e.repo && String(e.repo).includes(repoFilter)))
			continue;
		if (
			folderFilter &&
			!(e.cwd && String(e.cwd).toLowerCase().includes(folderFilter))
		)
			continue;
		if (cmdFilter && e.cmd !== cmdFilter) continue;
		if (qFilter) {
			const hay = [
				e.cmd || '',
				e.trigger || '',
				...(Array.isArray(e.args) ? e.args : []),
				e.cwd || '',
			].join(' ');
			if (!hay.toLowerCase().includes(qFilter.toLowerCase())) continue;
		}
		matches.push(e);
		if ((e.exit != null && e.exit !== 0) || e.signal) failedTotal++;
	}
	const total = matches.length;
	matches.reverse();
	const entries = matches.slice(offset, offset + limit);
	return {
		entries,
		total,
		failedTotal,
		logTotal,
		commands: [...commands].sort(),
		offset,
		hasMore: offset + entries.length < total,
		truncated: total > offset + limit,
	};
}
