// chrome.js — top chrome (counts, stats, nav pills, toasts) (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { esc } from './utils.js';
import { getFilteredQueue } from './filters.js';
import { isPrSettled } from './overview-store.js';
import { renderHeaderSelector, topBug, setGlobalRepo } from './repo-focus.js';
import { renderDiagnosticsBanner } from './diagnostics.js';
import { updateRefreshRing } from './refresh-ring.js';

export function updateChrome() {
	if (!S.overview) return;
	const focused = S.globalRepo != null;
	const shortName = focused ? S.globalRepo.split('/')[1] : '';
	const scopedRepos = focused
		? S.overview.repos.filter((r) => r.repo === S.globalRepo)
		: S.overview.repos;
	// repo-scoped only — deliberately not search/prio filtered, stats shouldn't jump around while typing in search
	const qScoped = focused
		? S.overview.queue.filter((b) => b.repo === S.globalRepo)
		: S.overview.queue;
	document.getElementById('queueCount').textContent = qScoped.length;
	document.getElementById('reposCount').textContent = S.overview.repos.length;
	const totalPRs = scopedRepos.reduce(
		(a, r) =>
			a +
			(r.openPRs?.filter(
				(pr) =>
					String(pr.state).toUpperCase() === 'OPEN' &&
					!isPrSettled(r.repo, pr.number),
			).length || 0),
		0,
	);
	document.getElementById('prsCount').textContent = totalPRs + ' open';
	const ciCounts = { pass: 0, pending: 0, fail: 0, unknown: 0 };
	for (const r of scopedRepos)
		for (const pr of (r.openPRs || []).filter(
			(pr) =>
				String(pr.state).toUpperCase() === 'OPEN' &&
				!isPrSettled(r.repo, pr.number),
		))
			ciCounts[pr.ci || 'unknown']++;
	// surface failing CI on the PR nav pill so it's visible from queue/config without opening PR list
	const prsFailBadge = document.getElementById('prsFailBadge');
	if (prsFailBadge) {
		const failN = ciCounts.fail;
		if (failN > 0) {
			prsFailBadge.textContent = '● ' + failN;
			prsFailBadge.title =
				failN +
				' PR' +
				(failN === 1 ? '' : 's') +
				' with failing CI — click PRs to view';
			prsFailBadge.classList.add('is-visible');
			// keep badge red even when pill is active (active .count gets white bg, but this stays red)
			document
				.getElementById('navPRs')
				?.setAttribute('data-has-fail', '1');
		} else {
			prsFailBadge.classList.remove('is-visible');
			prsFailBadge.title = '';
			document.getElementById('navPRs')?.removeAttribute('data-has-fail');
		}
	}
	document.getElementById('stripBugCount').textContent = qScoped.length;
	document.getElementById('stripPrCount').textContent = totalPRs;
	document.getElementById('stripScope').textContent = focused
		? `in ${shortName}`
		: `${new Set(S.overview.queue.map((b) => b.repo)).size} repos`;
	const pCounts = { P1: 0, P2: 0, P3: 0, none: 0 };
	for (const b of qScoped) pCounts[b.priority || 'none']++;
	// segmented priority bar as inline svg (widths are attributes, fills map
	// to badge vars in queue.css so palettes + dark mode follow for free)
	const segs = [
		['p1', pCounts.P1],
		['p2', pCounts.P2],
		['p3', pCounts.P3],
		['none', pCounts.none],
	];
	const segTotal = segs.reduce((a, [, n]) => a + n, 0) || 1;
	let segX = 0;
	document.getElementById('stripPrioBar').innerHTML = segs
		.map(([k, n], i) => {
			const w =
				i === segs.length - 1
					? 48 - segX
					: Math.round((n / segTotal) * 48);
			const rect = `<rect class="queue-bar__seg queue-bar__seg--${k}" x="${segX}" width="${Math.max(w, n > 0 ? 2 : 0)}" height="6"/>`;
			segX += w;
			return rect;
		})
		.join('');
	const prioLabel = `P1×${pCounts.P1} P2×${pCounts.P2} P3×${pCounts.P3}`;
	document
		.getElementById('stripPrioBar')
		.setAttribute('aria-label', `${qScoped.length} bugs: ${prioLabel}`);
	document.getElementById('stripPrioText').textContent = prioLabel;
	document.getElementById('stripPrioText').title = prioLabel;
	document.getElementById('stripCi').innerHTML =
		`<span class="strip-ci-item strip-ci-item--pass" aria-hidden="true"><span class="ci-dot ci-dot--pass"></span>${ciCounts.pass}</span>` +
		`<span class="strip-ci-item strip-ci-item--pending" aria-hidden="true"><span class="ci-dot ci-dot--pending"></span>${ciCounts.pending}</span>` +
		`<span class="strip-ci-item strip-ci-item--fail" aria-hidden="true"><span class="ci-dot ci-dot--fail"></span>${ciCounts.fail}</span>`;
	document
		.getElementById('stripCi')
		.setAttribute(
			'aria-label',
			`CI: ${ciCounts.pass} passing, ${ciCounts.pending} pending, ${ciCounts.fail} failing`,
		);
	const next = topBug();
	const nextBody = document.getElementById('stripNextBody');
	if (next) {
		const shortRepo = next.repo.split('/')[1];
		nextBody.innerHTML = `<span class="strip-next-prio">${esc(next.priority || 'P?')}</span><span class="strip-next-repo">${esc(shortRepo)}</span><span class="strip-next-title">${esc(next.title)}</span>`;
	} else if (focused) {
		nextBody.innerHTML = `<span class="strip-next-empty">No pending bugs in ${esc(shortName)}</span><button class="btn btn--slim" id="clearFocusBtn">Clear focus</button>`;
		document
			.getElementById('clearFocusBtn')
			?.addEventListener('click', (e) => {
				e.stopPropagation();
				setGlobalRepo(null);
			});
	} else {
		nextBody.innerHTML = `<span class="strip-next-empty">No pending bugs</span>`;
	}
	updateRefreshRing();
	document.getElementById('footerLeft').textContent = focused
		? `${qScoped.length} of ${S.overview.queue.length} bugs · focused on ${shortName}`
		: S.overview.queue.filter((b) => b.priority === 'P3').length
			? `6 more P3 — scroll or filter`
			: `${S.overview.queue.length} bugs — Detail is source of truth`;
	// nav active
	document.querySelectorAll('.nav-pill').forEach((el) => {
		el.classList.remove('active');
		el.removeAttribute('aria-current');
	});
	document.getElementById('configBtn')?.classList.remove('active');
	document.getElementById('configBtn')?.removeAttribute('aria-current');
	if (S.view === 'queue') {
		document.getElementById('navQueue').classList.add('active');
		document
			.getElementById('navQueue')
			.setAttribute('aria-current', 'page');
	} else if (S.view === 'repos' || S.view === 'repo') {
		document.getElementById('navRepos').classList.add('active');
		document
			.getElementById('navRepos')
			.setAttribute('aria-current', 'page');
	} else if (S.view === 'pr' || S.view === 'prs') {
		document.getElementById('navPRs').classList.add('active');
		document.getElementById('navPRs').setAttribute('aria-current', 'page');
	} else if (S.view === 'config') {
		document.getElementById('configBtn')?.classList.add('active');
		document
			.getElementById('configBtn')
			?.setAttribute('aria-current', 'page');
	}
	// show/hide chrome
	const isQueue = S.view === 'queue';
	const navStatsEverywhere = S.configData?.ui?.showNavStats !== false;
	const navStatsEl = document.getElementById('navStats');
	navStatsEl.classList.toggle(
		'is-hidden',
		isQueue ? false : !navStatsEverywhere,
	);
	navStatsEl.classList.toggle('is-nonqueue', !isQueue);
	document
		.getElementById('tableHead')
		?.classList.toggle('is-hidden', !isQueue);
	document
		.getElementById('queueFooter')
		.classList.toggle('is-hidden', !isQueue);
	if (!isQueue)
		document.getElementById('filterPanel')?.classList.remove('is-visible');
	renderHeaderSelector();
	renderDiagnosticsBanner();
}

export function showToast(msg, ms = 2500) {
	const el = document.getElementById('toast');
	if (!el) return;
	el.textContent = msg;
	el.classList.add('is-visible');
	clearTimeout(el._t);
	el._t = setTimeout(() => el.classList.remove('is-visible'), ms);
}

// The topbar wraps its action cluster to its own line when one row can't
// hold it, so its real height varies with viewport and counts. Every
// sticky offset keys off --header-height — track the actual box or
// sticky heads tuck under the taller header. The observer is held at
// module scope: an unreferenced ResizeObserver can be GC'd before the
// nav counts land and re-wrap the bar.
let _headerRO = null;
export function observeHeaderHeight() {
	const topbar = document.querySelector('.topbar');
	if (!topbar || typeof ResizeObserver === 'undefined') return;
	const sync = () =>
		document.documentElement.style.setProperty(
			'--header-height',
			`${topbar.offsetHeight}px`,
		);
	if (_headerRO) _headerRO.disconnect();
	_headerRO = new ResizeObserver(sync);
	_headerRO.observe(topbar);
	sync();
}
