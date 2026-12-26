// quick-actions.js — background variants of merge/deploy/close used by the
// hold-to-confirm gesture. Same endpoints the confirmation dialogs call, but
// always in the background and without opening a drawer.

import { S } from './state.js';
import { showToast } from './chrome.js';
import { trackBackgroundTask } from './tasks.js';
import {
	load,
	markAutoMergeQueued,
	markBugClosed,
	markPrMergePending,
	pruneBugFromOverview,
	recordPrMergeFailure,
	unmarkPrMergePending,
} from './overview-store.js';
import { attachHoldConfirm } from './hold-confirm.js';
import { showPrCloseUndoToast } from './undo-actions.js';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function postJson(url, payload) {
	const r = await fetch(url, {
		method: 'POST',
		headers: JSON_HEADERS,
		body: JSON.stringify(payload),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok && !j.background)
		throw new Error(j.error || `failed (${r.status})`);
	if (j.error && !j.ok && !j.background) throw new Error(j.error);
	return j;
}

export async function quickDeploy(repo, opts = {}) {
	const pr =
		S.view === 'pr' && S.selectedRepo === repo && S.selectedPR != null
			? String(S.selectedPR)
			: null;
	const body = pr
		? { repo, background: true, pr }
		: { repo, background: true };
	if (opts.envs) body.envs = opts.envs;
	else if (opts.env) body.env = opts.env;
	const j = await postJson('/api/deploy', body);
	if (!j.taskId) throw new Error(j.error || 'deploy did not start');
	trackBackgroundTask(j.taskId, 'deploy', 'Deploying ' + repo);
	return j;
}

export async function quickMerge(
	repo,
	pr,
	{ deleteBranch, allowDeleteParentBranch, auto } = {},
) {
	const j = await postJson('/api/merge', {
		repo,
		pr,
		deleteBranch: !!deleteBranch,
		...(allowDeleteParentBranch ? { allowDeleteParentBranch: true } : {}),
		background: true,
		auto: !!auto,
	});
	if (j.background && j.taskId) {
		if (auto) {
			try {
				markAutoMergeQueued(repo, pr);
			} catch {}
		} else {
			// merging right now — rail + buttons read as "merging" until the
			// server reports the PR merged
			markPrMergePending(repo, pr);
		}
		trackBackgroundTask(j.taskId, 'merge', 'Merging ' + repo + '#' + pr);
		return j;
	}
	if (j.ok) {
		if (j.autoQueued) {
			try {
				markAutoMergeQueued(repo, pr);
			} catch {}
		}
		showToast(j.autoQueued ? 'Auto-merge queued ✓' : 'Merged ✓');
		return j;
	}
	const staleBase = String(j.code || '').startsWith('STALE_BASE');
	try {
		unmarkPrMergePending(repo, pr);
		recordPrMergeFailure(repo, pr, {
			error: j.error,
			raw: j.raw,
			retryable: !!j.retryable,
			code: j.code,
			staleBase: j.staleBase?.detail,
		});
	} catch {}
	throw new Error(
		staleBase
			? `Merge blocked — the branch reverts files on the target. Open ${repo}#${pr} to repair it.`
			: j.error || 'merge failed',
	);
}

export async function quickClosePr(repo, pr, opts = {}) {
	const {
		deleteBranch = false,
		closeLinkedIssue = false,
		closeState = 'dismissed',
		label = 'Closed',
	} = opts;
	const j = await postJson(`/api/prs/${repo}/${pr}/close`, {
		deleteBranch,
		closeLinkedIssue,
		closeState,
	});
	if (j.background && j.taskId) {
		trackBackgroundTask(j.taskId, 'pr-close', `Closing ${repo}#${pr}`);
		return j;
	}
	if (window._prCommentsCache)
		delete window._prCommentsCache[`${repo}:${pr}`];
	const past = /ed$/.test(label) ? label : label + 'd';
	const note = [j.closeWarning, j.deletedBranch ? 'branch deleted' : '']
		.filter(Boolean)
		.join(' · ');
	showPrCloseUndoToast({
		items: [{ repo, pr }],
		label: past,
		note: note || null,
	});
	await load().catch(() => {});
	return j;
}

export async function quickCloseBug(bugId, repo) {
	const j = await postJson('/api/close', {
		bugId,
		...(repo ? { repo } : {}),
		background: true,
	});
	if (!j.taskId) throw new Error(j.error || 'close did not start');
	try {
		pruneBugFromOverview(bugId);
		markBugClosed(bugId);
	} catch {}
	trackBackgroundTask(j.taskId, 'bug-close', 'Closing ' + bugId);
	return j;
}

/** Wrap a quick action so a failed background request still surfaces a toast. */
function guarded(label, fn) {
	return async () => {
		try {
			await fn();
		} catch (e) {
			showToast(`${label} failed: ${e.message}`, 4000);
			throw e;
		}
	};
}

/** Attach a hold-to-deploy gesture to `button` (no-op when deploy is unset). */
export function attachQuickDeploy(
	button,
	repo,
	{ enabled = true, getEnvs } = {},
) {
	if (!button || !enabled) return () => {};
	return attachHoldConfirm(button, {
		idleLabel: 'Deploy now',
		confirmedLabel: 'Deploying…',
		describe: `Deploys ${repo} in the background`,
		onConfirm: guarded('Deploy', () =>
			quickDeploy(repo, getEnvs ? { envs: getEnvs() } : {}),
		),
	});
}

/** Attach a hold-to-merge gesture; options come from the rail checkboxes. */
export function attachQuickMerge(
	button,
	{ repo, pr, isDisabled, getOptions, onDispatched },
) {
	if (!button) return () => {};
	return attachHoldConfirm(button, {
		idleLabel: 'Merge',
		confirmedLabel: 'Merging…',
		describe: `Squash merges PR #${pr}`,
		isDisabled,
		onConfirm: guarded('Merge', async () => {
			await quickMerge(repo, pr, getOptions?.() || {});
			try {
				await onDispatched?.();
			} catch {}
		}),
	});
}

/** Attach a hold-to-close gesture for a PR (Close/Decline). */
export function attachQuickClosePr(
	button,
	{ repo, pr, isDisabled, getOptions, label },
) {
	if (!button) return () => {};
	return attachHoldConfirm(button, {
		idleLabel: label || 'Close',
		confirmedLabel: (label || 'Close') + 'd…',
		describe: `Closes PR #${pr} without the dialog`,
		isDisabled,
		onConfirm: guarded(label || 'Close', () =>
			quickClosePr(repo, pr, getOptions?.() || {}),
		),
	});
}

/** Attach a hold-to-close gesture for the linked bug (rail step 3). */
export function attachQuickCloseBug(button, { bugId, repo, isDisabled }) {
	if (!button || !bugId) return () => {};
	return attachHoldConfirm(button, {
		idleLabel: 'Close now',
		confirmedLabel: 'Closing…',
		describe: `Closes ${bugId} in the background`,
		isDisabled,
		onConfirm: guarded('Close', () => quickCloseBug(bugId, repo)),
	});
}
