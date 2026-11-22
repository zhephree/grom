// repo-focus.js — global repo focus (single writer: setGlobalRepo) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc } from './utils.js';
import { replaceUrl } from './router.js';
import { getFilteredQueue } from './filters.js';
import { isPrSettled } from './overview-store.js';
import { render } from './app.js';
import { updateChrome } from './chrome.js';

export function setGlobalRepo(repo) {
	S.globalRepo = repo;
	if (repo) {
		S.filterState.repos = new Set([repo]);
		S.prFilterState.repos = new Set([repo]);
	} else {
		S.filterState.repos = new Set();
		S.prFilterState.repos = new Set();
	}
	S.pendingGlobalRepo = repo;
	replaceUrl();
	render();
	updateChrome();
	applyHighlight(repo);
}
// a repo is focusable only if overview knows it and it isn't disabled
// (overview null = not loaded yet, keep current focus)
function isFocusableRepo(repo) {
	if (!S.overview) return true;
	const r = S.overview.repos.find((x) => x.repo === repo);
	return !!r && r.enabled !== false;
}
// popstate: re-derive focus from the URL we just landed on (?repo= wins, else parseUrl's implication)
export function syncGlobalRepoFromLocation() {
	const raw = new URLSearchParams(location.search).get('repo');
	let want = raw && raw.includes('/') ? raw : S.pendingGlobalRepo || null;
	if (want && !isFocusableRepo(want)) want = null; // unknown or disabled repo → All, replaceUrl strips the param
	S.pendingGlobalRepo = want;
	if (want !== S.globalRepo) setGlobalRepo(want);
}
// called after first S.overview arrives — ?repo=bad/repo falls back to All, no toast
export function validateGlobalRepo() {
	if (S.globalRepo != null && !isFocusableRepo(S.globalRepo))
		setGlobalRepo(null);
}
export function topBug() {
	if (!S.overview) return null;
	return S.globalRepo != null ? getFilteredQueue()[0] : S.overview.queue[0];
}
export function applyHighlight(repo) {
	if (!repo) return;
	// config highlight/scroll happens inside renderConfig — it's async (fetches /api/config) so the DOM isn't ready here
	if (S.view === 'repos' || S.view === 'repo') {
		$app.querySelector(`[data-repo-row="${repo}"]`)?.scrollIntoView({
			behavior: 'smooth',
			block: 'center',
		});
	}
}
export function renderHeaderSelector() {
	const sel = document.getElementById('globalRepoSelect');
	if (!sel) return;
	const repos = S.overview
		? S.overview.repos
				.filter((r) => r.enabled !== false)
				.map((r) => r.repo)
				.sort()
		: [];
	const bugCounts = {},
		prCounts = {};
	if (S.overview)
		for (const r of S.overview.repos) {
			bugCounts[r.repo] = (r.pendingBugs || []).length;
			prCounts[r.repo] = (r.openPRs || []).filter(
				(pr) =>
					String(pr.state).toUpperCase() === 'OPEN' &&
					!isPrSettled(r.repo, pr.number),
			).length;
		}
	// signature includes per-repo counts so the options rebuild when a bug is
	// closed or a PR is merged/closed — repo list alone would stay stale.
	const listSig = repos
		.map((r) => `${r}:${bugCounts[r] || 0}:${prCounts[r] || 0}`)
		.join('|');
	if (sel.dataset.repos !== listSig) {
		sel.dataset.repos = listSig;
		let h = `<option value="">All repos (${repos.length})</option>`;
		for (const r of repos)
			h += `<option value="${esc(r)}">${esc(r)} · ${bugCounts[r] || 0} bug${(bugCounts[r] || 0) === 1 ? '' : 's'} · ${prCounts[r] || 0} PR${(prCounts[r] || 0) === 1 ? '' : 's'}</option>`;
		sel.innerHTML = h;
	}
	// keep focus visible in the header even before S.overview confirms the repo exists
	if (
		S.globalRepo != null &&
		![...sel.options].some((o) => o.value === S.globalRepo)
	) {
		const o = document.createElement('option');
		o.value = S.globalRepo;
		o.textContent = S.globalRepo;
		sel.appendChild(o);
	}
	sel.value = S.globalRepo != null ? S.globalRepo : '';
	sel.classList.toggle('focused', S.globalRepo != null);
}
