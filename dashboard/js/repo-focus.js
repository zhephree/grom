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
		prCounts = {},
		failCounts = {};
	if (S.overview)
		for (const r of S.overview.repos) {
			bugCounts[r.repo] = (r.pendingBugs || []).length;
			const open = (r.openPRs || []).filter(
				(pr) =>
					String(pr.state).toUpperCase() === 'OPEN' &&
					!isPrSettled(r.repo, pr.number),
			);
			prCounts[r.repo] = open.length;
			failCounts[r.repo] = open.filter((pr) => pr.ci === 'fail').length;
		}
	const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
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
	// mobile repo button + menu — mirrors the native select, keeps it as
	// the source of truth (change event still writes through setGlobalRepo)
	const btnLabel = document.getElementById('repoMenuLabel');
	if (btnLabel) {
		btnLabel.textContent =
			S.globalRepo != null
				? S.globalRepo
				: `All repos${repos.length ? ` (${repos.length})` : ''}`;
		btnLabel.title = btnLabel.textContent;
	}
	const btn = document.getElementById('repoMenuBtn');
	if (btn) {
		btn.classList.toggle('focused', S.globalRepo != null);
		btn.setAttribute(
			'aria-label',
			S.globalRepo != null
				? `Focus repo: ${S.globalRepo}`
				: 'Focus repo: All repos',
		);
	}
	const menu = document.getElementById('repoMenu');
	if (menu) {
		if (menu.dataset.repos !== listSig) {
			menu.dataset.repos = listSig;
			let h = `<button type="button" role="menuitem" data-repo=""${S.globalRepo == null ? ' aria-current="true"' : ''}>All repos (${repos.length})</button>`;
			for (const r of repos) {
				const isCur = S.globalRepo === r;
				h += `<button type="button" role="menuitem" data-repo="${esc(r)}"${isCur ? ' aria-current="true"' : ''} title="${esc(r)}">${esc(r)}</button>`;
			}
			// transient repo (not yet in overview) still appears as selectable
			if (S.globalRepo != null && !repos.includes(S.globalRepo)) {
				h += `<button type="button" role="menuitem" data-repo="${esc(S.globalRepo)}" aria-current="true" title="${esc(S.globalRepo)}">${esc(S.globalRepo)}</button>`;
			}
			menu.innerHTML = h;
		} else {
			// list unchanged — just sync aria-current
			menu.querySelectorAll('[data-repo]').forEach((el) => {
				const isCur =
					(S.globalRepo == null && el.dataset.repo === '') ||
					el.dataset.repo === S.globalRepo;
				if (isCur) el.setAttribute('aria-current', 'true');
				else el.removeAttribute('aria-current');
			});
		}
	}
	// desktop two-line switcher — same counts, name over detail
	const dBtn = document.getElementById('repoSelectBtn');
	const dLabel = document.getElementById('repoSelectLabel');
	const dMenu = document.getElementById('repoSelectMenu');
	if (dBtn && dLabel) {
		const label =
			S.globalRepo != null
				? S.globalRepo
				: `All repos${repos.length ? ` (${repos.length})` : ''}`;
		dLabel.textContent = label;
		dLabel.title = label;
		dBtn.classList.toggle('is-focused', S.globalRepo != null);
		dBtn.setAttribute(
			'aria-label',
			S.globalRepo != null
				? `Focus repo: ${S.globalRepo}`
				: 'Focus repo: All repos',
		);
	}
	if (dMenu) {
		if (dMenu.dataset.repos !== listSig) {
			dMenu.dataset.repos = listSig;
			const totalBugs = repos.reduce(
				(a, r) => a + (bugCounts[r] || 0),
				0,
			);
			const totalPRs = repos.reduce((a, r) => a + (prCounts[r] || 0), 0);
			const allDetail = `${repos.length} repo${repos.length === 1 ? '' : 's'} \u00B7 ${plural(totalBugs, 'bug', 'bugs')} \u00B7 ${plural(totalPRs, 'PR', 'PRs')}`;
			let h = `<button type="button" role="menuitem" data-repo=""${S.globalRepo == null ? ' aria-current="true"' : ''}><span class="repo-select-menu__name">All repos</span><span class="repo-select-menu__detail">${esc(allDetail)}</span></button>`;
			for (const r of repos) {
				const isCur = S.globalRepo === r;
				const base = `${plural(bugCounts[r] || 0, 'bug', 'bugs')} \u00B7 ${plural(prCounts[r] || 0, 'PR', 'PRs')}`;
				const fail = failCounts[r] > 0;
				const detailHtml = fail
					? `${esc(base)} \u00B7 <span class="repo-select-menu__fail">\u25CF ${failCounts[r]} failing</span>`
					: esc(base);
				h += `<button type="button" role="menuitem" data-repo="${esc(r)}"${isCur ? ' aria-current="true"' : ''} title="${esc(r)}"><span class="repo-select-menu__name">${esc(r)}</span><span class="repo-select-menu__detail">${detailHtml}</span></button>`;
			}
			if (S.globalRepo != null && !repos.includes(S.globalRepo)) {
				h += `<button type="button" role="menuitem" data-repo="${esc(S.globalRepo)}" aria-current="true" title="${esc(S.globalRepo)}"><span class="repo-select-menu__name">${esc(S.globalRepo)}</span><span class="repo-select-menu__detail">Focused from URL</span></button>`;
			}
			dMenu.innerHTML = h;
		} else {
			dMenu.querySelectorAll('[data-repo]').forEach((el) => {
				const isCur =
					(S.globalRepo == null && el.dataset.repo === '') ||
					el.dataset.repo === S.globalRepo;
				if (isCur) el.setAttribute('aria-current', 'true');
				else el.removeAttribute('aria-current');
			});
		}
	}
}

