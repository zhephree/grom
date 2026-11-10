// overview-store.js — overview cache, settled-PR suppression, load() (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc } from './utils.js';
import { fetchOverview } from './api.js';
import { validateGlobalRepo } from './repo-focus.js';
import { render } from './app.js';
import { updateChrome } from './chrome.js';
import { refreshAutofixRunning } from './autofix.js';
import { refreshTasks } from './tasks.js';

export function pruneBugFromOverview(bugId) {
	if (!S.overview || !bugId) return false;
	let changed = false;
	for (const r of S.overview.repos || []) {
		const bugs = r.pendingBugs || [];
		const next = bugs.filter((b) => b && b.id !== bugId);
		if (next.length !== bugs.length) {
			r.pendingBugs = next;
			changed = true;
		}
	}
	if (Array.isArray(S.overview.queue)) {
		const nextQ = S.overview.queue.filter((b) => b && b.id !== bugId);
		if (nextQ.length !== S.overview.queue.length) {
			S.overview.queue = nextQ;
			changed = true;
		}
	}
	return changed;
}
// PRs we know are gone (merged/closed) but `gh pr list` (search-backed) may
// still report as OPEN for a while — the post-action load() would otherwise
// resurrect them into the list. Suppressed until the server confirms non-OPEN
// or 5 minutes pass (bounds the reopen-right-after-merge corner, which stays
// hidden until expiry).
export function persistSettledPrs() {
	// refresh-safe: a reload right after a merge must not resurrect the PR
	// while the server still reports it OPEN (search lag)
	try {
		const obj = {};
		for (const [k, ts] of S._settledPrs) {
			if (Date.now() - ts < 5 * 60 * 1000) obj[k] = ts;
		}
		const trimmed = {};
		for (const k of Object.keys(obj).slice(-50)) trimmed[k] = obj[k];
		localStorage.setItem('devflow:settledPrs', JSON.stringify(trimmed));
	} catch {}
}
export function markPrSettled(repo, prNum) {
	if (repo && prNum != null) {
		S._settledPrs.set(`${repo}:${prNum}`, Date.now());
		persistSettledPrs();
	}
}
export function isPrSettled(repo, prNum) {
	const k = `${repo}:${prNum}`;
	const ts = S._settledPrs.get(k);
	if (!ts) return false;
	if (Date.now() - ts > 5 * 60 * 1000) {
		S._settledPrs.delete(k);
		persistSettledPrs();
		return false;
	}
	let cur = null;
	try {
		cur = S.overview?.repos
			.find((r) => r.repo === repo)
			?.openPRs.find((p) => String(p.number) === String(prNum));
	} catch {}
	// server converged (no longer OPEN) → normal state filters take over
	if (cur && String(cur.state || '').toUpperCase() !== 'OPEN') {
		S._settledPrs.delete(k);
		persistSettledPrs();
		return false;
	}
	return true;
}
export function prunePrFromOverview(repo, prNum) {
	if (!S.overview || !repo || prNum == null) return false;
	const r = (S.overview.repos || []).find((x) => x.repo === repo);
	if (!r || !Array.isArray(r.openPRs)) return false;
	const before = r.openPRs.length;
	r.openPRs = r.openPRs.filter((pr) => String(pr.number) !== String(prNum));
	return r.openPRs.length !== before;
}
export async function load(opts = {}) {
	const viewAtStart = S.view;
	const isDetailAtStart = [
		'bug',
		'pr',
		'config',
		'repo',
		'repos',
		'prs',
	].includes(viewAtStart);
	const hadOverview = !!S.overview;
	const isAuto = !!opts.isAuto;
	// Use cached S.overview only for the initial paint (no S.overview yet). On subsequent
	// loads the in-memory S.overview may contain optimistic patches (e.g. bulk-merge
	// removals or add-repo inserts) that haven't been written to S.overview.json yet.
	// Fetching cached here would clobber those patches with stale disk state and
	// make the nav PR count (and queue count) flicker back to the old value until
	// the live fetch completes — that's the "doesn't update all the time" bug.
	if (!hadOverview) {
		try {
			const cached = await fetchOverview(true);
			if (cached && cached.queue) {
				S.overview = cached;
				S.lastGeneratedAt = cached.generatedAt;
				validateGlobalRepo();
				// don't clobber detail views — they own their scroll; just refresh chrome counts, but do render on first load
				if (
					!isAuto &&
					(!isDetailAtStart || !hadOverview) &&
					!(viewAtStart === 'config' && S.configDirty)
				)
					render();
				updateChrome();
			}
		} catch {}
	}
	try {
		const live = await fetchOverview(false);
		S.overview = live;
		S.lastGeneratedAt = live.generatedAt;
		validateGlobalRepo();
		// if user navigated away during fetch, don't re-render and reset scroll
		if (S.view !== viewAtStart) {
			updateChrome();
			return;
		}
		if (['bug', 'pr', 'config', 'repo', 'repos', 'prs'].includes(S.view)) {
			// first load for a deep link needs a render to populate repo/pr details — but never clobber dirty config edits
			if (S.view === 'config' && S.configDirty) {
				updateChrome();
				return;
			}
			if (!hadOverview && !isAuto) render();
			else updateChrome();
			return;
		}
		if (isAuto) {
			// auto-refresh: preserve scroll/focus to avoid jumps
			const prevScrollY = window.scrollY;
			const wasFilterFocused =
				document.activeElement &&
				document.activeElement.id === 'filterSearch';
			const wasFilterSel = wasFilterFocused
				? [
						document.activeElement.selectionStart,
						document.activeElement.selectionEnd,
					]
				: null;
			const wasFilterPanelVisible = document
				.getElementById('filterPanel')
				?.classList.contains('is-visible');
			updateChrome();
			if (S.view === 'queue') {
				render();
				// restore scroll and focus
				window.scrollTo(0, prevScrollY);
				if (wasFilterFocused) {
					const el = document.getElementById('filterSearch');
					if (el) {
						el.focus();
						if (wasFilterSel)
							try {
								el.setSelectionRange(
									wasFilterSel[0],
									wasFilterSel[1],
								);
							} catch {}
					}
				}
				const fp = document.getElementById('filterPanel');
				if (fp)
					fp.classList.toggle('is-visible', !!wasFilterPanelVisible);
			}
		} else {
			render();
			updateChrome();
		}
	} catch (e) {
		// only overwrite if we're on the queue
		if (['queue'].includes(S.view))
			$app.innerHTML = `<div class="load-fail">Failed to load overview: ${esc(e.message)}</div>`;
		else updateChrome();
	}
	// non-blocking — don't stall S.overview on autofix fetch, and never write
	refreshAutofixRunning();
	refreshTasks();
}
try {
	const raw = localStorage.getItem('devflow:settledPrs');
	if (raw) {
		const obj = JSON.parse(raw);
		for (const [k, ts] of Object.entries(obj)) {
			if (typeof ts === 'number' && Date.now() - ts < 5 * 60 * 1000)
				S._settledPrs.set(k, ts);
		}
	}
} catch {}
