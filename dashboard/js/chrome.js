// chrome.js — top chrome (counts, stats, nav pills, toasts) (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { esc } from './utils.js';
import { getFilteredQueue } from './filters.js';
import { isPrSettled } from './overview-store.js';
import { renderHeaderSelector, topBug, setGlobalRepo } from './repo-focus.js';
import { renderDiagnosticsBanner } from './diagnostics.js';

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
	document.getElementById('pendingBig').textContent = qScoped.length;
	document.getElementById('acrossRepos').textContent = focused
		? `in ${shortName}`
		: `across ${new Set(S.overview.queue.map((b) => b.repo)).size} repos`;
	const pCounts = { P1: 0, P2: 0, P3: 0, none: 0 };
	for (const b of qScoped) pCounts[b.priority || 'none']++;
	document.getElementById('prioChips').innerHTML =
		`<span class="pill pill--p1">P1 ×${pCounts.P1}</span><span class="pill pill--p2">P2 ×${pCounts.P2}</span><span class="pill pill--p3">P3 ×${pCounts.P3}</span>`;
	document.getElementById('prStats').innerHTML =
		`<span class="stat-total">${totalPRs}</span><span class="stat-ci stat-ci--pass">${ciCounts.pass} passing</span><span class="stat-ci stat-ci--pending">${ciCounts.pending} pending</span><span class="stat-ci stat-ci--fail">${ciCounts.fail} failing</span>`;
	const live = scopedRepos.filter(
			(r) => r.deployedSha || r.lastRun?.ok,
		).length,
		unknown = scopedRepos.filter(
			(r) => !r.deployedSha && !r.lastRun?.ok && !r.deployConfigured,
		).length,
		none = scopedRepos.filter((r) => r.deployConfigured === false).length;
	document.getElementById('deployStats').innerHTML =
		`<span class="stat-total">${live} live</span><span class="stat-sub">· ${unknown} unknown</span><span class="stat-sub">· ${none} none</span>`;
	const ex = focused ? scopedRepos[0] : S.overview.repos[0];
	document.getElementById('deployMeta').textContent = ex
		? `${ex.repo.split('/')[1]}: ${ex.deployedSha ? ex.deployedSha + ' ✓' : 'unknown — last run Oct 21'}`
		: '';
	const next = topBug();
	if (next) {
		const shortRepo = next.repo.split('/')[1];
		document.getElementById('nextUp').innerHTML =
			`<span class="next-up-prio">${esc(next.priority || 'P?')} · ${esc(shortRepo)}</span><span class="next-up-title">${esc(next.title.slice(0, 32))}</span>`;
		document.getElementById('nextUpMeta').textContent =
			`fix/${next.id.slice(0, 6)} → worktree ready`;
	} else if (focused) {
		document.getElementById('nextUp').innerHTML =
			`<span class="next-up-empty">No pending bugs in ${esc(shortName)}</span><button class="btn btn--clear-focus" id="clearFocusBtn">Clear focus</button>`;
		document.getElementById('nextUpMeta').textContent = '';
		document
			.getElementById('clearFocusBtn')
			?.addEventListener('click', (e) => {
				e.stopPropagation();
				setGlobalRepo(null);
			});
	} else {
		document.getElementById('nextUp').innerHTML =
			`<span class="next-up-empty">No pending bugs</span>`;
		document.getElementById('nextUpMeta').textContent = '';
	}
	document.getElementById('refreshedAgo').textContent = S.lastGeneratedAt
		? `refreshed ${Math.max(0, Math.round((Date.now() - new Date(S.lastGeneratedAt)) / 1000))}s ago`
		: '';
	document.getElementById('footerLeft').textContent = focused
		? `${qScoped.length} of ${S.overview.queue.length} bugs · focused on ${shortName}`
		: S.overview.queue.filter((b) => b.priority === 'P3').length
			? `6 more P3 — scroll or filter`
			: `${S.overview.queue.length} bugs — Detail is source of truth`;
	// nav active
	document
		.querySelectorAll('.nav-pill')
		.forEach((el) => el.classList.remove('active'));
	if (S.view === 'queue')
		document.getElementById('navQueue').classList.add('active');
	else if (S.view === 'repos' || S.view === 'repo')
		document.getElementById('navRepos').classList.add('active');
	else if (S.view === 'pr' || S.view === 'prs')
		document.getElementById('navPRs').classList.add('active');
	// show/hide chrome
	const isQueue = S.view === 'queue';
	document.getElementById('navStats').classList.toggle('is-hidden', !isQueue);
	document
		.getElementById('queueControls')
		.classList.toggle('is-hidden', !isQueue);
	document
		.getElementById('tableHead')
		.classList.toggle('is-hidden', !isQueue);
	document
		.getElementById('bugBulkBarWrap')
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
