// undo-actions.js — GROM-GR-137: the undo toast's reopen seams for bug/PR
// closes. Closes already landed on the host, so Undo is a prompt reverse
// action through the existing reopen endpoints, not a deferred write.
import { canonicalBugRef } from './utils.js';
import { showToast } from './toast.js';
import { invalidateIssueHistory } from './api.js';
import { load, unmarkBugClosed, unmarkPrSettled } from './overview-store.js';
import { showUndoToast } from './undo.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

function dedupeBugs(items) {
	const seen = new Set();
	const out = [];
	for (const it of items || []) {
		const bugId = it?.bugId || it?.id;
		if (!bugId) continue;
		const repo = it?.repo || null;
		const key = `${repo || ''}:${bugId}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ bugId, repo });
	}
	return out;
}

function dedupePrs(items) {
	const seen = new Set();
	const out = [];
	for (const it of items || []) {
		const repo = it?.repo || null;
		const pr = it?.pr ?? it?.number ?? it?.prNum;
		if (!repo || pr == null) continue;
		const key = `${repo}:${pr}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ repo, pr: String(pr) });
	}
	return out;
}

function withFailed(base, failed, note) {
	const n = Math.max(0, Number(failed) || 0);
	let msg = base;
	if (n > 0) msg += ` — ${n} failed`;
	if (note) msg += ` — ${note}`;
	return msg;
}

function pruneComments(key) {
	try {
		if (window._prCommentsCache) delete window._prCommentsCache[key];
	} catch {}
}

function pruneBugComments(repo, bugId) {
	try {
		if (window._bugCommentsCache)
			delete window._bugCommentsCache[`${repo || ''}:${bugId}`];
	} catch {}
}

async function reopenBugs(list) {
	const n = list.length;
	showToast(
		n === 1
			? `Reopening ${canonicalBugRef(list[0].bugId, list[0].repo)}…`
			: `Reopening ${n} bugs…`,
		2500,
	);
	let alreadyOpenCount = 0;
	const failures = [];
	for (const item of list) {
		try {
			const r = await fetch(
				`/api/bugs/${encodeURIComponent(item.bugId)}/reopen`,
				{
					method: 'POST',
					headers: JSON_HEADERS,
					body: JSON.stringify({ repo: item.repo || undefined }),
				},
			);
			const j = await r.json().catch(() => ({}));
			if (!r.ok)
				throw new Error(j.error || `reopen failed (${r.status})`);
			if (j.ok === false) throw new Error(j.error || 'reopen failed');
			if (j.alreadyOpen) alreadyOpenCount++;
			unmarkBugClosed(item.bugId);
			pruneBugComments(item.repo, item.bugId);
			if (item.repo) invalidateIssueHistory(item.repo);
		} catch (e) {
			failures.push({ ...item, error: e?.message || String(e) });
		}
	}
	try {
		await load();
	} catch {}
	if (failures.length) {
		showToast(
			failures.length === n
				? `Undo failed: ${failures[0].error}`
				: `Undo failed for ${failures.length} of ${n} bugs — ${failures[0].error}`,
			5000,
		);
	} else if (alreadyOpenCount === n) {
		showToast('Already open — refreshed', 2500);
	} else if (n === 1) {
		showToast(
			`Reopened ${canonicalBugRef(list[0].bugId, list[0].repo)} ✓`,
			2500,
		);
	} else {
		showToast(`Reopened ${n} bugs ✓`, 2500);
	}
}

