// tasks.js — background task queue (bar, /tasks view, kill/log/prune) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { ansiToHtml, esc, flashFresh } from './utils.js';
import { showToast, updateChrome } from './chrome.js';
import { render } from './app.js';
import { pushUrl } from './router.js';
import {
	pruneBugFromOverview,
	markPrSettled,
	prunePrFromOverview,
	markDeployed,
	unmarkPrMergePending,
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
			return repo ? `${repo}·${current.bugId}` : String(current.bugId);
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
	if (t.status === 'needs-human') return 'needs human';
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
export function taskSubject(t) {
	const items = t.items || [];
	if (t.label && !items.length) return t.label;
	if (t.repo && t.pr) return `${t.repo}#${t.pr}`;
	if (items.length) {
		const f = items[0];
		const base = (
			(f.repo || t.repo || '') +
			(f.pr ? '#' + f.pr : f.bugId ? '·' + f.bugId : '')
		).trim();
		if (base)
			return items.length > 1
				? `${base} +${items.length - 1} more`
				: base;
	}
	if (t.repo)
		return t.type === 'scan' && t.category
			? `${t.repo} · ${t.category}`
			: t.repo;
	if (t.bugId) return t.bugId;
	const p = taskProgress(t);
	if (p.total > 1) return `${p.total} bugs`;
	return '';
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
try {
	const raw = localStorage.getItem('grom:dismissedTasks');
	if (raw) {
		const arr = JSON.parse(raw);
		if (Array.isArray(arr)) S._dismissedTasks = new Set(arr.slice(-200));
	}
} catch {}
if (!S._dismissedTasks) S._dismissedTasks = new Set();
export async function refreshTasks() {
	try {
		const [r, pendingRes] = await Promise.all([
			fetch('/api/tasks'),
			fetch('/api/deploy/pending').catch(() => null),
		]);
		if (!r.ok) return;
		const data = await r.json();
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
				prev &&
				prev !== t.status &&
				(t.status === 'done' ||
					t.status === 'failed' ||
					t.status === 'cancelled' ||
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
				showToast(
					t.status === 'needs-human'
						? `${taskTypeLabel(t)} needs human — ${t.reason || 'check the task log'}`
						: autofixNoPr
							? `${taskTypeLabel(t)} failed — no PR was opened${frac}`
							: `${taskTypeLabel(t)} ${t.status}${frac}`,
				);
				try {
					if (
						t.status === 'failed' ||
						t.status === 'needs-human' ||
						autofixNoPr
					)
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
			.map((t) => `${t.id}:${t.status}:${t.payload?.rounds || 0}`)
			.join('|');
		if (chapSig !== _lastChaperoneSig) {
			_lastChaperoneSig = chapSig;
			if (S.view === 'pr') render();
		}
		syncAutofixFromTasks();
		renderTaskBar();
		// GROM-98: patch rows + flash on the 5s tick — full render only
		// when rows come, go, or reorder, so the view holds still.
		if (S.view === 'tasks' && patchTasksView() === 'full')
			renderTasksView();
	} catch {}
}
export function taskRowHtml(t) {
	const active = isTaskActive(t);
	const pct = taskProgressBucket(t);
	const dot =
		t.status === 'failed' || t.status === 'needs-human'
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
	const rowState =
		t.status === 'failed' || t.status === 'needs-human'
			? 'is-failed'
			: active
				? 'is-running'
				: 'is-done';
	const fillClass =
		t.status === 'failed' || t.status === 'needs-human'
			? 'is-failed'
			: active
				? 'is-running'
				: 'is-done';
	let h = `<div class="task-bar__row ${rowState}" data-task-row="${esc(t.id)}">`;
	h += `<div class="task-bar__row-top"><span class="${dot}"></span><span class="task-bar__type">${esc(taskTypeLabel(t))}</span><span class="task-bar__subject" title="${esc(taskSubject(t))}">${esc(taskSubject(t))}</span><span class="task-bar__prog">${esc(taskProgressText(t))}</span></div>`;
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
		try {
			const s = new Date(t.startedAt);
			const e = t.endedAt ? new Date(t.endedAt) : null;
			const dur = e ? ` · ${Math.round((e - s) / 1000)}s` : '';
			const rel = `${Math.round((Date.now() - s) / 60000)}m ago`;
			h += `<div class="task-bar__time" title="${esc(s.toLocaleString())}">${esc(rel)}${dur}</div>`;
		} catch {}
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
	if (!active)
		h += `<button class="btn btn--tiny" data-task="dismiss" data-id="${esc(t.id)}">Dismiss</button>`;
	h += '</div></div>';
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
	const hasFailure = visible.some(
		(t) => t.status === 'failed' || t.status === 'needs-human',
	);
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

// shared by the full render and the in-place patch (GROM-98) — one
// filter definition, or the two drift apart and the patch bails forever.
function visibleTasks() {
	const active = S.tasksCache.filter(isTaskActive);
	const done = S.tasksCache.filter((t) => !isTaskActive(t));
	const failed = S.tasksCache.filter(
		(t) => t.status === 'failed' || t.status === 'needs-human',
	).length;
	const f = S.tasksFilter || { q: '', status: 'all', type: 'all' };
	const q = (f.q || '').toLowerCase();
	const filtered = [...active, ...done].filter((t) => {
		if (q) {
			const hay =
				`${t.type || ''} ${taskSubject(t)} ${taskTypeLabel(t)} ${t.status || ''}`.toLowerCase();
			if (!hay.includes(q)) return false;
		}
		if (f.status !== 'all') {
			if (f.status === 'running' && !isTaskActive(t)) return false;
			if (
				f.status === 'failed' &&
				t.status !== 'failed' &&
				t.status !== 'needs-human'
			)
				return false;
			if (f.status === 'done' && t.status !== 'done') return false;
		}
		if (f.type !== 'all' && t.type !== f.type) return false;
		return true;
	});
	return { active, done, failed, filtered, f };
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
	const { active, done, failed, filtered, f } = visibleTasks();
	const allTypes = [
		...new Set(S.tasksCache.map((t) => t.type).filter(Boolean)),
	].sort();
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
	viewFrag
		.querySelector('[data-bind="counts"]')
		.replaceChildren(
			fragFromHtml(
				`${active.length} running${failed ? ` · <span style="color:var(--red-600)">${failed} failed</span>` : ''} · ${done.length} done`,
			),
		);
	viewFrag.querySelector('[data-bind="numRunning"]').textContent = String(
		active.length,
	);
	viewFrag.querySelector('[data-bind="numFailed"]').textContent =
		String(failed);
	viewFrag.querySelector('[data-bind="numDone"]').textContent = String(
		done.length,
	);
	viewFrag.querySelector('#tasksSearch').value = f.q || '';
	viewFrag.querySelector('[data-bind="statusPills"]').replaceChildren(
		fragFromHtml(
			[
				['all', 'All'],
				['running', 'Running'],
				['failed', 'Failed'],
				['done', 'Done'],
			]
				.map(
					([v, label]) =>
						`<button class="pill ${f.status === v ? 'pill--active' : 'pill--muted'}" data-tasks-filter="status" data-value="${v}">${label}</button>`,
				)
				.join(''),
		),
	);
	viewFrag
		.querySelector('[data-bind="typePills"]')
		.replaceChildren(
			fragFromHtml(
				`<button class="pill ${f.type === 'all' ? 'pill--active' : 'pill--muted'}" data-tasks-filter="type" data-value="all">All types</button>` +
					allTypes
						.map(
							(tp) =>
								`<button class="pill ${f.type === tp ? 'pill--active' : 'pill--muted'}" data-tasks-filter="type" data-value="${esc(tp)}">${esc(tp)}</button>`,
						)
						.join(''),
			),
		);
	{
		const rowsSlot = viewFrag.querySelector('[data-bind="rows"]');
		if (!filtered.length) {
			rowsSlot.replaceChildren(
				fragFromHtml(
					!S.tasksCache.length
						? emptyState({
								icon: 'stack',
								title: 'No tasks yet',
								sub: 'Background bulk merges, deploys and autofix/watch runs show up here.',
								compact: true,
							})
						: '<div class="load-fail">No tasks match filters — try clearing search or pills.</div>',
				),
			);
		} else {
			const rowsFrag = document.createDocumentFragment();
			for (const tt of filtered)
				rowsFrag.appendChild(fragFromHtml(taskRowHtml(tt)));
			rowsSlot.replaceChildren(rowsFrag);
		}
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
		const { active, done, failed, filtered } = visibleTasks();
		const wantCounts = `${active.length} running${failed ? ` · <span style="color:var(--red-600)">${failed} failed</span>` : ''} · ${done.length} done`;
		const counts = $app.querySelector('[data-bind="counts"]');
		if (counts && counts.innerHTML !== wantCounts)
			counts.innerHTML = wantCounts;
		const numRunning = $app.querySelector('[data-bind="numRunning"]');
		if (numRunning && numRunning.textContent !== String(active.length))
			numRunning.textContent = String(active.length);
		const numFailed = $app.querySelector('[data-bind="numFailed"]');
		if (numFailed && numFailed.textContent !== String(failed))
			numFailed.textContent = String(failed);
		const numDone = $app.querySelector('[data-bind="numDone"]');
		if (numDone && numDone.textContent !== String(done.length))
			numDone.textContent = String(done.length);
		const rows = [...rowsSlot.querySelectorAll('[data-task-row]')];
		if (rows.length !== filtered.length) return 'full';
		for (let i = 0; i < rows.length; i++) {
			if (rows[i].getAttribute('data-task-row') !== filtered[i].id)
				return 'full';
		}
		for (let i = 0; i < rows.length; i++) {
			const want = taskRowHtml(filtered[i]);
			if (rows[i].outerHTML !== want) {
				const frag = fragFromHtml(want);
				const el = frag.firstElementChild;
				rows[i].replaceWith(frag);
				if (el) flashFresh(el);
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

export function clearTaskLogPoll() {
	if (_taskLogTimer) {
		clearInterval(_taskLogTimer);
		_taskLogTimer = null;
	}
	_taskLogId = null;
}

export async function taskLog(id) {
	clearTaskLogPoll();
	_taskLogId = id;
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="modal-pad"><h3 class="modal-title modal-title--tight">Task log</h3><div class="mono modal-sub">${esc(id)}</div><div class="modal-row"><button class="btn btn--slim" data-task="copy-log">Copy</button><button class="btn btn--slim" data-task="close-modal">Close</button></div><div class="stream modal-output is-visible" id="taskLogOut" role="log" aria-live="polite">Loading…</div></div>`;
	document.getElementById('modal').classList.add('open');
	armCopyFeedback(box.querySelector('[data-task="copy-log"]'));
	const fetchLog = async () => {
		try {
			const r = await fetch(
				'/api/tasks/' + encodeURIComponent(id) + '/log?bytes=200000',
			);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error || 'log failed');
			const o = document.getElementById('taskLogOut');
			if (!o || _taskLogId !== id) return;
			const atBottom =
				o.scrollTop + o.clientHeight >= o.scrollHeight - 40;
			// render ANSI colors (GROM-g-80) — ansiToHtml escapes HTML first,
			// so log output stays inert; the copy button reads textContent.
			o.innerHTML = ansiToHtml(
				(j.truncated ? '(truncated to last 200KB)\n' : '') +
					(j.log || '(empty)'),
			);
			if (atBottom) o.scrollTop = o.scrollHeight;
			const t = S.tasksCache.find((x) => x.id === id);
			if (t && !isTaskActive(t)) clearTaskLogPoll();
		} catch (e) {
			const o = document.getElementById('taskLogOut');
			if (o && _taskLogId === id) o.textContent = 'Failed: ' + e.message;
		}
	};
	await fetchLog();
	_taskLogTimer = setInterval(async () => {
		const modal = document.getElementById('modal');
		const o = document.getElementById('taskLogOut');
		if (
			!modal ||
			!modal.classList.contains('open') ||
			!o ||
			_taskLogId !== id
		) {
			clearTaskLogPoll();
			return;
		}
		const t = S.tasksCache.find((x) => x.id === id);
		if (t && !isTaskActive(t)) {
			clearTaskLogPoll();
			return;
		}
		await fetchLog();
	}, 1000);
}
export async function taskDismiss(id) {
	if (!id) return;
	dismissTaskLocal(id);
	S.tasksCache = S.tasksCache.filter((t) => t.id !== id);
	renderTaskBar();
	if (S.view === 'tasks') renderTasksView();
	try {
		await fetch('/api/tasks/' + encodeURIComponent(id), {
			method: 'DELETE',
		});
	} catch {}
	refreshTasks();
}
export async function taskDismissVisible() {
	const ids = S.tasksCache
		.filter((t) => !isTaskActive(t) && S._taskSettledAt.has(t.id))
		.map((t) => t.id);
	if (!ids.length) {
		// nothing recent — dismiss every finished task so the bar stays shut
		for (const t of S.tasksCache.filter((t) => !isTaskActive(t)))
			dismissTaskLocal(t.id);
	} else {
		for (const id of ids) dismissTaskLocal(id);
	}
	S.tasksCache = S.tasksCache.filter((t) => !isTaskDismissed(t.id));
	renderTaskBar();
	if (S.view === 'tasks') renderTasksView();
	for (const id of ids) {
		try {
			await fetch('/api/tasks/' + encodeURIComponent(id), {
				method: 'DELETE',
			});
		} catch {}
	}
	refreshTasks();
}
export async function taskPrune() {
	const finished = S.tasksCache.filter((t) => !isTaskActive(t));
	for (const t of finished) dismissTaskLocal(t.id);
	S.tasksCache = S.tasksCache.filter((t) => isTaskActive(t));
	renderTaskBar();
	if (S.view === 'tasks') renderTasksView();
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
		// belt-and-braces: prune anything older than now on the server too
		try {
			await fetch('/api/tasks/prune', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ maxAgeDays: 0 }),
			});
		} catch {}
		showToast(
			removed
				? `Cleared ${removed} finished task${removed === 1 ? '' : 's'}`
				: 'Finished tasks dismissed',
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
		clearTaskLogPoll();
		document.getElementById('modal').classList.remove('open');
	} else if (a === 'copy-log') {
		const o = document.getElementById('taskLogOut');
		if (o)
			copyWithFeedback(el, o.textContent || '').then((ok) =>
				showToast(ok ? 'Log copied' : 'Copy failed'),
			);
	} else if (a === 'kill' && el.dataset.id) {
		taskKill(el.dataset.id);
	} else if (a === 'dismiss' && el.dataset.id) {
		taskDismiss(el.dataset.id);
	} else if (a === 'dismiss-all') {
		taskDismissVisible();
	} else if (a === 'log' && el.dataset.id) {
		taskLog(el.dataset.id);
	} else if (a === 'prune') {
		taskPrune();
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
document.addEventListener('input', (e) => {
	if (e.target && e.target.id === 'tasksSearch') {
		S.tasksFilter.q = e.target.value;
		if (S.view === 'tasks') renderTasksView();
	}
});
// '/' lands in the tasks search (same guards as the other lists)
document.addEventListener('keydown', (e) => {
	if (S.view !== 'tasks') return;
	if (e.metaKey || e.ctrlKey || e.altKey) return;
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
		const k = pill.dataset.tasksFilter;
		const v = pill.dataset.value;
		if (k === 'status') S.tasksFilter.status = v;
		if (k === 'type') S.tasksFilter.type = v;
		if (S.view === 'tasks') renderTasksView();
	}
});

// also stop streaming when modal is dismissed via backdrop/Escape (app.js handles the close)
document.getElementById('modal')?.addEventListener('click', (e) => {
	if (e.target && e.target.id === 'modal') clearTaskLogPoll();
});
window.addEventListener('keydown', (e) => {
	if (e.key === 'Escape') {
		const m = document.getElementById('modal');
		if (
			m &&
			m.classList.contains('open') &&
			document.getElementById('taskLogOut')
		)
			clearTaskLogPoll();
	}
});
