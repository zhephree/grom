// app.js — entry: render() dispatch, global wiring, boot (GH #115: split from dashboard/index.html).
import './rattle.js';
import { S, $app } from './state.js';
import {
	parseUrl,
	pushUrl,
	replaceUrl,
	applyPrFilterFromQuery,
	applyQueueSortFromQuery,
} from './router.js';
import {
	setGlobalRepo,
	syncGlobalRepoFromLocation,
	topBug,
	initRepoMenu,
	initRepoSelectMenu,
} from './repo-focus.js';
import {
	updateChrome,
	showToast,
	observeHeaderHeight,
	initMobileNav,
} from './chrome.js';
import { initContextMenu, initThumbBar } from './context-menu.js';
import { initGestures } from './gestures.js';
import { renderQueue } from './queue.js';
import { renderPRsList } from './pr-list.js';
import { renderPR, clearPrDetailPolls } from './pr-detail.js';
import { renderBug } from './bug-detail.js';
import { renderFile } from './file-view.js';
import { renderReposList, renderRepo } from './repo-views.js';
import { refreshCreatePrBanner } from './branches.js';
import { renderConfig, applyLocalRepoTabFromLocation } from './config.js';
import { renderOnboarding } from './onboarding.js';
import { stopCleanupPoll } from './cleanup.js';
import { renderTasksView, refreshTasks } from './tasks.js';
import { load } from './overview-store.js';
import { refreshAutofixRunning } from './autofix.js';
import { markRefreshFailed, updateRefreshRing } from './refresh-ring.js';
import {
	noteRendered,
	hideStaleBanner,
	staleRefresh,
	staleDismiss,
} from './stale-banner.js';
import { dismissModal } from './modal-drawer.js';
import {
	setupDockObservers,
	teardownDockForViewSwitch,
} from './bottom-dock.js';
import { clearTaskBarExit } from './tasks.js';
import { initNotifications, refreshNotifications } from './notifications.js';
import { initGlobalNew } from './global-new.js';
import './palette.js';
import './sound.js';
import { isPaletteOpen } from './command-palette.js';
import { skeletonFor } from './skeleton.js';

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

// A superseded transition rejects its promises — rapid clicks routinely
// abort the in-flight one, which is fine, not an error. Quiet ready +
// finished so only updateCallbackDone (a real render throw) stays loud.
function quietAbort(t) {
	try {
		t?.ready?.then?.(
			() => {},
			() => {},
		);
		t?.finished?.then?.(
			() => {},
			() => {},
		);
	} catch {}
}

function withViewSwap(fn) {
	// File view highlights code — a fade would flash the highlight pass.
	if (S.view === 'file' || prefersReducedMotion()) {
		fn();
		return;
	}
	try {
		const doc = typeof document !== 'undefined' ? document : null;
		if (doc && typeof doc.startViewTransition === 'function') {
			quietAbort(
				doc.startViewTransition(() => {
					fn();
				}),
			);
			return;
		}
	} catch {}
	// Fallback: one short fade on #app.
	try {
		fn();
		const appEl = document.getElementById('app');
		if (!appEl) return;
		appEl.classList.remove('is-entering');
		void appEl.offsetWidth;
		appEl.classList.add('is-entering');
		clearTimeout(window._appEnterTimer);
		window._appEnterTimer = setTimeout(() => {
			appEl.classList.remove('is-entering');
		}, 220);
	} catch {
		try {
			fn();
		} catch {}
	}
}

export function render() {
	// Background refresh renders (autofix/task polls, filter keystrokes,
	// post-action re-renders) repaint the same view — transitioning those
	// would shift the list under the cursor. Only navigate swaps transition.
	const navChanged =
		S.view !== S._lastRenderView ||
		S.selectedPR !== S._lastRenderPR ||
		S.selectedBugId !== S._lastRenderBug ||
		S.selectedRepo !== S._lastRenderRepo;
	const paint = () => {
		renderInner();
		// GH #113: snapshot what the screen now shows for staleness diffing
		noteRendered();
		// selection tracker for renderBarMorph's empty → active flip.
		// -1 (off-queue/prs) keeps the previous value.
		const n = selCountForView();
		if (n >= 0) _prevHadSel = n > 0;
	};
	if (!navChanged) {
		paint();
		return;
	}
	withViewSwap(paint);
}

// Selection-only renders (bulk checkbox toggles, Clear) soften the bar's
// empty → active flip with a one-shot arrive animation. Everything else
// keeps using render() — filter keystrokes and poll refreshes must stay
// instant, and fresh mounts with an already-active bar never animate.
let _prevHadSel = false;

