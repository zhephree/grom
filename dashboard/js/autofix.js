// autofix.js — autofix running-state polling (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { render } from './app.js';
import { load } from './overview-store.js';
import { updateChrome } from './chrome.js';
import { dispatchSound } from './sound.js';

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
export async function refreshAutofixRunning() {
	try {
		const r = await fetch('/api/autofix');
		if (!r.ok) return;
		const data = await r.json();
		const jobs = data.jobs || [];
		const next = new Set();
		const nextJobs = [];
		const nextPrKeys = new Set();
		for (const job of jobs) {
			// server's listJobs doesn't currently send `running` — status is the source
			if (job.status === 'running') {
				next.add(job.bugId);
				nextJobs.push(job);
				if (job.pr && job.repo) nextPrKeys.add(`${job.repo}:${job.pr}`);
			}
		}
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
							j.status === 'running',
					)
				) {
					// check if server actually has it (not just optimistic) - if server has it, remove optimistic
					const serverHas = jobs.some(
						(j) =>
							j.status === 'running' &&
							`${j.repo}:${j.pr}` === key,
					);
					if (serverHas) S._optimisticAutofix.delete(key);
				}
			} else {
				if (next.has(key)) {
					const serverHas = jobs.some(
						(j) => j.status === 'running' && j.bugId === key,
					);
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
		// toast on terminal failure: a previously-running job that is now
		// killed/failed/timeout (server list no longer reports running)
		try {
			const prevRunning = S._autofixPrevRunning || new Set();
			for (const id of prevRunning) {
				if (!next.has(id)) {
					const sj = jobs.find((j) => j.bugId === id);
					if (
						sj &&
						(sj.status === 'killed' ||
							sj.status === 'failed' ||
							sj.reason === 'timeout')
					) {
						try {
							showToast(
								`Autofix ${sj.reason || sj.status} for ${String(id).slice(0, 12)} — see PR rail`,
								4500,
							);
						} catch {}
						try {
							dispatchSound('error', sj.repo);
						} catch {}
					} else {
						try {
							dispatchSound('task', sj?.repo);
						} catch {}
					}
				}
			}
			S._autofixPrevRunning = new Set(next);
		} catch {}
		S.autofixRunning = next;
		S.autofixJobs = nextJobs;
		S.autofixPrKeys = nextPrKeys;
		if (!same) {
			if (S.view === 'queue' || S.view === 'prs' || S.view === 'pr')
				render();
			// A job finished (or new one started) — the set of open PRs may have changed
			// (autofix creates a new PR on success). Refresh S.overview promptly so the
			// nav PR count doesn't stay stale until the next 60s auto-refresh.
			// NOTE: auto load() never re-renders (GH #113 banner instead), so chain
			// an explicit render — otherwise the PR list keeps showing the old
			// CI/mergeable status after autofix completes (#125).
			if (prevSize !== next.size)
				load({ isAuto: true }).then(() => {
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
