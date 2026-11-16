// modal-drawer.js — Aqua drawer helper for all status-capable modals.
import { esc } from './utils.js';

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
	inner.innerHTML = html || '';
	drawer.classList.add('is-open');
	modal.classList.add('is-drawer');
	modal.classList.add('open');
	requestAnimationFrame(() => {
		if (inner.classList.contains('is-log')) inner.scrollTop = inner.scrollHeight;
	});
	return ctx;
}

export function appendDrawer(html, opts = {}) {
	const ctx = ensureModalDrawer();
	if (!ctx) return null;
	const { modal, drawer, inner } = ctx;
	if (opts.log) inner.classList.add('is-log');
	inner.insertAdjacentHTML('beforeend', html || '');
	if (!drawer.classList.contains('is-open')) {
		drawer.classList.add('is-open');
		modal.classList.add('is-drawer');
		modal.classList.add('open');
	}
	requestAnimationFrame(() => {
		if (inner.classList.contains('is-log')) inner.scrollTop = inner.scrollHeight;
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

export function isDrawerOpen() {
	const drawer = document.getElementById('modalDrawer');
	return !!(drawer && drawer.classList.contains('is-open'));
}

export function modalHeaderHtml(title, provider) {
	const pill = provider ? `<span class="modal-provider-pill">${esc(provider)}</span>` : '';
	if (!pill) return `<h3 class="modal-title">${esc(title)}</h3>`;
	return `<div class="modal-header-row"><h3 class="modal-title" style="margin:0;">${esc(title)}</h3>${pill}</div>`;
}

export function closeModalWithDrawer() {
	closeDrawer();
	const modal = document.getElementById('modal');
	if (modal) {
		modal.classList.remove('is-drawer');
		modal.classList.remove('open');
	}
}
