// utils.js — pure display helpers (esc, dates, badges, scm urls, markdown, ansi) (GH #115: split from dashboard/index.html).
import { S } from './state.js';

export function plural(n, one, many) {
	return `${n} ${n === 1 ? one : many}`;
}

export function fmtAge(ts) {
	if (!ts) return '—';
	const d = new Date(ts);
	const days = Math.floor((Date.now() - d) / 86400000);
	if (days === 0) return 'today';
	if (days === 1) return '1d';
	return days + 'd';
}
export function fmtDate(ts) {
	if (!ts) return '—';
	return new Date(ts).toLocaleDateString('en-US', {
		month: 'short',
		day: 'numeric',
	});
}
export function badge(b) {
	const p = b.priority || 'none';
	const sec = b.isSecurityVulnerability;
	if (p === 'P1') {
		return `<div class="badge p1">P1${sec ? ' · SECURITY' : ''}</div>${sec ? '<div class="sec-flag"><span class="dot dot--fail"></span><span class="meta meta--exploitable">exploitable</span></div>' : ''}`;
	}
	if (p === 'P2')
		return `<div class="badge p2">P2${sec ? ' · SEC' : ''}</div>`;
	if (p === 'P3') return `<div class="badge p3">P3</div>`;
	return `<div class="badge none">none${sec ? ' · SEC' : ''}</div>`;
}
export function headerPriorityPill(b) {
	const p = b.priority || 'none';
	const sec = b.isSecurityVulnerability;
	if (p === 'P1')
		return `<span class="bug-detail__pill-priority bug-detail__pill-priority--p1">P1${sec ? ' · SECURITY' : ''}</span>`;
	if (p === 'P2')
		return `<span class="bug-detail__pill-priority bug-detail__pill-priority--p2">P2${sec ? ' · SEC' : ''}</span>`;
	if (p === 'P3')
		return '<span class="bug-detail__pill-priority bug-detail__pill-priority--p3">P3</span>';
	if (sec)
		return '<span class="bug-detail__pill-priority bug-detail__pill-priority--none">none · SEC</span>';
	return '';
}
export function headerSecFlag(b) {
	if ((b.priority || 'none') === 'P1' && b.isSecurityVulnerability)
		return '<span class="sec-flag"><span class="dot dot--fail"></span><span class="meta meta--exploitable">exploitable</span></span>';
	return '';
}
// GROM-42 statuses. Client mirror of lib/issues/status.mjs (dashboard can't
// import node code) — canonical snake_case, tolerant input, open fallback.
export const STATUSES = [
	'open',
	'in_progress',
	'blocked',
	'in_review',
	'resolved',
	'dismissed',
];
const STATUS_ALIASES = {
	open: 'open',
	in_progress: 'in_progress',
	'in-progress': 'in_progress',
	'in progress': 'in_progress',
	inprogress: 'in_progress',
	blocked: 'blocked',
	block: 'blocked',
	in_review: 'in_review',
	'in-review': 'in_review',
	'in review': 'in_review',
	review: 'in_review',
	resolved: 'resolved',
	resolve: 'resolved',
	closed: 'resolved',
	done: 'resolved',
	fixed: 'resolved',
	dismissed: 'dismissed',
	dismiss: 'dismissed',
	wontfix: 'dismissed',
	'wont fix': 'dismissed',
	"won't fix": 'dismissed',
};
export function normStatus(s) {
	const k = String(s ?? '')
		.trim()
		.toLowerCase();
	return STATUS_ALIASES[k] || 'open';
}
export function isTerminalStatus(s) {
	const n = normStatus(s);
	return n === 'resolved' || n === 'dismissed';
}
// Sort rank follows the STATUSES workflow order: actives first, terminals last.
export function statusRank(s) {
	return STATUSES.indexOf(normStatus(s));
}
const STATUS_LABEL = {
	open: 'Open',
	in_progress: 'In Progress',
	blocked: 'Blocked',
	in_review: 'In Review',
	resolved: 'Resolved',
	dismissed: 'Dismissed',
};
// GROM-42 statuses pass unknown scan states (staged/promoted/pr-open)
// through with their own pill instead of mislabeling them Open.
const SCAN_STATUS_LABEL = {
	staged: 'Staged',
	promoted: 'Accepted',
	'pr-open': 'PR open',
};
// scan findings never reach the shared workflow, so their pills carry
// their own plain-language explainer (onboard: staged vs promoted)
const SCAN_STATUS_TIP = {
	staged: 'Found by scan — not filed anywhere yet',
	promoted: 'Filed as a tracker issue',
	'pr-open': 'A pull request is open for this finding',
};
export function statusBadge(status, bug, extraClass) {
	const extra = extraClass ? ` ${extraClass}` : '';
	const raw = String(status ?? '')
		.trim()
		.toLowerCase();
	if (SCAN_STATUS_LABEL[raw]) {
		const label = SCAN_STATUS_LABEL[raw];
		const tip = SCAN_STATUS_TIP[raw] || label;
		return `<span class="badge st-${raw.replace(/-/g, '')}${extra}" title="${esc(tip)}" aria-label="${esc(`${label}: ${tip}`)}">${label}</span>`;
	}
	const n = normStatus(status);
	const agent =
		bug != null &&
		(bug.claimedByAgent === true ||
			(Array.isArray(bug.labels) &&
				bug.labels.some(
					(l) =>
						String(typeof l === 'string' ? l : l?.name || '')
							.trim()
							.toLowerCase() === 'agent',
				)));
	if (n === 'in_progress' && agent)
		return `<span class="badge st-in_progress is-agent${extra}" title="Agent working"><grom-rattle preset="breathe" label="Agent working"></grom-rattle>${STATUS_LABEL[n]}</span>`;
	return `<span class="badge st-${n}${extra}">${STATUS_LABEL[n]}</span>`;
}
// GROM-g-91: brief freshness flash on rows patched in place by
// auto-refresh. Class-only (no inline styles); the animation lives in CSS
// and is gated behind prefers-reduced-motion, so a lingering class when
// animation events never fire is harmless.
export function flashFresh(row) {
	try {
		if (!row || !row.classList) return;
		row.classList.remove('is-fresh');
		// restart the animation when a row patches twice in a row
		void row.offsetWidth;
		row.classList.add('is-fresh');
		row.addEventListener(
			'animationend',
			() => {
				try {
					row.classList.remove('is-fresh');
				} catch {}
			},
			{ once: true },
		);
	} catch {}
}
// GROM-GR-111: a row that just arrived fades/slides in instead of popping.
// Arrival announces itself with the motion, so it deliberately skips the
// freshness ring — that stays the signal for a row that changed in place.
export function animateRowIn(row) {
	try {
		if (!row || !row.classList) return;
		row.classList.remove('is-enter');
		void row.offsetWidth;
		row.classList.add('is-enter');
		row.addEventListener(
			'animationend',
			() => {
				try {
					row.classList.remove('is-enter');
				} catch {}
			},
			{ once: true },
		);
	} catch {}
}

