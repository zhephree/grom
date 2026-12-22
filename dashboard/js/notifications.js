// Persisted action-required notifications — durable cards in the dashboard.
// Only server-classified blockers land here; ordinary toasts stay ephemeral.
import { S } from './state.js';
import { icon } from './icons.js';
import { fragFromHtml } from './template.js';
import { scheduleDockUpdate } from './bottom-dock.js';

function el(tag, className, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text != null) node.textContent = String(text);
	return node;
}

export function notificationsSig(items) {
	return JSON.stringify(
		(Array.isArray(items) ? items : []).map((n) => [
			n.id,
			n.status,
			n.occurrenceCount,
			n.lastSeenAt,
			n.title,
			n.message,
			n.nextStep,
			n.actionLabel,
			n.actionHref,
			n.taskId,
			n.repo,
			n.model,
		]),
	);
}

function relTime(ts) {
	const t = Date.parse(ts || '');
	if (!Number.isFinite(t)) return 'just now';
	const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
	if (sec < 60) return 'just now';
	const min = Math.round(sec / 60);
	if (min < 60) return `${min}m ago`;
	const hr = Math.round(min / 60);
	if (hr < 24) return `${hr}h ago`;
	return `${Math.round(hr / 24)}d ago`;
}

function iconForCategory(category) {
	if (category === 'model_unavailable') return 'model';
	if (category === 'provider_auth') return 'provider';
	return 'warning';
}

function sourceLine(n) {
	const src = String(n.source || '')
		.replace(/[-_]+/g, ' ')
		.trim();
	return src ? `GROM · ${src.toUpperCase()}` : 'GROM · NOTICE';
}

async function notificationAction(id, action) {
	try {
		const r = await fetch(
			`/api/notifications/${encodeURIComponent(id)}/${action}`,
			{ method: 'POST', credentials: 'same-origin' },
		);
		if (!r.ok) return;
		S.notifications = (S.notifications || []).filter((n) => n.id !== id);
		S._notificationsSig = notificationsSig(S.notifications);
		renderNotifications();
	} catch {}
}

function safeHref(href) {
	const value = String(href || '').trim();
	if (!value.startsWith('/') || value.startsWith('//')) return null;
	if (/[\u0000-\u001f\u007f]/.test(value)) return null;
	return value;
}

function notificationCard(item, opts = {}) {
	const card = el('article', 'notif');
	card.dataset.notifId = item.id || '';
	card.setAttribute('aria-label', item.title || 'Action needed');

	const header = el('div', 'notif__header');
	const iconTile = el('div', 'notif__icon');
	iconTile.setAttribute('aria-hidden', 'true');
	iconTile.appendChild(
		fragFromHtml(icon(iconForCategory(item.category), { size: 16 })),
	);
	header.appendChild(iconTile);

	const meta = el('div', 'notif__meta');
	meta.appendChild(el('div', 'notif__source', sourceLine(item)));
	meta.appendChild(
		el('div', 'notif__time', relTime(item.lastSeenAt || item.firstSeenAt)),
	);
	header.appendChild(meta);

	const badge = el('span', 'notif__badge');
	badge.appendChild(el('span', 'notif__dot'));
	badge.appendChild(el('span', '', 'ACTION NEEDED'));
	header.appendChild(badge);
	card.appendChild(header);

	const body = el('div', 'notif__body');
	body.appendChild(el('div', 'notif__title', item.title || 'Action needed'));
	if (item.message)
		body.appendChild(el('div', 'notif__message', item.message));
	if (item.nextStep)
		body.appendChild(el('div', 'notif__next', item.nextStep));
	if (item.model)
		body.appendChild(el('div', 'notif__model mono', item.model));
	card.appendChild(body);

	if (item.repo || item.taskId) {
		const ctx = el('div', 'notif__context');
		if (item.repo) ctx.appendChild(el('span', 'mono', item.repo));
		if (item.repo && item.taskId)
			ctx.appendChild(el('span', 'notif__context-sep', '·'));
		if (item.taskId) ctx.appendChild(el('span', 'mono', item.taskId));
		card.appendChild(ctx);
	}

	const actions = el('div', 'notif__actions');
	if (item.taskId) {
		const a = el('a', 'btn btn--slim', 'View task');
		a.href = `/bugs/${encodeURIComponent(item.taskId)}`;
		actions.appendChild(a);
	}
	const href = safeHref(item.actionHref);
	if (href && item.actionLabel) {
		const a = el('a', 'btn primary btn--slim', item.actionLabel);
		a.href = href;
		actions.appendChild(a);
	}
	const resolveBtn = el('button', 'btn btn--slim', 'Resolve');
	resolveBtn.type = 'button';
	resolveBtn.addEventListener('click', () => {
		if (typeof opts.onAction === 'function')
			try {
				opts.onAction(item.id, 'resolve');
			} catch {}
		else notificationAction(item.id, 'resolve');
	});
	actions.appendChild(resolveBtn);
	const dismissBtn = el('button', 'notif__dismiss', 'Dismiss');
	dismissBtn.type = 'button';
	dismissBtn.addEventListener('click', () => {
		if (typeof opts.onAction === 'function')
			try {
				opts.onAction(item.id, 'dismiss');
			} catch {}
		else notificationAction(item.id, 'dismiss');
	});
	actions.appendChild(dismissBtn);
	card.appendChild(actions);
	return card;
}