async function reopenPrs(list) {
	const n = list.length;
	showToast(
		n === 1 ? `Reopening PR #${list[0].pr}…` : `Reopening ${n} PRs…`,
		2500,
	);
	let alreadyOpenCount = 0;
	const failures = [];
	for (const item of list) {
		try {
			const r = await fetch(`/api/prs/${item.repo}/${item.pr}/reopen`, {
				method: 'POST',
				headers: JSON_HEADERS,
				body: JSON.stringify({ comment: null }),
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok) {
				// already open elsewhere: the reverse state is reached, not a failure
				if (j.code === 'ALREADY_OPEN') {
					alreadyOpenCount++;
				} else
					throw new Error(j.error || `reopen failed (${r.status})`);
			}
			unmarkPrSettled(item.repo, item.pr);
			pruneComments(`${item.repo}:${item.pr}`);
		} catch (e) {
			failures.push({ ...item, error: e?.message || String(e) });
		}
	}
	try {
		await load();
	} catch {}
	if (failures.length) {
		showToast(
			failures.length === n
				? `Undo failed: ${failures[0].error}`
				: `Undo failed for ${failures.length} of ${n} PRs — ${failures[0].error}`,
			5000,
		);
	} else if (alreadyOpenCount === n) {
		showToast('Already open — refreshed', 2500);
	} else if (n === 1) {
		showToast(`Reopened PR #${list[0].pr} ✓`, 2500);
	} else {
		showToast(`Reopened ${n} PRs ✓`, 2500);
	}
}

// Bugs closed from the dashboard (single or bulk). `failed` counts items in
// the same action that did not close, so a partial batch says so in the toast.
export function showBugCloseUndoToast({ items, failed = 0, note = null } = {}) {
	const list = dedupeBugs(items);
	if (!list.length) return false;
	const failedN = Math.max(0, Number(failed) || 0);
	const total = list.length + failedN;
	let message;
	if (list.length === 1 && !failedN) {
		message = `Closed ${canonicalBugRef(list[0].bugId, list[0].repo)}`;
		if (note) message += ` — ${note}`;
	} else {
		const base = failedN
			? `Closed ${list.length} of ${total} bugs`
			: `Closed ${list.length} bugs`;
		message = withFailed(base, failedN, note);
	}
	showUndoToast({
		message,
		onUndo: () => reopenBugs(list),
		errorPrefix: 'Undo failed',
	});
	return true;
}

// PRs closed/declined from the dashboard (single or bulk). `label` is the
// past tense the caller already shows ("Closed" / "Declined").
export function showPrCloseUndoToast({
	items,
	label = 'Closed',
	failed = 0,
	note = null,
} = {}) {
	const list = dedupePrs(items);
	if (!list.length) return false;
	const failedN = Math.max(0, Number(failed) || 0);
	const total = list.length + failedN;
	let message;
	if (list.length === 1 && !failedN) {
		message = `${label} PR #${list[0].pr}`;
		if (note) message += ` — ${note}`;
	} else {
		const base = failedN
			? `${label} ${list.length} of ${total} PRs`
			: `${label} ${list.length} PRs`;
		message = withFailed(base, failedN, note);
	}
	showUndoToast({
		message,
		onUndo: () => reopenPrs(list),
		errorPrefix: 'Undo failed',
	});
	return true;
}

// Background task settle hook: a close task that finished now owns the toast
// (one aggregated toast for the whole batch). Returns true when it showed one;
// false when there were no closed items and the caller should keep its
// generic task toast.
export function showCloseUndoFromTask(task) {
	if (!task || task.status !== 'done') return false;
	const failed = Number(task.progress?.failed) || 0;
	const done = (task.items || []).filter(
		(it) => it && it.status === 'done' && !it.alreadyClosed,
	);
	if (task.type === 'bug-close' || task.type === 'bulk-bug-close') {
		const list = dedupeBugs(
			done.map((it) => ({
				bugId: it.bugId,
				repo: it.repo || task.repo || null,
			})),
		);
		if (!list.length) return false;
		return showBugCloseUndoToast({ items: list, failed });
	}
	if (task.type === 'bulk-close') {
		const list = dedupePrs(
			done.map((it) => ({ repo: it.repo, pr: it.pr })),
		);
		if (!list.length) return false;
		return showPrCloseUndoToast({ items: list, failed });
	}
	return false;
}