// fold a departed row away, then drop the node. `data-exiting` keeps the next
// auto-refresh tick from seeing it as a row that still needs removing.
export function animateRowOut(row) {
	try {
		if (!row || !row.classList) return;
		row.dataset.exiting = '1';
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			try {
				row.remove();
			} catch {}
		};
		let reduced = false;
		try {
			reduced =
				typeof window.matchMedia === 'function' &&
				window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		} catch {}
		if (reduced) {
			finish();
			return;
		}
		row.classList.add('is-exit');
		row.addEventListener(
			'animationend',
			(e) => {
				if (e.target === row) finish();
			},
			{ once: true },
		);
		// the animation can be skipped (hidden tab, forced-colors) — never
		// leave a collapsing ghost row behind
		setTimeout(finish, 400);
	} catch {}
}

// Queue IDs in one voice: GH-123, GL-123, FORGEJO-123, GROM-456, SCAN-a1b2c3,
// DETAIL-cc02. Raw ids stay in data attributes / titles; this is display only.
export function normBugId(id) {
	const s = String(id || '');
	let m;
	if ((m = s.match(/^(gh|gl|forgejo|grom|monday)-(\d+)$/i)))
		return `${m[1].toUpperCase()}-${m[2]}`;
	if ((m = s.match(/^scan-(?:[a-z-]+-)?([0-9a-f]{4,})$/i)))
		return `SCAN-${m[1]}`;
	if ((m = s.match(/^bug_([0-9a-f]{4})/i))) return `DETAIL-${m[1]}`;
	return s.toUpperCase();
}
// Labels → pill HTML. Providers hand back plain strings (grom, detail) or
// gh-style {name,color} objects (github, forgejo); normalize both, drop
// blanks, dedupe case-insensitively, escape. `limit` truncates with a
// "+N more" pill — 0/omitted shows everything.
// Labels → [{key, display}], deduped case-insensitively, blanks dropped.
// `display` keeps the original casing so suggestions can echo what the repo
// actually uses; `key` is the lowercase match key.
export function labelsOf(labels) {
	if (!Array.isArray(labels)) return [];
	const seen = new Set();
	const out = [];
	for (const l of labels) {
		const name = String(typeof l === 'string' ? l : l?.name || '').trim();
		if (!name) continue;
		const key = name.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({ key, display: name });
	}
	return out;
}
export function labelKeys(labels) {
	return labelsOf(labels).map((l) => l.key);
}
// GROM-28: deterministic per-name hue (0-359) for label pills. Hash the
// lowercased name so `Bug` and `bug` (deduped case-insensitively) share a
// color, stable across reloads with no stored map.
export function labelHue(name) {
	const s = String(name || '').toLowerCase();
	let h = 0;
	for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
	return h % 360;
}
export function labelsHtml(labels, limit = 0) {
	const names = labelsOf(labels).map((l) => l.display);
	if (!names.length) return '';
	const shown = limit > 0 ? names.slice(0, limit) : names;
	const rest = names.length - shown.length;
	return (
		shown
			.map(
				(n) =>
					`<span class="label-pill" style="--label-h:${labelHue(n)}">${esc(n)}</span>`,
			)
			.join('') +
		(rest > 0
			? `<span class="label-pill label-pill--more">+${rest} more</span>`
			: '')
	);
}
export function ciDot(ci) {
	if (ci === 'pass') return '#059669';
	if (ci === 'fail') return '#DC2626';
	if (ci === 'pending') return '#F59E0B';
	return '#9CA3AF';
}

