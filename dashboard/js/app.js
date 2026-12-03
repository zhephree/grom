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
import { renderQueue } from './queue.js';
import { renderPRsList } from './pr-list.js';
import { renderPR, clearPrDetailPolls } from './pr-detail.js';
import { renderBug } from './bug-detail.js';
import { renderFile } from './file-view.js';
import { renderReposList, renderRepo } from './repo-views.js';
import { renderConfig } from './config.js';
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
import { closeDrawer, isCreateFormDirty } from './modal-drawer.js';
import {
	setupDockObservers,
	teardownDockForViewSwitch,
} from './bottom-dock.js';
import { clearTaskBarExit } from './tasks.js';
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
	if (S.view === 'config') {
		document
			.getElementById('app')
			.setAttribute('data-config-density', 'linear');
		renderConfig();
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
		$app.innerHTML = skeletonFor(S.view === 'prs' ? 'prs' : 'queue');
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
		S.filePath = e.state.filePath || null;
		S.fileLine = e.state.fileLine ?? null;
		S.fileReturnTo = e.state.fileReturnTo || null;
		applyPrFilterFromQuery(location.search);
		applyQueueSortFromQuery(location.search);
	} else parseUrl();
	syncGlobalRepoFromLocation();
	render();
	updateChrome();
});
document.getElementById('refreshBtn').addEventListener('click', async () => {
	const btn = document.getElementById('refreshBtn');
	const prev = btn.innerHTML;
	btn.textContent = '⟳ Refreshing…';
	btn.disabled = true;
	btn.classList.add('is-refreshing');
	try {
		await load();
		showToast(
			'Refreshed — ' +
				(S.overview?.diagnostics?.gaps?.length
					? S.overview.diagnostics.gaps.length +
						' gap' +
						(S.overview.diagnostics.gaps.length === 1 ? '' : 's')
					: (S.overview?.repos?.length || 0) + ' repos'),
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
const openStripNext = () => {
	const b = topBug();
	if (b) {
		S.selectedBugId = b.id;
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
		// typed work — only dismiss when every field is still empty.
		if (isCreateFormDirty()) {
			showToast('Draft kept — use Cancel to discard it', 2500);
			return;
		}
		closeDrawer({ clear: true });
		e.currentTarget.classList.remove('is-drawer');
		e.currentTarget.classList.remove('open');
		// a modal that stashed its opener (Create PR) gives focus back
		const _prev = window._createPrPrevFocus || null;
		window._createPrPrevFocus = null;
		if (_prev && document.contains(_prev)) {
			try {
				_prev.focus();
			} catch {}
		}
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
			if (isCreateFormDirty()) {
				showToast('Draft kept — use Cancel to discard it', 2500);
				return;
			}
			closeDrawer({ clear: true });
			m.classList.remove('is-drawer');
			m.classList.remove('open');
			// a modal that stashed its opener (Create PR) gives focus back
			const _prev = window._createPrPrevFocus || null;
			window._createPrPrevFocus = null;
			if (_prev && document.contains(_prev)) {
				try {
					_prev.focus();
				} catch {}
			}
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
load();
refreshAutofixRunning();
refreshTasks();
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
setInterval(() => {
	load({ isAuto: true });
}, 60000);
setInterval(() => {
	refreshAutofixRunning();
	refreshTasks();
}, 5000);
setInterval(() => {
	updateRefreshRing();
}, 1000);
document.addEventListener('visibilitychange', () => {
	if (!document.hidden) updateRefreshRing();
});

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
		S.view = 'bug';
		pushUrl();
		render();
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
