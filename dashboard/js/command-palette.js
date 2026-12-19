// command-palette.js — global command palette overlay: Cmd/Ctrl+K, client-side fuzzy nav + actions (GROM-43).
import { S } from './state.js';
import { pushUrl } from './router.js';
import { render } from './app.js';
import { topBug, setGlobalRepo } from './repo-focus.js';
import { updateChrome, showToast } from './chrome.js';
import { load } from './overview-store.js';
import { THEME_KEY, applyTheme, resolveTheme } from './theme.js';
import { PALETTE_KEY, applyPalette, resolvePalette } from './palette.js';
import { markConfigDirty, renderConfigSection } from './config.js';
import {
	openShortcutOverlay,
	bugShortcutRows,
	prShortcutRows,
} from './queue.js';
import {
	getSources,
	pushMRU,
	highlightMatch,
	expandListCap,
	isListExpanded,
	isFocusQuery,
	resetListCap,
} from './command-palette-search.js';

let open = false;
let query = '';
let flat = [];
let activeIdx = 0;
let prevFocus = null;
let pendingQuery = null;

function ensureUi() {
	if (!S.configData || typeof S.configData !== 'object') S.configData = {};
	if (!S.configData.ui || typeof S.configData.ui !== 'object')
		S.configData.ui = {
			theme: 'system',
			priorityScheme: 'classic',
			showNavStats: true,
		};
	return S.configData.ui;
}

function refreshAppearancePane() {
	if (S.view !== 'config') return;
	if (!document.getElementById('configPane')) return;
	try {
		renderConfigSection();
	} catch {}
}

function setTheme(v) {
	const ui = ensureUi();
	ui.theme = v;
	try {
		localStorage.setItem(THEME_KEY, v);
	} catch {}
	applyTheme(resolveTheme());
	markConfigDirty();
	refreshAppearancePane();
}

function setPalette(v) {
	const ui = ensureUi();
	ui.priorityScheme = v;
	try {
		localStorage.setItem(PALETTE_KEY, v);
	} catch {}
	applyPalette(v);
	markConfigDirty();
	refreshAppearancePane();
}

function followPalette() {
	ensureUi();
	try {
		localStorage.removeItem(PALETTE_KEY);
	} catch {}
	applyPalette(resolvePalette());
	markConfigDirty();
	refreshAppearancePane();
}

function toggleNavStats() {
	const ui = ensureUi();
	ui.showNavStats = !(ui.showNavStats !== false);
	updateChrome();
	markConfigDirty();
}

function goConfig(section) {
	S.view = 'config';
	S.configSection = section;
	S.configRepo = null;
	S.configTab = 'overview';
	if (section === 'automation') S.automationTab = 'agents';
	pushUrl();
	render();
}

function goBug(b) {
	S.selectedBugId = b.id;
	S.selectedBugRepo = b.repo || null;
	S.view = 'bug';
	pushUrl();
	render();
}

function goPr(repo, number) {
	S.selectedRepo = repo;
	S.selectedPR = String(number);
	S.view = 'pr';
	pushUrl();
	render();
}

function goRepo(repo) {
	S.selectedRepo = repo;
	S.selectedPR = null;
	S.selectedBugId = null;
	S.selectedBugRepo = null;
	S.view = 'repo';
	pushUrl();
	render();
}

async function openNewPR() {
	const mod = await import('./branches.js');
	const repo = S.globalRepo;
	if (repo) {
		try {
			const data = await mod.ensureBranches(repo);
			mod.openCreatePrModal(repo, data, null);
		} catch (err) {
			showToast(err && err.message ? err.message : String(err));
		}
	} else mod.openCreatePrModal(null, null, null);
}

async function openNewIssue() {
	const mod = await import('./queue.js');
	const repo = S.globalRepo;
	if (repo) {
		let tracker = 'tracker';
		try {
			const r = await fetch('/api/config');
			const j = await r.json();
			tracker =
				j.config?.repos?.[repo]?.bugs ||
				j.config?.defaults?.bugs ||
				'github';
		} catch {}
		mod.openCreateIssueModal(repo, tracker);
	} else mod.openCreateIssueModal(null, null);
}

