// chrome.js — top chrome (counts, stats, nav pills, toasts) (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { esc } from './utils.js';
import { getFilteredQueue } from './filters.js';
import { isPrSettled } from './overview-store.js';
import { renderHeaderSelector, topBug, setGlobalRepo } from './repo-focus.js';
import { renderDiagnosticsBanner } from './diagnostics.js';
import { updateRefreshRing } from './refresh-ring.js';
import { updateContextMenu } from './context-menu.js';
import { icon } from './icons.js';
import { fragFromHtml } from './template.js';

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
			prsFailBadge.textContent = '';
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
	document.getElementById('stripPrioText').textContent = prioLabel;
	document.getElementById('stripPrioText').title = prioLabel;
	const ciItem = (state, n) => {
		const span = document.createElement('span');
		span.className = `strip-ci-item strip-ci-item--${state}${n ? '' : ' is-zero'}`;
		span.setAttribute('aria-hidden', 'true');
		const dot = document.createElement('span');
		dot.className = `ci-dot ci-dot--${state}`;
		span.append(dot, String(n));
		return span;
	};
	document
		.getElementById('stripCi')
		.replaceChildren(
			ciItem('pass', ciCounts.pass),
			ciItem('pending', ciCounts.pending),
			ciItem('fail', ciCounts.fail),
		);
	const ciSr = document.getElementById('stripCiSr');
	if (ciSr)
		ciSr.textContent = `CI: ${ciCounts.pass} passing, ${ciCounts.pending} pending, ${ciCounts.fail} failing`;
	const next = topBug();
	const stripNext = document.getElementById('stripNext');
	const thumbOpen = document.getElementById('thumbNextOpen');
	// the thumb Open button gets the same announcement as the desktop strip
	// (action-voiced); the teaser div itself is plain text for sighted users.
	const nextLabel = next
		? `${next.priority || 'P?'} ${next.title} in ${next.repo.split('/')[1]}`
		: null;
	if (stripNext) {
		if (next) {
			stripNext.setAttribute('aria-label', `Next up: ${nextLabel}`);
		} else if (focused) {
			stripNext.setAttribute(
				'aria-label',
				`No pending bugs in ${shortName}`,
			);
		} else {
			stripNext.setAttribute('aria-label', 'No pending bugs');
		}
	}
	const nextBody = document.getElementById('stripNextBody');
	const thumbBody = document.getElementById('thumbNextBody');
	let nextHtml = '';
	let nextEmpty = '';
	if (next) {
		const shortRepo = next.repo.split('/')[1];
		nextHtml = `<span class="strip-next-prio">${esc(next.priority || 'P?')}</span><span class="strip-next-repo">${esc(shortRepo)}</span><span class="strip-next-title">${esc(next.title)}</span>`;
	} else if (focused) {
		nextEmpty = `<span class="strip-next-empty">No pending bugs in ${esc(shortName)}</span>`;
	} else {
		nextEmpty = `<span class="strip-next-empty">No pending bugs</span>`;
	}
	if (nextHtml) {
		nextBody.innerHTML = nextHtml;
		if (thumbBody) thumbBody.innerHTML = nextHtml;
	} else if (focused) {
		nextBody.innerHTML =
			nextEmpty +
			`<button class="btn btn--slim" id="clearFocusBtn">Clear focus</button>`;
		if (thumbBody) thumbBody.innerHTML = nextEmpty;
		document
			.getElementById('clearFocusBtn')
			?.addEventListener('click', (e) => {
				e.stopPropagation();
				setGlobalRepo(null);
			});
	} else {
		nextBody.innerHTML = nextEmpty;
		if (thumbBody) thumbBody.innerHTML = nextEmpty;
	}
	if (thumbOpen) thumbOpen.classList.toggle('is-hidden', !next);
	if (thumbBody) thumbBody.classList.remove('is-hidden');
	if (thumbOpen) {
		if (nextLabel)
			thumbOpen.setAttribute('aria-label', `Open next up: ${nextLabel}`);
		else if (focused)
			thumbOpen.setAttribute(
				'aria-label',
				`Open next up: no pending bugs in ${shortName}`,
			);
		else thumbOpen.setAttribute('aria-label', 'Open next up');
	}
	updateRefreshRing();
	const p3n = S.overview.queue.filter((b) => b.priority === 'P3').length;
	document.getElementById('footerLeft').textContent = focused
		? `${qScoped.length} of ${S.overview.queue.length} bugs · focused on ${shortName}`
		: p3n
			? `${p3n} more P3 — scroll or filter`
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
	// mobile nav counts + fail badge stay live even though the mid-width
	// hamburger is icon-only now (no per-view label to sync)
	const mq = document.getElementById('mobileQueueCount');
	if (mq) mq.textContent = String(qScoped.length);
	const mr = document.getElementById('mobileReposCount');
	if (mr) mr.textContent = String(S.overview.repos.length);
	const mp = document.getElementById('mobilePrsCount');
	if (mp) mp.textContent = totalPRs + ' open';
	const mFail = document.getElementById('mobilePrsFailBadge');
	if (mFail) {
		if (ciCounts.fail > 0) {
			mFail.textContent = '● ' + ciCounts.fail;
			mFail.title =
				ciCounts.fail +
				' PR' +
				(ciCounts.fail === 1 ? '' : 's') +
				' with failing CI';
			mFail.classList.add('is-visible');
		} else {
			mFail.textContent = '';
			mFail.classList.remove('is-visible');
			mFail.title = '';
		}
	}
	const viewToNav = {
		queue: 'queue',
		repos: 'repos',
		repo: 'repos',
		prs: 'prs',
		pr: 'prs',
		config: 'config',
	};
	const activeNav = viewToNav[S.view] || 'queue';
	document
		.querySelectorAll('#mobileNavMenu [data-mobile-nav]')
		.forEach((el) => {
			if (el.dataset.mobileNav === activeNav)
				el.setAttribute('aria-current', 'true');
			else el.removeAttribute('aria-current');
		});
	try {
		updateContextMenu();
	} catch {}
	// show/hide chrome
	const isQueue = S.view === 'queue';
	const chromeUi =
		S.view === 'config' && S.configDirty && S.configSnapshot?.ui
			? S.configSnapshot.ui
			: S.configData?.ui;
	const navStatsEverywhere = chromeUi?.showNavStats !== false;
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