function selCountForView() {
	try {
		if (S.view === 'prs') return S.bulkSelected.size;
		if (S.view === 'queue') return S.bulkSelectedBugs.size;
	} catch {}
	return -1;
}

export function renderBarMorph() {
	const hadSel = _prevHadSel === true;
	render();
	if (S.view !== 'queue' && S.view !== 'prs') return;
	const bar = document.querySelector('.bulk-bar');
	if (
		!hadSel &&
		bar &&
		bar.classList.contains('is-active') &&
		!prefersReducedMotion()
	) {
		bar.classList.remove('is-arriving');
		void bar.offsetWidth;
		bar.classList.add('is-arriving');
		clearTimeout(window._bulkArriveTimer);
		window._bulkArriveTimer = setTimeout(() => {
			bar.classList.remove('is-arriving');
		}, 320);
	}
}

function renderInner() {
	// queue filter panel lives inside the queue card while queue renders —
	// park it back outside #app before any other view's innerHTML wipes it.
	if (S.view !== 'queue') {
		const panel = document.getElementById('filterPanel');
		const appEl = document.getElementById('app');
		if (panel && appEl && appEl.contains(panel)) appEl.before(panel);
	}
	// When navigating to a new S.view/PR/bug/repo, start at top — don't preserve scroll from previous page (e.g. scrolled PR list → PR detail should not stay scrolled).
	const navChanged =
		S.view !== S._lastRenderView ||
		S.selectedPR !== S._lastRenderPR ||
		S.selectedBugId !== S._lastRenderBug ||
		S.selectedRepo !== S._lastRenderRepo;
	if (navChanged) {
		// Kill inflight PR diff fetch and bug/PR autofix timers so they don't land on the wrong S.view
		if (window._prDiffPending) {
			try {
				window._prDiffPending.abort();
			} catch {}
			window._prDiffPending = null;
		}
		if (window._bugAutoFixPoll) {
			clearTimeout(window._bugAutoFixPoll);
			window._bugAutoFixPoll = null;
		}
		// GROM-15: all 5 PR-detail intervals (autofix/checks/CI) — a missed key
		// keeps a stale closure polling and painting PR detail over the new view
		clearPrDetailPolls();
		if (window._prsAutofixPoll) {
			clearInterval(window._prsAutofixPoll);
			window._prsAutofixPoll = null;
		}
		if (navChanged) {
			clearTaskBarExit();
			teardownDockForViewSwitch();
		}
		if (
			navChanged &&
			[
				'pr',
				'bug',
				'file',
				'repo',
				'repos',
				'prs',
				'config',
				'onboarding',
				'queue',
				'tasks',
			].includes(S.view)
		) {
			window.scrollTo(0, 0);
		}
	}
	S._lastRenderView = S.view;
	S._lastRenderPR = S.selectedPR;
	S._lastRenderBug = S.selectedBugId;
	S._lastRenderRepo = S.selectedRepo;
	// per-view styling hook (e.g. bug view slims the global topbar)
	document.body.dataset.view = S.view;
	try {
		const label =
			S.view === 'config'
				? S.configSection || 'config'
				: S.view === 'repo' && S.selectedRepo
					? S.selectedRepo
					: S.view === 'pr' && S.selectedPR
						? `PR #${S.selectedPR}`
						: S.view === 'bug' && S.selectedBugId
							? S.selectedBugId
							: S.view === 'prs'
								? 'PRs'
								: S.view;
		document.title = `grom — ${label}`;
	} catch {}
	// GROM-19: filter disclosure is queue-only and must not survive navigation
	if (navChanged)
		document.getElementById('filterPanel')?.classList.remove('is-visible');
	// GH #113: a new page starts fresh — drop any staleness from the old one
	if (navChanged) hideStaleBanner();
	// Clear stale PR-detail intervals when navigating away from pr detail —
	// otherwise the old closure keeps polling for the old prNum and overwrites the
	// new PR's button (bug: PR B shows autofixing because PR A's job is still running).
	// GROM-15: cover all 5 (checks + CI polls included), not just the autofix pair.
	if (S.view !== 'pr') clearPrDetailPolls();
	// PR-list autofix poll only runs on S.view='prs' — drop it when navigating away
	// so it doesn't keep refreshing S.overview for a backgrounded list (#125).
	if (S.view !== 'prs') {
		if (window._prsAutofixPoll) {
			clearInterval(window._prsAutofixPoll);
			window._prsAutofixPoll = null;
		}
	}
	// the cleanup panel owns a 15s poll while visible — drop it as soon as
	// we render anything else, so it can't outlive the config view
	if (S.view !== 'config' || S.configSection !== 'cleanup') {
		stopCleanupPoll();
	}
	if (S.view === 'config') {
		document
			.getElementById('app')
			.setAttribute('data-config-density', 'linear');
		renderConfig();
		updateChrome();
		return;
	}
	document.getElementById('app').removeAttribute('data-config-density');
	if (S.view === 'onboarding') {
		renderOnboarding();
		updateChrome();
		return;
	}
	document.getElementById('app').removeAttribute('data-config-density');
	if (S.view === 'tasks') {
		renderTasksView();
		updateChrome();
		return;
	}
	if (S.view === 'repos') {
		renderReposList();
		updateChrome();
		return;
	}
	if (S.view === 'prs') {
		renderPRsList();
		updateChrome();
		return;
	}
	if (S.view === 'bug') {
		renderBug();
		updateChrome();
		return;
	}
	if (S.view === 'file') {
		renderFile();
		updateChrome();
		return;
	}
	if (!S.overview) {
		const skelByView = {
			prs: 'prs',
			pr: 'pr',
			bug: 'bug',
			repo: 'repo',
			config: 'config',
			tasks: 'config',
		};
		$app.innerHTML = skeletonFor(skelByView[S.view] || 'queue');
		return;
	}
	if (S.view === 'queue') renderQueue();
	else if (S.view === 'repo') renderRepo();
	else if (S.view === 'pr') renderPR();
	else if (S.view === 'prs') renderPRsList();
	updateChrome();
}
window.addEventListener('popstate', (e) => {
	if (e.state && e.state.view) {
		S.view = e.state.view;
		S.selectedRepo = e.state.selectedRepo || null;
		S.selectedPR = e.state.selectedPR || null;
		S.selectedBugId = e.state.selectedBugId || null;
		S.selectedBugRepo = e.state.selectedBugRepo || null;
		S.filePath = e.state.filePath || null;
		S.fileLine = e.state.fileLine ?? null;
		S.fileReturnTo = e.state.fileReturnTo || null;
		applyPrFilterFromQuery(location.search);
		applyQueueSortFromQuery(location.search);
		if (S.view === 'config') parseUrl();
	} else parseUrl();
	syncGlobalRepoFromLocation();
	if (
		S.view === 'config' &&
		S.configSection === 'repos' &&
		S.configRepo &&
		S.configDirty &&
		applyLocalRepoTabFromLocation()
	) {
		updateChrome();
		return;
	}
	render();
	updateChrome();
});
document.getElementById('refreshBtn').addEventListener('click', async () => {
	const btn = document.getElementById('refreshBtn');
	const prev = btn.innerHTML;
	btn.innerHTML =
		'<span class="spinner" aria-hidden="true"></span> Refreshing…';
	btn.disabled = true;
	btn.classList.add('is-refreshing');
	try {
		// explicit refresh bypasses the server's overview cache (grom-113)
		await load({ fresh: true });
		showToast(
			'Refreshed — ' +
				(S.overview?.diagnostics?.gaps?.length
					? S.overview.diagnostics.gaps.length +
						' gap' +
						(S.overview.diagnostics.gaps.length === 1 ? '' : 's')
					: (S.overview?.repos || []).filter(
							(r) => r.enabled !== false,
						).length + ' repos'),
		);
	} catch {
		markRefreshFailed();
	} finally {
		btn.innerHTML = prev;
		btn.disabled = false;
		btn.classList.remove('is-refreshing');
	}
});
document.getElementById('gromNextBtn').addEventListener('click', async () => {
	const b = topBug();
	if (b) {
		S.selectedBugId = b.id;
		S.selectedBugRepo = b.repo || null;
		S.view = 'bug';
		pushUrl();
		render();
	} else
		alert(
			S.globalRepo
				? 'No pending bugs in ' + S.globalRepo
				: 'No pending bugs',
		);
});
document.getElementById('navQueue').addEventListener('click', () => {
	S.view = 'queue';
	pushUrl();
	render();
});
document.getElementById('navRepos').addEventListener('click', () => {
	S.view = 'repos';
	pushUrl();
	render();
});
document.getElementById('navPRs').addEventListener('click', () => {
	S.view = 'prs';
	pushUrl();
	render();
});
document.getElementById('onboardingBtn')?.addEventListener('click', () => {
	S.view = 'onboarding';
	pushUrl();
	render();
});
document.getElementById('configBtn').addEventListener('click', () => {
	S.view = 'config';
	S.configRepo = null;
	if (S.configSection === 'defaults') S.configSection = 'discovery';
	else if (S.configSection === 'agent') S.configSection = 'automation';
	else if (S.configSection === 'notify') S.configSection = 'notifications';
	else if (S.configSection === 'tasks') S.configSection = 'discovery';
	pushUrl();
	render();
});
document.getElementById('brandLink')?.addEventListener('click', (e) => {
	e.preventDefault();
	S.view = 'queue';
	S.selectedRepo = null;
	S.selectedPR = null;
	S.selectedBugId = null;
	S.selectedBugRepo = null;
	pushUrl();
	render();
	window.scrollTo({ top: 0, behavior: 'smooth' });
});
document.getElementById('globalRepoSelect').addEventListener('change', (e) => {
	setGlobalRepo(e.target.value || null);
});
// queue strip navigation
document.getElementById('stripMetricsLink')?.addEventListener('click', (e) => {
	e.preventDefault();
	S.view = 'queue';
	pushUrl();
	render();
	window.scrollTo({
		top: document.getElementById('app').offsetTop - 80,
		behavior: 'smooth',
	});
});
document.getElementById('stripPrsLink')?.addEventListener('click', (e) => {
	e.preventDefault();
	S.view = 'prs';
	pushUrl();
	render();
});
const openStripNext = () => {
	const b = topBug();
	if (b) {
		S.selectedBugId = b.id;
		S.selectedBugRepo = b.repo || null;
		S.view = 'bug';
	} else {
		S.view = 'queue';
	}
	pushUrl();
	render();
};
document.getElementById('stripNext')?.addEventListener('click', openStripNext);
// teaser-only: the bar also holds New + refresh buttons, and a bar-wide
// handler would navigate on those taps too (refresh once did exactly that).
document
	.getElementById('thumbNextBody')
	?.addEventListener('click', openStripNext);
