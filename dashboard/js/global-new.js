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

	function close(returnFocus) {
		menu.classList.add('is-hidden');
		menu.classList.remove('is-open');
		btn.setAttribute('aria-expanded', 'false');
		if (returnFocus) btn.focus();
	}
	function open() {
		menu.classList.remove('is-hidden');
		menu.classList.add('is-open');
		btn.setAttribute('aria-expanded', 'true');
		menu.querySelector('[data-global-new]')?.focus();
	}

	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		if (menu.classList.contains('is-hidden')) open();
		else close();
	});

	document.addEventListener('click', (e) => {
		if (!wrap.contains(e.target)) close();
	});

	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !menu.classList.contains('is-hidden'))
			close(true);
	});

	menu.querySelectorAll('[data-global-new]').forEach((el) => {
		el.addEventListener('click', async (e) => {
			e.stopPropagation();
			close();
			const kind = el.dataset.globalNew;
			const repo = S.globalRepo;
			if (kind === 'pr') {
				if (repo) {
					try {
						const data = await ensureBranches(repo);
						openCreatePrModal(repo, data, null);
					} catch (err) {
						showToast(err.message || String(err));
					}
				} else {
					openCreatePrModal(null, null, null);
				}
			} else if (kind === 'issue') {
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
					openCreateIssueModal(repo, tracker);
				} else {
					openCreateIssueModal(null, null);
				}
			}
		});
	});
}