export function initRepoMenu() {
	const btn = document.getElementById('repoMenuBtn');
	const menu = document.getElementById('repoMenu');
	const wrap = document.getElementById('repoMenuWrap');
	const sel = document.getElementById('globalRepoSelect');
	if (!btn || !menu || !wrap) return;

	function close(returnFocus) {
		menu.classList.add('is-hidden');
		menu.classList.remove('is-open');
		btn.setAttribute('aria-expanded', 'false');
		if (returnFocus) btn.focus();
	}
	function open(moveFocus) {
		menu.classList.remove('is-hidden');
		menu.classList.add('is-open');
		btn.setAttribute('aria-expanded', 'true');
		// APG menu-button: focus only moves into the menu on keyboard
		// open (click detail === 0) — a mouse open leaves focus on the
		// trigger so no focus ring appears for pointer users
		if (!moveFocus) return;
		const cur =
			menu.querySelector('[aria-current="true"]') ||
			menu.querySelector('[data-repo]');
		try {
			cur?.focus();
		} catch {}
	}
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		if (menu.classList.contains('is-hidden')) open(e.detail === 0);
		else close();
	});
	// delegation survives renderHeaderSelector rebuilds
	menu.addEventListener('click', (e) => {
		const item = e.target.closest('[data-repo]');
		if (!item) return;
		e.stopPropagation();
		close();
		const val = item.dataset.repo || null;
		// sync native select for JS compat, then drive through the single writer
		if (sel) {
			// ensure the value exists in the select so change fires correctly
			if (val && ![...sel.options].some((o) => o.value === val)) {
				const o = document.createElement('option');
				o.value = val;
				o.textContent = val;
				sel.appendChild(o);
			}
			sel.value = val || '';
			sel.dispatchEvent(new Event('change', { bubbles: true }));
		} else {
			setGlobalRepo(val);
		}
	});
	document.addEventListener('click', (e) => {
		if (!wrap.contains(e.target)) close();
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !menu.classList.contains('is-hidden')) {
			e.stopPropagation();
			close(true);
		}
	});
	menu.addEventListener('keydown', (e) => {
		const items = [...menu.querySelectorAll('[data-repo]')];
		const idx = items.indexOf(document.activeElement);
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			(items[idx + 1] || items[0])?.focus();
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			(items[idx - 1] || items[items.length - 1])?.focus();
		} else if (e.key === 'Home') {
			e.preventDefault();
			items[0]?.focus();
		} else if (e.key === 'End') {
			e.preventDefault();
			items[items.length - 1]?.focus();
		} else if (e.key === 'Enter' || e.key === ' ') {
			if (document.activeElement?.dataset?.repo !== undefined) {
				e.preventDefault();
				document.activeElement.click();
			}
		}
	});
}

// Desktop two-line switcher (≥641px). The native select stays in the DOM
// as the no-JS fallback and the change-event source of truth; once this
// wires up it hides the select and shows the custom button instead.
export function initRepoSelectMenu() {
	const btn = document.getElementById('repoSelectBtn');
	const menu = document.getElementById('repoSelectMenu');
	const wrap = document.getElementById('repoSelectWrap');
	const sel = document.getElementById('globalRepoSelect');
	if (!btn || !menu || !wrap) return;

	function close(returnFocus) {
		menu.classList.add('is-hidden');
		btn.setAttribute('aria-expanded', 'false');
		if (returnFocus) btn.focus();
	}
	function open(moveFocus) {
		menu.classList.remove('is-hidden');
		btn.setAttribute('aria-expanded', 'true');
		// APG menu-button: focus only moves into the menu on keyboard
		// open (click detail === 0) — a mouse open leaves focus on the
		// trigger so no focus ring appears for pointer users
		if (!moveFocus) return;
		const cur =
			menu.querySelector('[aria-current="true"]') ||
			menu.querySelector('[data-repo]');
		try {
			cur?.focus();
		} catch {}
	}
	// swap native select for the custom button (CSS reveals the wrap at ≥641px)
	wrap.classList.add('is-ready');
	if (sel) sel.classList.add('is-hidden');
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		if (menu.classList.contains('is-hidden')) open(e.detail === 0);
		else close();
	});
	// delegation survives renderHeaderSelector rebuilds
	menu.addEventListener('click', (e) => {
		const item = e.target.closest('[data-repo]');
		if (!item) return;
		e.stopPropagation();
		close();
		const val = item.dataset.repo || null;
		// drive through the single writer via the native select's change path
		if (sel) {
			if (val && ![...sel.options].some((o) => o.value === val)) {
				const o = document.createElement('option');
				o.value = val;
				o.textContent = val;
				sel.appendChild(o);
			}
			sel.value = val || '';
			sel.dispatchEvent(new Event('change', { bubbles: true }));
		} else {
			setGlobalRepo(val);
		}
	});
	document.addEventListener('click', (e) => {
		if (!wrap.contains(e.target)) close();
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !menu.classList.contains('is-hidden')) {
			e.stopPropagation();
			close(true);
		}
	});
	menu.addEventListener('keydown', (e) => {
		const items = [...menu.querySelectorAll('[data-repo]')];
		const idx = items.indexOf(document.activeElement);
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			(items[idx + 1] || items[0])?.focus();
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			(items[idx - 1] || items[items.length - 1])?.focus();
		} else if (e.key === 'Home') {
			e.preventDefault();
			items[0]?.focus();
		} else if (e.key === 'End') {
			e.preventDefault();
			items[items.length - 1]?.focus();
		} else if (e.key === 'Enter' || e.key === ' ') {
			if (document.activeElement?.dataset?.repo !== undefined) {
				e.preventDefault();
				document.activeElement.click();
			}
		}
	});
}