function getStaticCommands() {
	return [
		{
			id: 'go-queue',
			title: 'Go to Queue',
			hint: '',
			run: () => {
				S.view = 'queue';
				pushUrl();
				render();
			},
		},
		{
			id: 'go-prs',
			title: 'Go to PRs',
			hint: '',
			run: () => {
				S.view = 'prs';
				pushUrl();
				render();
			},
		},
		{
			id: 'go-repos',
			title: 'Go to Repos',
			hint: '',
			run: () => {
				S.view = 'repos';
				pushUrl();
				render();
			},
		},
		{
			id: 'go-tasks',
			title: 'Go to Tasks',
			hint: '',
			run: () => {
				S.view = 'tasks';
				pushUrl();
				render();
			},
		},
		{
			id: 'go-config-appearance',
			title: 'Go to Config → Appearance',
			hint: '',
			run: () => goConfig('appearance'),
		},
		{
			id: 'go-config-discovery',
			title: 'Go to Config → Discovery',
			hint: '',
			run: () => goConfig('discovery'),
		},
		{
			id: 'go-config-automation',
			title: 'Go to Config → Automation',
			hint: '',
			run: () => goConfig('automation'),
		},
		{
			id: 'go-config-scanning',
			title: 'Go to Config → Scanning',
			hint: '',
			run: () => goConfig('scanning'),
		},
		{
			id: 'go-config-notifications',
			title: 'Go to Config → Notifications',
			hint: '',
			run: () => goConfig('notifications'),
		},
		{
			id: 'go-config-network',
			title: 'Go to Config → Network',
			hint: '',
			run: () => goConfig('network'),
		},
		{
			id: 'go-config-repos',
			title: 'Go to Config → Repos',
			hint: '',
			run: () => goConfig('repos'),
		},
		{
			id: 'grom-next',
			title: 'Open next bug',
			hint: '',
			run: () => {
				const b = topBug();
				if (b) goBug(b);
				else
					showToast(
						S.globalRepo
							? 'No pending bugs in ' + S.globalRepo
							: 'No pending bugs',
					);
			},
		},
		{
			id: 'refresh',
			title: 'Refresh now',
			hint: '',
			run: async () => {
				await load();
				showToast('Refreshed');
			},
		},
		{ id: 'new-pr', title: 'New PR…', hint: '', run: openNewPR },
		{ id: 'new-issue', title: 'New issue…', hint: '', run: openNewIssue },
		{
			id: 'focus-clear',
			title: 'Clear repo focus',
			hint: '',
			run: () => setGlobalRepo(null),
		},
		{
			id: 'theme-dark',
			title: 'Set theme: Dark',
			hint: '',
			run: () => setTheme('dark'),
		},
		{
			id: 'theme-light',
			title: 'Set theme: Light',
			hint: '',
			run: () => setTheme('light'),
		},
		{
			id: 'theme-system',
			title: 'Set theme: Follow system',
			hint: '',
			run: () => setTheme('system'),
		},
		{
			id: 'palette-classic',
			title: 'Set priority palette: Classic',
			hint: '',
			run: () => setPalette('classic'),
		},
		{
			id: 'palette-violet',
			title: 'Set priority palette: Violet',
			hint: '',
			run: () => setPalette('violet'),
		},
		{
			id: 'palette-ocean',
			title: 'Set priority palette: Ocean',
			hint: '',
			run: () => setPalette('ocean'),
		},
		{
			id: 'palette-ember',
			title: 'Set priority palette: Ember',
			hint: '',
			run: () => setPalette('ember'),
		},
		{
			id: 'palette-follow',
			title: 'Priority palette: Follow config',
			hint: '',
			run: followPalette,
		},
		{
			id: 'toggle-navstats',
			title: 'Toggle queue stats strip',
			hint: '',
			run: () => toggleNavStats(),
		},
		...getViewCommands(),
	];
}

