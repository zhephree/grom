// tasks.js — background task queue (bar, /tasks view, kill/log/prune) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { ansiToHtml, canonicalBugRef, esc, flashFresh } from './utils.js';
import { icon } from './icons.js';
import { dismissModal, onModalClose } from './modal-drawer.js';
import { showToast, updateChrome } from './chrome.js';
import { render } from './app.js';
import { pushUrl, replaceUrl } from './router.js';
import {
	pruneBugFromOverview,
	markPrSettled,
	prunePrFromOverview,
	markDeployed,
	unmarkPrMergePending,
	recordPrMergeFailure,
	clearPrMergeFailure,
	load,
} from './overview-store.js';
import { scheduleDockUpdate } from './bottom-dock.js';
import { dispatchSound } from './sound.js';
import {
	syncAutofixFromTasks,
	AUTOFIX_STOPPED,
	isAutofixFailureOutcome,
} from './autofix.js';
import { renderConfigRail } from './config.js';
import { skeletonFor } from './skeleton.js';
import { emptyState } from './empty-state.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import { armCopyFeedback, copyWithFeedback } from './copy-feedback.js';
import { queueBatchSignature, queueBatchProgressed } from './queue-batch.js';
import { showCloseUndoFromTask } from './undo-actions.js';
import { UNDO_MS } from './undo.js';