export function scmLabel(scm) {
	const s = String(scm || 'github').toLowerCase();
	if (s === 'gitlab') return 'GitLab';
	if (s === 'bitbucket') return 'Bitbucket';
	if (s === 'forgejo') return 'Forgejo';
	return 'GitHub';
}
export function getRepoScmHost(repo) {
	const r = S.overview?.repos.find((x) => x.repo === repo);
	return { scm: r?.scm || 'github', host: r?.host || null };
}
export function scmPrUrl(repo, n, scm, host) {
	const s = String(scm || 'github').toLowerCase();
	if (s === 'gitlab')
		return `https://${host || 'gitlab.com'}/${repo}/-/merge_requests/${n}`;
	if (s === 'bitbucket')
		return `https://bitbucket.org/${repo}/pull-requests/${n}`;
	if (s === 'forgejo')
		return `https://${host || 'codeberg.org'}/${repo}/pulls/${n}`;
	return `https://github.com/${repo}/pull/${n}`;
}
// Files tab of the same PR — backs the per-file "View on …" diff link so it
// is a real anchor instead of a span that looks actionable but is not.
export function scmPrFilesUrl(repo, n, scm, host) {
	const s = String(scm || 'github').toLowerCase();
	if (s === 'gitlab')
		return `https://${host || 'gitlab.com'}/${repo}/-/merge_requests/${n}/diffs`;
	if (s === 'bitbucket')
		return `https://bitbucket.org/${repo}/pull-requests/${n}/diff`;
	if (s === 'forgejo')
		return `https://${host || 'codeberg.org'}/${repo}/pulls/${n}/files`;
	return `https://github.com/${repo}/pull/${n}/files`;
}
export function scmRepoUrl(repo, scm, host) {
	const s = String(scm || 'github').toLowerCase();
	if (s === 'gitlab') return `https://${host || 'gitlab.com'}/${repo}`;
	if (s === 'bitbucket') return `https://bitbucket.org/${repo}`;
	if (s === 'forgejo') return `https://${host || 'codeberg.org'}/${repo}`;
	return `https://github.com/${repo}`;
}
export function scmIssuesUrl(repo, scm, host) {
	const s = String(scm || 'github').toLowerCase();
	if (s === 'gitlab')
		return `https://${host || 'gitlab.com'}/${repo}/-/issues`;
	if (s === 'bitbucket') return `https://bitbucket.org/${repo}/issues`;
	if (s === 'forgejo')
		return `https://${host || 'codeberg.org'}/${repo}/issues`;
	return `https://github.com/${repo}/issues`;
}
export function scmIssueUrl(repo, n, scm, host) {
	const s = String(scm || 'github').toLowerCase();
	if (s === 'gitlab')
		return `https://${host || 'gitlab.com'}/${repo}/-/issues/${n}`;
	if (s === 'bitbucket') return `https://bitbucket.org/${repo}/issues/${n}`;
	if (s === 'forgejo')
		return `https://${host || 'codeberg.org'}/${repo}/issues/${n}`;
	return `https://github.com/${repo}/issues/${n}`;
}
// Effective linked bug for a PR: explicit detailBugId first, else the first
// "Closes #n" mapped to a bug id (gitlab -> gl-N, forgejo -> forgejo-N, else gh-N), or the
// first "Closes grom-N" verbatim (GROM-21: same on every SCM). Mirrors
// prLinkedBugId() in lib/scm/base.mjs for cached PRs that predate linkedBugId.
export function prLinkedIssueIdsOf(pr) {
	if (!pr) return [];
	if (Array.isArray(pr.linkedIssueIds) && pr.linkedIssueIds.length)
		return pr.linkedIssueIds.map(String);
	if (Array.isArray(pr.closesIssues) && pr.closesIssues.length)
		return pr.closesIssues.map(String);
	const raw = String(pr.body ?? pr.description ?? '');
	if (!raw) return [];
	// Same code-span rule as stripMarkdownCode in lib/scm/provider.mjs: a
	// body discussing `Closes #123` in backticks must not link gh-123.
	const body = raw
		.replace(/```[\s\S]*?(?:```|$)/g, '')
		.replace(/`[^`\n]+`/g, '');
	if (!body) return [];
	// GROM-21: `Closes grom-21` is a close-linked grom issue, same as `Closes #N`.
	const ids = [
		...body.matchAll(
			/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*#(\d+)/gi,
		),
	].map((m) => m[1]);
	for (const m of body.matchAll(
		/\b(?:closes?|closed|closing|fix(?:es|ed)?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*grom-(\d+)\b/gi,
	))
		ids.push(`grom-${m[1].toLowerCase()}`);
	return ids;
}
export function prLinkedBugIdOf(pr, scm) {
	if (!pr) return null;
	if (pr.linkedBugId) return pr.linkedBugId;
	if (pr.detailBugId) return pr.detailBugId;
	const ids = prLinkedIssueIdsOf(pr);
	if (!ids.length) return null;
	// GROM-21: a grom id is terminal — `Closes grom-21` resolves to grom-21 on every SCM.
	if (/^grom-\d+$/i.test(ids[0])) return ids[0].toLowerCase();
	const s = String(scm || 'github').toLowerCase();
	if (s === 'forgejo') return `forgejo-${ids[0]}`;
	if (s === 'gitlab') return `gl-${ids[0]}`;
	return `gh-${ids[0]}`;
}
// Linkify closing keywords + bare #n refs in already-escaped PR body HTML.
// Skips code/pre/a blocks via placeholders (same stash trick as mdToHtml).
// Inline external-link SVG (mirrors icon('external', {size:12}) in icons.js).
// Local on purpose: tests extract linkifyIssues via string slice, so it
// can't rely on the module import.
function externalIcon() {
	return `<svg class="icon icon--external" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M6.5 3.5H3.5v9h9V9.5M9 3h4v4M13 3l-5.5 5.5"/></svg>`;
}
export function linkifyIssues(html, repo, scm, host, bugRefFor) {
	if (!html || !repo) return html;
	const tags = [];
	let s = String(html).replace(
		/<(a|code|pre)\b[^>]*>[\s\S]*?<\/\1>/gi,
		(m) => {
			const i = tags.length;
			tags.push(m);
			return `\u0000LINKTAG${i}\u0000`;
		},
	);
	const issueUrl = (n) => scmIssueUrl(repo, n, scm, host);
	// Bare #n first: it inserts <a>…#n [icon]</a>, and the closing-keyword pass
	// below needs literal `keyword #n` adjacency — the inserted tag between
	// keyword and #n means it can't re-match inside its own output. The old
	// keyword-first order let the bare pass match #n inside the just-created
	// anchor (preceded by `>`), nesting anchors and doubling the icon.
	s = s.replace(
		/(^|[\s(>"'])#(\d+)\b/g,
		(_, pre, n) =>
			`${pre}<a href="${issueUrl(n)}" target="_blank" rel="noopener">#${n} ${externalIcon()}</a>`,
	);
	s = s.replace(
		/((?:clos(?:e[sd]?|ing)|fix(?:e[sd])?|fixing|resolv(?:e|es|ed|ing))\s*:?\s*)#(\d+)\b/gi,
		(_, kw, n) =>
			`${kw}<a href="${issueUrl(n)}" target="_blank" rel="noopener">#${n} ${externalIcon()}</a>`,
	);
	// GROM-21: bare `grom-21` links to the internal bug view via the app's
	// data-nav-bug delegation (same-tab SPA nav, like queue rows) — not a
	// full-page load. Display is normalized to caps (GROM-21); the href
	// carries the id for contextmenu/copy-link. Runs last: the #n passes
	// above can't match inside its output (no `#`), and it can't match
	// inside theirs (no `grom-`), so neither order nests anchors. The match
	// is strictly word chars — no escaping needed.
	s = s.replace(/\b(grom-\d+)\b/gi, (_, id) => {
		const bug = String(id).toLowerCase();
		const label = String(id).toUpperCase();
		const ref =
			typeof bugRefFor === 'function' ? bugRefFor(bug) || bug : bug;
		return `<a href="/bugs/${encodeURIComponent(ref)}" data-nav-bug="${bug}" data-nav-bug-repo="${repo}">${label} ${externalIcon()}</a>`;
	});
	s = s.replace(/\u0000LINKTAG(\d+)\u0000/g, (_, n) => tags[Number(n)] || '');
	return s;
}
// Linkify path:line refs (scan evidence, bug/PR bodies) to the in-app file
// view. Runs on already-escaped HTML — same stash trick as linkifyIssues so
// `path:line` inside a fenced block or an existing anchor never nests.
// Inline <code> spans DO link: authors backtick `path:line` refs in prose to
// name a file, and the anchor stays inside the code span.
export function linkifyFileRefs(html, repo) {
	if (!html || !repo) return html;
	const tags = [];
	let s = String(html).replace(/<(a|pre)\b[^>]*>[\s\S]*?<\/\1>/gi, (m) => {
		const i = tags.length;
		tags.push(m);
		return `\u0000FILETAG${i}\u0000`;
	});
	// extension required, optional :col ignored (overlay is line-level)
	s = s.replace(
		/(^|[\s(>"'\[`])((?:[\w.-]+\/)*[\w.-]+\.[\w]+):(\d+)(?::\d+)?\b/g,
		(_, pre, file, line) =>
			`${pre}<a href="/repos/${String(repo).split('/').map(encodeURIComponent).join('/')}/file?path=${encodeURIComponent(file)}&line=${line}" data-nav-file data-repo="${esc(repo)}" data-path="${esc(file)}" data-line="${line}">${esc(file)}:${line}</a>`,
	);
	s = s.replace(/\u0000FILETAG(\d+)\u0000/g, (_, n) => tags[Number(n)] || '');
	return s;
}
export function normalizeMergeConfigClient(v) {
	if (v == null || v === '')
		return {
			strategy: 'squash',
			blockOnChangesRequested: false,
			autoMergeRisk: 'off',
		};
	if (typeof v === 'string')
		return {
			strategy: ['squash', 'merge', 'rebase'].includes(v) ? v : 'squash',
			blockOnChangesRequested: false,
			autoMergeRisk: 'off',
		};
	if (typeof v === 'object') {
		const rawRisk =
			v.autoMergeRisk != null
				? String(v.autoMergeRisk).trim().toLowerCase()
				: 'off';
		return {
			strategy: ['squash', 'merge', 'rebase'].includes(v.strategy)
				? v.strategy
				: 'squash',
			blockOnChangesRequested: !!v.blockOnChangesRequested,
			autoMergeRisk: ['off', 'low', 'medium', 'high'].includes(rawRisk)
				? rawRisk
				: 'off',
		};
	}
	return {
		strategy: 'squash',
		blockOnChangesRequested: false,
		autoMergeRisk: 'off',
	};
}
export function mergeConfigWithDefaultsClient(baseRaw, overrideRaw) {
	const base = normalizeMergeConfigClient(baseRaw);
	if (overrideRaw == null || overrideRaw === '') return base;
	if (typeof overrideRaw === 'string') {
		if (['squash', 'merge', 'rebase'].includes(overrideRaw))
			return { ...base, strategy: overrideRaw };
		return base;
	}
	if (typeof overrideRaw === 'object' && !Array.isArray(overrideRaw)) {
		const out = { ...base };
		if (['squash', 'merge', 'rebase'].includes(overrideRaw.strategy))
			out.strategy = overrideRaw.strategy;
		if (typeof overrideRaw.blockOnChangesRequested === 'boolean')
			out.blockOnChangesRequested = overrideRaw.blockOnChangesRequested;
		if (
			overrideRaw.autoMergeRisk != null &&
			overrideRaw.autoMergeRisk !== ''
		) {
			const risk = String(overrideRaw.autoMergeRisk).trim().toLowerCase();
			if (['off', 'low', 'medium', 'high'].includes(risk))
				out.autoMergeRisk = risk;
		}
		return out;
	}
	return base;
}
export function getMergeCfg(repo) {
	try {
		const cfg = S.configData || {};
		return mergeConfigWithDefaultsClient(
			cfg.defaults?.merge,
			cfg.repos?.[repo]?.merge,
		);
	} catch {
		return normalizeMergeConfigClient(null);
	}
}
export function closeResultSummaryHtml(cr) {
	if (!cr) return '';
	const lines = [];
	const already =
		cr.detailResult?.alreadyClosed ||
		cr.githubResult?.alreadyClosed ||
		cr.gitlabResult?.alreadyClosed ||
		cr.forgejoResult?.alreadyClosed ||
		cr.mondayResult?.alreadyClosed;
	if (cr.source === 'scan')
		lines.push(
			`Scan: ${esc(cr.bugId || '')} → ${esc(cr.scanResult?.status || cr.state || 'done')}`,
		);
	else if (cr.source === 'github')
		lines.push(
			already
				? `GitHub: ${esc(cr.bugId || '')} already closed`
				: `GitHub: closed ${esc(cr.bugId || '')} in ${esc(cr.bugRepo || '')}`,
		);
	else if (cr.source === 'gitlab')
		lines.push(
			already
				? `GitLab: ${esc(cr.bugId || '')} already ${esc(cr.state || 'closed')}`
				: `GitLab: closed ${esc(cr.bugId || '')} → ${esc(cr.state || '')}`,
		);
	else if (cr.source === 'forgejo')
		lines.push(
			already
				? `Forgejo: ${esc(cr.bugId || '')} already ${esc(cr.state || 'closed')}`
				: `Forgejo: closed ${esc(cr.bugId || '')} → ${esc(cr.state || '')}`,
		);
	else if (cr.source === 'monday')
		lines.push(
			already
				? `Monday: ${esc(cr.bugId || '')} already ${esc(cr.state || 'closed')}`
				: `Monday: closed ${esc(cr.bugId || '')} → ${esc(cr.state || '')}`,
		);
	else {
		lines.push(
			already
				? `Detail: ${esc(cr.bugId || '')} already ${esc(cr.state || 'closed')}`
				: `Detail: closed ${esc(cr.bugId || '')} → ${esc(cr.state || '')}`,
		);
		for (const gr of cr.githubResults || [])
			lines.push(
				gr.ok
					? gr.alreadyClosed
						? `GitHub: #${esc(gr.iid || '')} already closed`
						: `GitHub: closed #${esc(gr.iid || '')}`
					: `GitHub #${esc(gr.iid || '')} failed: ${esc(gr.error || '')}`,
			);
	}
	if (cr.warning) lines.push(`branch: ${esc(cr.warning)}`);
	if (!lines.length) return '';
	return (
		`<div class="pr-action-summary">` +
		lines.map((l) => `<div class="pr-action-line">${l}</div>`).join('') +
		`</div>`
	);
}
export function prCommentDate(ts) {
	if (!ts) return '';
	try {
		return new Date(ts).toLocaleString('en-US', {
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
		});
	} catch {
		return '';
	}
}
// release tags: exact tag on the live commit wins over the short SHA;
// multiple tags collapse to winner +n with the full list on hover.
export function deployTagHtml(r, env) {
	r = r || {};
	const lists = r.deployedTagLists || {};
	const tags = r.deployedTags || {};
	const shas = r.deployedShas || {};
	const list =
		Array.isArray(lists[env]) && lists[env].length
			? lists[env]
			: tags[env]
				? [tags[env]]
				: [];
	if (!list.length) return esc((shas[env] || '').slice(0, 7));
	const [w, ...rest] = list;
	return (
		esc(w) +
		(rest.length
			? ` <span title="${esc(list.join(', '))}">+${rest.length}</span>`
			: '')
	);
}

export function esc(s) {
	return String(s || '').replace(
		/[&<>"']/g,
		(c) =>
			({
				'&': '&amp;',
				'<': '&lt;',
				'>': '&gt;',
				'"': '&quot;',
				"'": '&#39;',
			})[c],
	);
}
// allowlist for URLs interpolated into href/src: esc() stops breaking out
// of the attribute but javascript:/data:/vbscript: still run in href/src.
// same rule as mdToHtml links/images — http(s) + internal attachment paths.
export function safeAttachmentUrl(u) {
	const raw = String(u || '').trim();
	if (!raw) return '';
	const chk = raw.replace(/^[\s\u0000-\u001F]+/, '');
	if (/^https?:\/\//i.test(chk)) return raw;
	if (/^\/api\/issues\//.test(chk)) return raw;
	return '';
}
export function renderConflictPreview(text, opts = {}) {
	let conflictIdx = 0;
	let inConflict = false;
	let side = null;
	const prefix = opts.prefix || 'conflict';
	const baseCls = 'conflict-code';
	return text
		.split('\n')
		.map((l) => {
			const e = esc(l);
			// handle optional leading +/-/space before markers (merge-tree prefixes markers with + in some views)
			const trimmedStart = l.trimStart();
			const core = trimmedStart.replace(/^[+\-]/, '').trimStart();
			if (core.startsWith('<<<<<<<')) {
				inConflict = true;
				side = 'our';
				const id = `${prefix}-${conflictIdx++}`;
				return `<div id="${id}" data-conflict-start="${conflictIdx - 1}" class="${baseCls} conflict-side--start">${e}</div>`;
			}
			if (core.startsWith('=======')) {
				side = 'their';
				return `<div class="${baseCls} conflict-side--mid">${e}</div>`;
			}
			if (core.startsWith('>>>>>>>')) {
				const out = `<div class="${baseCls} conflict-side--end">${e}</div>`;
				inConflict = false;
				side = null;
				return out;
			}
			if (l.startsWith('@@'))
				return `<div class="${baseCls} conflict-side--hunk">${e}</div>`;
			if (inConflict) {
				if (side === 'our')
					return `<div class="${baseCls} conflict-side--our">${e}</div>`;
				if (side === 'their')
					return `<div class="${baseCls} conflict-side--their">${e}</div>`;
			}
			return `<div class="${baseCls} conflict-side--ctx">${e}</div>`;
		})
		.join('');
}
export function mdToHtml(md) {
	if (!md) return '';
	// extract code blocks first
	const blocks = [];
	let text = String(md).replace(
		/```(\w*)\n([\s\S]*?)```/g,
		(_, lang, code) => {
			const idx = blocks.length;
			blocks.push(
				`<pre><code class="language-${esc(lang)}">${esc(code.trim())}</code></pre>`,
			);
			return `\u0000BLOCK${idx}\u0000`;
		},
	);
	// escape remaining html
	text = esc(text);
	// inline code `...`
	text = text.replace(/`([^`]+?)`/g, (_, c) => `<code>${c}</code>`);
	// images ![alt](url) — allow http(s) and internal /api/issues/... relative (attachments)
	text = text.replace(/!\[([^\]]*)\]\(([^\)]+)\)/g, (_, alt, u) => {
		const raw = String(u).trim();
		// undo &amp; from esc for the check, but keep escaped for output
		const dec = raw.replace(/&amp;/g, '&');
		const safe = /^https?:\/\//i.test(dec) || /^\/api\/issues\//.test(dec);
		if (!safe) return `${alt} (${u})`;
		return `<img src="${u}" alt="${alt}">`;
	});
	// links [text](url) — http(s) only: javascript:/data: URLs from PR bodies would run
	// in the dashboard origin (XSS). Anything else renders as plain text.
	const safeLink = (_, t, u) =>
		/^https?:\/\//i.test(u) || /^\/api\/issues\//.test(u)
			? `<a href="${u}" target="_blank" rel="noopener">${t}</a>`
			: `${t} (${u})`;
	text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\)]+)\)/g, safeLink);
	text = text.replace(/\[([^\]]+)\]\(([^\)]+)\)/g, safeLink);
	// stash generated links/code: _ and * inside URLs (org_72f0ad82-…) or code spans
	// must not pair with emphasis markers in the prose (unclosed <em> italicizes the page)
	const tags = [];
	text = text.replace(/<(a|code|img)\b[^>]*>(?:[\s\S]*?<\/\1>)?/g, (m) => {
		const ti = tags.length;
		tags.push(m);
		return `\u0000TAG${ti}\u0000`;
	});
	// bold **text** and __text__
	text = text.replace(/\*\*([^\*]+?)\*\*/g, '<strong>$1</strong>');
	text = text.replace(/__([^_]+?)__/g, '<strong>$1</strong>');
	// italic *text* and _text_ (avoid catching bold)
	text = text.replace(/(?<!\*)\*([^\*\n]+?)\*(?!\*)/g, '<em>$1</em>');
	text = text.replace(/(?<!_)_(?!_)([^_\n]+?)_(?!_)/g, '<em>$1</em>');
	text = text.replace(
		/\u0000TAG(\d+)\u0000/g,
		(_, n) => tags[Number(n)] || '',
	);
	// headings
	text = text.replace(/^######\s+(.*)$/gm, '<h3>$1</h3>');
	text = text.replace(/^#####\s+(.*)$/gm, '<h3>$1</h3>');
	text = text.replace(/^####\s+(.*)$/gm, '<h3>$1</h3>');
	text = text.replace(/^###\s+(.*)$/gm, '<h3>$1</h3>');
	text = text.replace(/^##\s+(.*)$/gm, '<h2>$1</h2>');
	text = text.replace(/^#\s+(.*)$/gm, '<h1>$1</h1>');
	// blockquote
	text = text.replace(/^&gt;\s?(.*)$/gm, '<blockquote>$1</blockquote>');
	// hr
	text = text.replace(/^\s*---+\s*$/gm, '<hr>');
	// unordered lists (group consecutive lines starting with - or * or •)
	text = text.replace(/(?:^[-*•]\s+.*\n?)+/gm, (m) => {
		const items = m
			.trim()
			.split('\n')
			.map((l) => l.replace(/^[-*•]\s+/, '').trim())
			.filter(Boolean);
		return '<ul>' + items.map((i) => `<li>${i}</li>`).join('') + '</ul>';
	});
	// ordered lists (1. 2. )
	text = text.replace(/(?:^\d+\.\s+.*\n?)+/gm, (m) => {
		const items = m
			.trim()
			.split('\n')
			.map((l) => l.replace(/^\d+\.\s+/, '').trim())
			.filter(Boolean);
		return '<ol>' + items.map((i) => `<li>${i}</li>`).join('') + '</ol>';
	});
	// paragraphs: split by double newline, wrap loose text
	const parts = text
		.split(/\n{2,}/)
		.map((p) => {
			const t = p.trim();
			if (!t) return '';
			if (/^\u0000BLOCK\d+\u0000$/.test(t)) return t;
			if (/^<(h[1-3]|ul|ol|pre|blockquote|hr)/.test(t)) return t;
			// single line blockquote already handled, but keep as p otherwise
			// replace single newlines with <br> inside paragraphs
			const inner = t.replace(/\n/g, '<br>');
			return `<p>${inner}</p>`;
		})
		.join('\n');
	text = parts;
	// restore code blocks
	text = text.replace(
		/\u0000BLOCK(\d+)\u0000/g,
		(_, n) => blocks[Number(n)] || '',
	);
	// merge consecutive blockquotes (optional, keep simple)
	text = text.replace(/<\/blockquote>\n<blockquote>/g, '<br>');
	return text;
}
export function stripAnsi(str) {
	if (!str) return '';
	const ESC = String.fromCharCode(27);
	return String(str)
		.replace(new RegExp(ESC + '\\[[0-9;?]*[A-Za-z]', 'g'), '')
		.replace(new RegExp(ESC + '\\][^\\x07]*\\x07', 'g'), '')
		.replace(new RegExp(ESC + '\\(B', 'g'), '')
		.replace(/\r/g, '');
}
export function ansiToHtml(str) {
	if (!str) return '';
	const ESC = String.fromCharCode(27);
	// escape html first, then turn ansi into spans
	let s = String(str).replace(
		/[&<>"']/g,
		(c) =>
			({
				'&': '&amp;',
				'<': '&lt;',
				'>': '&gt;',
				'"': '&quot;',
				"'": '&#39;',
			})[c],
	);
	// normalize line endings and handle \r (carriage return) overwrites per line before parsing
	s = s.replace(/\r\n/g, '\n');
	s = s
		.split('\n')
		.map((line) => {
			const idx = line.lastIndexOf('\r');
			return idx !== -1 ? line.slice(idx + 1) : line;
		})
		.join('\n');
	const colors = {
		30: '#374151',
		31: '#DC2626',
		32: '#059669',
		33: '#D97706',
		34: '#2563EB',
		35: '#7C3AED',
		36: '#0891B2',
		37: '#F3F4F6',
		90: '#9CA3AF',
		91: '#F87171',
		92: '#34D399',
		93: '#FBBF24',
		94: '#60A5FA',
		95: '#A78BFA',
		96: '#22D3EE',
		97: '#FFFFFF',
	};
	const bgColors = {
		40: '#111111',
		41: '#FEF2F2',
		42: '#ECFDF5',
		43: '#FFFBEB',
		44: '#EFF6FF',
		45: '#F5F3FF',
		46: '#ECFEFF',
		47: '#F9FAFB',
		100: '#1F2937',
		101: '#FECACA',
		102: '#A7F3D0',
		103: '#FDE68A',
		104: '#BFDBFE',
		105: '#DDD6FE',
		106: '#A5F3FC',
		107: '#FFFFFF',
	};
	let open = false;
	let cur = {
		fg: null,
		bg: null,
		bold: false,
		italic: false,
		underline: false,
	};
	const openTag = () => {
		const styles = [];
		if (cur.fg) styles.push('color:' + cur.fg);
		if (cur.bg) styles.push('background:' + cur.bg);
		if (cur.bold) styles.push('font-weight:700');
		if (cur.italic) styles.push('font-style:italic');
		if (cur.underline) styles.push('text-decoration:underline');
		if (!styles.length) return '';
		open = true;
		return '<span class="ansi-span" style="' + styles.join(';') + '">';
	};
	const closeTag = () => {
		if (!open) return '';
		open = false;
		return '</span>';
	};
	const re = new RegExp(ESC + '\\[([0-9;]*)m', 'g');
	let result = '';
	let last = 0;
	let m;
	while ((m = re.exec(s)) !== null) {
		result += s.slice(last, m.index);
		result += closeTag();
		let codes = (m[1] || '')
			.split(';')
			.filter((s) => s !== '')
			.map((n) => parseInt(n, 10));
		if (codes.length === 0) codes = [0];
		for (let i = 0; i < codes.length; i++) {
			const c = codes[i];
			if (c === 0) {
				cur = {
					fg: null,
					bg: null,
					bold: false,
					italic: false,
					underline: false,
				};
			} else if (c === 1) cur.bold = true;
			else if (c === 3) cur.italic = true;
			else if (c === 4) cur.underline = true;
			else if (c === 22) cur.bold = false;
			else if (c === 23) cur.italic = false;
			else if (c === 24) cur.underline = false;
			else if (c === 39) cur.fg = null;
			else if (c === 49) cur.bg = null;
			else if (colors[c]) cur.fg = colors[c];
			else if (bgColors[c]) cur.bg = bgColors[c];
			else if (c === 38 || c === 48) {
				const isFg = c === 38;
				const nxt = codes[i + 1];
				if (nxt === 5 && typeof codes[i + 2] === 'number') {
					const n = codes[i + 2];
					const pal = [
						'#000000',
						'#DC2626',
						'#059669',
						'#D97706',
						'#2563EB',
						'#7C3AED',
						'#0891B2',
						'#D1D5DB',
						'#6B7280',
						'#F87171',
						'#34D399',
						'#FBBF24',
						'#60A5FA',
						'#A78BFA',
						'#22D3EE',
						'#FFFFFF',
					];
					const col =
						n < 16
							? pal[n]
							: `hsl(0,0%,${Math.round((n / 255) * 100)}%)`;
					if (isFg) cur.fg = col;
					else cur.bg = col;
					i += 2;
				} else if (
					nxt === 2 &&
					typeof codes[i + 3] === 'number' &&
					typeof codes[i + 4] === 'number'
				) {
					const col = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
					if (isFg) cur.fg = col;
					else cur.bg = col;
					i += 4;
				}
			}
		}
		result += openTag();
		last = re.lastIndex;
	}
	result += s.slice(last);
	result += closeTag();
	// strip any remaining ANSI sequences (cursor, erase, etc) that were not SGR
	result = result.replace(new RegExp(ESC + '\\[[0-9;?]*[A-Za-z]', 'g'), '');
	result = result.replace(new RegExp(ESC + '\\][^\\x07]*\\x07', 'g'), '');
	result = result.replace(new RegExp(ESC + '\\(B', 'g'), '');
	return result;
}

// grom-54 (display refresh grom-81): canonical issue references (KEY-TT-N,
// e.g. GROM-GR-81). Client mirror of lib/repo-keys.mjs — the overview carries
// `key` per repo (built server-side over the full tracked set, collision
// fallback included), so the dashboard never derives keys itself.
export function repoKeyOf(repo) {
	if (!repo || !S.overview?.repos) return null;
	const r = S.overview.repos.find((x) => x.repo === repo);
	return r?.key || null;
}

export function keyedBugRef(bugId, repo) {
	const s = String(bugId || '');
	if (s.startsWith('bug_')) return null; // detail ids are already globally unique
	if (/^scan-/i.test(s)) return null; // scan ids stay bare — ephemeral, always shown in per-repo context
	const key = repoKeyOf(repo);
	if (!key) return null;
	let tag = null;
	if (/^gh-/i.test(s)) tag = 'GH';
	else if (/^gl-/i.test(s)) tag = 'GL';
	else if (/^forgejo-/i.test(s)) tag = 'FJ';
	else if (/^monday-/i.test(s)) tag = 'MO';
	else if (/^grom-/i.test(s)) tag = 'GR';
	if (!tag) return null;
	return `${key}-${tag}-${s.slice(s.indexOf('-') + 1)}`;
}

// keyed when the repo has a key, qualified owner/repo#id otherwise, raw id
// for detail and scan bugs — the string to paste into commits, chat, and agent prompts
export function canonicalBugRef(bugId, repo) {
	const keyed = keyedBugRef(bugId, repo);
	if (keyed) return keyed;
	const s = String(bugId || '');
	if (s.startsWith('bug_') || /^scan-/i.test(s) || !repo) return s;
	return `${repo}#${s}`;
}

// Client mirror of lib/repo-keys.mjs#parseKeyedId for URL decoding: keyed
// (`GROM-GR-119`), qualified (`owner/repo#gh-12`), detail (`bug_*`) and
// legacy bare (`gh-12`) forms all resolve back to their bare id + repo pin.
export function parseBugRef(input) {
	const s = String(input || '').trim();
	const raw = s;
	if (!s) return { kind: 'unknown', raw, bareId: s };
	if (s.startsWith('bug_')) return { kind: 'detail', raw, bareId: s };
	const q = s.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(.+)$/);
	if (q) {
		const rest = parseBugRef(q[2]);
		if (rest.kind === 'bare' || rest.kind === 'detail')
			return { ...rest, kind: 'qualified', repo: q[1], raw };
		return { kind: 'unknown', raw, bareId: s };
	}
	const k = s.match(
		/^([A-Za-z0-9]{2,5})-(gh|gr|g|fj|gl|mo|scan)-([A-Za-z0-9_.-]+)$/i,
	);
	if (k) {
		const tag = k[2].toLowerCase() === 'g' ? 'gr' : k[2].toLowerCase();
		const bareId =
			tag === 'gh'
				? `gh-${k[3]}`
				: tag === 'gr'
					? `grom-${k[3]}`
					: tag === 'fj'
						? `forgejo-${k[3]}`
						: tag === 'gl'
							? `gl-${k[3]}`
							: tag === 'mo'
								? `monday-${k[3]}`
								: `scan-${k[3]}`;
		return {
			kind: 'keyed',
			raw,
			key: k[1].toUpperCase(),
			sourceTag: tag,
			bareId,
		};
	}
	if (/^(?:gh|forgejo|gl|grom|monday|scan)-/i.test(s))
		return { kind: 'bare', raw, bareId: s };
	return { kind: 'unknown', raw, bareId: s };
}

// Shared list-head pattern (queue + PRs): title, sort control,
// filter button. Controls differ per view; order, classes and
// aria shapes stay identical so both lists read as one surface.
export function listHeadHtml({
	title,
	sortLabel,
	sortControl,
	filterId,
	filterLabel,
	filterActive,
	actions = '',
}) {
	const activeNote = filterActive ? `, ${filterActive} active` : '';
	return `<div class="list-head"><span class="filter-label">${esc(title)}</span><div class="list-head-right"><span class="list-sort-label">${esc(sortLabel)}</span>${sortControl}<button class="btn btn--filter" id="${esc(filterId)}" aria-label="Show filters${activeNote}">${esc(filterLabel)}${filterActive ? ` (${filterActive})` : ''}</button>${actions}</div></div>`;
}