// Context-aware entries for the focused view: the same actions as the
// single-key shortcuts, so the palette (⌘K, always visible in the
// topbar) is the discoverable path. Listed only while their button
// exists and is enabled; run() re-guards in case state changed.
function getViewCommands() {
	const out = [];
	const live = (id) => {
		const el = document.getElementById(id);
		return el && !el.disabled ? el : null;
	};
	if (S.view === 'bug') {
		out.push(
			{
				id: 'bug-autofix',
				title: 'Autofix this bug',
				sub: 'This bug',
				hint: 'A',
				run: () => {
					const btn = live('autoFixBtn');
					if (btn) btn.click();
					else showToast('Autofix is not available right now');
				},
			},
			{
				id: 'bug-close',
				title: 'Close this bug',
				sub: 'This bug',
				hint: 'C',
				run: () => {
					const btn = live('bugClosePrimary');
					if (btn) btn.click();
					else showToast('Close is not available right now');
				},
			},
			{
				id: 'bug-shortcuts',
				title: 'Show bug keyboard shortcuts',
				sub: 'This bug',
				hint: '?',
				run: () => openShortcutOverlay(bugShortcutRows()),
			},
		);
	}
	if (S.view === 'pr') {
		out.push(
			{
				id: 'pr-merge',
				title: 'Merge this PR',
				sub: 'This PR',
				hint: 'M',
				run: () => {
					const btn = live('mergeBtn2');
					if (btn) btn.click();
					else showToast('Merge is not available right now');
				},
			},
			{
				id: 'pr-close',
				title: 'Close this PR',
				sub: 'This PR',
				hint: 'C',
				run: () => {
					const btn = live('closeBtnTop');
					if (btn) btn.click();
					else showToast('Close is not available right now');
				},
			},
			{
				id: 'pr-shortcuts',
				title: 'Show PR keyboard shortcuts',
				sub: 'This PR',
				hint: '?',
				run: () => openShortcutOverlay(prShortcutRows()),
			},
		);
	}
	return out.filter((c) => {
		// shortcut entries always list (they explain themselves); action
		// entries only list while their button is live and enabled
		if (c.id.endsWith('-shortcuts')) return true;
		if (c.id.startsWith('bug-'))
			return !!live(
				c.id === 'bug-autofix' ? 'autoFixBtn' : 'bugClosePrimary',
			);
		return !!live(c.id === 'pr-merge' ? 'mergeBtn2' : 'closeBtnTop');
	});
}

function runs() {
	return { goBug, goPr, goRepo, focusRepo: (repo) => setGlobalRepo(repo) };
}

function rowEl(e, pos) {
	const selected = pos === activeIdx;
	const btn = document.createElement('button');
	// rows stay tabindex="-1" so focus never leaves the combobox input
	btn.setAttribute('role', 'option');
	btn.setAttribute('tabindex', '-1');
	btn.id = 'cmd-item-' + pos;
	btn.setAttribute('aria-selected', String(selected));
	btn.setAttribute('aria-current', String(selected));
	btn.dataset.cmdPos = String(pos);
	btn.className = 'cmd-palette__item' + (selected ? ' is-selected' : '');
	const ql = String(query || '');
	// ids live in the sub (gh-12, repo#n) — when the title has no hit,
	// highlight the sub instead so the user sees *why* this row matched
	const titleHit = !ql || e.title.toLowerCase().includes(ql.toLowerCase());
	const main = document.createElement('span');
	main.className = 'cmd-palette__item-main';
	main.append(highlightMatch(e.title, query));
	btn.append(main);
	if (e.sub) {
		const sub = document.createElement('span');
		sub.className = 'cmd-palette__item-sub';
		if (titleHit) sub.textContent = String(e.sub);
		else sub.append(highlightMatch(e.sub || '', query));
		btn.append(sub);
	}
	if (e.hint) {
		const hint = document.createElement('span');
		hint.className = 'cmd-palette__item-hint';
		hint.textContent = String(e.hint);
		btn.append(hint);
	}
	return btn;
}

function inlineSkeletonEl() {
	const wrap = document.createElement('div');
	wrap.className = 'skel-inline';
	wrap.setAttribute('role', 'status');
	wrap.setAttribute('aria-label', 'Loading');
	const live = document.createElement('span');
	live.className = 'skel-live';
	live.textContent = 'Loading…';
	const box = document.createElement('span');
	box.className = 'skel-box skel-box--meta skel-box--sm';
	box.setAttribute('aria-hidden', 'true');
	wrap.append(live, box);
	return wrap;
}