document.getElementById('thumbNextOpen')?.addEventListener('click', (e) => {
	e.stopPropagation();
	openStripNext();
});
// --- filters & sorting ---
document.getElementById('modal').addEventListener('click', (e) => {
	if (e.target.id === 'modal') {
		// New PR / new issue drafts: a stray backdrop click must not wipe
		// typed work — dismissModal keeps dirty forms and says so.
		dismissModal();
	}
});
window.addEventListener('keydown', (e) => {
	if (e.key === 'Escape') {
		try {
			if (isPaletteOpen()) return;
		} catch {}
		const m = document.getElementById('modal');
		if (m && m.classList.contains('open')) {
			// Same guard as backdrop: Escape must not eat a draft either.
			dismissModal();
			return;
		}
		// Esc doubles as the visible back button. Guards: an earlier handler
		// already consumed it, a drag gesture is live (band shown — Esc only
		// cancels the selection), or focus is in text entry.
		if (e.defaultPrevented) return;
		if (document.querySelector('.ds-band[data-shown]')) return;
		const t = e.target;
		if (
			t &&
			(t.tagName === 'INPUT' ||
				t.tagName === 'TEXTAREA' ||
				t.tagName === 'SELECT' ||
				t.isContentEditable)
		)
			return;
		document.getElementById('backBtn')?.click();
	}
});

