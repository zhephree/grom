// context-menu.js — single mobile context button [Queue • All repos ▾] (B + thumb). Desktop hidden.
import { S } from './state.js';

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
	btn.parentElement?.setAttribute(
		'aria-label',
		`Queue and repo: ${viewLabel} in ${repoLabel}`,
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
}

function openContextMenu(moveFocus) {
	const btn = document.getElementById('contextMenuBtn');
	const menu = document.getElementById('contextMenu');
	if (!btn || !menu) return;
	menu.classList.remove('is-hidden');
	btn.setAttribute('aria-expanded', 'true');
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
		// arrows only when focus is inside the open menu — a Tab-out
		// leaves the menu open and keys must keep scrolling the page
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
		function closeThumbNew() {
			newMenu.classList.add('is-hidden');
			newBtn.setAttribute('aria-expanded', 'false');
		}
		function openThumbNew(moveFocus) {
			newMenu.classList.remove('is-hidden');
			newBtn.setAttribute('aria-expanded', 'true');
			// keyboard open only — a mouse open leaves focus on the
			// trigger so no focus ring appears for pointer users
			if (moveFocus) newMenu.querySelector('[data-thumb-new]')?.focus();
		}
		newBtn.addEventListener('click', (e) => {
			e.stopPropagation();
			if (newMenu.classList.contains('is-hidden'))
				openThumbNew(e.detail === 0);
			else closeThumbNew();
		});
		document.addEventListener('click', (e) => {
			if (newMenu.classList.contains('is-hidden')) return;
			if (newBtn.contains(e.target) || newMenu.contains(e.target)) return;
			closeThumbNew();
		});
		document.addEventListener('keydown', (e) => {
			if (
				e.key === 'Escape' &&
				!newMenu.classList.contains('is-hidden')
			) {
				e.preventDefault();
				closeThumbNew();
				newBtn.focus();
			}
		});
		newMenu.addEventListener('keydown', (e) => {
			const items = [...newMenu.querySelectorAll('[role="menuitem"]')];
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
			}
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
		refreshBtn.addEventListener('click', () => topRefresh.click());
	}
}