function searchIconEl(size) {
	const NS = 'http://www.w3.org/2000/svg';
	const svg = document.createElementNS(NS, 'svg');
	svg.setAttribute('class', 'icon icon--search');
	svg.setAttribute('viewBox', '0 0 16 16');
	svg.setAttribute('width', String(size));
	svg.setAttribute('height', String(size));
	svg.setAttribute('fill', 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '1.6');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('focusable', 'false');
	const circle = document.createElementNS(NS, 'circle');
	circle.setAttribute('cx', '7');
	circle.setAttribute('cy', '7');
	circle.setAttribute('r', '4.5');
	const path = document.createElementNS(NS, 'path');
	path.setAttribute('d', 'M10.5 10.5L13.5 13.5');
	svg.append(circle, path);
	return svg;
}

function emptyResultsEl() {
	const wrap = document.createElement('div');
	wrap.className = 'empty-state empty-state--compact';
	wrap.setAttribute('role', 'status');
	const iconWrap = document.createElement('div');
	iconWrap.className = 'empty-state__icon';
	iconWrap.append(searchIconEl(20));
	const title = document.createElement('div');
	title.className = 'empty-state__title';
	title.textContent = 'No results';
	const sub = document.createElement('div');
	sub.className = 'empty-state__sub';
	sub.textContent = 'Try a bug id, owner/repo, or command';
	wrap.append(iconWrap, title, sub);
	return wrap;
}

function renderList() {
	const list = document.getElementById('cmdPaletteList');
	const input = document.getElementById('cmdPaletteInput');
	if (!list) return;
	flat = [];
	const nodes = [];
	let capped = false;
	let reposCapped = false;
	let loadingAny = false;
	for (const g of getSources(query, getStaticCommands(), runs())) {
		if (g.loading && !g.items.length) {
			loadingAny = true;
			nodes.push(inlineSkeletonEl());
			continue;
		}
		if (!g.items.length) continue;
		if ((g.total || 0) > g.items.length) capped = true;
		if (g.key === 'repos' && (g.total || 0) > g.items.length)
			reposCapped = true;
		const count =
			g.total > 0
				? ' (' +
					(g.total > g.items.length
						? g.items.length + ' of ' + g.total
						: g.total) +
					')'
				: '';
		const label = document.createElement('div');
		label.className = 'cmd-palette__group-label';
		label.textContent = String(g.label ?? '') + count;
		nodes.push(label);
		for (const e of g.items) {
			nodes.push(rowEl(e, flat.length));
			flat.push(e);
		}
	}
	if (!flat.length) nodes.push(emptyResultsEl());
	// legend footer: the focus keyword is undiscoverable otherwise, and the
	// teacher row can itself be capped out — say it here when Repos overflows
	const more = document.createElement('div');
	more.className = 'cmd-palette__more';
	more.textContent =
		'Arrows navigate · Enter selects · Esc closes' +
		(capped
			? ' · type to narrow or Shift+Enter for more'
			: isListExpanded()
				? ' · expanded, Shift+Enter for more'
				: '') +
		(reposCapped && !isFocusQuery(query)
			? ' · "f <name>" focuses a repo'
			: '');
	nodes.push(more);
	list.replaceChildren(...nodes);
	if (activeIdx >= flat.length) activeIdx = Math.max(flat.length - 1, 0);
	updateSelection();
	// announce result counts — the group labels and footer are plain divs
	// no screen reader would otherwise read
	const status = document.getElementById('cmdPaletteStatus');
	if (status)
		status.textContent = loadingAny
			? 'Loading results…'
			: flat.length + ' result' + (flat.length === 1 ? '' : 's');
	if (input)
		input.setAttribute(
			'aria-activedescendant',
			flat.length ? 'cmd-item-' + activeIdx : '',
		);
}