initGlobalNew();
parseUrl();
if (S.pendingGlobalRepo) setGlobalRepo(S.pendingGlobalRepo); // seed focus + filter sets from ?repo= before first render
replaceUrl();
render();
setupDockObservers();
observeHeaderHeight();
initMobileNav();
initRepoMenu();
initRepoSelectMenu();
initContextMenu();
initThumbBar();
initGestures();
load();
refreshAutofixRunning();
refreshTasks();
initNotifications();
window.addEventListener('beforeunload', (e) => {
	if (S.configDirty) {
		e.preventDefault();
		e.returnValue = 'You have unsaved config changes — leave anyway?';
		return e.returnValue;
	}
});
window.addEventListener('keydown', (e) => {
	if (
		(e.metaKey || e.ctrlKey) &&
		e.key.toLowerCase() === 's' &&
		S.configDirty &&
		S.view === 'config'
	) {
		e.preventDefault();
		const btn = document.getElementById('config-save-global');
		if (btn && !btn.disabled) btn.click();
	}
});
// grom-113: the 60s tick used to run a full server fan-out every minute even
// with the tab in the background. Skip hidden tabs (refresh once on return)
// and back off a couple of ticks after a failure instead of hammering.
const AUTO_INTERVAL_MS = 60000;
const AUTO_BACKOFF_MAX = 3;
let autoBackoff = 0;
let autoMissed = false;
let lastBranchBarRefreshAt = 0;

