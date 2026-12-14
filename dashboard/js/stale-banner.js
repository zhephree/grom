// stale-banner.js — GH #113 "new version of this page" banner. Auto-refresh
// swaps S.overview (chrome counts stay live) but never re-renders, so the
// banner tells the user their view is stale and offers a one-click render.
import { S } from './state.js';
import { esc } from './utils.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import { REFRESH_INTERVAL_MS } from './refresh-ring.js';
import {
	staleViewSig,
	staleHotSig,
	staleIsStale,
	findPr,
	findBug,
} from './stale-sig.js';
import { dispatchSound } from './sound.js';
import { pushUrl } from './router.js';

// views whose main content renders from S.overview — tasks/config have their
// own data sources, a banner there would be noise
const BANNER_VIEWS = new Set(['queue', 'prs', 'pr', 'bug', 'repo', 'repos']);

// GROM-GR-111: auto-refresh must never nag while grom is mid-operation. A
// merge/close/deploy/autofix we started rewrites this view on its own a moment
// later, so the tick adopts the new data silently instead of raising the
// banner the instant a merge lands (the banner then looked silly, because the
// rail repainted itself two seconds later anyway).
const MERGE_PENDING_TTL = 10 * 60 * 1000;
const AUTOMERGE_GRACE = 5 * 60 * 1000;
const SETTLE_TTL = 5 * 60 * 1000;
// task types grom itself dispatched and that will move rows around — a scan
// heartbeat is long-running and must never suppress the banner
const OP_TASKS = new Set([
	'merge',
	'bulk-merge',
	'pr-close',
	'bulk-close',
	'bug-close',
	'bulk-bug-close',
	'deploy',
	'autofix',
]);

function markAge(map, key) {
	try {
		const f = map && map.get(key);
		return f && typeof f.at === 'number' ? Date.now() - f.at : Infinity;
	} catch {
		return Infinity;
	}
}

function autoMergeActive(repo, prNum) {
	try {
		const cur = (S.overview?.repos || [])
			.find((r) => r.repo === repo)
			?.openPRs?.find((p) => String(p.number) === String(prNum));
		if (cur && (cur.autoMergeRequest || cur.autoMergeEnabled)) return true;
	} catch {}
	return markAge(S._autoMergeQueued, `${repo}:${prNum}`) < AUTOMERGE_GRACE;
}

function autofixActive(repo, prNum) {
	try {
		if (S.autofixPrKeys?.has(`${repo}:${prNum}`)) return true;
	} catch {}
	try {
		return (S.autofixJobs || []).some(
			(j) =>
				j &&
				j.repo === repo &&
				String(j.pr) === String(prNum) &&
				(j.status === 'running' || j.running),
		);
	} catch {
		return false;
	}
}

function runningTaskFor(repo) {
	const jobs = [];
	try {
		for (const e of S._optimisticTasks?.values() || [])
			if (e && e.job) jobs.push(e.job);
	} catch {}
	for (const t of S.tasksCache || []) jobs.push(t);
	for (const t of jobs) {
		if (!t || !OP_TASKS.has(t.type)) continue;
		if (t.status !== 'running' && t.status !== 'queued') continue;
		if (!repo || t.repo === repo) return true;
		if ((t.items || []).some((i) => i && i.repo === repo)) return true;
	}
	return false;
}

// which repo the current view is looking at (lists are cross-repo)
function focusedRepo() {
	if (S.view === 'pr' || S.view === 'bug' || S.view === 'repo')
		return S.selectedRepo || null;
	return null;
}

export function isActiveOpOnView() {
	try {
		// overlays own the pixels — never patch or nag under one
		if (document.getElementById('modal')?.classList.contains('open'))
			return true;
		if (document.querySelector('.status-pop.is-open')) return true;
		if (document.querySelector('.ds-band[data-shown]')) return true;
		const t = document.activeElement;
		if (
			t &&
			(t.tagName === 'INPUT' ||
				t.tagName === 'TEXTAREA' ||
				t.tagName === 'SELECT' ||
				t.isContentEditable)
		)
			return true;
	} catch {}
	const repo = focusedRepo();
	if (!repo) return false;
	if (S.view === 'pr') {
		const key = `${repo}:${S.selectedPR}`;
		if (markAge(S._prMergePending, key) < MERGE_PENDING_TTL) return true;
		if (autoMergeActive(repo, S.selectedPR)) return true;
		if (autofixActive(repo, S.selectedPR)) return true;
		// the PR-detail repair polls repaint the rail themselves — a banner
		// here would only race them to the same pixels
		if (window._prPrPoll || window._prChecksPrPoll) return true;
	}
	return runningTaskFor(repo);
}