function prefersReducedMotion() {
	try {
		return (
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(prefers-reduced-motion: reduce)').matches
		);
	} catch {
		return false;
	}
}

/**
 * Paint a notification stack into any container. The dashboard passes its
 * global #notifStack and reports the dock lift afterwards; the component lab
 * renders into its own host. `opts.onAction(id, 'resolve'|'dismiss')` swaps
 * the API call for a local handler, `opts.flipMs`/`opts.flipEase` tune the
 * FLIP slide.
 */
export function renderNotificationStack(host, items, opts = {}) {
	if (!host) return;
	const prev = new Map();
	for (const card of host.querySelectorAll('.notif')) {
		const id = card.dataset.notifId;
		if (id) prev.set(id, card.getBoundingClientRect());
	}
	const prevIds = new Set(prev.keys());
	const list = Array.isArray(items) ? items : [];
	host.replaceChildren();
	const rendered = [];
	for (const item of list) {
		try {
			const card = notificationCard(item, opts);
			if (!prevIds.has(item.id)) {
				card.classList.add('is-enter');
				card.addEventListener(
					'animationend',
					() => card.classList.remove('is-enter'),
					{ once: true },
				);
			}
			host.appendChild(card);
			rendered.push({ item, card });
		} catch {}
	}
	host.classList.toggle('is-visible', list.length > 0);
	const flipRaw = Number(opts.flipMs);
	const flipMs = Number.isFinite(flipRaw) ? Math.max(0, flipRaw) : 260;
	const flipEase =
		typeof opts.flipEase === 'string' && opts.flipEase.trim()
			? opts.flipEase.trim()
			: 'cubic-bezier(0.23, 1, 0.32, 1)';
	if (prefersReducedMotion() || !prev.size || flipMs <= 0) return;
	// The stack is bottom-anchored: removing a card reflows the ones above it
	// downward. FLIP from each surviving card's old top so the slide reads as
	// weight in the layout instead of a snap.
	requestAnimationFrame(() => {
		for (const { item, card } of rendered) {
			const before = prev.get(item.id);
			if (!before) continue;
			try {
				const after = card.getBoundingClientRect();
				const dy = before.top - after.top;
				if (Math.abs(dy) <= 0.5) continue;
				card.animate(
					[
						{ transform: `translateY(${dy}px)` },
						{ transform: 'translateY(0)' },
					],
					{ duration: flipMs, easing: flipEase },
				);
			} catch {}
		}
	});
}

export function renderNotifications() {
	const host = document.getElementById('notifStack');
	if (!host) return;
	renderNotificationStack(
		host,
		Array.isArray(S.notifications) ? S.notifications : [],
	);
	try {
		scheduleDockUpdate();
	} catch {}
}

export async function refreshNotifications() {
	try {
		const r = await fetch('/api/notifications', {
			credentials: 'same-origin',
		});
		if (!r.ok) return;
		const j = await r.json().catch(() => ({}));
		const items = Array.isArray(j.notifications) ? j.notifications : [];
		const sig = notificationsSig(items);
		if (sig === S._notificationsSig) return;
		S.notifications = items;
		S._notificationsSig = sig;
		renderNotifications();
	} catch {}
}

export function initNotifications() {
	void refreshNotifications();
}