function updateSelection() {
	const list = document.getElementById('cmdPaletteList');
	if (!list) return;
	list.querySelectorAll('[data-cmd-pos]').forEach((el) => {
		const on = Number(el.dataset.cmdPos) === activeIdx;
		el.classList.toggle('is-selected', on);
		el.setAttribute('aria-selected', on ? 'true' : 'false');
		el.setAttribute('aria-current', on ? 'true' : 'false');
	});
	const active = list.querySelector('[data-cmd-pos="' + activeIdx + '"]');
	if (active && active.scrollIntoView) {
		try {
			active.scrollIntoView({ block: 'nearest' });
		} catch {}
	}
	const input = document.getElementById('cmdPaletteInput');
	if (input)
		input.setAttribute(
			'aria-activedescendant',
			flat.length ? 'cmd-item-' + activeIdx : '',
		);
}

function runEntry(e) {
	if (!e) {
		showToast('No results — try a bug id, owner/repo, or command');
		return;
	}
	// stash the query before closePalette wipes it: a failed run reopens
	// the palette with the query intact instead of forcing a retype
	const saved = query;
	pushMRU(e.id);
	closePalette();
	const fail = (err) => {
		showToast(err && err.message ? err.message : String(err));
		pendingQuery = saved;
		openPalette();
	};
	try {
		const r = e.run();
		if (r && typeof r.catch === 'function') r.catch(fail);
	} catch (err) {
		fail(err);
	}
}

function onInputKey(e) {
	if (e.key === 'ArrowDown') {
		e.preventDefault();
		if (flat.length) activeIdx = (activeIdx + 1) % flat.length;
		updateSelection();
	} else if (e.key === 'ArrowUp') {
		e.preventDefault();
		if (flat.length)
			activeIdx = (activeIdx - 1 + flat.length) % flat.length;
		updateSelection();
	} else if (e.key === 'Home') {
		e.preventDefault();
		activeIdx = 0;
		updateSelection();
	} else if (e.key === 'End') {
		e.preventDefault();
		activeIdx = Math.max(flat.length - 1, 0);
		updateSelection();
	} else if (e.key === 'Enter') {
		e.preventDefault();
		// Shift+Enter pages the per-group cap up instead of running — the
		// expand path for capped groups (footer owns the affordance)
		if (e.shiftKey) {
			expandListCap();
			renderList();
			return;
		}
		runEntry(flat[activeIdx] || flat[0]);
	} else if (e.key === 'Escape') {
		e.preventDefault();
		e.stopPropagation();
		closePalette();
	}
}

function trapTab(e) {
	if (e.key !== 'Tab' || !open) return;
	const root = document.getElementById('cmdPalette');
	const card = root ? root.querySelector('.cmd-palette__card') : null;
	if (!card) return;
	if (!card.contains(document.activeElement)) {
		e.preventDefault();
		const input = document.getElementById('cmdPaletteInput');
		if (input) input.focus();
		return;
	}
	const items = Array.from(
		card.querySelectorAll('#cmdPaletteInput, [data-cmd-pos]'),
	).filter((el) => !el.disabled);
	if (!items.length) {
		e.preventDefault();
		return;
	}
	const first = items[0];
	const last = items[items.length - 1];
	if (e.shiftKey && document.activeElement === first) {
		e.preventDefault();
		last.focus();
	} else if (!e.shiftKey && document.activeElement === last) {
		e.preventDefault();
		first.focus();
	}
}