// A row we removed ourselves (merged/closed from the dashboard) must not read
// as "a new version of this page" — the settle mark is the proof it was us.
export function isExpectedRemoval(removedIds, view) {
	if (!Array.isArray(removedIds) || !removedIds.length) return false;
	for (const id of removedIds) {
		const isPrId = String(id).includes(':');
		if (view === 'prs' || (view === 'repo' && isPrId)) {
			if (markAge(S._settledPrs, id) >= SETTLE_TTL) return false;
			continue;
		}
		if (view === 'queue' || view === 'bug' || view === 'repo') {
			if (markAge(S._closedBugs, id) >= SETTLE_TTL) return false;
			continue;
		}
		return false;
	}
	return true;
}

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

function relAge() {
	// honest timestamp: the banner shows the moment a poll detects change,
	// so this is near-zero at paint — and it names its source instead of
	// claiming a frozen "just now" forever after
	if (typeof S.lastRefreshAt !== 'number') return null;
	const s = Math.max(0, Math.round((Date.now() - S.lastRefreshAt) / 1000));
	return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
}

// snapshot what the screen currently shows — called at the end of every
// render(). A fresh paint means caught up: clears the behind marker too.
export function noteRendered() {
	try {
		if (S.overview) {
			S._renderedOverview = S.overview;
			S._staleSig = staleViewSig(S.overview, S.view, staleSelOf());
			S._staleHotSig = staleHotSig(S.overview, S.view, staleSelOf());
			S._staleView = S.view;
			S._staleSel = staleSelOf();
			S._staleBehind = false;
			S._staleShownSig = null;
		}
	} catch {}
	hideStaleBanner();
}

export function hideStaleBanner() {
	S._staleVisible = false;
	try {
		const el = document.getElementById('staleBanner');
		if (!el) return;
		el.classList.remove('is-visible');
		// don't leave stale markup for SR to stumble on after hiding
		el.innerHTML = '';
		el._staleHtml = '';
		S._staleShownSig = null;
	} catch {}
}

// auto-refresh path: S.overview already swapped. Returns true when the banner
// went up (caller should skip re-rendering).
export function maybeShowStaleBanner() {
	if (!BANNER_VIEWS.has(S.view)) return false;
	let next = null;
	let hot = null;
	try {
		next = staleViewSig(S.overview, S.view, staleSelOf());
		hot = staleHotSig(S.overview, S.view, staleSelOf());
	} catch {
		return false;
	}
	// no snapshot yet (boot) or navigated since the snapshot — adopt silently
	if (!S._staleSig || S.view !== S._staleView) {
		S._staleSig = next;
		S._staleHotSig = hot;
		S._staleView = S.view;
		S._staleSel = staleSelOf();
		return false;
	}
	// GROM-GR-111: an operation we started is rewriting this view anyway —
	// take the data without a word, so the next tick can't replay it either
	if (isActiveOpOnView()) {
		S._staleSig = next;
		S._staleHotSig = hot;
		S._staleSel = staleSelOf();
		S._staleBehind = false;
		hideStaleBanner();
		return false;
	}
	if (!staleIsStale(S._staleSig, next)) {
		hideStaleBanner();
		return false;
	}
	// same unseen change as last tick — leave the banner alone (no re-sound,
	// no SR re-announcement of an identical row)
	if (S._staleShownSig === next) return true;
	S._staleShownSig = next;
	// two tiers from one detection: material changes (open/close, fail,
	// mergeability, priority/status) get the full warn banner + chime;
	// cosmetic churn (titles, body length, CI conclusions, queue order) gets
	// a quiet row that never makes a sound. Severity is measured against the
	// render-time hot sig — never adopted here, so an unacknowledged material
	// change can't downgrade to quiet on a later cosmetic tick.
	const material = !S._staleHotSig || staleIsStale(S._staleHotSig, hot);
	showStaleBanner(material);
	return true;
}

