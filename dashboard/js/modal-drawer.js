// modal-drawer.js — Aqua drawer helper for all status-capable modals.
import { esc } from './utils.js';
import { showToast } from './chrome.js';

// callbacks fired whenever the shared modal closes through dismissModal
// (backdrop, Escape, swipe, or a caller's close button). Each callback must
// tolerate other modals closing while it is registered.
const _modalCloseHooks = new Set();
export function onModalClose(fn) {
	if (typeof fn !== 'function') return () => {};
	_modalCloseHooks.add(fn);
	return () => _modalCloseHooks.delete(fn);
}
// GROM-g-92: one shared dismiss path — backdrop tap, Escape, and the
// sheet swipe-down gesture all funnel through here. Drafts are never
// silently eaten: a dirty create form keeps the modal and says so.
export function dismissModal() {
	const modal = document.getElementById('modal');
	if (!modal || !modal.classList.contains('open')) return true;
	// The branch-drawer side panel is its own dialog: a stale create form
	// left in the hidden #modalBox must not block dismissing the drawer.
	const drawer = document.getElementById('modalDrawer');
	const sideOpen =
		!!drawer &&
		drawer.classList.contains('is-open') &&
		drawer.classList.contains('modal-drawer--side');
	if (!sideOpen && isCreateFormDirty()) {
		showToast('Draft kept — use Cancel to discard it', 2500);
		return false;
	}
	closeDrawer({ clear: true });
	modal.classList.remove('is-drawer');
	modal.classList.remove('open');
	for (const fn of [..._modalCloseHooks]) {
		try {
			fn();
		} catch {}
	}
	// a modal that stashed its opener (Create PR) gives focus back
	const _prev = window._createPrPrevFocus || null;
	window._createPrPrevFocus = null;
	if (_prev && document.contains(_prev)) {
		try {
			_prev.focus();
		} catch {}
	}
	return true;
}

export function ensureModalDrawer() {
	const modal = document.getElementById('modal');
	const box = document.getElementById('modalBox');
	if (!modal || !box) return null;
	let stack =
		document.getElementById('modalChassis') ||
		document.getElementById('modalStack');
	let drawer = document.getElementById('modalDrawer');
	let inner = document.getElementById('modalDrawerInner');
	if (stack && drawer && inner) return { modal, stack, box, drawer, inner };
	if (!stack) {
		stack = document.createElement('div');
		stack.id = 'modalChassis';
		stack.className = 'modal-chassis';
		const parent = box.parentNode;
		if (parent) {
			parent.insertBefore(stack, box);
			stack.appendChild(box);
		}
	} else {
		if (stack.id === 'modalStack') {
			stack.id = 'modalChassis';
			stack.className = 'modal-chassis';
		}
	}
	if (!drawer) {
		drawer = document.createElement('div');
		drawer.id = 'modalDrawer';
		drawer.className = 'modal-drawer';
		drawer.setAttribute('aria-live', 'polite');
		inner = document.createElement('div');
		inner.id = 'modalDrawerInner';
		inner.className = 'modal-drawer__inner stream';
		drawer.appendChild(inner);
		stack.appendChild(drawer);
	} else if (!inner) {
		inner = document.createElement('div');
		inner.id = 'modalDrawerInner';
		inner.className = 'modal-drawer__inner stream';
		drawer.appendChild(inner);
	}
	return { modal, stack, box, drawer, inner };
}

export function openDrawer(html, opts = {}) {
	const ctx = ensureModalDrawer();
	if (!ctx) return null;
	const { modal, drawer, inner } = ctx;
	inner.classList.toggle('is-log', !!opts.log);
	// side variant docks to the right edge (branch context) instead of
	// dropping from the top (logs). Explicit per open so a log drawer
	// never inherits the side class or vice versa.
	drawer.classList.toggle('modal-drawer--side', !!opts.side);
	inner.innerHTML = html || '';
	drawer.classList.add('is-open');
	modal.classList.add('is-drawer');
	modal.classList.add('open');
	requestAnimationFrame(() => {
		if (inner.classList.contains('is-log'))
			inner.scrollTop = inner.scrollHeight;
	});
	return ctx;
}

export function closeDrawer(opts = {}) {
	const drawer = document.getElementById('modalDrawer');
	const inner = document.getElementById('modalDrawerInner');
	if (drawer) drawer.classList.remove('is-open');
	if (inner && opts.clear) inner.innerHTML = '';
	if (inner) inner.classList.remove('is-log');
}

// New PR / new issue modals hold user drafts — backdrop click and
// Escape must not silently discard them. Implicit dismiss is allowed only
// while every field is still empty; Cancel stays the explicit discard path.
// (Head/base selects always carry a value once loaded, so they can't signal
// dirtiness — repo picks and Draft/Also toggles can, so they count.)
export function isCreateFormDirty() {
	const val = (id) => document.getElementById(id)?.value;
	const textIds = [
		'createPrTitle',
		'createPrBody',
		'createIssueTitle',
		'createIssueBody',
		'createIssueLabels',
		'createIssuePriority',
		'createIssueAssignee',
		'createIssueMilestone',
		'createIssuePrompt',
		'createIssueFiles',
	];
	if (textIds.some((id) => String(val(id) ?? '').trim() !== '')) return true;
	if (
		['createPrRepo', 'createIssueRepo'].some(
			(id) => String(val(id) ?? '') !== '',
		)
	)
		return true;
	if (
		['createPrDraft', 'createIssueAlso'].some(
			(id) => document.getElementById(id)?.checked,
		)
	)
		return true;
	if (Array.isArray(window._gromStaged) && window._gromStaged.length)
		return true;
	return false;
}

export function modalHeaderHtml(title, provider) {
	const pill = provider
		? `<span class="modal-provider-pill">${esc(provider)}</span>`
		: '';
	if (!pill) return `<h3 class="modal-title">${esc(title)}</h3>`;
	return `<div class="modal-header-row"><h3 class="modal-title">${esc(title)}</h3>${pill}</div>`;
}