const TOAST_TOPICS = [
	[/\bautofix\b|\bauto-fix\b/i, 'autofix', 'AUTOFIX'],
	[
		/\bpull request\b|\bPRs?\b|\bmerg(?:e|ed|es|ing)\b/i,
		'pull-request',
		'PULL REQUEST',
	],
	[/\bdeploy(?:ed|ing|s)?\b/i, 'deploy', 'DEPLOY'],
	[/\bscan(?:ned|ning|s)?\b|\bfindings?\b/i, 'scan', 'SCAN'],
	[
		/\b(?:issue|bug|gh-\d+|gl-\d+|grom-\d+)\b|\bfiled\b|\baccepted\b/i,
		'bug',
		'ISSUE',
	],
	[/\b(?:push|branch|tag|tagged|commit|git)\b/i, 'git-branch', 'GIT'],
];

function splitToastCopy(msg) {
	const text = String(msg ?? '').trim();
	if (!text) return { title: 'Notice', message: '' };
	const dash = text.match(/^(.*?)\s+—\s+(.+)$/);
	const colon = text.match(/^([^:\n]{1,80}):\s+(.+)$/);
	let picked = null;
	if (dash && colon) {
		picked =
			dash[1].trim().length <= colon[1].trim().length
				? { title: dash[1].trim(), message: dash[2].trim() }
				: { title: colon[1].trim(), message: colon[2].trim() };
	} else if (dash)
		picked = { title: dash[1].trim(), message: dash[2].trim() };
	else if (colon)
		picked = { title: colon[1].trim(), message: colon[2].trim() };
	if (picked && picked.title && picked.message) return picked;
	return { title: text, message: '' };
}

function toastTone(text) {
	const s = String(text || '');
	if (
		/\b(?:fail(?:ed|s|ing|ure)?|error|cannot|can't|couldn't|unavailable|not found|invalid|rejected|denied|blocked|conflict|unable to|could not)\b|^error\b/i.test(
			s,
		)
	)
		return 'error';
	if (
		/^(?:no|nothing)\b|must differ|enter a title|still loading|already running|select a repo|pick distinct|use cancel|not available|no longer/i.test(
			s,
		)
	)
		return 'warn';
	if (
		/\b(?:copied|refreshed|merged|pushed|created|finished|done|saved|added|renamed|removed|reverted|restarted|paused|resumed|accepted|filed|posted|updated|opened|generated|tagged|deployed|stopped|killed|queued)\b|✓/i.test(
			s,
		)
	)
		return 'success';
	return 'info';
}

function toastIdentity(text, tone) {
	for (const [re, name, source] of TOAST_TOPICS) {
		if (re.test(text)) return { icon: name, source };
	}
	const fallback = {
		success: 'check',
		error: 'circle-x',
		warn: 'warning',
		info: 'bell',
	};
	return { icon: fallback[tone] || 'bell', source: 'NOTICE' };
}

function toastNode(tag, className, text) {
	const node = document.createElement(tag);
	if (className) node.className = className;
	if (text != null) node.textContent = String(text);
	return node;
}

