// context-menu.js — single mobile context button [Queue • All repos ▾] (B + thumb). Desktop hidden.
import { S } from './state.js';
import { initDropdownMenu } from './dropdown.js';

function syncContextLabel() {
	const btn = document.getElementById('contextMenuLabel');
	if (!btn) return;
	const view = S.view || 'queue';
	const viewLabel =
		view === 'repos'
			? 'Repos'
			: view === 'prs'
				? 'PRs'
				: view === 'config'
					? 'Config'
					: 'Queue';
	const repo =
		S.selectedRepo ||
		document.getElementById('globalRepoSelect')?.value ||
		'';
	const repoLabel = repo ? repo.split('/').pop() : 'All repos';
	// truncate repo part, keep view intact
	const combined = `${viewLabel} • ${repoLabel}`;
	btn.textContent = combined;
	// the visible label already says view • repo — the accessible name
	// drops the static prefix instead of doubling it
	btn.parentElement?.setAttribute(
		'aria-label',
		`${viewLabel} in ${repoLabel}`,
	);
	btn.parentElement?.setAttribute('title', combined);
}

function syncContextCounts() {
	const q = document.getElementById('queueCount')?.textContent || '—';
	const r = document.getElementById('reposCount')?.textContent || '—';
	const p = document.getElementById('prsCount')?.textContent || '—';
	const fail = document.getElementById('prsFailBadge')?.textContent || '';
	const q2 = document.getElementById('ctxQueueCount');
	const r2 = document.getElementById('ctxReposCount');
	const p2 = document.getElementById('ctxPrsCount');
	const f2 = document.getElementById('ctxPrsFailBadge');
	if (q2) q2.textContent = q;
	if (r2) r2.textContent = r;
	if (p2) p2.textContent = p;
	if (f2) {
		f2.textContent = fail;
		f2.classList.toggle('is-visible', !!fail.trim());
	}
	// aria-current for view
	const view = S.view || 'queue';
	document
		.querySelectorAll('#contextMenu [data-context-view]')
		.forEach((el) => {
			const v = el.getAttribute('data-context-view');
			el.setAttribute('aria-current', v === view ? 'true' : 'false');
		});
	syncContextLabel();
}

function populateContextRepos() {
	const list = document.getElementById('ctxRepoList');
	const select = document.getElementById('globalRepoSelect');
	if (!list || !select) return;
	const current = select.value || '';
	// scope search mirrors the queue filter: type to narrow, arrows still
	// move between the visible menuitems (see the keydown guard below).
	const q = (document.getElementById('ctxRepoSearch')?.value || '')
		.trim()
		.toLowerCase();
	list.innerHTML = '';
	const allBtn = document.createElement('button');
	allBtn.type = 'button';
	allBtn.setAttribute('role', 'menuitem');
	allBtn.textContent = `All repos (${select.options.length - 1})`;
	allBtn.setAttribute('aria-current', !current ? 'true' : 'false');
	allBtn.addEventListener('click', () => {
		select.value = '';
		select.dispatchEvent(new Event('change', { bubbles: true }));
		closeContextMenu();
	});
	list.appendChild(allBtn);
	[...select.options].slice(1).forEach((opt) => {
		if (
			q &&
			!opt.textContent.toLowerCase().includes(q) &&
			!opt.value.toLowerCase().includes(q)
		)
			return;
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.setAttribute('role', 'menuitem');
		btn.textContent = opt.textContent;
		btn.title = opt.value;
		btn.setAttribute(
			'aria-current',
			opt.value === current ? 'true' : 'false',
		);
		btn.addEventListener('click', () => {
			select.value = opt.value;
			select.dispatchEvent(new Event('change', { bubbles: true }));
			closeContextMenu();
		});
		list.appendChild(btn);
	});
	if (q && !list.querySelectorAll('[role="menuitem"]')[1]) {
		const empty = document.createElement('div');
		empty.className = 'meta ctx-repo-empty';
		empty.setAttribute('role', 'status');
		empty.textContent = 'No repos match ';
		const clear = document.createElement('button');
		clear.type = 'button';
		clear.textContent = 'Clear filter';
		clear.addEventListener('click', () => {
			const s = document.getElementById('ctxRepoSearch');
			if (s) {
				s.value = '';
				s.focus();
			}
			populateContextRepos();
		});
		empty.appendChild(clear);
		list.appendChild(empty);
	}
}

function openContextMenu(moveFocus) {
	const btn = document.getElementById('contextMenuBtn');
	const menu = document.getElementById('contextMenu');
	if (!btn || !menu) return;
	menu.classList.remove('is-hidden');
	btn.setAttribute('aria-expanded', 'true');
	// preserve the filter within a view — an outside-tap close shouldn't
	// wipe typing; a view change underneath us does reset it
	const search = document.getElementById('ctxRepoSearch');
	if (search && S.view !== _ctxOpenView) {
		search.value = '';
		_ctxOpenView = S.view;
	}
	syncContextCounts();
	populateContextRepos();
	// APG menu-button: focus only moves into the menu on keyboard
	// open (click detail === 0) — a mouse open leaves focus on the
	// trigger so no focus ring appears for pointer users
	if (!moveFocus) return;
	const cur =
		menu.querySelector('[aria-current="true"]') ||
		menu.querySelector('[role="menuitem"]');
	cur?.focus();
}

