// autofix.js — autofix running-state polling (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { render } from './app.js';
import { load } from './overview-store.js';
import { updateChrome } from './chrome.js';
import { dispatchSound } from './sound.js';
// tasks.js owns the failure toast (both doors); this module feeds it ids.
// (Static cycle tasks↔autofix, same as the existing tasks↔app one: both
// sides use the cross-binding only inside functions, never at eval.)
import { autofixFailureToast } from './tasks.js';

export function isPrAutofixing(pr) {
	if (!pr || !pr.repo) return false;
	if (!S.autofixJobs || !S.autofixJobs.length) return false;
	// Direct PR key is the most precise — use the PrKeys set first (covers conflict autofix where pr is known)
	if (S.autofixPrKeys.has(`${pr.repo}:${pr.number}`)) return true;
	for (const job of S.autofixJobs) {
		if (job.repo !== pr.repo) continue;
		// If job already has a PR, it should only match via PrKeys above. Don't fall through to bugId/headRefName
		// matches which would incorrectly mark a different PR in same repo as autofixing (e.g. PR B showing as
		// autofixing because job for PR A shares the same detailBugId/headRefName).
		if (job.pr) continue;
		if (job.bugId && pr.headRefName === `fix/${job.bugId}`) return true;
		if (
			job.bugId &&
			(pr.detailBugId === job.bugId || pr.linkedBugId === job.bugId)
		)
			return true;
		if (job.bugId === `${pr.repo.replaceAll('/', '__')}__${pr.number}`)
			return true;
	}
	return false;
}
// One running-state store, two triggers (refreshAutofixRunning +
// syncAutofixFromTasks). /api/autofix and /api/tasks read the same on-disk
// jobs — the tasks list carries autofix adapters — so both polls feed this
// single reconcile. The rail, the queue badges and the task bar can never
// disagree about what is running.
// Voice rule for this surface: the feature is `Autofix`, the running state
// is `Autofixing…`, cramped badges fall back to `Autofix`.
export const AUTOFIX_STOPPED =
	'Autofix stopped — partial work stays in the worktree.';