export function showToast(msg, ms = 4500, actions = null, opts = null) {
	const el = document.getElementById('toast');
	if (!el) return;
	const copy = splitToastCopy(msg);
	const raw = opts && typeof opts === 'object' ? opts : {};
	const title = raw.title != null ? String(raw.title) : copy.title;
	const message = raw.message != null ? String(raw.message) : copy.message;
	const fullText = [title, message].filter(Boolean).join(' ');
	const tone = raw.tone || toastTone(fullText);
	const identity = toastIdentity(fullText, tone);
	const source = raw.source || identity.source;
	const iconName = raw.icon || identity.icon;
	el.textContent = '';
	el.dataset.tone = tone;

	const header = toastNode('div', 'toast__header');
	const tile = toastNode('div', 'toast__icon');
	tile.setAttribute('aria-hidden', 'true');
	tile.appendChild(fragFromHtml(icon(iconName, { size: 16 })));
	header.appendChild(tile);
	const meta = toastNode('div', 'toast__meta');
	meta.appendChild(toastNode('div', 'toast__source', `GROM · ${source}`));
	meta.appendChild(toastNode('div', 'toast__time', 'Just now'));
	header.appendChild(meta);
	const dot = toastNode('span', `toast__dot toast__dot--${tone}`);
	dot.setAttribute('aria-hidden', 'true');
	header.appendChild(dot);
	el.appendChild(header);

	const body = toastNode('div', 'toast__body');
	body.appendChild(toastNode('div', 'toast__title', title));
	if (message) body.appendChild(toastNode('div', 'toast__message', message));
	el.appendChild(body);

	const hasActions = Array.isArray(actions) && actions.length > 0;
	// action toasts hold longer and wait while the user reads them: a
	// 6s timer on a two-door failure toast punishes slow readers and
	// keyboard users mid-tab.
	if (hasActions && ms < 10000) ms = 10000;
	const hide = () => el.classList.remove('is-visible');
	const arm = (delay) => {
		clearTimeout(el._t);
		el._t = setTimeout(hide, delay);
	};
	// Pause while the user reads or reaches for an action, then re-arm
	// with the full duration — not a short leftover — on leave/blur.
	const hold = () => clearTimeout(el._t);
	const resume = () => arm(ms);
	el.onmouseenter = hold;
	el.onfocusin = hold;
	el.onmouseleave = resume;
	el.onfocusout = resume;
	if (hasActions) {
		const row = toastNode('div', 'toast__actions');
		for (const a of actions) {
			if (!a || !a.label) continue;
			const b = document.createElement('button');
			b.type = 'button';
			b.className = 'btn btn--slim toast-action';
			b.textContent = a.label;
			b.addEventListener('click', () => {
				clearTimeout(el._t);
				hide();
				try {
					if (typeof a.onClick === 'function') a.onClick();
				} catch {}
			});
			row.appendChild(b);
		}
		el.appendChild(row);
	}
	el.classList.add('is-visible');
	arm(ms);
}

export function initMobileNav() {
	const btn = document.getElementById('mobileNavBtn');
	const menu = document.getElementById('mobileNavMenu');
	const wrap = document.getElementById('mobileNavWrap');
	if (!btn || !menu || !wrap) return;

	function close(returnFocus) {
		menu.classList.add('is-hidden');
		menu.classList.remove('is-open');
		btn.setAttribute('aria-expanded', 'false');
		if (returnFocus) btn.focus();
	}
	function open(moveFocus) {
		menu.classList.remove('is-hidden');
		menu.classList.add('is-open');
		btn.setAttribute('aria-expanded', 'true');
		// APG menu-button: focus only moves into the menu on keyboard
		// open (click detail === 0) — a mouse open leaves focus on the
		// trigger so no focus ring appears for pointer users
		if (!moveFocus) return;
		const first =
			menu.querySelector('[data-mobile-nav][aria-current="true"]') ||
			menu.querySelector('[data-mobile-nav]');
		try {
			first?.focus();
		} catch {}
	}
	btn.addEventListener('click', (e) => {
		e.stopPropagation();
		if (menu.classList.contains('is-hidden')) open(e.detail === 0);
		else close();
	});
	menu.querySelectorAll('[data-mobile-nav]').forEach((el) => {
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			close();
			const v = el.dataset.mobileNav;
			if (v === 'queue') document.getElementById('navQueue')?.click();
			else if (v === 'repos')
				document.getElementById('navRepos')?.click();
			else if (v === 'prs') document.getElementById('navPRs')?.click();
			else if (v === 'config')
				document.getElementById('configBtn')?.click();
		});
	});
	document.addEventListener('click', (e) => {
		if (!wrap.contains(e.target)) close();
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape' && !menu.classList.contains('is-hidden')) {
			e.stopPropagation();
			close(true);
		}
	});
	menu.addEventListener('keydown', (e) => {
		const items = [...menu.querySelectorAll('[data-mobile-nav]')];
		const idx = items.indexOf(document.activeElement);
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			(items[idx + 1] || items[0])?.focus();
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			(items[idx - 1] || items[items.length - 1])?.focus();
		} else if (e.key === 'Home') {
			e.preventDefault();
			items[0]?.focus();
		} else if (e.key === 'End') {
			e.preventDefault();
			items[items.length - 1]?.focus();
		}
	});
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