export function taskTypeLabel(t) {
	const m = {
		'bulk-merge': 'Bulk merge',
		'bulk-close': 'Bulk close',
		'bulk-bug-close': 'Bulk bug close',
		'bulk-bug-reopen': 'Bulk bug reopen',
		'bug-close': 'Bug close',
		'bug-reopen': 'Bug reopen',
		merge: 'Merge',
		deploy: 'Deploy',
		scan: 'Scan',
		autofix: 'Autofix',
		'batch-autofix': 'Batch autofix',
		watch: 'Watch',
		chaperone: 'Chaperone',
	};
	return m[t.type] || t.type || 'Task';
}
export function isTaskActive(t) {
	return (
		t.status === 'running' ||
		t.status === 'queued' ||
		t.status === 'starting'
	);
}
export function taskAgentInfo(t) {
	const a = t?.agent;
	if (!a) return null;
	if (typeof a === 'string')
		return { name: a, role: null, model: null, label: a };
	const name = a.name || '';
	if (!name) return null;
	const role = a.role || null;
	return {
		name,
		role,
		model: a.model || null,
		label: role && role !== name ? `${role} (${name})` : name,
	};
}
export function taskAgentLabel(t) {
	const a = taskAgentInfo(t);
	return a ? a.label : '';
}
// A task stopped on a person: distinct from failed and from active work.
export function isTaskWaiting(t) {
	if (!t) return false;
	if (t.status !== 'waiting-human' && t.status !== 'needs-human')
		return false;
	return !(t.handoff && t.handoff.state === 'resolved');
}
// Chaperone runs come as a pair per PR (the chaperone loop + the autofix job it
// drives). Keep both out of the floating task bar so that pair can't pop it
// open on its own; they stay in Config → Tasks, the rail count and toasts.
export function isChaperoneQuietTask(t, allTasks = []) {
	if (!t) return false;
	if (t.type === 'chaperone') return true;
	if (t.type === 'autofix' && t.repo && t.pr != null) {
		return allTasks.some(
			(s) =>
				s &&
				s.type === 'chaperone' &&
				s.repo === t.repo &&
				String(s.pr) === String(t.pr),
		);
	}
	return false;
}
export function taskProgress(t) {
	const p = t.progress || {};
	return {
		total: p.total || 0,
		done: p.done || 0,
		succeeded: p.succeeded || 0,
		failed: p.failed || 0,
		current: p.current || null,
	};
}
// progress.current arrives as { repo, pr? } / { repo, bugId? } from the
// task runner (lib/tasks/run.mjs) — never interpolate it raw or rows
// read "now: [object Object]". Render it like item labels do.
export function taskCurrentText(current) {
	if (current == null) return '';
	if (typeof current === 'string') return current;
	if (typeof current === 'object') {
		const repo = current.repo || '';
		if (current.pr) return `${repo}#${current.pr}`;
		if (current.bugId)
			return (
				canonicalBugRef(current.bugId, repo) || String(current.bugId)
			);
		if (repo) return String(repo);
	}
	return '';
}
export function taskProgressText(t) {
	const p = taskProgress(t);
	const now = isTaskActive(t) ? taskCurrentText(p.current) : '';
	if (p.total > 1)
		return `${p.done}/${p.total}${p.failed ? ` · ${p.failed} failed` : ''}${now ? ` · now: ${now}` : ''}`;
	if (t.status === 'queued') return 'queued';
	if (isTaskWaiting(t))
		return t.handoff?.state === 'acknowledged'
			? 'acknowledged'
			: 'waiting on a person';
	if (isTaskActive(t)) return now ? `now: ${now}` : 'running…';
	if (t.status === 'failed' && p.failed)
		return `failed${p.total > 1 ? ` ${p.failed}/${p.total}` : ''}`;
	return t.status;
}
export function taskProgressBucket(t) {
	const p = taskProgress(t);
	if (!p.total) return isTaskActive(t) ? 0 : 100;
	return Math.min(100, Math.max(0, Math.round((p.done / p.total) * 100)));
}
function taskItemLabel(it, t) {
	if (it.repo && it.pr) return `${it.repo}#${it.pr}`;
	if (it.bugId) return canonicalBugRef(it.bugId, it.repo || t?.repo);
	if (it.repo) return String(it.repo);
	if (it.pr) return `#${it.pr}`;
	return 'item';
}
export function taskSubject(t) {
	const items = t.items || [];
	if (t.label && !items.length) return t.label;
	if (t.repo && t.pr) return `${t.repo}#${t.pr}`;
	if (items.length) {
		const base = taskItemLabel(items[0], t);
		return items.length > 1 ? `${base} +${items.length - 1} more` : base;
	}
	if (t.bugId) return canonicalBugRef(t.bugId, t.repo);
	if (t.repo)
		return t.type === 'scan' && t.category
			? `${t.repo} · ${t.category}`
			: t.repo;
	const p = taskProgress(t);
	if (p.total > 1) return `${p.total} bugs`;
	return '';
}
export function isTaskAttention(t) {
	if (!t || isTaskActive(t) || isTaskWaiting(t)) return false;
	if (t.status === 'failed' || t.status === 'error' || t.status === 'dead')
		return true;
	const p = taskProgress(t);
	if (p.failed > 0) return true;
	return (t.items || []).some((it) => it.status === 'failed');
}
export function isTaskFinished(t) {
	return !!t && !isTaskActive(t) && !isTaskWaiting(t) && !isTaskAttention(t);
}
function taskFailedCount(t) {
	const p = taskProgress(t);
	const itemFailed = (t.items || []).filter(
		(it) => it.status === 'failed',
	).length;
	return Math.max(p.failed || 0, itemFailed);
}
export function taskOutcome(t) {
	if (!t) return { label: 'done', tone: 'neutral' };
	if (isTaskActive(t)) {
		const label =
			t.status === 'queued'
				? 'queued'
				: t.status === 'starting'
					? 'starting'
					: 'running';
		return {
			label,
			tone: t.status === 'running' ? 'active' : 'neutral',
			title: taskProgressText(t),
		};
	}
	const reason = String(t.reason || '').trim();
	const r = reason.toLowerCase();
	if (t.status === 'failed' || t.status === 'error')
		return { label: 'failed', tone: 'fail', title: reason || 'failed' };
	if (isTaskWaiting(t)) {
		const h = t.handoff || {};
		return {
			label: h.state === 'acknowledged' ? 'acknowledged' : 'waiting',
			tone: 'wait',
			title: h.decision || reason || 'waiting on a person',
		};
	}
	if (t.status === 'dead')
		return {
			label: 'failed',
			tone: 'fail',
			title: reason || 'process died',
		};
	if (t.status === 'cancelled' || t.status === 'killed')
		return {
			label: 'cancelled',
			tone: 'neutral',
			title: reason || 'cancelled',
		};
	const failed = taskFailedCount(t);
	const p = taskProgress(t);
	if (failed > 0) {
		const partial = p.succeeded > 0;
		return {
			label: partial ? 'partial' : 'failed',
			tone: partial ? 'warn' : 'fail',
			title: `${p.succeeded || 0} succeeded · ${failed} failed`,
		};
	}
	if ((t.items || []).some((it) => it.autoQueued))
		return { label: 'queued', tone: 'warn', title: 'auto-merge queued' };
	if (r === 'handoff-resolved')
		return {
			label: 'resolved',
			tone: 'ok',
			title: t.handoff?.resolution || t.handoff?.decision || reason,
		};
	if (r === 'merged') return { label: 'merged', tone: 'ok' };
	if (r === 'timeout')
		return { label: 'timed out', tone: 'warn', title: reason };
	if (r === 'handed-off') return { label: 'handed off', tone: 'ok' };
	if (r === 'already-fixed') return { label: 'already fixed', tone: 'ok' };
	if (r === 'no-pr') return { label: 'no PR', tone: 'warn', title: reason };
	if (r === 'closed') return { label: 'closed', tone: 'neutral' };
	if (r === 'flap-guard') return { label: 'flap guard', tone: 'warn' };
	if (r === 'pid-dead')
		return { label: 'failed', tone: 'fail', title: 'process died' };
	if (r === 'monitor-dead')
		return { label: 'failed', tone: 'fail', title: 'monitor died' };
	if (r === 'start-timeout')
		return { label: 'timed out', tone: 'warn', title: reason };
	if (r === 'lookup-failed')
		return { label: 'failed', tone: 'fail', title: reason };
	if (r === 'crashed')
		return { label: 'failed', tone: 'fail', title: reason };
	if (r === 'not-stale')
		return { label: 'skipped', tone: 'neutral', title: reason };
	if (r === 'start-failed')
		return { label: 'failed', tone: 'fail', title: reason };
	if (r) {
		const label = r.replace(/[-_]+/g, ' ').slice(0, 28);
		return { label, tone: 'neutral', title: reason };
	}
	if (t.type === 'merge' || t.type === 'bulk-merge')
		return { label: 'merged', tone: 'ok' };
	if (t.type === 'deploy') return { label: 'deployed', tone: 'ok' };
	if (t.type === 'bug-close' || t.type === 'bulk-bug-close')
		return { label: 'closed', tone: 'ok' };
	if (t.type === 'bug-reopen' || t.type === 'bulk-bug-reopen')
		return { label: 'reopened', tone: 'ok' };
	if (t.type === 'watch') return { label: 'done', tone: 'neutral' };
	return { label: t.status ? String(t.status) : 'done', tone: 'neutral' };
}
function taskWarnings(t) {
	const out = [];
	for (const it of t.items || []) {
		if (it.closeWarning) out.push(String(it.closeWarning));
		if (it.warning) out.push(String(it.warning));
	}
	if (t.warning) out.push(String(t.warning));
	return [...new Set(out.filter(Boolean))];
}
function taskErrors(t) {
	const out = [];
	for (const it of t.items || []) {
		if (it.status === 'failed' && it.error) out.push(String(it.error));
	}
	if (t.error) out.push(String(t.error));
	if (
		!out.length &&
		t.reason &&
		(t.status === 'failed' || t.status === 'dead' || t.status === 'error')
	)
		out.push(String(t.reason));
	return [...new Set(out.filter(Boolean))];
}
function taskAlert(t) {
	if (isTaskWaiting(t)) return null;
	const errors = taskErrors(t);
	if (errors.length)
		return { text: errors[0], title: errors.join('\n'), tone: 'error' };
	const warnings = taskWarnings(t);
	if (warnings.length)
		return { text: warnings[0], title: warnings.join('\n'), tone: 'warn' };
	return null;
}
function taskItemsSummary(t) {
	const items = t.items || [];
	const done = items.filter((it) => it.status === 'done').length;
	const failed = items.filter((it) => it.status === 'failed').length;
	const skipped = items.filter((it) => it.status === 'skipped').length;
	let out = `${items.length} items — ${done} done`;
	if (failed) out += ` · ${failed} failed`;
	if (skipped) out += ` · ${skipped} skipped`;
	return out;
}
function taskSearchText(t) {
	const parts = [
		t.type,
		taskTypeLabel(t),
		taskSubject(t),
		t.status,
		t.reason,
		taskOutcome(t).label,
		t.repo,
		t.pr,
		t.bugId,
		t.category,
		t.label,
		t.agent?.name,
		t.agent?.role,
		t.agent?.model,
		t.owner,
		t.handoff?.decision,
		t.handoff?.requestedBy,
		t.handoff?.responder,
		t.handoff?.state,
		t.handoff?.resolution,
		t.handoff?.acknowledgedBy,
		t.handoff?.resolvedBy,
		...taskWarnings(t),
		...taskErrors(t),
	];
	for (const it of t.items || []) {
		parts.push(
			it.repo,
			it.pr,
			it.bugId,
			it.linkedBugId,
			it.closeResult?.bugId,
			it.status,
			it.error,
			it.warning,
			it.closeWarning,
		);
	}
	return parts.filter(Boolean).join(' ').toLowerCase();
}
function hashTaskText(text) {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return (h >>> 0).toString(36);
}
function taskRowSignature(t) {
	const items = (t.items || []).map((it) => [
		it.repo || '',
		it.pr || '',
		it.bugId || '',
		it.status || '',
		it.error || '',
		it.warning || '',
		it.closeWarning || '',
		it.autoQueued ? '1' : '0',
	]);
	const outcome = taskOutcome(t);
	const alert = taskAlert(t);
	const active = isTaskActive(t);
	return hashTaskText(
		JSON.stringify([
			t.id,
			t.type,
			t.status,
			t.reason || '',
			taskTypeLabel(t),
			taskSubject(t),
			outcome.label,
			outcome.tone,
			alert?.text || '',
			alert?.tone || '',
			t.repo || '',
			t.pr || '',
			t.bugId || '',
			t.source || '',
			t.category || '',
			t.label || '',
			active ? taskProgressText(t) : '',
			active ? taskProgressBucket(t) : '',
			(t.items || []).length > 1 ? taskItemsSummary(t) : '',
			t.agent ? [t.agent.name, t.agent.role, t.agent.model] : null,
			t.owner || '',
			t.handoff
				? [
						t.handoff.state,
						t.handoff.decision,
						t.handoff.requestedBy,
						t.handoff.responder,
						t.handoff.acknowledgedBy,
						t.handoff.resolvedBy,
						t.handoff.resolution,
					]
				: null,
			items,
		]),
	);
}
export function taskWhenText(iso) {
	if (!iso) return '—';
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return '—';
	const diff = Math.max(0, Date.now() - d.getTime());
	if (diff < 60000) return 'just now';
	const mins = Math.floor(diff / 60000);
	if (mins < 60) return `${mins}m ago`;
	const hours = Math.floor(mins / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.floor(hours / 24);
	if (days < 30) return `${days}d ago`;
	try {
		return d.toLocaleDateString('en-US', {
			month: 'short',
			day: 'numeric',
		});
	} catch {
		return `${days}d ago`;
	}
}
function taskWhenTitle(iso) {
	if (!iso) return '';
	try {
		return new Date(iso).toLocaleString();
	} catch {
		return String(iso);
	}
}
export function taskDurationText(t) {
	if (!t || !t.startedAt) return '—';
	const start = new Date(t.startedAt).getTime();
	if (Number.isNaN(start)) return '—';
	let end = Date.now();
	if (t.endedAt) {
		end = new Date(t.endedAt).getTime();
		if (Number.isNaN(end)) return '—';
	} else if (!isTaskActive(t)) return '—';
	const sec = Math.max(0, Math.round((end - start) / 1000));
	if (sec < 60) return `${sec}s`;
	const m = Math.floor(sec / 60);
	const rm = sec % 60;
	if (m < 60) return rm ? `${m}m ${rm}s` : `${m}m`;
	const h = Math.floor(m / 60);
	const rh = m % 60;
	return rh ? `${h}h ${rh}m` : `${h}h`;
}
function taskRangeTitle(t) {
	if (!t?.startedAt) return '';
	const start = taskWhenTitle(t.startedAt);
	if (!t.endedAt) return start;
	return `${start} → ${taskWhenTitle(t.endedAt)}`;
}
export function trackBackgroundTask(taskId, type, label, opts = {}) {
	const total = Number(opts.total) || 0;
	S._optimisticTasks.set(taskId, {
		ts: Date.now(),
		job: {
			id: taskId,
			type,
			status: 'queued',
			progress: { total, done: 0, succeeded: 0, failed: 0 },
			items: opts.items || [],
			...(opts.payload ? { payload: opts.payload } : {}),
			label,
			startedAt: new Date().toISOString(),
		},
	});
	showToast(label + ' — started in background');
	refreshTasks();
}
export const TASK_BAR_RECENT_MS = 30000;
// active bulk-merge progress changed (current PR or done count) — the PR
// list reads Merging/Queued off S.tasksCache, so it has to repaint.
let _lastBulkMergeSig = '';
let _lastQueueBatchSig = '';
let _lastChaperoneSig = '';
function taskEndedRecently(t) {
	if (!t || !t.endedAt) return false;
	const ms = Date.now() - new Date(t.endedAt).getTime();
	return ms >= 0 && ms < TASK_BAR_RECENT_MS;
}
function isTaskDismissed(id) {
	try {
		return S._dismissedTasks && S._dismissedTasks.has(id);
	} catch {
		return false;
	}
}
export function dismissTaskLocal(id) {
	try {
		if (!S._dismissedTasks) S._dismissedTasks = new Set();
		S._dismissedTasks.add(id);
		const arr = [...S._dismissedTasks].slice(-200);
		S._dismissedTasks = new Set(arr);
		localStorage.setItem('grom:dismissedTasks', JSON.stringify(arr));
	} catch {}
	S._taskSettledAt.delete(id);
}
export function undismissTaskLocal(id) {
	try {
		if (!S._dismissedTasks) return;
		S._dismissedTasks.delete(id);
		const arr = [...S._dismissedTasks].slice(-200);
		S._dismissedTasks = new Set(arr);
		if (arr.length)
			localStorage.setItem('grom:dismissedTasks', JSON.stringify(arr));
		else localStorage.removeItem('grom:dismissedTasks');
	} catch {}
}
try {
	const raw = localStorage.getItem('grom:dismissedTasks');
	if (raw) {
		const arr = JSON.parse(raw);
		if (Array.isArray(arr)) S._dismissedTasks = new Set(arr.slice(-200));
	}
} catch {}
if (!S._dismissedTasks) S._dismissedTasks = new Set();
// Background merge tasks settle without a modal: record their per-item gate
// verdict as the PR's merge failure (or clear it on success) once per task.
// Remembered across reloads so a failure that landed before the page loaded
// still flags the PR, without re-flagging after the user dismisses the card.
const _mergeTaskSeen = new Set();
try {
	const raw = localStorage.getItem('grom:mergeTaskSeen');
	const arr = raw ? JSON.parse(raw) : [];
	if (Array.isArray(arr))
		for (const id of arr.slice(-200)) _mergeTaskSeen.add(String(id));
} catch {}
function markMergeTaskSeen(id) {
	_mergeTaskSeen.add(String(id));
	try {
		localStorage.setItem(
			'grom:mergeTaskSeen',
			JSON.stringify([..._mergeTaskSeen].slice(-200)),
		);
	} catch {}
}
export async function refreshTasks() {
	try {
		const [r, pendingRes] = await Promise.all([
			fetch('/api/tasks'),
			fetch('/api/deploy/pending').catch(() => null),
		]);
		if (!r.ok) {
			if (!_tasksLoaded) {
				_tasksLoaded = true;
				_tasksLoadError = true;
				if (S.view === 'tasks') renderTasksView();
			}
			return;
		}
		const data = await r.json();
		const wasLoaded = _tasksLoaded;
		_tasksLoaded = true;
		_tasksLoadError = false;
		if (pendingRes && pendingRes.ok) {
			try {
				const d = await pendingRes.json();
				S.deployPending = Array.isArray(d.pending) ? d.pending : [];
			} catch {}
		}
		let server = (data.tasks || []).filter((t) => !isTaskDismissed(t.id));
		const now = Date.now();
		for (const [k, e] of S._optimisticTasks.entries()) {
			if (now - e.ts > 30000) S._optimisticTasks.delete(k);
		}
		const ids = new Set(server.map((t) => t.id));
		for (const k of [...S._optimisticTasks.keys()]) {
			if (ids.has(k)) S._optimisticTasks.delete(k);
		}
		for (const [k, e] of S._optimisticTasks.entries()) {
			if (!ids.has(k)) server = [e.job, ...server];
		}
		let tasksSettled = false;
		let settledMerge = false;
		for (const t of server) {
			const prev = S._taskPrevStatus.get(t.id);
			if (
				(t.type === 'merge' || t.type === 'bulk-merge') &&
				(t.status === 'done' ||
					t.status === 'failed' ||
					t.status === 'cancelled' ||
					t.status === 'dead') &&
				!_mergeTaskSeen.has(String(t.id))
			) {
				markMergeTaskSeen(t.id);
				let recordedFailure = false;
				let failedPrItem = false;
				for (const item of t.items || []) {
					if (!item.repo || item.pr == null) continue;
					try {
						if (item.status === 'failed') {
							failedPrItem = true;
							recordPrMergeFailure(item.repo, item.pr, {
								error: item.error,
								raw: item.raw,
								retryable: !!item.retryable,
								code: item.code,
								staleBase: item.staleBase?.detail,
							});
							recordedFailure = true;
						} else if (item.status === 'done') {
							clearPrMergeFailure(item.repo, item.pr);
						}
					} catch {}
				}
				// a single merge that failed before recording an item (runner
				// error) still carries repo/pr + reason on the task itself
				if (
					!failedPrItem &&
					t.type === 'merge' &&
					t.status === 'failed' &&
					t.repo &&
					t.pr != null
				) {
					try {
						recordPrMergeFailure(t.repo, t.pr, {
							error: t.reason || 'Merge failed',
						});
						recordedFailure = true;
					} catch {}
				}
				if (recordedFailure) tasksSettled = true;
			}
			if (
				prev &&
				prev !== t.status &&
				(t.status === 'done' ||
					t.status === 'failed' ||
					t.status === 'cancelled' ||
					t.status === 'waiting-human' ||
					t.status === 'needs-human')
			) {
				const p = taskProgress(t);
				const frac = p.total > 1 ? ` (${p.succeeded}/${p.total})` : '';
				// a PR-less autofix settles done but produced nothing — say
				// failed like the reconcile poll does, not "Autofix done".
				const autofixNoPr =
					t.type === 'autofix' &&
					t.status === 'done' &&
					isAutofixFailureOutcome(t);
				// a finished close task keeps the toast to one aggregated
				// Undo for the whole batch (GROM-GR-137); only fall back to the
				// generic task toast when nothing closed.
				const closeUndo =
					t.status === 'done' &&
					(t.type === 'bug-close' ||
						t.type === 'bulk-bug-close' ||
						t.type === 'bulk-close') &&
					showCloseUndoFromTask(t);
				if (!closeUndo)
					showToast(
						isTaskWaiting(t)
							? taskHandoffText(t)
							: autofixNoPr
								? `${taskTypeLabel(t)} failed — no PR was opened${frac}`
								: `${taskTypeLabel(t)} ${t.status}${frac}`,
					);
				try {
					if (t.status === 'failed' || autofixNoPr)
						dispatchSound('error', t.repo);
					else if (
						t.status === 'done' &&
						(t.type === 'scan' ||
							t.type === 'autofix' ||
							t.type === 'watch' ||
							t.type === 'chaperone')
					)
						dispatchSound('task', t.repo);
				} catch {}
			}
			// background merges/closes/deploys land here with no modal to
			// prune from — settle succeeded items immediately so the list
			// drops them even when the server still reports them as OPEN
			// (search lag), then revalidate
			if (
				prev &&
				prev !== t.status &&
				(t.status === 'done' || t.status === 'failed') &&
				(t.type === 'merge' ||
					t.type === 'bulk-merge' ||
					t.type === 'bulk-close' ||
					t.type === 'bulk-bug-close' ||
					t.type === 'bug-close' ||
					t.type === 'deploy')
			) {
				for (const item of t.items || []) {
					if (item.status === 'done' && item.bugId) {
						try {
							pruneBugFromOverview(item.bugId);
						} catch {}
						tasksSettled = true;
					}
					if (
						item.status === 'done' &&
						item.repo &&
						item.pr != null
					) {
						markPrSettled(item.repo, item.pr);
						try {
							prunePrFromOverview(item.repo, item.pr);
						} catch {}
						tasksSettled = true;
					}
				}
				// single bug-close tasks carry the bugId at top level
				if (t.type === 'bug-close' && t.bugId) {
					try {
						pruneBugFromOverview(t.bugId);
					} catch {}
					tasksSettled = true;
				}
				// background deploys land here with no modal to update —
				// record repo:pr so the PR rail's step-2 check flips, then
				// re-render through the shared path below.
				if (t.type === 'deploy' && t.status === 'done' && t.repo) {
					if (t.pr != null) {
						try {
							markDeployed(t.repo, t.pr);
						} catch {}
					}
					tasksSettled = true;
				}
				// merge tasks settle with per-item results: stamp failed items'
				// mergeable straight into the overview so a conflict failure
				// flips the row at once instead of waiting for GitHub to
				// recompute (and for the next overview to arrive).
				if (
					(t.type === 'merge' || t.type === 'bulk-merge') &&
					(t.status === 'done' || t.status === 'failed')
				) {
					settledMerge = true;
					for (const item of t.items || []) {
						if (
							item.status !== 'failed' ||
							!item.repo ||
							item.pr == null ||
							!item.mergeable
						)
							continue;
						try {
							const repo = (S.overview?.repos || []).find(
								(r) => r.repo === item.repo,
							);
							const pr = (repo?.openPRs || []).find(
								(p) => String(p.number) === String(item.pr),
							);
							if (pr && pr.mergeable !== item.mergeable) {
								pr.mergeable = item.mergeable;
								tasksSettled = true;
							}
						} catch {}
					}
					// a failed single merge carries top-level repo/pr plus the
					// stamped mergeable (runSingleMerge) — same patch.
					if (
						t.type === 'merge' &&
						t.repo &&
						t.pr != null &&
						t.status === 'failed'
					) {
						const failed = (t.items || []).find(
							(i) => i.status === 'failed',
						);
						if (failed?.mergeable) {
							try {
								const repo = (S.overview?.repos || []).find(
									(r) => r.repo === t.repo,
								);
								const pr = (repo?.openPRs || []).find(
									(p) => String(p.number) === String(t.pr),
								);
								if (pr && pr.mergeable !== failed.mergeable) {
									pr.mergeable = failed.mergeable;
									tasksSettled = true;
								}
							} catch {}
						}
					}
				}
			}
			if (
				t.status === 'done' ||
				t.status === 'failed' ||
				t.status === 'cancelled' ||
				t.status === 'dead' ||
				t.status === 'waiting-human' ||
				t.status === 'needs-human'
			) {
				// Only surface recently-settled tasks in the floating bar.
				// Ancient terminal tasks (first seen long after endedAt) must
				// not resurrect the bar on every 5s poll — only fresh
				// transitions or tasks that ended within the grace window.
				const transitioned = prev && prev !== t.status;
				if (transitioned || taskEndedRecently(t)) {
					if (!S._taskSettledAt.has(t.id))
						S._taskSettledAt.set(t.id, Date.now());
				}
			} else {
				S._taskSettledAt.delete(t.id);
			}
			S._taskPrevStatus.set(t.id, t.status);
			// a hold-dispatched background merge stops being "pending" once the
			// task settles — success is covered by the prune path above, but a
			// failure must unlock the merge buttons again
			if (
				t.type === 'merge' &&
				t.repo &&
				t.pr != null &&
				(t.status === 'done' ||
					t.status === 'failed' ||
					t.status === 'cancelled' ||
					t.status === 'dead')
			) {
				if (unmarkPrMergePending(t.repo, t.pr)) tasksSettled = true;
			}
		}
		const batchProgressed = queueBatchProgressed(
			S.tasksCache || [],
			server,
		);
		if (tasksSettled) {
			try {
				updateChrome();
				if (
					S.view === 'prs' ||
					S.view === 'pr' ||
					S.view === 'queue' ||
					S.view === 'bug'
				)
					render();
			} catch {}
			// merge settles move the base: the server's in-memory overview
			// (which a background runner can't invalidate) and GitHub's
			// mergeable are both stale, so bypass the memory cache. The
			// checking pill covers rows GitHub hasn't recomputed yet.
			load({ isAuto: true, fresh: settledMerge || batchProgressed }).then(
				() => {
					try {
						updateChrome();
						if (S.view === 'prs' || S.view === 'queue') render();
					} catch {}
				},
			);
		}
		S.tasksCache = server;
		const batchSig = queueBatchSignature(server);
		if (batchSig !== _lastQueueBatchSig) {
			_lastQueueBatchSig = batchSig;
			if (S.view === 'queue') render();
		}
		if (batchProgressed && !tasksSettled) {
			// a queued item just became current/completed — the queue's status
			// pills read real bug state, so rebuild past the server cache.
			load({ isAuto: true, fresh: true }).then(() => {
				try {
					updateChrome();
					if (S.view === 'queue') render();
				} catch {}
			});
		}
		const bulkSig = server
			.filter((t) => t.type === 'bulk-merge' && isTaskActive(t))
			.map(
				(t) =>
					`${t.id}:${t.progress?.done || 0}:${t.progress?.current ? `${t.progress.current.repo}#${t.progress.current.pr}` : ''}`,
			)
			.join('|');
		if (bulkSig !== _lastBulkMergeSig) {
			_lastBulkMergeSig = bulkSig;
			if (S.view === 'prs' || S.view === 'pr') render();
		}
		const chapSig = server
			.filter((t) => t.type === 'chaperone')
			.map(
				(t) =>
					`${t.id}:${t.status}:${t.handoff?.state || ''}:${t.payload?.rounds || 0}`,
			)
			.join('|');
		if (chapSig !== _lastChaperoneSig) {
			_lastChaperoneSig = chapSig;
			if (S.view === 'pr') render();
		}
		syncAutofixFromTasks();
		renderTaskBar();
		// GROM-98: patch rows + flash on the 5s tick — full render only
		// when rows come, go, or reorder, so the view holds still.
		if (S.view === 'tasks' && (!wasLoaded || patchTasksView() === 'full'))
			renderTasksView();
	} catch {
		if (!_tasksLoaded) {
			_tasksLoaded = true;
			_tasksLoadError = true;
			try {
				if (S.view === 'tasks') renderTasksView();
			} catch {}
		}
	}
}
// One sentence for the handoff ask: who we are waiting on, what state the
// handoff is in, and the decision needed.
export function taskHandoffText(t) {
	const h = t?.handoff;
	if (!h) return t?.reason ? String(t.reason) : 'waiting on a person';
	const actor = h.requestedBy || taskAgentLabel(t) || 'agent';
	const who = h.responder
		? `waiting on ${h.responder}`
		: 'waiting on a person';
	let state = '';
	if (h.state === 'acknowledged')
		state = h.acknowledgedBy
			? ` (acknowledged by ${h.acknowledgedBy})`
			: ' (acknowledged)';
	else if (h.state === 'resolved')
		state = h.resolvedBy ? ` (resolved by ${h.resolvedBy})` : ' (resolved)';
	return `${actor} ${who}${state} — ${h.decision || 'needs a decision'}${h.resolution ? ` → ${h.resolution}` : ''}`;
}
export function taskRowHtml(t) {
	const active = isTaskActive(t);
	const waiting = isTaskWaiting(t);
	const pct = taskProgressBucket(t);
	const dot = waiting
		? 'dot dot--warn'
		: t.status === 'failed'
			? 'dot dot--fail'
			: active
				? 'dot dot--live'
				: 'dot';
	const canKill =
		active && (t.source === 'task' || (t.type === 'autofix' && t.bugId));
	// one verb end to end: the rail says Stop, so the bar says Stop for the
	// same run (the generic task endpoint keeps Kill for owned tasks).
	const killLabel = t.type === 'autofix' ? 'Stop' : 'Kill';
	const p = taskProgress(t);
	const rowState = waiting
		? 'is-waiting'
		: t.status === 'failed'
			? 'is-failed'
			: active
				? 'is-running'
				: 'is-done';
	const fillClass = waiting
		? 'is-waiting'
		: t.status === 'failed'
			? 'is-failed'
			: active
				? 'is-running'
				: 'is-done';
	const agentInfo = taskAgentInfo(t);
	const agentChip = agentInfo
		? `<span class="task-bar__agent" title="${esc(`agent: ${agentInfo.label}${agentInfo.model ? ` · ${agentInfo.model}` : ''}`)}">${esc(agentInfo.name)}</span>`
		: '';
	let h = `<div class="task-bar__row ${rowState}" data-task-row="${esc(t.id)}">`;
	h += `<div class="task-bar__row-top"><span class="${dot}"></span><span class="task-bar__type">${esc(taskTypeLabel(t))}</span>${agentChip}<span class="task-bar__subject" title="${esc(taskSubject(t))}">${esc(taskSubject(t))}</span><span class="task-bar__prog">${esc(taskProgressText(t))}</span></div>`;
	h += `<div class="task-bar__track"><div class="task-bar__fill ${fillClass}" style="width:${pct}%"></div></div>`;
	if (p.current && active) {
		const now = taskCurrentText(p.current);
		if (now) h += `<div class="task-bar__current">now: ${esc(now)}</div>`;
	}
	if ((t.items || []).length > 1) {
		const items = t.items;
		const summary = `${items.length} items — ${items.filter((i) => i.status === 'done').length} done${p.failed ? ` · ${p.failed} failed` : ''}`;
		h += `<details class="task-bar__items"><summary>${esc(summary)}</summary><div class="task-bar__items-list">`;
		for (const it of items) {
			const idot =
				it.status === 'failed'
					? 'dot dot--fail'
					: it.status === 'done'
						? 'dot'
						: 'dot dot--live';
			const label =
				(it.repo
					? it.repo +
						(it.pr ? '#' + it.pr : it.bugId ? '·' + it.bugId : '')
					: it.bugId || it.pr || '') || 'item';
			h += `<div class="task-bar__item"><span class="${idot}"></span><span class="mono">${esc(label)}</span><span class="task-bar__item-status">${esc(it.status || '')}</span>${it.error ? `<span class="task-bar__item-err" title="${esc(it.error)}">${esc(it.error)}</span>` : ''}</div>`;
		}
		h += '</div></details>';
	} else if (waiting) {
		const ht = taskHandoffText(t);
		h += `<div class="task-bar__handoff" title="${esc(ht)}">${esc(ht)}</div>`;
	} else {
		const err = (t.items || []).find(
			(i) => i.status === 'failed' && i.error,
		);
		if (err && !active)
			h += `<div class="task-bar__err" title="${esc(err.error || 'failed')}">${esc((err.repo ? err.repo + (err.pr ? '#' + err.pr : '') + ': ' : '') + (err.error || 'failed'))}</div>`;
		else if (t.reason && !active && t.status !== 'done')
			h += `<div class="task-bar__err">${esc(t.status)} — ${esc(t.reason)}</div>`;
	}
	if (p.succeeded || p.failed) {
		if (!active && p.total > 1)
			h += `<div class="task-bar__counts">${esc(String(p.succeeded))} succeeded · ${esc(String(p.failed))} failed</div>`;
	}
	if (t.startedAt) {
		const rel = taskWhenText(t.startedAt);
		const dur = t.endedAt ? ` · ${taskDurationText(t)}` : '';
		h += `<div class="task-bar__time" title="${esc(taskRangeTitle(t))}">${esc(rel)}${esc(dur)}</div>`;
	}
	h += '<div class="task-bar__actions">';
	if (canKill)
		h += `<button class="btn btn--tiny" data-task="kill" data-id="${esc(t.id)}">${killLabel}</button>`;
	h += `<button class="btn btn--tiny" data-task="log" data-id="${esc(t.id)}">View log</button>`;
	if (t.repo && t.pr)
		h += `<button class="btn btn--tiny" data-task="open-pr" data-repo="${esc(t.repo)}" data-pr="${esc(t.pr)}">Open PR</button>`;
	// the failure toast points here ("open the bug or task log") — the bug
	// rail holds Retry, so the bar row must link it, not just the log.
	if (t.type === 'autofix' && t.bugId)
		h += `<button class="btn btn--tiny" data-nav-bug="${esc(t.bugId)}"${t.repo ? ` data-nav-bug-repo="${esc(t.repo)}"` : ''}>Open bug</button>`;
	if (waiting && t.handoff) {
		if (t.handoff.state === 'open')
			h += `<button class="btn btn--tiny" data-task="ack" data-id="${esc(t.id)}">Acknowledge</button>`;
		h += `<button class="btn btn--tiny" data-task="resolve" data-id="${esc(t.id)}">Resolve</button>`;
	} else if (!active)
		h += `<button class="btn btn--tiny" data-task="dismiss" data-id="${esc(t.id)}">Dismiss</button>`;
	h += '</div></div>';
	return h;
}
function taskLedgerRowHtml(t, group) {
	const active = isTaskActive(t);
	const waiting = isTaskWaiting(t);
	const outcome = taskOutcome(t);
	const alert = taskAlert(t);
	const failed =
		t.status === 'failed' || t.status === 'dead' || t.status === 'error';
	const dotHtml = active
		? '<span class="dot dot--live" aria-hidden="true"></span>'
		: waiting
			? '<span class="dot dot--warn" aria-hidden="true"></span>'
			: failed
				? '<span class="dot dot--fail" aria-hidden="true"></span>'
				: '';
	const canKill =
		active && (t.source === 'task' || (t.type === 'autofix' && t.bugId));
	const killLabel = t.type === 'autofix' ? 'Stop' : 'Kill';
	const rowState = active
		? 'is-running'
		: waiting
			? 'is-waiting'
			: isTaskAttention(t)
				? 'is-failed'
				: 'is-done';
	const subject = taskSubject(t);
	const typeLabel = taskTypeLabel(t);
	const outcomeTitle =
		outcome.title || (t.reason ? String(t.reason) : outcome.label);
	const agentInfo = taskAgentInfo(t);
	const ownerExtra =
		t.owner && t.owner !== agentInfo?.name ? ` · owner: ${t.owner}` : '';
	const ownerTitle = t.owner ? ` · owner: ${t.owner}` : '';
	const agentMeta = agentInfo
		? `<span class="tasks-row__agent" title="${esc(`agent: ${agentInfo.label}${agentInfo.model ? ` · ${agentInfo.model}` : ''}${ownerTitle}`)}">agent: ${esc(agentInfo.label)}${esc(ownerExtra)}</span>`
		: '';
	let meta = '';
	if (active) {
		const prog = taskProgressText(t);
		const bits = [];
		if (prog)
			bits.push(
				`<span class="tasks-row__meta-text" title="${esc(prog)}">${esc(prog)}</span>`,
			);
		if (agentMeta) bits.push(agentMeta);
		meta = bits.join(' ');
	} else if (waiting) {
		const ht = taskHandoffText(t);
		meta = `<span class="tasks-row__handoff" title="${esc(ht)}">${icon('handoff', { size: 12 })}<span class="tasks-row__handoff-text">${esc(ht)}</span></span>`;
	} else if (alert) {
		meta = `<span class="tasks-row__alert${alert.tone === 'error' ? ' is-error' : ''}" title="${esc(alert.title)}">${icon('warning', { size: 12 })}<span class="tasks-row__alert-text">${esc(alert.text)}</span></span>${agentMeta ? ` ${agentMeta}` : ''}`;
	} else if (agentMeta) {
		meta = agentMeta;
	}
	let actions = '';
	if (canKill)
		actions += `<button type="button" class="btn btn--tiny" data-task="kill" data-id="${esc(t.id)}">${esc(killLabel)}</button>`;
	actions += `<button type="button" class="btn btn--tiny" data-task="log" data-id="${esc(t.id)}">View log</button>`;
	if (t.repo && t.pr) {
		const prPath = `${String(t.repo)
			.split('/')
			.map(encodeURIComponent)
			.join('/')}/${encodeURIComponent(String(t.pr))}`;
		actions += `<a class="btn btn--tiny" href="/prs/${prPath}" data-nav-pr="${esc(t.pr)}" data-nav-repo="${esc(t.repo)}">Open PR</a>`;
	}
	if (t.type === 'autofix' && t.bugId) {
		const bugRef = canonicalBugRef(t.bugId, t.repo);
		actions += `<a class="btn btn--tiny" href="/bugs/${encodeURIComponent(bugRef)}" data-nav-bug="${esc(t.bugId)}"${t.repo ? ` data-nav-bug-repo="${esc(t.repo)}"` : ''}>Open bug</a>`;
	}
	if (waiting && t.handoff) {
		if (t.handoff.state === 'open')
			actions += `<button type="button" class="btn btn--tiny" data-task="ack" data-id="${esc(t.id)}">Acknowledge</button>`;
		actions += `<button type="button" class="btn btn--tiny" data-task="resolve" data-id="${esc(t.id)}">Resolve</button>`;
	} else if (!active)
		actions += `<button type="button" class="btn btn--tiny btn--danger-secondary" data-task="dismiss" data-id="${esc(t.id)}">Dismiss</button>`;
	let h = `<li class="tasks-row ${rowState}" data-task-row="${esc(t.id)}" data-task-group="${esc(group)}" data-task-sig="${esc(taskRowSignature(t))}">`;
	h += '<div class="tasks-row__main">';
	h += `<div class="tasks-row__type">${dotHtml}<span class="tasks-row__type-label">${esc(typeLabel)}</span></div>`;
	h += `<div class="tasks-row__subject"><span class="tasks-row__subject-main" title="${esc(subject)}">${esc(subject)}</span>${meta ? `<span class="tasks-row__meta">${meta}</span>` : ''}</div>`;
	h += `<div class="tasks-row__outcome"><span class="tasks-outcome tasks-outcome--${esc(outcome.tone)}" title="${esc(outcomeTitle)}">${esc(outcome.label)}</span></div>`;
	h += `<div class="tasks-row__duration mono" data-task-duration title="${esc(taskRangeTitle(t))}">${esc(taskDurationText(t))}</div>`;
	h += `<div class="tasks-row__when mono" data-task-when title="${esc(taskWhenTitle(t.startedAt))}">${esc(taskWhenText(t.startedAt))}</div>`;
	h += `<div class="tasks-row__actions">${actions}</div>`;
	h += '</div>';
	if (active) {
		let step = Math.round(taskProgressBucket(t) / 10) * 10;
		step = Math.min(100, Math.max(0, step));
		h += `<div class="tasks-row__progress" aria-hidden="true"><div class="tasks-row__progress-fill task-bar__fill--p${step}"></div></div>`;
	}
	const items = t.items || [];
	if (items.length > 1) {
		h += `<details class="tasks-row__items"><summary>${esc(taskItemsSummary(t))}</summary><div class="tasks-row__items-list">`;
		for (const it of items) {
			const label = taskItemLabel(it, t);
			const idot =
				it.status === 'failed'
					? 'dot dot--fail'
					: it.status === 'done'
						? 'dot'
						: 'dot dot--live';
			const msg = it.error || it.closeWarning || it.warning || '';
			h += `<div class="tasks-row__item"><span class="${idot}" aria-hidden="true"></span><span class="tasks-row__item-label mono" title="${esc(label)}">${esc(label)}</span><span class="tasks-row__item-status">${esc(it.status || '')}</span>${msg ? `<span class="tasks-row__item-msg" title="${esc(msg)}">${esc(msg)}</span>` : ''}</div>`;
		}
		h += '</div></details>';
	}
	h += '</li>';
	return h;
}
function taskGroupsHtml(groups) {
	let h = '';
	for (const g of groups) {
		h += `<section class="tasks-group" data-task-group="${esc(g.key)}" aria-labelledby="tasks-group-${esc(g.key)}">`;
		h += `<div class="tasks-group__head"><h2 class="tasks-group__label" id="tasks-group-${esc(g.key)}">${esc(g.label)}</h2></div>`;
		h += '<ul class="tasks-group__rows">';
		for (const t of g.tasks) h += taskLedgerRowHtml(t, g.key);
		h += '</ul></section>';
	}
	return h;
}
let _taskBarExitTimer = null;
let _taskBarSettleTimer = null;
export function renderTaskBar() {
	const bar = document.getElementById('taskBar');
	if (!bar) return;
	const now = Date.now();
	for (const [id, ts] of [...S._taskSettledAt.entries()]) {
		if (now - ts > TASK_BAR_RECENT_MS) S._taskSettledAt.delete(id);
	}
	const allTasks = S.tasksCache || [];
	const active = allTasks.filter(
		(t) =>
			isTaskActive(t) &&
			!isTaskDismissed(t.id) &&
			!isChaperoneQuietTask(t, allTasks),
	);
	const recent = allTasks.filter(
		(t) =>
			!isTaskActive(t) &&
			!isTaskDismissed(t.id) &&
			S._taskSettledAt.has(t.id) &&
			!isChaperoneQuietTask(t, allTasks),
	);
	const visible = [...active, ...recent];
	const pending = Array.isArray(S.deployPending) ? S.deployPending : [];
	const hasFailure = visible.some((t) => t.status === 'failed');
	if (!visible.length && !pending.length) {
		if (_taskBarSettleTimer) {
			clearTimeout(_taskBarSettleTimer);
			_taskBarSettleTimer = null;
		}
		if (bar.classList.contains('is-visible')) {
			bar.classList.remove('is-visible');
			bar.classList.add('is-exiting');
			if (_taskBarExitTimer) clearTimeout(_taskBarExitTimer);
			_taskBarExitTimer = setTimeout(() => {
				bar.classList.remove('is-exiting');
				bar.innerHTML = '';
				_taskBarExitTimer = null;
				scheduleDockUpdate();
			}, 160);
		} else if (!bar.classList.contains('is-exiting')) {
			bar.innerHTML = '';
			bar.classList.remove('is-visible');
		}
		scheduleDockUpdate();
		return;
	}
	if (_taskBarExitTimer) {
		clearTimeout(_taskBarExitTimer);
		_taskBarExitTimer = null;
	}
	bar.classList.remove('is-exiting');
	bar.classList.add('is-visible');
	bar.classList.toggle('is-expanded', S.taskBarExpanded);
	if (!active.length && recent.length && !_taskBarSettleTimer) {
		_taskBarSettleTimer = setTimeout(() => {
			_taskBarSettleTimer = null;
			renderTaskBar();
		}, TASK_BAR_RECENT_MS);
	}
	if (active.length && _taskBarSettleTimer) {
		clearTimeout(_taskBarSettleTimer);
		_taskBarSettleTimer = null;
	}
	const f = active[0] || recent[0];
	const headIcon = active.length
		? '<span class="spinner spinner--sm"></span>'
		: hasFailure
			? '<span class="dot dot--fail"></span>'
			: '<span class="dot"></span>';
	// the count already says running — suppress the bare progress word when it
	// just restates the type label (`1 running · Autofix running…`).
	const _prog = active.length ? taskProgressText(f) : '';
	const _progBare =
		_prog === 'running…' ||
		_prog === 'queued' ||
		_prog.toLowerCase() === `${taskTypeLabel(f)} running…`.toLowerCase();
	const headText = active.length
		? `${active.length} running · ${esc(taskTypeLabel(f))}${_progBare ? '' : ` ${esc(_prog)}`}${active.length > 1 ? ` (+${active.length - 1} more)` : ''}`
		: pending.length
			? `Deploy pending · ${pending.length} repo${pending.length === 1 ? '' : 's'}`
			: hasFailure
				? `completed with failures · ${recent.length} finished`
				: `${recent.length} finished`;
	const head = `${headIcon}<span class="task-bar__title">${headText}</span>`;
	let h = `<div class="task-bar__head">${head}<button class="task-bar__toggle" data-task="toggle" aria-expanded="${S.taskBarExpanded ? 'true' : 'false'}">${S.taskBarExpanded ? 'Collapse' : 'Expand'}</button></div>`;
	h += '<div class="task-bar__drawer">';
	for (const t of visible) h += taskRowHtml(t);
	for (const p of pending) {
		const envsLabel = (p.envs || []).map((e) => e || 'default').join(', ');
		h += `<div class="task-bar__row" data-task-row="deploy-pending-${esc(p.repo)}">`;
		h += `<div class="task-bar__row-top"><span class="dot dot--live"></span><span class="task-bar__type">Deploy pending</span><span class="task-bar__subject mono" title="${esc(p.repo)}">${esc(p.repo)}</span><span class="task-bar__prog">${esc(String(p.merges || 1))} merge${p.merges === 1 ? '' : 's'}</span></div>`;
		if (envsLabel)
			h += `<div class="task-bar__current">envs: ${esc(envsLabel)}</div>`;
		h += `<div class="task-bar__actions"><button class="btn btn--tiny" data-task="deploy-pending" data-repo="${esc(p.repo)}">Deploy now</button></div></div>`;
	}
	h += `<div class="task-bar__foot"><button class="task-bar__toggle" data-task="dismiss-all">Dismiss all</button><button class="task-bar__toggle" data-task="all">View all →</button></div></div>`;
	bar.innerHTML = h;
	scheduleDockUpdate();
}
export function clearTaskBarExit() {
	if (_taskBarExitTimer) {
		clearTimeout(_taskBarExitTimer);
		_taskBarExitTimer = null;
	}
	const bar = document.getElementById('taskBar');
	if (bar) bar.classList.remove('is-exiting');
}
// one in-flight config fetch shared by overlapping polls/renders.
let _tasksCfgFetch = null;
let _tasksLoaded = false;
let _tasksLoadError = false;
let _pendingTasksFocus = null;

function statusFilterValue(v) {
	if (v === 'failed') return 'attention';
	if (v === 'done') return 'finished';
	if (v === 'waiting-human' || v === 'needs-human') return 'waiting';
	return v;
}
// shared by the full render and the in-place patch (GROM-98) — one
// filter definition, or the two drift apart and the patch bails forever.
function visibleTasks() {
	const active = S.tasksCache.filter(isTaskActive);
	const waiting = S.tasksCache.filter(isTaskWaiting);
	const attention = S.tasksCache.filter(isTaskAttention);
	const finished = S.tasksCache.filter(isTaskFinished);
	const rawFilter = S.tasksFilter || { q: '', status: 'all', type: 'all' };
	const f = {
		q: rawFilter.q || '',
		status: statusFilterValue(rawFilter.status || 'all'),
		type: rawFilter.type || 'all',
	};
	if (
		!['all', 'running', 'waiting', 'attention', 'finished'].includes(
			f.status,
		)
	)
		f.status = 'all';
	S.tasksFilter = f;
	const q = f.q.trim().toLowerCase();
	const matches = (t) => {
		if (q && !taskSearchText(t).includes(q)) return false;
		if (f.status === 'running' && !isTaskActive(t)) return false;
		if (f.status === 'waiting' && !isTaskWaiting(t)) return false;
		if (f.status === 'attention' && !isTaskAttention(t)) return false;
		if (
			f.status === 'finished' &&
			(isTaskActive(t) || isTaskWaiting(t) || isTaskAttention(t))
		)
			return false;
		if (f.type !== 'all' && t.type !== f.type) return false;
		return true;
	};
	const filtered = S.tasksCache.filter(matches);
	const groups = [
		{
			key: 'running',
			label: 'Running',
			tasks: filtered.filter(isTaskActive),
		},
		{
			key: 'waiting',
			label: 'Waiting on a person',
			tasks: filtered.filter(isTaskWaiting),
		},
		{
			key: 'attention',
			label: 'Needs attention',
			tasks: filtered.filter(isTaskAttention),
		},
		{
			key: 'finished',
			label: 'Finished',
			tasks: filtered.filter(isTaskFinished),
		},
	].filter((g) => g.tasks.length);
	return {
		active,
		waiting,
		attention,
		finished,
		total: S.tasksCache.length,
		groups,
		filtered,
		f,
	};
}

function taskFilterPillHtml(kind, value, label, active, count) {
	return `<button type="button" class="pill tasks-filter__pill${active ? ' tasks-filter__pill--active' : ''}" data-tasks-filter="${esc(kind)}" data-value="${esc(value)}" aria-pressed="${active ? 'true' : 'false'}" tabindex="${active ? '0' : '-1'}"><span class="tasks-filter__label">${esc(label)}</span>${count == null ? '' : `<span class="tasks-filter__count">${esc(String(count))}</span>`}</button>`;
}
function tasksLoadingHtml() {
	return '<div class="tasks-loading" role="status"><span class="spinner spinner--sm" aria-hidden="true"></span><span>Loading tasks…</span></div>';
}
function tasksEmptyHtml() {
	return emptyState({
		icon: 'stack',
		title: 'No tasks yet',
		sub: 'Background merges, autofix, watches, scans, and chaperones show up here with their outcomes and logs.',
		compact: true,
	});
}
function tasksErrorHtml() {
	return emptyState({
		icon: 'warning',
		title: 'Could not load tasks',
		sub: 'The task list request failed. Check the server and retry.',
		actionHtml:
			'<button type="button" class="btn btn--slim" data-tasks-retry>Retry</button>',
		compact: true,
	});
}
function tasksNoResultsHtml() {
	return emptyState({
		icon: 'search',
		title: 'No tasks match these filters',
		sub: 'Try a different search, status, or type.',
		actionHtml:
			'<button type="button" class="btn btn--slim" data-tasks-clear-filters>Clear filters</button>',
		compact: true,
	});
}
function taskPruneLabel(count) {
	return count ? `Clear ${count} finished` : 'Clear finished';
}
function taskPruneAria(count) {
	return count
		? `Clear ${count} finished task${count === 1 ? '' : 's'}`
		: 'Clear finished tasks';
}

export async function renderTasksView() {
	// typing re-renders on every keystroke — capture focus like the queue
	// list so the search box keeps it across the rebuild below.
	const wasSearchFocused =
		document.activeElement && document.activeElement.id === 'tasksSearch';
	const wasSearchSelection = wasSearchFocused
		? [
				document.activeElement.selectionStart,
				document.activeElement.selectionEnd,
			]
		: null;
	// Tasks lives in the config rail now — same left nav as every System
	// section, navigated via rail/topbar instead of a ← Queue button.
	if (!S.configData && !_tasksCfgFetch) {
		_tasksCfgFetch = (async () => {
			try {
				const r = await fetch('/api/config');
				const j = await r.json();
				S.configData = j.config || {};
				S.configErrors = j.errors || [];
				S.configSnapshot = JSON.parse(JSON.stringify(S.configData));
			} catch {
				S.configData = S.configData || {};
				S.configErrors = S.configErrors || [];
			}
		})();
	}
	if (!S.configData && _tasksCfgFetch) {
		$app.innerHTML = skeletonFor('config');
		try {
			await _tasksCfgFetch;
		} finally {
			_tasksCfgFetch = null;
		}
		if (S.view !== 'tasks') return;
	}
	document
		.getElementById('app')
		.setAttribute('data-config-density', 'linear');
	// the rail marks Discovery active on section alone — claim a tasks
	// section while here so only the Tasks item highlights.
	S.configSection = 'tasks';
	const { active, waiting, attention, finished, total, groups, filtered, f } =
		visibleTasks();
	const allTypes = [
		...new Set(S.tasksCache.map((t) => t.type).filter(Boolean)),
	].sort((a, b) =>
		taskTypeLabel({ type: a }).localeCompare(taskTypeLabel({ type: b })),
	);
	if (f.type !== 'all' && !allTypes.includes(f.type)) allTypes.push(f.type);
	if (!isViewReady('tasks')) {
		try {
			await ensureView('tasks');
		} catch (e) {
			try {
				console.warn('[tasks] view load failed', e);
			} catch {}
			if (S.view !== 'tasks') return;
			$app.innerHTML = skeletonFor('config');
			const box = document.getElementById('configPane');
			if (box)
				box.innerHTML = `<div class="config__load-error">Failed to load tasks view (${esc(e?.message || 'unknown error')}) — <button class="btn" id="tasksViewRetry">Retry</button></div>`;
			document
				.getElementById('tasksViewRetry')
				?.addEventListener('click', () => renderTasksView());
			return;
		}
		if (S.view !== 'tasks') return;
	}
	const viewFrag = clone('tasks-view');
	viewFrag.querySelector('#tasksSearch').value = f.q || '';
	const statusDefs = [
		['all', 'All', total],
		['running', 'Running', active.length],
		['waiting', 'Waiting on a person', waiting.length],
		['attention', 'Needs attention', attention.length],
		['finished', 'Finished', finished.length],
	];
	viewFrag
		.querySelector('[data-bind="statusPills"]')
		.replaceChildren(
			fragFromHtml(
				statusDefs
					.map(([v, label, n]) =>
						taskFilterPillHtml(
							'status',
							v,
							label,
							f.status === v,
							n,
						),
					)
					.join(''),
			),
		);
	const typeDefs = [
		['all', 'All types'],
		...allTypes.map((tp) => [tp, taskTypeLabel({ type: tp })]),
	];
	viewFrag
		.querySelector('[data-bind="typePills"]')
		.replaceChildren(
			fragFromHtml(
				typeDefs
					.map(([v, label]) =>
						taskFilterPillHtml(
							'type',
							v,
							label,
							f.type === v,
							null,
						),
					)
					.join(''),
			),
		);
	const pruneBtn = viewFrag.querySelector('[data-bind="prune"]');
	if (pruneBtn) {
		pruneBtn.textContent = taskPruneLabel(finished.length);
		pruneBtn.disabled = finished.length === 0;
		pruneBtn.setAttribute('aria-label', taskPruneAria(finished.length));
	}
	const rowsSlot = viewFrag.querySelector('[data-bind="rows"]');
	if (!_tasksLoaded && !S.tasksCache.length) {
		rowsSlot.replaceChildren(fragFromHtml(tasksLoadingHtml()));
	} else if (_tasksLoadError && !S.tasksCache.length) {
		rowsSlot.replaceChildren(fragFromHtml(tasksErrorHtml()));
	} else if (!filtered.length) {
		rowsSlot.replaceChildren(
			fragFromHtml(
				S.tasksCache.length ? tasksNoResultsHtml() : tasksEmptyHtml(),
			),
		);
	} else {
		rowsSlot.replaceChildren(fragFromHtml(taskGroupsHtml(groups)));
	}
	$app.replaceChildren(viewFrag);
	renderConfigRail();
	if (wasSearchFocused) {
		const el = document.getElementById('tasksSearch');
		if (el) {
			el.focus();
			if (wasSearchSelection)
				try {
					el.setSelectionRange(
						wasSearchSelection[0],
						wasSearchSelection[1],
					);
				} catch {}
		}
	} else if (_pendingTasksFocus) {
		const pending = _pendingTasksFocus;
		_pendingTasksFocus = null;
		const target =
			typeof pending === 'string'
				? document.getElementById('tasksSearch')
				: [...document.querySelectorAll('[data-tasks-filter]')].find(
						(el) =>
							el.dataset.tasksFilter === pending.key &&
							el.dataset.value === pending.value,
					);
		if (target) {
			try {
				target.focus({ preventScroll: true });
			} catch {}
		}
	}
}

// GROM-98: patch the tasks view in place on the 5s poll (cleanup/queue
// parity). 'patched' when the screen matches, 'full' on membership/order
// change or prerender state, 'skip' while the user is interacting — the
// tick is dropped, the next one retries. Row HTML compares whole since
// task rows carry no user-owned state (kill runs through the delegated
// data-task handler, so repaint can't strand a half-click).
export function patchTasksView() {
	try {
		if (!S.tasksCache) return 'full';
		if (document.getElementById('modal')?.classList.contains('open'))
			return 'skip';
		const rowsSlot = $app.querySelector('[data-bind="rows"]');
		if (!rowsSlot) return 'full';
		if (rowsSlot.contains(document.activeElement)) return 'skip';
		const search = document.getElementById('tasksSearch');
		if (search?.contains(document.activeElement)) return 'skip';
		const { active, finished, groups } = visibleTasks();
		const pruneBtn = $app.querySelector('[data-bind="prune"]');
		if (pruneBtn) {
			const label = taskPruneLabel(finished.length);
			if (pruneBtn.textContent !== label) pruneBtn.textContent = label;
			pruneBtn.disabled = finished.length === 0;
			const aria = taskPruneAria(finished.length);
			if (pruneBtn.getAttribute('aria-label') !== aria)
				pruneBtn.setAttribute('aria-label', aria);
		}
		const wantRows = [];
		for (const g of groups)
			for (const t of g.tasks) wantRows.push({ task: t, group: g.key });
		const rows = [...rowsSlot.querySelectorAll('[data-task-row]')];
		if (rows.length !== wantRows.length) return 'full';
		for (let i = 0; i < rows.length; i++) {
			if (
				rows[i].getAttribute('data-task-row') !== wantRows[i].task.id ||
				rows[i].getAttribute('data-task-group') !== wantRows[i].group
			)
				return 'full';
		}
		for (let i = 0; i < rows.length; i++) {
			const t = wantRows[i].task;
			const row = rows[i];
			const sig = taskRowSignature(t);
			if (row.getAttribute('data-task-sig') !== sig) {
				const openDetails = [...row.querySelectorAll('details')].some(
					(d) => d.open,
				);
				const frag = fragFromHtml(
					taskLedgerRowHtml(t, wantRows[i].group),
				);
				const el = frag.firstElementChild;
				if (!el) continue;
				if (openDetails) {
					const det = el.querySelector('details');
					if (det) det.open = true;
				}
				row.replaceWith(el);
				flashFresh(el);
			} else {
				const when = row.querySelector('[data-task-when]');
				if (when) {
					const whenText = taskWhenText(t.startedAt);
					if (when.textContent !== whenText)
						when.textContent = whenText;
					const whenTitle = taskWhenTitle(t.startedAt);
					if (when.getAttribute('title') !== whenTitle)
						when.setAttribute('title', whenTitle);
				}
				const dur = row.querySelector('[data-task-duration]');
				if (dur) {
					const durText = taskDurationText(t);
					if (dur.textContent !== durText) dur.textContent = durText;
					const durTitle = taskRangeTitle(t);
					if (dur.getAttribute('title') !== durTitle)
						dur.setAttribute('title', durTitle);
				}
			}
		}
		const badge = document.querySelector('[data-config-tasks] .rail-count');
		if (badge) {
			if (badge.textContent !== String(active.length))
				badge.textContent = String(active.length);
			badge.classList.toggle('is-dim', active.length === 0);
		}
		return 'patched';
	} catch {
		return 'full';
	}
}
// failure toast with both doors attached: the poll/pr-rail toasts know the
// bug id but a bare sentence leaves the user holding it. Open bug lands on
// the rail Retry; View log opens the task log modal for the same run.
export function autofixFailureToast(bugId) {
	showToast(
		`Autofix failed for ${bugId} — open the bug or task log to retry`,
		6000,
		[
			{
				label: 'Open bug',
				onClick: () => {
					S.selectedBugId = bugId;
					S.selectedBugRepo = null;
					S.view = 'bug';
					pushUrl();
					render();
				},
			},
			{ label: 'View log', onClick: () => taskLog(bugId) },
		],
	);
}
export async function taskKill(id) {
	const t = S.tasksCache.find((x) => x.id === id);
	if (t && t.type === 'autofix' && t.bugId) {
		// one kill path: autofix runs die through the autofix endpoint, so
		// the rail Stop and the bar Stop share one outcome sentence. The
		// generic task endpoint would only signal the pid and leave the
		// adapter state to rot.
		const bugId = t.bugId;
		try {
			const r = await fetch(
				'/api/autofix/' + encodeURIComponent(bugId) + '/kill',
				{ method: 'POST' },
			);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error || 'stop failed');
			showToast(AUTOFIX_STOPPED);
		} catch (e) {
			showToast('Stop failed: ' + e.message);
		}
		refreshTasks();
		return;
	}
	if (t && isTaskActive(t)) {
		t.status = 'cancelled';
		t.endedAt = t.endedAt || new Date().toISOString();
		renderTaskBar();
		if (S.view === 'tasks') renderTasksView();
	}
	try {
		const r = await fetch(
			'/api/tasks/' + encodeURIComponent(id) + '/kill',
			{ method: 'POST' },
		);
		const j = await r.json();
		if (!r.ok) throw new Error(j.error || 'kill failed');
		showToast(
			j.killed
				? 'Task cancelled — successes kept, remaining skipped'
				: 'Task already finished',
		);
	} catch (e) {
		showToast('Kill failed: ' + e.message);
	}
	refreshTasks();
}
let _taskLogTimer = null;
let _taskLogId = null;
let _taskLogModalOpen = false;
let _taskLogPrevFocus = null;
let _taskLogTrap = null;
let _taskLogFetch = null;
let _lastTaskLogText = null;
let _taskLogAnnouncedActive = false;