function closeContextMenu(returnFocus) {
	const btn = document.getElementById('contextMenuBtn');
	const menu = document.getElementById('contextMenu');
	if (!btn || !menu) return;
	menu.classList.add('is-hidden');
	btn.setAttribute('aria-expanded', 'false');
	if (returnFocus) btn.focus();
}

function toggleContextMenu(fromKeyboard) {
	const menu = document.getElementById('contextMenu');
	if (!menu) return;
	if (menu.classList.contains('is-hidden')) openContextMenu(fromKeyboard);
	else closeContextMenu(true);
}

// view the filter was typed in — reopening in the same view preserves it,
// switching views resets it (openContextMenu compares)
let _ctxOpenView = null;

function isTypingIn(el) {
	return (
		el &&
		(el.tagName === 'INPUT' ||
			el.tagName === 'TEXTAREA' ||
			el.tagName === 'SELECT' ||
			el.isContentEditable)
	);
}

export function initContextMenu() {
	const btn = document.getElementById('contextMenuBtn');
	const menu = document.getElementById('contextMenu');
	if (!btn || !menu) return;
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		toggleContextMenu(e.detail === 0);
	});
	// view picks reuse existing pill clicks
	menu.addEventListener('click', (e) => {
		const item = e.target.closest('[data-context-view]');
		if (!item) return;
		const v = item.getAttribute('data-context-view');
		const map = {
			queue: 'navQueue',
			repos: 'navRepos',
			prs: 'navPRs',
			config: 'configBtn',
		};
		const id = map[v];
		if (id) document.getElementById(id)?.click();
		closeContextMenu(true);
	});
	// outside + Esc + arrow
	document.addEventListener('click', (e) => {
		if (menu.classList.contains('is-hidden')) return;
		if (btn.contains(e.target) || menu.contains(e.target)) return;
		closeContextMenu(false);
	});
	document.addEventListener('keydown', (e) => {
		if (menu.classList.contains('is-hidden')) return;
		if (e.key === 'Escape') {
			e.preventDefault();
			closeContextMenu(true);
			return;
		}
		// '/' jumps to the scope search from anywhere in the menu
		if (
			e.key === '/' &&
			!e.metaKey &&
			!e.ctrlKey &&
			!e.altKey &&
			!isTypingIn(e.target)
		) {
			const search = document.getElementById('ctxRepoSearch');
			if (search && menu.contains(search)) {
				e.preventDefault();
				search.focus();
				return;
			}
		}
		// typing in the scope search owns arrows/Home/End — the menu nav
		// below only runs when focus is on a menuitem or the menu itself
		if (isTypingIn(document.activeElement)) return;
		if (!menu.contains(document.activeElement)) return;
		if (
			e.key === 'ArrowDown' ||
			e.key === 'ArrowUp' ||
			e.key === 'Home' ||
			e.key === 'End'
		) {
			const items = [...menu.querySelectorAll('[role="menuitem"]')];
			if (!items.length) return;
			const cur = document.activeElement;
			let idx = items.indexOf(cur);
			if (e.key === 'ArrowDown') idx = (idx + 1) % items.length;
			else if (e.key === 'ArrowUp')
				idx = (idx - 1 + items.length) % items.length;
			else if (e.key === 'Home') idx = 0;
			else if (e.key === 'End') idx = items.length - 1;
			e.preventDefault();
			items[idx]?.focus();
		}
	});
	// keep label in sync when view/repo changes elsewhere
	const obs = new MutationObserver(syncContextLabel);
	const nav = document.getElementById('globalNav');
	if (nav)
		obs.observe(nav, {
			subtree: true,
			attributes: true,
			attributeFilter: ['class'],
		});
	document
		.getElementById('globalRepoSelect')
		?.addEventListener('change', syncContextLabel);
	// scope search narrows the repo list as you type
	document
		.getElementById('ctxRepoSearch')
		?.addEventListener('input', populateContextRepos);
	// initial
	syncContextLabel();
}

export function updateContextMenu() {
	syncContextCounts();
	populateContextRepos();
}

export function initThumbBar() {
	const newBtn = document.getElementById('thumbNewBtn');
	const newMenu = document.getElementById('thumbNewMenu');
	const newWrap = document.querySelector('.thumb-new-wrap');
	const refreshBtn = document.getElementById('thumbRefreshBtn');
	const topRefresh = document.getElementById('refreshBtn');
	if (newBtn && newMenu && newWrap) {
		// same controller as the topbar + New menu — one contract, so the
		// thumb copy can't drift (it once lacked focusout-close and Esc
		// focus-return). activation still delegates to the global handler.
		const { close: closeThumbNew } = initDropdownMenu({
			btn: newBtn,
			menu: newMenu,
			wrap: newWrap,
		});
		newMenu.querySelectorAll('[data-thumb-new]').forEach((el) => {
			el.addEventListener('click', () => {
				closeThumbNew();
				// delegate to topbar's globalNew handler by clicking same kind
				const kind = el.dataset.thumbNew;
				document
					.querySelector(`#globalNewMenu [data-global-new="${kind}"]`)
					?.click();
			});
		});
	}
	if (refreshBtn && topRefresh) {
		refreshBtn.addEventListener('click', (e) => {
			// same shield as Open above: without it the tap bubbles to the
			// bar/teaser handler and refreshes AND navigates.
			e.stopPropagation();
			topRefresh.click();
		});
	}
}