// Outcomes that mean the run did not produce a PR: a crashed agent
// (pid-dead with no monitor verdict), a monitor that found nothing, or a
// monitor that could not check. Killed runs are intentionally absent —
// the kill action toasts itself, so the poll stays quiet for them.
export function isAutofixFailureOutcome(j) {
	if (!j) return false;
	if (j.status === 'failed' || j.status === 'error' || j.status === 'dead')
		return true;
	const r = typeof j.reason === 'string' ? j.reason : '';
	return (
		r === 'timeout' ||
		r === 'pid-dead' ||
		r === 'crashed' ||
		r === 'no-pr' ||
		r === 'lookup-failed'
	);
}
export function isAutofixKilledOutcome(j) {
	if (!j) return false;
	if (j.status === 'killed') return true;
	const r = typeof j.reason === 'string' ? j.reason : '';
	return /^killed\b/i.test(r);
}
let _lastApiJobs = [];
// 'starting' is the pid-less pre-work window of an async autofix claim —
// active everywhere 'running' is, just earlier.
export const isAutofixActiveStatus = (s) => s === 'running' || s === 'starting';
export function reconcileAutofixView(apiJobs) {
	if (Array.isArray(apiJobs)) _lastApiJobs = apiJobs;
	const jobs = Array.isArray(apiJobs) ? apiJobs : _lastApiJobs;
	const byBug = new Map();
	for (const j of jobs || [])
		if (j && j.bugId && !byBug.has(j.bugId)) byBug.set(j.bugId, j);
	// second door: active autofix adapters from the tasks poll (same jobs,
	// tasksCache shape). Api detail wins on bugId collision — adapters lack
	// headRefName/detailBugId, which isPrAutofixing matches on.
	try {
		for (const t of S.tasksCache || []) {
			if (
				t &&
				t.type === 'autofix' &&
				(t.status === 'running' ||
					t.status === 'queued' ||
					t.status === 'starting') &&
				t.bugId &&
				!byBug.has(t.bugId)
			)
				byBug.set(t.bugId, {
					bugId: t.bugId,
					repo: t.repo || null,
					pr: t.pr != null ? String(t.pr) : null,
					status: t.status === 'starting' ? 'starting' : 'running',
				});
		}
	} catch {}
	const next = new Set();
	const nextJobs = [];
	const nextPrKeys = new Set();
	for (const j of byBug.values()) {
		// server's listJobs doesn't currently send `running` — status is the source
		if (isAutofixActiveStatus(j.status)) {
			next.add(j.bugId);
			nextJobs.push(j);
			if (j.pr && j.repo) nextPrKeys.add(`${j.repo}:${j.pr}`);
		}
	}
	const serverRunning = [...byBug.values()].filter((j) =>
		isAutofixActiveStatus(j.status),
	);
	// Keep optimistic entries that haven't yet appeared in server list (grace 30s) so queue doesn't flicker and allows immediate double-click prevention
	const now = Date.now();
	for (const [key, entry] of S._optimisticAutofix.entries()) {
		if (now - entry.ts > 30000) {
			S._optimisticAutofix.delete(key);
			continue;
		}
		// key is bugId for bug autofix or repo:pr for conflict
		if (key.includes(':')) {
			// prKey
			if (!nextPrKeys.has(key)) {
				nextPrKeys.add(key);
				// also ensure job exists for isPrAutofixing
				if (!nextJobs.some((j) => `${j.repo}:${j.pr}` === key)) {
					nextJobs.push(entry.job);
				}
			}
		} else {
			// bugId
			if (!next.has(key)) {
				next.add(key);
				if (!nextJobs.some((j) => j.bugId === key)) {
					nextJobs.push(entry.job);
				}
			}
		}
	}
	// Clean up optimistic entries that are now confirmed in server list
	for (const key of [...S._optimisticAutofix.keys()]) {
		if (key.includes(':')) {
			if (
				nextPrKeys.has(key) &&
				nextJobs.some(
					(j) =>
						`${j.repo}:${j.pr}` === key &&
						isAutofixActiveStatus(j.status),
				)
			) {
				// check if server actually has it (not just optimistic, either door) - if server has it, remove optimistic
				const serverHas = serverRunning.some(
					(j) => `${j.repo}:${j.pr}` === key,
				);
				if (serverHas) S._optimisticAutofix.delete(key);
			}
		} else {
			if (next.has(key)) {
				const serverHas = serverRunning.some((j) => j.bugId === key);
				if (serverHas) S._optimisticAutofix.delete(key);
			}
		}
	}
	const same =
		next.size === S.autofixRunning.size &&
		[...next].every((id) => S.autofixRunning.has(id)) &&
		nextPrKeys.size === S.autofixPrKeys.size &&
		[...nextPrKeys].every((k) => S.autofixPrKeys.has(k)) &&
		nextJobs.length === S.autofixJobs.length;
	const prevSize = S.autofixRunning.size;
	// toast on terminal failure: a previously-running job that finished
	// failed/timeout. Kills are announced by the kill action itself (one
	// sentence in both doors), so the poll stays quiet for them. Look the id
	// up in the api list first, then the tasks adapters — either door may
	// have seen it last.
	try {
		const prevRunning = S._autofixPrevRunning || new Set();
		for (const id of prevRunning) {
			if (next.has(id)) continue;
			const sj = [...byBug.values()].find((j) => j.bugId === id) || null;
			if (!sj) continue;
			if (isAutofixFailureOutcome(sj)) {
				try {
					autofixFailureToast(id);
				} catch {}
				try {
					dispatchSound('error', sj.repo);
				} catch {}
			} else if (isAutofixKilledOutcome(sj)) {
				// user-stopped: the kill action already announced it.
			} else {
				try {
					dispatchSound('task', sj?.repo);
				} catch {}
			}
		}
		S._autofixPrevRunning = new Set(next);
	} catch {}
	S.autofixRunning = next;
	S.autofixJobs = nextJobs;
	S.autofixPrKeys = nextPrKeys;
	S._autofixPrimed = true;
	if (!same) {
		if (S.view === 'queue' || S.view === 'prs' || S.view === 'pr') render();
		// A job finished (or new one started) — the set of open PRs may have changed
		// (autofix creates a new PR on success). Refresh S.overview promptly so the
		// nav PR count doesn't stay stale until the next 60s auto-refresh.
		// NOTE: auto load() never re-renders (GH #113 banner instead), so chain
		// an explicit render — otherwise the PR list keeps showing the old
		// CI/mergeable status after autofix completes (#125).
		if (prevSize !== next.size)
			load({
				isAuto: true,
				...(prevSize > next.size ? { fresh: true } : {}),
			}).then(() => {
				try {
					updateChrome();
					if (S.view === 'prs' || S.view === 'queue') render();
				} catch {}
			});
	}
	// PR list live follow-up (#125): while an autofix is running and the user
	// is on the PR list, ramp up S.overview refreshes so the row status flips
	// promptly when autofix completes. Idle (no autofix) stays on the 60s tick.
	try {
		const prsAutofixActive =
			S.autofixRunning.size > 0 || S.autofixPrKeys.size > 0;
		if (S.view === 'prs' && prsAutofixActive) ensurePrsAutofixPoll();
		else if (window._prsAutofixPoll && !prsAutofixActive) {
			// last autofix just finished — one final refresh so the settled
			// CI/mergeable status paints, then drop back to the 60s cadence.
			clearInterval(window._prsAutofixPoll);
			window._prsAutofixPoll = null;
			load({ isAuto: true }).then(() => {
				try {
					updateChrome();
					if (S.view === 'prs') render();
				} catch {}
			});
		} else if (S.view !== 'prs' && window._prsAutofixPoll) {
			clearInterval(window._prsAutofixPoll);
			window._prsAutofixPoll = null;
		}
	} catch {}
}
export async function refreshAutofixRunning() {
	try {
		const r = await fetch('/api/autofix');
		if (!r.ok) return;
		const data = await r.json();
		reconcileAutofixView(data.jobs || []);
	} catch {}
}
// tasks-poll door into the same store (called from refreshTasks after
// S.tasksCache is set). Reuses the last api detail plus fresh adapters, so
// the badges converge even when this poll wins the 5s race.
export function syncAutofixFromTasks() {
	try {
		reconcileAutofixView();
	} catch {}
}
// PR-list autofix poll (#125) — 10s S.overview refreshes while (and only while)
// an autofix job is active and the user is on S.view='prs'. Same clear-on-
// navigate + 10min cap pattern as the PR-detail autofix polls.
export function ensurePrsAutofixPoll() {
	if (window._prsAutofixPoll) return;
	if (S.view !== 'prs') return;
	if (!(S.autofixRunning.size > 0 || S.autofixPrKeys.size > 0)) return;
	window._prsAutofixPoll = setInterval(async () => {
		if (S.view !== 'prs') {
			clearInterval(window._prsAutofixPoll);
			window._prsAutofixPoll = null;
			return;
		}
		if (!(S.autofixRunning.size > 0 || S.autofixPrKeys.size > 0)) {
			clearInterval(window._prsAutofixPoll);
			window._prsAutofixPoll = null;
			return;
		}
		if (S._prsAutofixFetching) return;
		S._prsAutofixFetching = true;
		try {
			await load({ isAuto: true });
			updateChrome();
			if (S.view === 'prs') render();
		} catch {
		} finally {
			S._prsAutofixFetching = false;
		}
	}, 10000);
	setTimeout(() => {
		if (window._prsAutofixPoll) {
			clearInterval(window._prsAutofixPoll);
			window._prsAutofixPoll = null;
		}
	}, 600000);
}
// --- background task queue (GET /api/tasks, polled every 5s alongside autofix) ---