// Switching to an IDE or terminal doesn't always hide the document, so the
// window focus event is the reliable "back in view" signal alongside a tab
// switch. Focus + visibilitychange + the catch-up tick can arrive together —
// one throttle keeps that to a single branch fetch.
function refreshBranchBarOnReturn() {
	const repo =
		S.view === 'prs'
			? S.globalRepo
			: S.view === 'repo'
				? S.selectedRepo
				: null;
	if (!repo || !document.getElementById('createPrSlot')) return;
	const now = Date.now();
	if (now - lastBranchBarRefreshAt < 2000) return;
	lastBranchBarRefreshAt = now;
	void refreshCreatePrBanner(repo);
}

async function autoTick() {
	if (document.hidden) {
		autoMissed = true;
		return;
	}
	refreshBranchBarOnReturn();
	if (autoBackoff > 0) {
		autoBackoff--;
		return;
	}
	await load({ isAuto: true });
	// S.refreshFailed is set by the load() catch path (markRefreshFailed)
	if (S.refreshFailed)
		autoBackoff = Math.min(autoBackoff + 1, AUTO_BACKOFF_MAX);
	else autoBackoff = 0;
	autoMissed = false;
}

setInterval(() => {
	void autoTick();
}, AUTO_INTERVAL_MS);
setInterval(() => {
	refreshAutofixRunning();
	refreshTasks();
}, 5000);
setInterval(() => {
	refreshNotifications();
}, 5000);
setInterval(() => {
	updateRefreshRing();
}, 1000);
document.addEventListener('visibilitychange', () => {
	if (!document.hidden) {
		updateRefreshRing();
		refreshBranchBarOnReturn();
		// catch up after a paused spell rather than waiting out the next tick
		if (
			autoMissed ||
			Date.now() - (S.lastRefreshAt || 0) > AUTO_INTERVAL_MS
		)
			void autoTick();
	}
});
window.addEventListener('focus', refreshBranchBarOnReturn);

// delegated nav for data-nav / data-nav-bug links (replaces inline onclick=, GH #115)
document.addEventListener('click', (e) => {
	// GH #113: stale banner actions — Refresh paints the already-live data
	const sr =
		e.target && e.target.closest
			? e.target.closest('[data-stale-refresh]')
			: null;
	if (sr) {
		e.preventDefault();
		staleRefresh();
		return;
	}
	const sd =
		e.target && e.target.closest
			? e.target.closest('[data-stale-dismiss]')
			: null;
	if (sd) {
		e.preventDefault();
		staleDismiss();
		return;
	}
	const nav =
		e.target && e.target.closest ? e.target.closest('[data-nav]') : null;
	if (nav) {
		e.preventDefault();
		S.view = nav.dataset.nav;
		pushUrl();
		render();
		return;
	}
	const nb =
		e.target && e.target.closest
			? e.target.closest('[data-nav-bug]')
			: null;
	if (nb) {
		e.preventDefault();
		S.selectedBugId = nb.dataset.navBug;
		S.selectedBugRepo = nb.dataset.navBugRepo || null;
		S.view = 'bug';
		pushUrl();
		render();
	}
	const np =
		e.target && e.target.closest ? e.target.closest('[data-nav-pr]') : null;
	if (np) {
		e.preventDefault();
		S.selectedRepo = np.dataset.navRepo || S.selectedRepo;
		S.selectedPR = np.dataset.navPr;
		S.view = 'pr';
		pushUrl();
		render();
		return;
	}
	const nf =
		e.target && e.target.closest
			? e.target.closest('[data-nav-file]')
			: null;
	if (nf) {
		e.preventDefault();
		// remember where the link lived so ← goes back to that bug/PR
		S.fileReturnTo = {
			view: S.view,
			selectedRepo: S.selectedRepo,
			selectedPR: S.selectedPR,
			selectedBugId: S.selectedBugId,
			selectedBugRepo: S.selectedBugRepo,
			filePath: S.filePath,
			fileLine: S.fileLine,
		};
		S.selectedRepo = nf.dataset.repo || S.selectedRepo;
		S.filePath = nf.dataset.path || null;
		const ln = nf.dataset.line || '';
		S.fileLine = /^\d+$/.test(ln) ? parseInt(ln, 10) : null;
		S.view = 'file';
		pushUrl();
		render();
	}
});