export function clearTaskLogPoll() {
	if (_taskLogTimer) {
		clearInterval(_taskLogTimer);
		_taskLogTimer = null;
	}
	_taskLogId = null;
}
function teardownTaskLogModal() {
	if (!_taskLogModalOpen) return;
	_taskLogModalOpen = false;
	clearTaskLogPoll();
	_taskLogFetch = null;
	_lastTaskLogText = null;
	_taskLogAnnouncedActive = false;
	if (_taskLogTrap) {
		document.removeEventListener('keydown', _taskLogTrap, true);
		_taskLogTrap = null;
	}
	const prev = _taskLogPrevFocus;
	_taskLogPrevFocus = null;
	if (prev && document.contains(prev)) {
		try {
			prev.focus({ preventScroll: true });
		} catch {}
	}
}
onModalClose(teardownTaskLogModal);

function taskLogSubtitle(t, id) {
	if (!t) return id;
	return (
		[taskTypeLabel(t), taskSubject(t), taskDurationText(t)]
			.filter(Boolean)
			.join(' · ') || id
	);
}
export async function taskLog(id) {
	const modal = document.getElementById('modal');
	const box = document.getElementById('modalBox');
	if (!modal || !box) return;
	const alreadyOpen = _taskLogModalOpen;
	if (_taskLogTrap) {
		document.removeEventListener('keydown', _taskLogTrap, true);
		_taskLogTrap = null;
	}
	clearTaskLogPoll();
	_taskLogId = id;
	_lastTaskLogText = null;
	_taskLogAnnouncedActive = false;
	if (!alreadyOpen) {
		_taskLogModalOpen = true;
		_taskLogPrevFocus =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
	}
	const t = S.tasksCache.find((x) => x.id === id);
	const subtitle = taskLogSubtitle(t, id);
	box.innerHTML = `<div class="modal-pad tasks-log-modal" role="dialog" aria-modal="true" aria-labelledby="taskLogTitle" aria-describedby="taskLogSub" tabindex="-1"><h3 class="modal-title modal-title--tight" id="taskLogTitle" tabindex="-1">Task log</h3><div class="mono modal-sub" id="taskLogSub" title="${esc(id)}">${esc(subtitle)}</div><div class="modal-row"><button type="button" class="btn btn--slim" data-task="copy-log">Copy</button><button type="button" class="btn btn--slim" data-task="close-modal">Close</button></div><div class="sr-only" id="taskLogStatus" role="status" aria-live="polite"></div><div class="stream modal-output is-visible" id="taskLogOut" role="log" aria-live="off" tabindex="0">Loading…</div></div>`;
	modal.classList.remove('is-drawer');
	modal.classList.add('open');
	armCopyFeedback(box.querySelector('[data-task="copy-log"]'));
	const titleEl = document.getElementById('taskLogTitle');
	if (titleEl) {
		try {
			titleEl.focus({ preventScroll: true });
		} catch {}
	}
	_taskLogTrap = (e) => {
		if (e.key !== 'Tab' || !_taskLogModalOpen) return;
		const boxEl = document.getElementById('modalBox');
		if (!boxEl) return;
		const focusables = [
			...boxEl.querySelectorAll(
				'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
			),
		].filter((el) => el.getClientRects().length > 0);
		if (!focusables.length) return;
		const first = focusables[0];
		const last = focusables[focusables.length - 1];
		const idx = focusables.indexOf(document.activeElement);
		if (idx === -1) {
			e.preventDefault();
			(e.shiftKey ? last : first).focus();
		} else if (e.shiftKey && idx === 0) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && idx === focusables.length - 1) {
			e.preventDefault();
			first.focus();
		}
	};
	document.addEventListener('keydown', _taskLogTrap, true);
	const announce = (text) => {
		const s = document.getElementById('taskLogStatus');
		if (s) s.textContent = text;
	};
	let latestTask = S.tasksCache.find((x) => x.id === id) || null;
	const fetchLog = async () => {
		try {
			const r = await fetch(
				'/api/tasks/' + encodeURIComponent(id) + '/log?bytes=200000',
			);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error || 'log failed');
			const o = document.getElementById('taskLogOut');
			if (!o || _taskLogId !== id) return latestTask;
			if (j.task && typeof j.task === 'object') {
				latestTask = j.task;
			} else {
				const cached = S.tasksCache.find((x) => x.id === id);
				if (cached) latestTask = cached;
			}
			const text =
				(j.truncated ? '(truncated to last 200KB)\n' : '') +
				(j.log || '(empty)');
			if (text !== _lastTaskLogText) {
				const atBottom =
					o.scrollTop + o.clientHeight >= o.scrollHeight - 40;
				const prevScroll = o.scrollTop;
				// render ANSI colors (GROM-g-80) — ansiToHtml escapes HTML first,
				// so log output stays inert; the copy button reads textContent.
				o.innerHTML = ansiToHtml(text);
				_lastTaskLogText = text;
				if (atBottom) o.scrollTop = o.scrollHeight;
				else o.scrollTop = prevScroll;
			}
			if (latestTask && isTaskActive(latestTask))
				_taskLogAnnouncedActive = true;
			return latestTask;
		} catch (e) {
			const o = document.getElementById('taskLogOut');
			if (o && _taskLogId === id) {
				o.innerHTML = `<span class="tasks-log__error">Failed to read log: ${esc(e.message || String(e))}</span> <button type="button" class="btn btn--tiny" data-task="log-retry">Retry</button>`;
				_lastTaskLogText = null;
			}
			announce('Failed to read task log');
			return latestTask;
		}
	};
	_taskLogFetch = fetchLog;
	await fetchLog();
	if (latestTask && !isTaskActive(latestTask)) return;
	_taskLogTimer = setInterval(async () => {
		const modalEl = document.getElementById('modal');
		const o = document.getElementById('taskLogOut');
		if (
			!modalEl ||
			!modalEl.classList.contains('open') ||
			!o ||
			_taskLogId !== id
		) {
			clearTaskLogPoll();
			return;
		}
		const after = await fetchLog();
		if (!after || !isTaskActive(after)) {
			if (_taskLogAnnouncedActive && after)
				announce(`Task finished — ${taskOutcome(after).label}`);
			clearTaskLogPoll();
			return;
		}
		if (isTaskActive(after)) _taskLogAnnouncedActive = true;
	}, 1000);
}
const TASK_DISMISS_UNDO_MS = UNDO_MS;
const _dismissUndoTimers = new Map();
function renderTaskViewsAfterChange() {
	renderTaskBar();
	if (S.view === 'tasks') renderTasksView();
}
function dismissTasksWithUndo(tasks) {
	const list = (tasks || []).filter(Boolean);
	if (!list.length) return;
	const ids = list.map((t) => t.id);
	for (const t of list) dismissTaskLocal(t.id);
	S.tasksCache = S.tasksCache.filter((t) => !ids.includes(t.id));
	renderTaskViewsAfterChange();
	const undo = () => {
		for (const id of ids) {
			const timer = _dismissUndoTimers.get(id);
			if (timer) {
				clearTimeout(timer);
				_dismissUndoTimers.delete(id);
			}
		}
		for (const t of list) {
			undismissTaskLocal(t.id);
			if (!S.tasksCache.some((x) => x.id === t.id)) S.tasksCache.push(t);
		}
		S.tasksCache.sort(
			(a, b) =>
				new Date(b.startedAt || 0).getTime() -
				new Date(a.startedAt || 0).getTime(),
		);
		renderTaskViewsAfterChange();
		refreshTasks();
		showToast(
			list.length === 1
				? 'Task restored'
				: `${list.length} tasks restored`,
		);
	};
	for (const t of list) {
		const timer = setTimeout(async () => {
			_dismissUndoTimers.delete(t.id);
			try {
				await fetch('/api/tasks/' + encodeURIComponent(t.id), {
					method: 'DELETE',
				});
			} catch {}
			refreshTasks();
		}, TASK_DISMISS_UNDO_MS);
		_dismissUndoTimers.set(t.id, timer);
	}
	showToast(
		list.length === 1 ? 'Task dismissed' : `Dismissed ${list.length} tasks`,
		6000,
		[{ label: 'Undo', onClick: undo }],
	);
}
export async function taskAcknowledge(id) {
	if (!id) return;
	try {
		const r = await fetch(
			'/api/tasks/' + encodeURIComponent(id) + '/handoff/acknowledge',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: '{}',
			},
		);
		const j = await r.json();
		if (!r.ok) throw new Error(j.error || 'acknowledge failed');
		showToast(
			j.changed ? 'Handoff acknowledged' : 'Handoff already acknowledged',
		);
	} catch (e) {
		showToast('Acknowledge failed: ' + e.message);
	}
	refreshTasks();
}
export function requestTaskResolve(id) {
	const t = S.tasksCache.find((x) => x.id === id);
	const modal = document.getElementById('modal');
	const box = document.getElementById('modalBox');
	if (!modal || !box) return;
	window._createPrPrevFocus =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	const decision = t?.handoff?.decision
		? esc(t.handoff.decision)
		: 'Resolve this handoff and close the ask.';
	box.innerHTML = `<div class="modal-pad tasks-confirm" role="dialog" aria-modal="true" aria-labelledby="tasksResolveTitle" aria-describedby="tasksResolveDesc"><h3 class="modal-title modal-title--tight" id="tasksResolveTitle" tabindex="-1">Resolve handoff</h3><div class="meta tasks-confirm__body" id="tasksResolveDesc">${decision}</div><label class="tasks-resolve__label" for="tasksResolveNote">Resolution note (optional)</label><textarea class="filter-input tasks-resolve__note" id="tasksResolveNote" rows="3" placeholder="What was decided or done?"></textarea><div class="modal-row"><button type="button" class="btn" id="tasksResolveCancel">Cancel</button><button type="button" class="btn primary" id="tasksResolveConfirm">Resolve</button></div></div>`;
	modal.classList.remove('is-drawer');
	modal.classList.add('open');
	const cancel = document.getElementById('tasksResolveCancel');
	const confirm = document.getElementById('tasksResolveConfirm');
	const note = document.getElementById('tasksResolveNote');
	if (cancel) cancel.onclick = () => dismissModal();
	if (confirm)
		confirm.onclick = () => {
			const resolution = (note?.value || '').trim();
			dismissModal();
			taskResolve(id, resolution);
		};
	try {
		(note || cancel)?.focus({ preventScroll: true });
	} catch {}
}
export async function taskResolve(id, resolution = '') {
	if (!id) return;
	try {
		const r = await fetch(
			'/api/tasks/' + encodeURIComponent(id) + '/handoff/resolve',
			{
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: resolution ? JSON.stringify({ resolution }) : '{}',
			},
		);
		const j = await r.json();
		if (!r.ok) throw new Error(j.error || 'resolve failed');
		showToast(j.changed ? 'Handoff resolved' : 'Handoff already resolved');
	} catch (e) {
		showToast('Resolve failed: ' + e.message);
	}
	refreshTasks();
}
export async function taskDismiss(id) {
	if (!id) return;
	const t = S.tasksCache.find((x) => x.id === id);
	if (!t) return;
	if (isTaskWaiting(t) && t.handoff) {
		showToast('Resolve the handoff before dismissing the task');
		return;
	}
	dismissTasksWithUndo([t]);
}
export async function taskDismissVisible() {
	const recent = S.tasksCache.filter(
		(t) => !isTaskActive(t) && S._taskSettledAt.has(t.id),
	);
	const targets = recent.length
		? recent
		: S.tasksCache.filter((t) => !isTaskActive(t));
	dismissTasksWithUndo(
		targets.filter((t) => !(isTaskWaiting(t) && t.handoff)),
	);
}
export function requestTaskPrune() {
	const finished = S.tasksCache.filter(isTaskFinished);
	if (!finished.length) return;
	const modal = document.getElementById('modal');
	const box = document.getElementById('modalBox');
	if (!modal || !box) return;
	const owned = finished.filter((t) => t.source === 'task');
	const count = finished.length;
	const logsNote = owned.length
		? `This deletes the logs for ${owned.length} finished task${owned.length === 1 ? '' : 's'} from disk.`
		: 'This removes the dismissed tasks from the list.';
	window._createPrPrevFocus =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	box.innerHTML = `<div class="modal-pad tasks-confirm" role="dialog" aria-modal="true" aria-labelledby="tasksClearTitle" aria-describedby="tasksClearDesc"><h3 class="modal-title modal-title--tight" id="tasksClearTitle" tabindex="-1">Clear ${count} finished task${count === 1 ? '' : 's'}?</h3><div class="meta tasks-confirm__body" id="tasksClearDesc">${esc(logsNote)} Tasks that need attention stay in the list. This can't be undone.</div><div class="modal-row"><button type="button" class="btn" id="tasksClearCancel">Cancel</button><button type="button" class="btn danger" id="tasksClearConfirm">Clear ${count} finished</button></div></div>`;
	modal.classList.remove('is-drawer');
	modal.classList.add('open');
	const cancel = document.getElementById('tasksClearCancel');
	const confirm = document.getElementById('tasksClearConfirm');
	if (cancel) cancel.onclick = () => dismissModal();
	if (confirm)
		confirm.onclick = () => {
			dismissModal();
			taskPrune();
		};
	try {
		cancel?.focus({ preventScroll: true });
	} catch {}
}
export async function taskPrune() {
	const finished = S.tasksCache.filter(isTaskFinished);
	for (const t of finished) dismissTaskLocal(t.id);
	S.tasksCache = S.tasksCache.filter((t) => !isTaskFinished(t));
	_pendingTasksFocus = 'search';
	renderTaskViewsAfterChange();
	try {
		const owned = finished.filter((t) => t.source === 'task');
		let removed = 0;
		for (const t of owned) {
			try {
				const r = await fetch(
					'/api/tasks/' + encodeURIComponent(t.id),
					{ method: 'DELETE' },
				);
				if (r.ok) removed++;
			} catch {}
		}
		showToast(
			removed
				? `Cleared ${removed} finished task${removed === 1 ? '' : 's'}`
				: `Dismissed ${finished.length} finished task${finished.length === 1 ? '' : 's'}`,
		);
	} catch (e) {
		showToast('Clear failed: ' + e.message);
	}
	refreshTasks();
}
try {
	S.taskBarExpanded = localStorage.getItem('grom:taskBarExpanded') === 'true';
} catch {}
// single delegated listener covers the floating bar, the /tasks S.view and the log modal
document.addEventListener('click', (e) => {
	const el =
		e.target && e.target.closest ? e.target.closest('[data-task]') : null;
	if (!el) return;
	const a = el.dataset.task;
	if (a === 'toggle') {
		S.taskBarExpanded = !S.taskBarExpanded;
		try {
			localStorage.setItem(
				'grom:taskBarExpanded',
				S.taskBarExpanded ? 'true' : 'false',
			);
		} catch {}
		renderTaskBar();
	} else if (a === 'all') {
		S.view = 'tasks';
		pushUrl();
		render();
	} else if (a === 'back') {
		S.view = 'queue';
		pushUrl();
		render();
	} else if (a === 'close-modal') {
		dismissModal();
	} else if (a === 'log-retry') {
		_taskLogFetch?.();
	} else if (a === 'copy-log') {
		const o = document.getElementById('taskLogOut');
		if (o)
			copyWithFeedback(el, o.textContent || '').then((ok) =>
				showToast(ok ? 'Log copied' : 'Copy failed'),
			);
	} else if (a === 'kill' && el.dataset.id) {
		taskKill(el.dataset.id);
	} else if (a === 'ack' && el.dataset.id) {
		taskAcknowledge(el.dataset.id);
	} else if (a === 'resolve' && el.dataset.id) {
		requestTaskResolve(el.dataset.id);
	} else if (a === 'dismiss' && el.dataset.id) {
		taskDismiss(el.dataset.id);
	} else if (a === 'dismiss-all') {
		taskDismissVisible();
	} else if (a === 'log' && el.dataset.id) {
		taskLog(el.dataset.id);
	} else if (a === 'prune') {
		requestTaskPrune();
	} else if (a === 'open-pr' && el.dataset.repo) {
		S.selectedRepo = el.dataset.repo;
		S.selectedPR = el.dataset.pr || null;
		S.view = 'pr';
		pushUrl();
		render();
	} else if (a === 'deploy-pending' && el.dataset.repo) {
		taskDeployPending(el.dataset.repo);
	}
});

