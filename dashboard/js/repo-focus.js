// repo-focus.js — global repo focus (single writer: setGlobalRepo) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc, plural } from './utils.js';
import { replaceUrl } from './router.js';
import { getFilteredQueue } from './filters.js';
import { isPrSettled } from './overview-store.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';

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
// stale shared links (?repo=unknown) fall back to All once, with one toast
// — silent after that so polls and popstates never nag
let badRepoWarned = false;
function noteBadRepo(raw) {
	if (badRepoWarned || !raw) return;
	badRepoWarned = true;
	try {
		showToast(`Repo ${raw} not found — showing All repos`);
	} catch {}
}
// popstate: re-derive focus from the URL we just landed on (?repo= wins, else parseUrl's implication)
export function syncGlobalRepoFromLocation() {
	const raw = new URLSearchParams(location.search).get('repo');
	let want = raw && raw.includes('/') ? raw : S.pendingGlobalRepo || null;
	if (want && !isFocusableRepo(want)) {
		if (raw) noteBadRepo(raw);
		want = null; // unknown or disabled repo → All, replaceUrl strips the param
	}
	S.pendingGlobalRepo = want;
	if (want !== S.globalRepo) setGlobalRepo(want);
}
// called after first S.overview arrives — ?repo=bad/repo falls back to All, with one toast
export function validateGlobalRepo() {
	if (S.globalRepo != null && !isFocusableRepo(S.globalRepo)) {
		noteBadRepo(S.globalRepo);
		setGlobalRepo(null);
	}
}
// next-up bug: scoped to the focused repo when one is set, otherwise the
// raw queue head (deliberately unfiltered in All mode — the strip shows
// what's next up globally, not what's next under the current filters)
export function topBug() {
	if (!S.overview) return null;
	return S.globalRepo != null ? getFilteredQueue()[0] : S.overview.queue[0];
}
// one item builder for both custom menus — name-only vs two-line rows is a
// `detailed` flag away, so the mobile/desktop pair can't drift apart again
function repoMenuItems(repos, { detailed, bugCounts, prCounts, failCounts }) {
	const cur = S.globalRepo;
	const curAttr = (name) =>
		(cur == null && name === '') || name === cur
			? ' aria-current="true"'
			: '';
	let h = '';
	if (detailed) {
		const totalBugs = repos.reduce((a, r) => a + (bugCounts[r] || 0), 0);
		const totalPRs = repos.reduce((a, r) => a + (prCounts[r] || 0), 0);
		const allDetail = `${plural(repos.length, 'repo', 'repos')} · ${plural(totalBugs, 'bug', 'bugs')} · ${plural(totalPRs, 'PR', 'PRs')}`;
		h += `<button type="button" role="menuitem" data-repo=""${cur == null ? ' aria-current="true"' : ''}><span class="repo-select-menu__name">All repos</span><span class="repo-select-menu__detail">${esc(allDetail)}</span></button>`;
	} else {
		h += `<button type="button" role="menuitem" data-repo=""${cur == null ? ' aria-current="true"' : ''}>All repos (${repos.length})</button>`;
	}
	for (const r of repos) {
		if (detailed) {
			const base = `${plural(bugCounts[r] || 0, 'bug', 'bugs')} · ${plural(prCounts[r] || 0, 'PR', 'PRs')}`;
			const fail = failCounts[r] > 0;
			const detailHtml = fail
				? `${esc(base)} · <span class="repo-select-menu__fail">● ${failCounts[r]} failing</span>`
				: esc(base);
			h += `<button type="button" role="menuitem" data-repo="${esc(r)}"${curAttr(r)} title="${esc(r)}"><span class="repo-select-menu__name">${esc(r)}</span><span class="repo-select-menu__detail">${detailHtml}</span></button>`;
		} else {
			h += `<button type="button" role="menuitem" data-repo="${esc(r)}"${curAttr(r)} title="${esc(r)}">${esc(r)}</button>`;
		}
	}
	// transient repo (not yet in overview) still appears as selectable
	if (S.globalRepo != null && !repos.includes(S.globalRepo)) {
		h += detailed
			? `<button type="button" role="menuitem" data-repo="${esc(S.globalRepo)}" aria-current="true" title="${esc(S.globalRepo)}"><span class="repo-select-menu__name">${esc(S.globalRepo)}</span><span class="repo-select-menu__detail">Focused from URL</span></button>`
			: `<button type="button" role="menuitem" data-repo="${esc(S.globalRepo)}" aria-current="true" title="${esc(S.globalRepo)}">${esc(S.globalRepo)}</button>`;
	}
	return h;
}
// menu-local search: name substring, same as the repos-list filter input.
// filtering only hides nodes (is-hidden), so focus, scroll position and the
// typed query all survive overview refreshes
function applyMenuFilter(menu) {
	const q = String(menu.dataset.filter || '')
		.trim()
		.toLowerCase();
	menu.querySelectorAll('[data-repo]').forEach((el) => {
		const name = String(el.dataset.repo || '').toLowerCase();
		el.classList.toggle('is-hidden', !!q && !name.includes(q));
	});
}
// paint: filter + items. the filter query lives on menu.dataset.filter
// so a data rebuild restores the input, not a blank
function paintRepoMenu(
	menu,
	{ repos, detailed, bugCounts, prCounts, failCounts, listSig },
) {
	const filterHtml = `<div class="repo-select-menu__filter" role="presentation"><input type="search" class="config-input repo-select-menu__filter-input" placeholder="Filter repos…" aria-label="Filter repos in this menu" data-menu-filter value="${esc(menu.dataset.filter || '')}"></div>`;
	if (menu.dataset.repos !== listSig) {
		menu.dataset.repos = listSig;
		menu.innerHTML =
			filterHtml +
			repoMenuItems(repos, { detailed, bugCounts, prCounts, failCounts });
		applyMenuFilter(menu);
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
// one controller for both menus — open/close, item picking through the
// native select's change path, outside-click, Escape, arrow keys, and the
// filter input all live here; `trackOpen` keeps the mobile-only is-open
// class without forking the logic
function attachRepoMenu({ btn, menu, wrap, sel, trackOpen }) {
	const close = (returnFocus) => {
		menu.classList.add('is-hidden');
		if (trackOpen) menu.classList.remove('is-open');
		btn.setAttribute('aria-expanded', 'false');
		if (returnFocus) btn.focus();
	};
	const open = (moveFocus) => {
		menu.classList.remove('is-hidden');
		if (trackOpen) menu.classList.add('is-open');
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
	};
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
		// drive through the native select's change path (its change handler
		// owns validation), falling back to the writer when absent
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
	// single delegated listener survives innerHTML rebuilds
	menu.addEventListener('input', (e) => {
		const input = e.target?.closest?.('[data-menu-filter]');
		if (!input) return;
		menu.dataset.filter = input.value;
		applyMenuFilter(menu);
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
		const items = [...menu.querySelectorAll('[data-repo]:not(.is-hidden)')];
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
export function applyHighlight(repo) {
	if (!repo) return;
	// config highlight/scroll happens inside renderConfig — it's async (fetches /api/config) so the DOM isn't ready here
	if (S.view === 'repos' || S.view === 'repo') {
		const reduced =
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		$app.querySelector(`[data-repo-row="${repo}"]`)?.scrollIntoView(
			reduced
				? { block: 'center' }
				: { behavior: 'smooth', block: 'center' },
		);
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
	if (menu)
		paintRepoMenu(menu, {
			repos,
			detailed: false,
			bugCounts,
			prCounts,
			failCounts,
			listSig,
		});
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
	if (dMenu)
		paintRepoMenu(dMenu, {
			repos,
			detailed: true,
			bugCounts,
			prCounts,
			failCounts,
			listSig,
		});
}

export function initRepoMenu() {
	const btn = document.getElementById('repoMenuBtn');
	const menu = document.getElementById('repoMenu');
	const wrap = document.getElementById('repoMenuWrap');
	const sel = document.getElementById('globalRepoSelect');
	if (!btn || !menu || !wrap) return;
	attachRepoMenu({ btn, menu, wrap, sel, trackOpen: true });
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
	attachRepoMenu({ btn, menu, wrap, sel, trackOpen: false });
	// swap native select for the custom button (CSS reveals the wrap at ≥641px)
	wrap.classList.add('is-ready');
	if (sel) sel.classList.add('is-hidden');
}
