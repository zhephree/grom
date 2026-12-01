// global-new.js — + New dropdown in topbar (GROM-39)
import { S } from './state.js';
import { ensureBranches, openCreatePrModal } from './branches.js';
import { openCreateIssueModal } from './queue.js';
import { showToast } from './chrome.js';

export function initGlobalNew() {
	const btn = document.getElementById('globalNewBtn');
	const menu = document.getElementById('globalNewMenu');
	const wrap = document.querySelector('.global-new-wrap');
	if (!btn || !menu || !wrap) return;

	// scope line — the one grom-specific fact (which repo this acts on)
	// lives in the menu + trigger title so identical labels never hide
	// divergent paths. mirrors the context menu's Scope section.
	function syncScope() {
		const repo = S.globalRepo;
		const label = repo ? `in ${repo}` : 'pick a repo';
		for (const id of ['globalNewScope', 'thumbNewScope']) {
			const el = document.getElementById(id);
			if (el) el.textContent = label;
		}
		const title = repo ? `New PR or issue in ${repo}…` : 'New PR or issue…';
		btn.setAttribute('title', title);
		btn.setAttribute('aria-label', title);
	}

	function close(returnFocus) {
		menu.classList.add('is-hidden');
		menu.classList.remove('is-open');
		btn.setAttribute('aria-expanded', 'false');
		if (returnFocus) btn.focus();
	}
	function open(moveFocus) {
		syncScope();
		menu.classList.remove('is-hidden');
		menu.classList.add('is-open');
		flipIfClipped();
		btn.setAttribute('aria-expanded', 'true');
		// keyboard open only — a mouse open leaves focus on the trigger
		// so no focus ring appears for pointer users
		if (moveFocus) menu.querySelector('[data-global-new]')?.focus();
	}

	// right-pinned menu hangs left off the trigger — fine until a wrapped
	// topbar parks + New near the left viewport edge (tablet/phone), then
	// the menu's own left edge clips. flip it to hang right instead. the
	// 8px gutter keeps it off the knife-edge: without it a trigger ~200px
	// from the edge flips on one open and not the next as pill widths shift.
	// measure the natural (unflipped) position every time — judging with a
	// stale is-flip still applied reads the already-flipped rect, which
	// looks fine, and the flip then wrongly drops out on every other open.
	function flipIfClipped() {
		menu.classList.remove('is-flip');
		menu.classList.toggle('is-flip', menu.getBoundingClientRect().left < 8);
	}
	window.addEventListener('resize', () => {
		if (!menu.classList.contains('is-hidden')) flipIfClipped();
	});

	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		// busy guard — a creation fetch is already in flight, the menu
		// stays shut instead of stacking a second ensureBranches
		if (btn.classList.contains('is-busy')) return;
		if (menu.classList.contains('is-hidden')) open(e.detail === 0);
		else close();
	});

	// title goes stale when focus changes elsewhere — refresh on hover/focus
	btn.addEventListener('mouseenter', syncScope);
	btn.addEventListener('focus', syncScope);

	document.addEventListener('click', (e) => {
		if (!wrap.contains(e.target)) close();
	});

	// Tab walking out leaves the menu orphan-open with aria-expanded=true;
	// close it the moment focus escapes the wrap (Esc path unchanged)
	wrap.addEventListener('focusout', (e) => {
		if (!wrap.contains(e.relatedTarget)) close();
	});

	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !menu.classList.contains('is-hidden'))
			close(true);
	});

	menu.addEventListener('keydown', (e) => {
		const items = [...menu.querySelectorAll('[data-global-new]')];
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

	menu.querySelectorAll('[data-global-new]').forEach((el) => {
		el.addEventListener('click', async (e) => {
			e.stopPropagation();
			close();
			// stable anchor during the async gap — the menu is gone and the
			// modal hasn't landed yet, so focus waits on the trigger
			// (which the modal steals on open) instead of dropping to body
			btn.focus();
			const kind = el.dataset.globalNew;
			const repo = S.globalRepo;
			if (kind === 'pr') {
				if (repo) {
					btn.classList.add('is-busy');
					btn.setAttribute('aria-disabled', 'true');
					try {
						const data = await ensureBranches(repo);
						openCreatePrModal(repo, data, null);
					} catch (err) {
						showToast(err.message || String(err));
					} finally {
						btn.classList.remove('is-busy');
						btn.removeAttribute('aria-disabled');
					}
				} else {
					openCreatePrModal(null, null, null);
				}
			} else if (kind === 'issue') {
				if (repo) {
					btn.classList.add('is-busy');
					btn.setAttribute('aria-disabled', 'true');
					let tracker = 'tracker';
					try {
						const r = await fetch('/api/config');
						const j = await r.json();
						tracker =
							j.config?.repos?.[repo]?.bugs ||
							j.config?.defaults?.bugs ||
							'github';
					} catch {}
					btn.classList.remove('is-busy');
					btn.removeAttribute('aria-disabled');
					openCreateIssueModal(repo, tracker);
				} else {
					openCreateIssueModal(null, null);
				}
			}
		});
	});
	syncScope();
}