function ensureDom() {
	let root = document.getElementById('cmdPalette');
	if (root) return root;
	root = document.createElement('div');
	root.id = 'cmdPalette';
	root.className = 'cmd-palette';
	const backdrop = document.createElement('div');
	backdrop.className = 'cmd-palette__backdrop';
	backdrop.setAttribute('data-cmd-close', '');
	const card = document.createElement('div');
	card.className = 'cmd-palette__card';
	card.setAttribute('role', 'dialog');
	card.setAttribute('aria-modal', 'true');
	card.setAttribute('aria-label', 'Command palette');
	const paletteInput = document.createElement('input');
	paletteInput.id = 'cmdPaletteInput';
	paletteInput.className = 'cmd-palette__input';
	paletteInput.type = 'text';
	paletteInput.placeholder = 'Type a command or search…';
	paletteInput.autocomplete = 'off';
	paletteInput.spellcheck = false;
	paletteInput.setAttribute('role', 'combobox');
	paletteInput.setAttribute('aria-expanded', 'true');
	paletteInput.setAttribute('aria-controls', 'cmdPaletteList');
	paletteInput.setAttribute('aria-label', 'Command palette');
	const paletteList = document.createElement('div');
	paletteList.id = 'cmdPaletteList';
	paletteList.className = 'cmd-palette__list';
	paletteList.setAttribute('role', 'listbox');
	paletteList.setAttribute('aria-label', 'Results');
	const paletteStatus = document.createElement('div');
	paletteStatus.id = 'cmdPaletteStatus';
	paletteStatus.className = 'cmd-palette__status';
	paletteStatus.setAttribute('role', 'status');
	// live region: aria-live="polite" so result counts are announced
	paletteStatus.setAttribute('aria-live', 'polite');
	card.append(paletteInput, paletteList, paletteStatus);
	root.append(backdrop, card);
	document.body.appendChild(root);
	const input = root.querySelector('#cmdPaletteInput');
	input.addEventListener('input', () => {
		query = input.value;
		activeIdx = 0;
		resetListCap();
		renderList();
	});
	input.addEventListener('keydown', onInputKey);
	root.addEventListener('keydown', trapTab);
	root.querySelector('[data-cmd-close]').addEventListener(
		'click',
		closePalette,
	);
	const list = root.querySelector('#cmdPaletteList');
	list.addEventListener('click', (e) => {
		const btn =
			e.target && e.target.closest
				? e.target.closest('[data-cmd-pos]')
				: null;
		if (!btn) return;
		runEntry(flat[Number(btn.dataset.cmdPos)]);
	});
	list.addEventListener('mousedown', (e) => {
		const btn =
			e.target && e.target.closest
				? e.target.closest('[data-cmd-pos]')
				: null;
		if (btn) e.preventDefault();
	});
	return root;
}

export function openPalette() {
	const root = ensureDom();
	if (open) return;
	try {
		prevFocus = document.activeElement;
	} catch {
		prevFocus = null;
	}
	open = true;
	query = pendingQuery !== null ? pendingQuery : '';
	pendingQuery = null;
	activeIdx = 0;
	resetListCap();
	root.classList.add('is-open');
	renderList();
	const input = document.getElementById('cmdPaletteInput');
	if (input) {
		input.value = query;
		try {
			input.focus();
		} catch {}
	}
}

export function closePalette() {
	if (!open) return;
	open = false;
	query = '';
	flat = [];
	activeIdx = 0;
	const root = document.getElementById('cmdPalette');
	if (root) root.classList.remove('is-open');
	if (prevFocus && document.contains(prevFocus)) {
		try {
			prevFocus.focus();
		} catch {}
	}
	prevFocus = null;
}

export function togglePalette() {
	if (open) closePalette();
	else openPalette();
}

export function isPaletteOpen() {
	return open;
}

window.addEventListener(
	'keydown',
	(e) => {
		const k = e.key && e.key.toLowerCase ? e.key.toLowerCase() : '';
		// primary: Cmd/Ctrl+K everywhere. alias: Ctrl+Shift+P (VS Code muscle
		// memory) for Windows/Linux where Ctrl+K may be claimed by the browser.
		if ((e.metaKey || e.ctrlKey) && k === 'k') {
			e.preventDefault();
			togglePalette();
			return;
		}
		if (e.ctrlKey && e.shiftKey && !e.metaKey && k === 'p') {
			e.preventDefault();
			togglePalette();
			return;
		}
		if (e.key === 'Escape' && open) {
			e.preventDefault();
			e.stopPropagation();
			closePalette();
		}
	},
	true,
);

const cmdBtn = document.getElementById('cmdPaletteBtn');
if (cmdBtn) {
	cmdBtn.addEventListener('click', togglePalette);
	try {
		const mac =
			/mac/i.test(navigator.platform || '') ||
			/mac/i.test(navigator.userAgent || '');
		cmdBtn.title = mac
			? 'Command palette (\u2318K)'
			: 'Command palette (Ctrl+K)';
		cmdBtn.setAttribute('aria-label', 'Command palette');
	} catch {}
}
