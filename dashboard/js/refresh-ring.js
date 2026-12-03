// refresh-ring.js — countdown ring on #refreshBtn (replaces refreshed-ago text).
import { S } from './state.js';

export const REFRESH_INTERVAL_MS = 60000;
const BASE_LABEL = 'Refresh, auto-refreshes every 60 seconds';

function getBtns() {
	if (typeof document === 'undefined') return [];
	return [
		document.getElementById('refreshBtn'),
		document.getElementById('thumbRefreshBtn'),
	].filter(Boolean);
}
function getBtn() {
	return getBtns()[0] || null;
}

// @property (custom-property animation) support gates the smooth sweep;
// without it the 1s inline --refresh-p ticks underneath still step the ring.
const sweepSupported =
	typeof CSS !== 'undefined' && typeof CSS.registerProperty === 'function';

function setTicking(btn, on) {
	if (!sweepSupported) return;
	btn.classList.remove('is-ticking');
	if (on) {
		void btn.offsetWidth; // restart the sweep from 0
		btn.classList.add('is-ticking');
	}
}

export function resetRefreshClock() {
	S.lastRefreshAt = Date.now();
	S.refreshFailed = false;
	for (const btn of getBtns()) setTicking(btn, true);
	updateRefreshRing();
}

export function markRefreshFailed() {
	S.refreshFailed = true;
	// hold the ring at full until the next successful refresh
	S.lastRefreshAt = Date.now() - REFRESH_INTERVAL_MS;
	for (const btn of getBtns()) setTicking(btn, false);
	updateRefreshRing();
}

export function updateRefreshRing() {
	const btns = getBtns();
	if (!btns.length) return;
	const now = Date.now();
	const base = typeof S.lastRefreshAt === 'number' ? S.lastRefreshAt : now;
	const elapsed = Math.max(0, now - base);
	const p = Math.min(1, elapsed / REFRESH_INTERVAL_MS);
	let refreshedSec = null;
	if (S.lastGeneratedAt) {
		const t = new Date(S.lastGeneratedAt).getTime();
		if (!Number.isNaN(t))
			refreshedSec = Math.max(0, Math.round((now - t) / 1000));
	}
	for (const btn of btns) {
		btn.style.setProperty('--refresh-p', p.toFixed(3));
		btn.classList.toggle('is-failed', !!S.refreshFailed);
		if (S.refreshFailed) {
			btn.classList.remove('is-behind');
			btn.title =
				refreshedSec == null
					? 'refresh failed — retrying…'
					: `refresh failed — retrying… (last refresh ${refreshedSec}s ago)`;
			btn.setAttribute('aria-label', `${BASE_LABEL} — retrying`);
			continue;
		}
		// dismissed-stale marker (see stale-banner.js staleDismiss): the view
		// is behind the live overview. Cleared on next render via noteRendered.
		const behind = !!S._staleBehind;
		btn.classList.toggle('is-behind', behind);
		if (behind) {
			btn.title = 'View is behind — Refresh to repaint (shortcut: r)';
			btn.setAttribute(
				'aria-label',
				'View is behind — Refresh to repaint (shortcut: r)',
			);
			continue;
		}
		const autoInSec = Math.max(
			0,
			Math.round((REFRESH_INTERVAL_MS - elapsed) / 1000),
		);
		btn.title =
			refreshedSec == null
				? `${BASE_LABEL} · auto in ${autoInSec}s`
				: `refreshed ${refreshedSec}s ago · auto in ${autoInSec}s`;
		// static label — per-second updates would spam screen readers
		if (btn.getAttribute('aria-label') !== BASE_LABEL)
			btn.setAttribute('aria-label', BASE_LABEL);
	}
}
