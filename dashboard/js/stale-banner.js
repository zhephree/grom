// stale-banner.js — GH #113 "new version of this page" banner. Auto-refresh
// swaps S.overview (chrome counts stay live) but never re-renders, so the
// banner tells the user their view is stale and offers a one-click render.
import { S } from './state.js';
import { esc } from './utils.js';
import { render } from './app.js';
import { updateChrome } from './chrome.js';
import { staleViewSig, staleIsStale } from './stale-sig.js';
import { dispatchSound } from './sound.js';

// views whose main content renders from S.overview — tasks/config have their
// own data sources, a banner there would be noise
const BANNER_VIEWS = new Set(['queue', 'prs', 'pr', 'bug', 'repo', 'repos']);

export function staleSelOf() {
	return { repo: S.selectedRepo, pr: S.selectedPR, bug: S.selectedBugId };
}

function viewLabel() {
	switch (S.view) {
		case 'pr':
			return `PR #${S.selectedPR || ''} in ${S.selectedRepo || ''}`;
		case 'bug':
			return `bug ${S.selectedBugId || ''}`;
		case 'repo':
			return S.selectedRepo || 'repo';
		case 'prs':
			return 'PR list';
		case 'repos':
			return 'repos';
		default:
			return 'queue';
	}
}

// snapshot what the screen currently shows — called at the end of render()
export function noteRendered() {
	try {
		if (S.overview) {
			S._staleSig = staleViewSig(S.overview, S.view, staleSelOf());
			S._staleView = S.view;
			S._staleSel = staleSelOf();
		}
	} catch {}
	hideStaleBanner();
}

export function hideStaleBanner() {
	S._staleVisible = false;
	try {
		document.getElementById('staleBanner')?.classList.remove('is-visible');
	} catch {}
}

// auto-refresh path: S.overview already swapped. Returns true when the banner
// went up (caller should skip re-rendering).
export function maybeShowStaleBanner() {
	if (!BANNER_VIEWS.has(S.view)) return false;
	let next = null;
	try {
		next = staleViewSig(S.overview, S.view, staleSelOf());
	} catch {
		return false;
	}
	// no snapshot yet (boot) or navigated since the snapshot — adopt silently
	if (!S._staleSig || S._staleView !== S.view) {
		S._staleSig = next;
		S._staleView = S.view;
		S._staleSel = staleSelOf();
		return false;
	}
	if (!staleIsStale(S._staleSig, next)) {
		hideStaleBanner();
		return false;
	}
	S._staleVisible = true;
	try {
		dispatchSound('arrival');
	} catch {}
	try {
		const el = document.getElementById('staleBanner');
		if (el) {
			el.innerHTML =
				`<span class="stale-banner__dot" aria-hidden="true"></span>` +
				`<span class="stale-banner__text">New version of this page available <span class="stale-banner__meta">${esc(viewLabel())} · updated just now</span></span>` +
				`<span class="stale-banner__actions"><button class="btn primary btn--slim" data-stale-refresh>Refresh</button><button class="btn btn--slim" data-stale-dismiss>Dismiss</button></span>`;
			el.classList.add('is-visible');
		}
	} catch {}
	return true;
}

// banner Refresh: data is already live (auto swapped S.overview), just paint
export function staleRefresh() {
	hideStaleBanner();
	try {
		render();
		noteRendered();
		updateChrome();
	} catch {}
}

// banner Dismiss: adopt the live signature so we stay quiet until the NEXT change
export function staleDismiss() {
	try {
		if (S.overview)
			S._staleSig = staleViewSig(S.overview, S.view, staleSelOf());
	} catch {}
	hideStaleBanner();
}