async function taskDeployPending(repo) {
	try {
		showToast(`Deploying ${repo}…`);
		const r = await fetch('/api/deploy', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ repo, pending: true }),
		});
		const j = await r.json();
		const results = j.results || [];
		const failed = results.filter((x) => x.ran && x.ok === false);
		if (failed.length)
			showToast(
				`Deploy failed for ${repo}: ${failed[0].error || 'error'}`,
			);
		else if (results.some((x) => x.ran && x.ok))
			showToast(
				`Deployed ${repo}${results[0]?.envs?.length ? ` [${results[0].envs.map((e) => e || 'default').join(', ')}]` : ''}`,
			);
		else showToast(`${repo}: ${results[0]?.reason || 'nothing pending'}`);
		refreshTasks();
		load({ isAuto: true })
			.then(() => {
				try {
					updateChrome();
					render();
				} catch {}
			})
			.catch(() => {});
	} catch (e) {
		showToast('Deploy failed: ' + e.message);
	}
}

// tasks filters — delegated so re-renders keep working
function selectTasksFilter(kind, value) {
	const f = S.tasksFilter || { q: '', status: 'all', type: 'all' };
	if (kind === 'status') f.status = value;
	if (kind === 'type') f.type = value;
	S.tasksFilter = f;
	_pendingTasksFocus = { key: kind, value };
	try {
		replaceUrl();
	} catch {}
	if (S.view === 'tasks') renderTasksView();
}
function clearTasksFilters() {
	S.tasksFilter = { q: '', status: 'all', type: 'all' };
	_pendingTasksFocus = 'search';
	try {
		replaceUrl();
	} catch {}
	if (S.view === 'tasks') renderTasksView();
}
document.addEventListener('input', (e) => {
	if (e.target && e.target.id === 'tasksSearch') {
		if (!S.tasksFilter)
			S.tasksFilter = { q: '', status: 'all', type: 'all' };
		S.tasksFilter.q = e.target.value;
		try {
			replaceUrl();
		} catch {}
		if (S.view === 'tasks') renderTasksView();
	}
});
// '/' lands in the tasks search (same guards as the other lists)
document.addEventListener('keydown', (e) => {
	if (S.view !== 'tasks') return;
	if (e.metaKey || e.ctrlKey || e.altKey) return;
	const pillNav =
		e.target && e.target.closest
			? e.target.closest('[data-tasks-filter]')
			: null;
	if (pillNav) {
		const group = pillNav.closest('.tasks-filter__pills');
		const pills = group
			? [...group.querySelectorAll('[data-tasks-filter]')]
			: [];
		const idx = pills.indexOf(pillNav);
		let next = null;
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown')
			next = pills[(idx + 1) % pills.length];
		else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp')
			next = pills[(idx - 1 + pills.length) % pills.length];
		else if (e.key === 'Home') next = pills[0];
		else if (e.key === 'End') next = pills[pills.length - 1];
		if (next) {
			e.preventDefault();
			selectTasksFilter(next.dataset.tasksFilter, next.dataset.value);
			return;
		}
	}
	if (e.key !== '/') return;
	const t = e.target;
	if (
		t &&
		(t.tagName === 'INPUT' ||
			t.tagName === 'TEXTAREA' ||
			t.tagName === 'SELECT' ||
			t.isContentEditable)
	)
		return;
	if (document.querySelector('#modal.open')) return;
	if (!document.getElementById('tasksSearch')) return;
	e.preventDefault();
	document.getElementById('tasksSearch')?.focus();
});
document.addEventListener('click', (e) => {
	const pill =
		e.target && e.target.closest
			? e.target.closest('[data-tasks-filter]')
			: null;
	if (pill) {
		selectTasksFilter(pill.dataset.tasksFilter, pill.dataset.value);
		return;
	}
	const clear =
		e.target && e.target.closest
			? e.target.closest('[data-tasks-clear-filters]')
			: null;
	if (clear) {
		clearTasksFilters();
		return;
	}
	const retry =
		e.target && e.target.closest
			? e.target.closest('[data-tasks-retry]')
			: null;
	if (retry) {
		_tasksLoaded = false;
		_tasksLoadError = false;
		if (S.view === 'tasks') renderTasksView();
		refreshTasks();
	}
});