function showStaleBanner(material) {
	S._staleVisible = true;
	if (material) {
		try {
			dispatchSound('arrival');
		} catch {}
	}
	try {
		const el = document.getElementById('staleBanner');
		if (!el) return;
		const age = relAge();
		const meta = age
			? `${esc(viewLabel())} · updated ${esc(age)}`
			: esc(viewLabel());
		const html =
			`<span class="stale-banner__dot" aria-hidden="true"></span>` +
			`<span class="stale-banner__text">${material ? 'New version of this page available' : 'Minor updates available'} <span class="stale-banner__meta">${meta}</span></span>` +
			`<span class="stale-banner__actions"><button class="btn primary btn--slim" data-stale-refresh title="Refresh (shortcut: r)">Refresh</button><button class="btn btn--slim" data-stale-dismiss>Dismiss</button></span>`;
		// same poll re-detects every tick — don't rebuild identical DOM or
		// role=status re-announces a banner the user already heard
		if (el._staleHtml === html && el.classList.contains('is-visible'))
			return;
		el.innerHTML = html;
		el._staleHtml = html;
		el.classList.toggle('is-quiet', !material);
		el.classList.add('is-visible');
	} catch {}
}

// banner Refresh: paint the already-live overview. If the payload is older
// than one poll interval plus one poll of grace the paint would land stale
// again, so fetch first — the label stays Refresh either way since that is
// what the button does most days.
export async function staleRefresh() {
	hideStaleBanner();
	try {
		// ghost check: the subject vanished while reading — don't render a
		// detail view with nothing in it; route to the list with a toast
		const repo = S.selectedRepo;
		if (S.view === 'pr' && !findPr(S.overview, repo, S.selectedPR)) {
			const n = S.selectedPR;
			S.view = 'prs';
			S.selectedPR = null;
			pushUrl();
			render();
			noteRendered();
			updateChrome();
			showToast(
				`PR #${n} merged or closed while you were reading — showing the list`,
			);
			return;
		}
		if (S.view === 'bug' && !findBug(S.overview, S.selectedBugId)) {
			const id = S.selectedBugId;
			S.view = 'queue';
			S.selectedBugId = null;
			S.selectedBugRepo = null;
			pushUrl();
			render();
			noteRendered();
			updateChrome();
			showToast(
				`Bug ${id} closed while you were reading — showing the queue`,
			);
			return;
		}
		if (
			typeof S.lastRefreshAt === 'number' &&
			Date.now() - S.lastRefreshAt > REFRESH_INTERVAL_MS + 30000
		) {
			const { load } = await import('./overview-store.js');
			// an explicit Refresh bypasses the server overview cache (grom-113)
			await load({ isAuto: true, fresh: true });
		}
		render();
		noteRendered();
		updateChrome();
	} catch {}
}

// banner Dismiss: adopt the live signature so we stay quiet until the NEXT
// change — and remember we are behind, so the next destructive action can
// repaint from the already-live overview first (see ensureFreshView).
export function staleDismiss() {
	try {
		if (S.overview) {
			S._staleSig = staleViewSig(S.overview, S.view, staleSelOf());
			S._staleHotSig = staleHotSig(S.overview, S.view, staleSelOf());
			S._staleBehind = true;
		}
	} catch {}
	hideStaleBanner();
}

// action-time freshness (merge/close/deploy): the decision was formed from a
// possibly-stale paint while S.overview kept auto-swapping. The data is
// already live in memory, so repaint from it before the modal opens —
// no fetch, no extra waiting, and the modal lands on fresh paint.
export function ensureFreshView() {
	if (!S._staleBehind) return false;
	try {
		render();
		noteRendered();
		updateChrome();
		showToast('Refreshed — showing latest', 2500);
	} catch {}
	return true;
}

// keyboard path for the same action (see chrome.js button titles): r
// refreshes the stale view anywhere except while typing or in a modal
document.addEventListener('keydown', (e) => {
	try {
		if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
		if (e.key !== 'r' && e.key !== 'R') return;
		const bar = document.getElementById('staleBanner');
		if (!bar || !bar.classList.contains('is-visible')) return;
		const t = e.target;
		if (
			t &&
			(t.tagName === 'INPUT' ||
				t.tagName === 'TEXTAREA' ||
				t.tagName === 'SELECT' ||
				t.isContentEditable)
		)
			return;
		const m = document.getElementById('modal');
		if (m && m.classList.contains('open')) return;
		e.preventDefault();
		staleRefresh();
	} catch {}
});
