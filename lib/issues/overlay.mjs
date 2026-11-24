// overlay.mjs — local status overlay for SCM/tracker issues (GROM-42).
//
// GitHub/Forgejo only know open/closed, and label writes can fail (no label
// perms, unknown-label errors). The overlay remembers the grom-visible status
// per tracker issue under ~/.local/share/grom/overlays/<owner__repo>/<id>.json
// so the queue can still show In Progress / Dismissed etc.
//
// Read rule (resolveScmStatus): labels win when they name a status; otherwise
// the overlay wins. Terminal overlay (dismissed) wins over a natively-closed
// issue so we remember dismissed-vs-resolved; an active overlay loses to a
// natively-closed issue (source of truth closed) — callers may clearOverlay.
import fs from 'node:fs';
import path from 'node:path';
import { getXdgDataHome } from '../config.mjs';
import {
	normalizeStatus,
	coerceStatus,
	isTerminalStatus,
	parseStatusFromLabels,
	claimedByAgentFromLabels,
} from './status.mjs';

function keyOf(repo) {
	return String(repo).replaceAll('/', '__');
}

export function getOverlaysDir(repo, dataHome) {
	return path.join(
		dataHome || getXdgDataHome(),
		'grom/overlays',
		keyOf(repo),
	);
}

function overlayPath(repo, bugId, dataHome) {
	const safe = String(bugId).replace(/[^a-zA-Z0-9._-]+/g, '_');
	return path.join(getOverlaysDir(repo, dataHome), `${safe}.json`);
}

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
			if (stale) {
				try {
					fs.unlinkSync(lockPath);
				} catch {}
				continue;
			}
			if (Date.now() > deadline)
				throw new Error(`timeout acquiring lock ${lockPath}`);
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
		}
	}
	try {
		return fn();
	} finally {
		try {
			fs.unlinkSync(lockPath);
		} catch {}
	}
}

export function readOverlay(repo, bugId, opts = {}) {
	try {
		const raw = JSON.parse(
			fs.readFileSync(overlayPath(repo, bugId, opts.dataHome), 'utf8'),
		);
		return {
			status: normalizeStatus(raw.status),
			claimedByAgent: raw.claimedByAgent === true,
			updatedAt: raw.updatedAt || null,
		};
	} catch {
		return null;
	}
}

export function writeOverlay(repo, bugId, status, opts = {}) {
	const norm = normalizeStatus(status);
	const obj = {
		bugId: String(bugId),
		repo,
		status: norm,
		claimedByAgent: opts.claimedByAgent === true,
		updatedAt: new Date().toISOString(),
	};
	withLock(overlayPath(repo, bugId, opts.dataHome) + '.lock', () => {
		atomicWriteJson(overlayPath(repo, bugId, opts.dataHome), obj);
	});
	return obj;
}

export function clearOverlay(repo, bugId, opts = {}) {
	try {
		fs.unlinkSync(overlayPath(repo, bugId, opts.dataHome));
		return true;
	} catch {
		return false;
	}
}

// Merge provider state with the overlay. `current` is the provider's raw
// status (e.g. 'open'/'closed'), `labels` the issue's tracker labels. Labels
// win when they name a status or carry the agent marker; otherwise the
// overlay wins. `claimedByAgent` follows the same precedence.
export function resolveScmStatus(
	repo,
	bugId,
	{ status, labels, dataHome } = {},
) {
	const ov = readOverlay(repo, bugId, { dataHome });
	const cur = coerceStatus(status);
	const agentFromLabels = claimedByAgentFromLabels(labels);
	const claimedByAgent = agentFromLabels || ov?.claimedByAgent === true;
	if (!ov) {
		return {
			status: cur === 'closed' ? 'resolved' : cur,
			overlay: null,
			claimedByAgent,
		};
	}
	if (isTerminalStatus(cur) || isTerminalStatus(ov.status)) {
		// Terminal overlay (usually dismissed) is the only memory of which
		// closed bucket we picked — it wins. Stale active overlay loses.
		// Terminals never carry the agent claim.
		if (isTerminalStatus(ov.status))
			return { status: ov.status, overlay: ov, claimedByAgent: false };
		return { status: cur, overlay: null, claimedByAgent: false };
	}
	// Both active: a status label on the tracker wins, else the overlay.
	const labeled = parseStatusFromLabels(labels);
	if (labeled !== 'open')
		return { status: labeled, overlay: null, claimedByAgent };
	return { status: ov.status, overlay: ov, claimedByAgent };
}
