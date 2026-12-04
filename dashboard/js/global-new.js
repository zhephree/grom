// global-new.js — + New dropdown in topbar (GROM-39)
import { S } from './state.js';
import { ensureBranches, openCreatePrModal } from './branches.js';
import { openCreateIssueModal } from './queue.js';
import { showToast } from './chrome.js';
import { initDropdownMenu } from './dropdown.js';

export function initGlobalNew() {
	const btn = document.getElementById('globalNewBtn');
	const menu = document.getElementById('globalNewMenu');
	const wrap = document.querySelector('.global-new-wrap');
	if (!btn || !menu || !wrap) return;

	// scope line — the one grom-specific fact (which repo this acts on)
	// lives in the menu + trigger title so identical labels never hide
	// divergent paths. mirrors the context menu's Scope section.
	// deliberate: the closed trigger stays scope-blind (the topbar is
	// cramped enough) — opening the menu is the guard, and the title /
	// aria-label carry the scope for hover + SR users in the meantime.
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

	const { close } = initDropdownMenu({
		btn,
		menu,
		wrap,
		onOpen: () => {
			syncScope();
			flipIfClipped();
		},
	});

	// title goes stale when focus changes elsewhere — refresh on hover/focus
	btn.addEventListener('mouseenter', syncScope);
	btn.addEventListener('focus', syncScope);

	// visible busy: swap the + glyph for a spinner and mark aria-busy so
	// the await gap reads as working, not dead. label text stays so the
	// button barely changes width. mirrored onto the thumb trigger too —
	// on mobile widths the topbar button is display:none, so a busy state
	// only there would be invisible.
	function setBusy() {
		for (const id of ['globalNewBtn', 'thumbNewBtn']) {
			const b = document.getElementById(id);
			if (!b || b.classList.contains('is-busy')) continue;
			b.dataset.label = b.innerHTML;
			b.classList.add('is-busy');
			b.setAttribute('aria-busy', 'true');
			b.innerHTML =
				'<span class="spinner spinner--sm" aria-hidden="true"></span> New';
		}
	}
	function clearBusy() {
		for (const id of ['globalNewBtn', 'thumbNewBtn']) {
			const b = document.getElementById(id);
			if (!b || !b.classList.contains('is-busy')) continue;
			b.classList.remove('is-busy');
			b.removeAttribute('aria-busy');
			if (b.dataset.label !== undefined) {
				b.innerHTML = b.dataset.label;
				delete b.dataset.label;
			}
		}
	}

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
					setBusy();
					try {
						const data = await ensureBranches(repo);
						openCreatePrModal(repo, data, null);
					} catch (err) {
						showToast(err.message || String(err));
					} finally {
						clearBusy();
					}
				} else {
					openCreatePrModal(null, null, null);
				}
			} else if (kind === 'issue') {
				if (repo) {
					setBusy();
					let tracker = 'tracker';
					let trackerFallback = false;
					try {
						const r = await fetch('/api/config');
						const j = await r.json();
						tracker =
							j.config?.repos?.[repo]?.bugs ||
							j.config?.defaults?.bugs ||
							'github';
					} catch {
						// say so instead of silently mislabeling the modal's
						// tracker checkbox — the failure still opens the modal
						trackerFallback = true;
					}
					clearBusy();
					if (trackerFallback)
						showToast(
							'tracker config unreadable — defaulting to github',
						);
					openCreateIssueModal(repo, tracker);
				} else {
					openCreateIssueModal(null, null);
				}
			}
		});
	});
	syncScope();
}
