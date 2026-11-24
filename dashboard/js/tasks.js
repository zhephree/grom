// tasks.js — background task queue (bar, /tasks view, kill/log/prune) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc } from './utils.js';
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
import { renderConfigRail } from './config.js';
import { skeletonFor } from './skeleton.js';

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
		watch: 'Watch',
	};
	return m[t.type] || t.type || 'Task';
}
export function isTaskActive(t) {
	return t.status === 'running' || t.status === 'queued';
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
export function taskProgressText(t) {
	const p = taskProgress(t);
	if (p.total > 1) return `${p.done}/${p.total}`;
	if (t.status === 'queued') return 'queued';
	if (isTaskActive(t)) return 'running…';
	return t.status;
}
export function taskProgressBucket(t) {
	const p = taskProgress(t);
	if (!p.total) return isTaskActive(t) ? 0 : 100;
	return Math.min(100, Math.max(0, Math.round((p.done / p.total) * 10) * 10));
}
export function taskSubject(t) {
	const items = t.items || [];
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
export function trackBackgroundTask(taskId, type, label) {
	S._optimisticTasks.set(taskId, {
		ts: Date.now(),
		job: {
			id: taskId,
			type,
			status: 'queued',
			progress: { total: 0, done: 0, succeeded: 0, failed: 0 },
			startedAt: new Date().toISOString(),
		},
	});
	showToast(label + ' — started in background');
	refreshTasks();
}
export async function refreshTasks() {
	try {
		const r = await fetch('/api/tasks');
		if (!r.ok) return;
		const data = await r.json();
		let server = data.tasks || [];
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
		for (const t of server) {
			const prev = S._taskPrevStatus.get(t.id);
			if (
				prev &&
				prev !== t.status &&
				(t.status === 'done' ||
					t.status === 'failed' ||
					t.status === 'cancelled')
			) {
				const p = taskProgress(t);
				const frac = p.total > 1 ? ` (${p.succeeded}/${p.total})` : '';
				showToast(`${taskTypeLabel(t)} ${t.status}${frac}`);
				try {
					if (t.status === 'failed') dispatchSound('error', t.repo);
					else if (
						t.status === 'done' &&
						(t.type === 'scan' ||
							t.type === 'autofix' ||
							t.type === 'watch')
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
				t.status === 'done' &&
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
			load({ isAuto: true }).then(() => {
				try {
					updateChrome();
					if (S.view === 'prs' || S.view === 'queue') render();
				} catch {}
			});
		}
		S.tasksCache = server;
		renderTaskBar();
		if (S.view === 'tasks') renderTasksView();
	} catch {}
}
export function taskRowHtml(t) {
	const active = isTaskActive(t);
	const bucket = taskProgressBucket(t);
	const dot =
		t.status === 'failed'
			? 'dot dot--fail'
			: active
				? 'dot dot--live'
				: 'dot';
	const canKill = active && t.source === 'task';
	let h = `<div class="task-bar__row${active ? '' : ' is-done'}">`;
	h += `<div class="task-bar__row-top"><span class="${dot}"></span><span class="task-bar__type">${esc(taskTypeLabel(t))}</span><span class="task-bar__subject">${esc(taskSubject(t))}</span><span class="task-bar__prog">${esc(taskProgressText(t))}</span></div>`;
	h += `<div class="task-bar__track"><div class="task-bar__fill task-bar__fill--p${bucket}"></div></div>`;
	const err = (t.items || []).find((i) => i.status === 'failed' && i.error);
	if (err && !active)
		h += `<div class="task-bar__err">${esc((err.repo ? err.repo + (err.pr ? '#' + err.pr : '') + ': ' : '') + (err.error || 'failed'))}</div>`;
	else if (t.reason && !active && t.status !== 'done')
		h += `<div class="task-bar__err">${esc(t.status)} — ${esc(t.reason)}</div>`;
	h += '<div class="task-bar__actions">';
	if (canKill)
		h += `<button class="btn btn--tiny" data-task="kill" data-id="${esc(t.id)}">Kill</button>`;
	h += `<button class="btn btn--tiny" data-task="log" data-id="${esc(t.id)}">View log</button>`;
	if (t.repo && t.pr)
		h += `<button class="btn btn--tiny" data-task="open-pr" data-repo="${esc(t.repo)}" data-pr="${esc(t.pr)}">Open PR</button>`;
	h += '</div></div>';
	return h;
}
let _taskBarExitTimer = null;
export function renderTaskBar() {
	const bar = document.getElementById('taskBar');
	if (!bar) return;
	const active = S.tasksCache.filter(isTaskActive);
	if (!active.length) {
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
	const f = active[0];
	const head = `<span class="spinner spinner--sm"></span><span class="task-bar__title">${active.length} running · ${esc(taskTypeLabel(f))} ${esc(taskProgressText(f))}${active.length > 1 ? ` (+${active.length - 1} more)` : ''}</span>`;
	let h = `<div class="task-bar__head">${head}<button class="task-bar__toggle" data-task="toggle">${S.taskBarExpanded ? 'Collapse' : 'Expand'}</button></div>`;
	h += '<div class="task-bar__drawer">';
	for (const t of active) h += taskRowHtml(t);
	h += `<div class="task-bar__foot"><button class="task-bar__toggle" data-task="all">View all →</button></div></div>`;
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

export async function renderTasksView() {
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
	const active = S.tasksCache.filter(isTaskActive);
	const done = S.tasksCache.filter((t) => !isTaskActive(t));
	let h =
		'<div class="config-wrap"><div class="config-rail" id="configRail" role="tablist" aria-label="Config sections"></div><div class="config-pane" id="configPane">';
	h += `<div class="config-section-head"><h2>Tasks</h2><div class="meta">${active.length} running · ${done.length} done</div></div>`;
	h +=
		'<div class="list-card"><div class="list-head"><span class="filter-label">Background bulk &amp; long-running</span><div class="list-head-right"><button class="btn btn--slim" data-task="prune">Clear done</button></div></div><div class="task-list">';
	for (const t of [...active, ...done]) h += taskRowHtml(t);
	if (!S.tasksCache.length)
		h +=
			'<div class="load-fail">No tasks yet — background bulk merges, deploys and autofix/watch runs show up here.</div>';
	h += '</div></div></div></div>';
	$app.innerHTML = h;
	renderConfigRail();
}
export async function taskKill(id) {
	const t = S.tasksCache.find((x) => x.id === id);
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
	box.innerHTML = `<div class="modal-pad"><h3 class="modal-title modal-title--tight">Task log</h3><div class="mono modal-sub">${esc(id)}</div><div class="modal-row"><button class="btn btn--slim" data-task="close-modal">Close</button></div><div class="stream modal-output is-visible" id="taskLogOut">Loading…</div></div>`;
	document.getElementById('modal').classList.add('open');
	const fetchLog = async () => {
		try {
			const r = await fetch(
				'/api/tasks/' + encodeURIComponent(id) + '/log?bytes=200000',
			);
			const j = await r.json();
			if (!r.ok) throw new Error(j.error || 'log failed');
			const o = document.getElementById('taskLogOut');
			if (!o || _taskLogId !== id) return;
			o.textContent =
				(j.truncated ? '(truncated to last 200KB)\n' : '') +
				(j.log || '(empty)');
			o.scrollTop = o.scrollHeight;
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
		await fetchLog();
	}, 1000);
}
export async function taskPrune() {
	try {
		const r = await fetch('/api/tasks/prune', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: '{}',
		});
		const j = await r.json();
		if (!r.ok) throw new Error(j.error || 'prune failed');
		showToast(`Cleared ${j.removed || 0} done tasks`);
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
	} else if (a === 'kill' && el.dataset.id) {
		taskKill(el.dataset.id);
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
