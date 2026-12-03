// pr-detail.js — PR detail view (diff, conflicts, merge/deploy/actions) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { scheduleDockUpdate } from './bottom-dock.js';
import { icon } from './icons.js';
import {
	esc,
	fmtAge,
	fmtDate,
	prCommentDate,
	badge,
	ciDot,
	scmLabel,
	getRepoScmHost,
	scmPrUrl,
	scmRepoUrl,
	scmIssueUrl,
	scmPrFilesUrl,
	prLinkedIssueIdsOf,
	prLinkedBugIdOf,
	linkifyIssues,
	linkifyFileRefs,
	normalizeMergeConfigClient,
	getMergeCfg,
	closeResultSummaryHtml,
	mdToHtml,
	ansiToHtml,
	stripAnsi,
	renderConflictPreview,
} from './utils.js';
import { fetchPrComments } from './api.js';
import {
	renderDiff,
	renderDiffLines,
	expandDiffFile,
	expandDiffFilePartial,
	collapseDiffFile,
	EXPAND_STEP_LINES,
	markConflictedFiles,
	countDiffStats,
} from './diff.js';
export { renderDiff, renderDiffLines };
import { pushUrl, replaceUrl } from './router.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import { openShortcutOverlay, prShortcutRows } from './queue.js';
import {
	load,
	markPrSettled,
	markBugClosed,
	isBugClosed,
	markDeployed,
	isDeployed,
	prunePrFromOverview,
	pruneBugFromOverview,
	isPrSettled,
	recordPrMergeFailure,
	getPrMergeFailure,
	clearPrMergeFailure,
	markAutoMergeQueued,
	unmarkAutoMergeQueued,
	isAutoMergeQueued,
	isPrMergePending,
} from './overview-store.js';
import { trackBackgroundTask } from './tasks.js';
import { isPrAutofixing, refreshAutofixRunning } from './autofix.js';
import {
	ensureBranches,
	markBranchHasOpenPr,
	branchHasMergedPr,
} from './branches.js';
import { openDrawer, closeDrawer, modalHeaderHtml } from './modal-drawer.js';
import {
	attachQuickDeploy,
	attachQuickMerge,
	attachQuickClosePr,
	attachQuickCloseBug,
} from './quick-actions.js';

// GROM-15: every PR-detail interval lives here so nav teardown (app.js) can't
// drift from what renderPR arms — a missing key keeps a stale closure ticking
// and painting PR detail over whatever view the user moved to.
export function clearPrDetailPolls() {
	for (const k of [
		'_prAutofixPoll',
		'_prPrPoll',
		'_prChecksPoll',
		'_prChecksPrPoll',
		'_prCiPoll',
	])
		if (window[k]) {
			clearInterval(window[k]);
			window[k] = null;
		}
}

// GROM-15: paint gate for poll callbacks. load() is async — navigating during it
// must not let renderPR() replace the view the user is now on.
function shouldRenderPr(repo, prNum) {
	return (
		S.view === 'pr' &&
		S.selectedRepo === repo &&
		String(S.selectedPR) === String(prNum)
	);
}

// start-failure stash: a failed autofix POST must survive the render()
// repaint in the catch block, so the message rides the next render instead
// of a post-hoc DOM patch (which render() would wipe). keyed by repo:pr
// + repair kind, TTL'd, cleared on retry and on successful start.
function prStartFailCard(repo, prNum, kind) {
	try {
		const f = window._prStartFail;
		if (!f || f.kind !== kind || f.key !== `${repo}:${prNum}`) return '';
		if (Date.now() - f.at > 120000) return '';
		return `<div class="mergefail-wrap" data-autofix-fail="1"><span class="step-num step-num--warn" role="img" aria-label="Autofix failed">${icon('warning')}</span><div class="conflict-main"><div class="mergefail-title">Autofix failed to start</div><div class="mergefail-err">${esc(f.msg)}</div></div></div>`;
	} catch {
		return '';
	}
}
// one cure, one voice: the conflict repair and the failing-checks repair are
// mutually exclusive cards (checks stands down while CONFLICTING, below), so
// both buttons read `Autofix PR` — the surrounding card names the diagnosis.
// `starting…` is the in-flight POST; `Autofixing…` is the confirmed run.
function prAutofixBusyLabel(repo, prNum, pr, startingFlag) {
	try {
		if (window[startingFlag] === `${repo}:${prNum}`) return 'starting…';
		if (isPrAutofixing({ ...pr, repo, number: prNum }))
			return 'Autofixing…';
	} catch {}
	return null;
}
export async function renderPR() {
	if (window._renderingPR) return;
	window._renderingPR = true;
	try {
		const repo = S.selectedRepo;
		const prNum = S.selectedPR;
		let repoState = S.overview?.repos.find((r) => r.repo === repo);
		let pr = repoState?.openPRs.find(
			(p) => String(p.number) === String(prNum),
		);
		if (!pr) {
			// PR may be merged and no longer in open list — fetch directly
			try {
				const r = await fetch(`/api/prs/${repo}/${prNum}`);
				if (r.ok) {
					const fresh = await r.json();
					// normalize already done server-side, but ensure fields
					pr = fresh;
					// create a synthetic repoState if missing (for merged PRs)
					if (!repoState)
						repoState = { repo, deployedSha: null, lastRun: null };
				}
			} catch {}
		}
		if (!pr) {
			$app.innerHTML = `<div class="pr-detail__empty"><div class="meta">PR not found</div><button class="btn" id="backBtn" aria-label="Back to PR list">← <span class="btn-label">PRs</span></button></div>`;
			scheduleDockUpdate();
			document
				.getElementById('backBtn')
				?.addEventListener('click', () => {
					S.view = 'prs';
					pushUrl();
					render();
				});
			return;
		}
		// ensure repoState exists for merged PRs that are no longer in S.overview
		if (!repoState)
			repoState = S.overview?.repos.find((r) => r.repo === repo) || {
				repo,
				deployedSha: null,
				lastRun: null,
				openPRs: [],
			};
		const _sh = getRepoScmHost(repo);
		const _scm = repoState.scm || _sh.scm || 'github';
		const _host = repoState.host || _sh.host || null;
		const _prUrl = scmPrUrl(repo, prNum, _scm, _host);
		const _hostLabel = scmLabel(_scm);
		const _linkedBug = prLinkedBugIdOf(pr, _scm);
		const _linkedIssues = prLinkedIssueIdsOf(pr);
		let h = '';
		h += `<div class="pr-detail__header"><div class="pr-detail__header-main">`;
		h += `<div class="pr-detail__header-meta"><button type="button" class="pr-detail__repo-pill" id="prRepoBtn" aria-label="Open repo ${esc(repo)}"><span class="pr-detail__repo-dot"></span>${esc(repo)}</button><span class="pr-detail__branch-meta" title="Worktree ${esc(repo.split('/')[1])}/${esc(String(_linkedBug || pr.number))} — created on demand">${esc(pr.headRefName || '')} → ${esc(pr.baseRefName || 'main')}${(() => {
			if (!_linkedIssues.length) return '';
			return (
				' · ' +
				_linkedIssues
					.map(
						(n) =>
							`<a class="pr__link" href="${esc(scmIssueUrl(repo, n, _scm, _host))}" target="_blank">Closes #${esc(n)} ↗</a>`,
					)
					.join(' ')
			);
		})()}</span>${(() => {
			const _lb = _linkedBug;
			if (!_lb) return '';
			const bug =
				(S.overview?.queue || []).find((b) => b.id === _lb) ||
				(S.overview?.repos || [])
					.flatMap((r) => r.pendingBugs || [])
					.find((b) => b.id === _lb);
			let badgeHtml = '';
			if (bug) {
				const p = bug.priority || 'none';
				const sec = !!bug.isSecurityVulnerability;
				let bcls = 'prio-tag prio-tag--none',
					label = '';
				if (p === 'P1') {
					bcls = 'prio-tag prio-tag--p1';
					label = 'P1' + (sec ? ' · SECURITY' : '');
				} else if (p === 'P2') {
					bcls = 'prio-tag prio-tag--p2';
					label = 'P2' + (sec ? ' · SEC' : '');
				} else if (p === 'P3') {
					bcls = 'prio-tag prio-tag--p3';
					label = 'P3';
				} else {
					label = 'none' + (sec ? ' · SEC' : '');
				}
				if (bug.source === 'scan' && bug.category)
					label = bug.category + (sec ? ' · SEC' : '');
				badgeHtml = `<span class="${bcls} prio-tag--sm">${esc(label)}</span>`;
			} else {
				badgeHtml = `<span class="pr-detail__linked-badge">linked</span>`;
			}
			return (
				badgeHtml +
				`<a class="pr__link" href="${esc(_prUrl)}" target="_blank">${esc(_lb)} ↗</a>`
			);
		})()}</div><div class="pr-detail__title">${esc(pr.title)}</div></div></div>`;
		h += `</div></div>`;
		const isMerged = String(pr.state || 'OPEN').toUpperCase() === 'MERGED';
		const isDraft = !!pr.isDraft;
		const ciOk = pr.ci === 'pass' || pr.ci === 'unknown';
		const _mergeCfg = getMergeCfg(repo);
		const _blockedByReview =
			_mergeCfg.blockOnChangesRequested &&
			String(pr.reviewDecision || '').toUpperCase() ===
				'CHANGES_REQUESTED';
		const canMerge =
			!isMerged &&
			!isDraft &&
			pr.mergeable !== 'CONFLICTING' &&
			!_blockedByReview;
		// a background merge dispatched from a hold-to-confirm is in flight —
		// keep the rail merge disabled and the rail on "merging" until the
		// server reports the PR merged
		const mergePending = !isMerged && isPrMergePending(repo, prNum);
		const mergeBtnClass = `btn merge-btn${
			mergePending
				? ' is-blocked'
				: canMerge
					? ' is-ready'
					: ' is-blocked'
		}`;
		const mergeBtnLabel = mergePending ? 'Merging…' : 'Merge';
		const mergeBtnDisabled = mergePending || !canMerge;
		// action toolbar under the title — mirrors the bug toolbar (view link,
		// lifecycle actions). the commit lives in the rail stepper only.
		const _tbState =
			String(pr.state || 'OPEN').toUpperCase() === 'DECLINED'
				? 'CLOSED'
				: String(pr.state || 'OPEN').toUpperCase();
		const _tbCloseLabel = _scm === 'bitbucket' ? 'Decline' : 'Close';
		if (isMerged) {
			h += `<div class="pr-detail__toolbar"><div class="toolbar-nav"><button class="btn" id="backBtn" aria-label="Back to PR list">← <span class="btn-label">PRs</span></button><a class="btn pr-detail__toolbar-push" href="${esc(_prUrl)}" target="_blank">View<span class="btn-long"> on ${_hostLabel}</span> ↗</a></div><div class="toolbar-actions"><span class="pr-detail__toolbar-meta">merged</span></div></div>`;
		} else if (_tbState === 'CLOSED') {
			h += `<div class="pr-detail__toolbar"><div class="toolbar-nav"><button class="btn" id="backBtn" aria-label="Back to PR list">← <span class="btn-label">PRs</span></button><a class="btn pr-detail__toolbar-push" href="${esc(_prUrl)}" target="_blank">View<span class="btn-long"> on ${_hostLabel}</span> ↗</a></div><div class="toolbar-actions"><button class="btn primary" id="reopenBtnTop">Reopen</button></div></div>`;
		} else {
			h += `<div class="pr-detail__toolbar"><div class="toolbar-nav"><button class="btn" id="backBtn" aria-label="Back to PR list">← <span class="btn-label">PRs</span></button><a class="btn pr-detail__toolbar-push" href="${esc(_prUrl)}" target="_blank">View<span class="btn-long"> on ${_hostLabel}</span> ↗</a></div><div class="toolbar-actions"><button class="btn btn--danger-secondary" id="closeBtnTop" title="Close this PR (shortcut: c)" ${mergePending ? 'disabled' : ''}>${_tbCloseLabel}</button><button class="btn" id="reviewBtnTop" ${mergePending ? 'disabled' : ''}>Request changes</button></div></div>`;
		}
		// build description card for left column (alongside rail, below header)
		let descHtml = '';
		if (pr.body) {
			const isLong = pr.body.length > 1800;
			const previewId = 'pr-body-' + pr.number;
			descHtml =
				`<div class="pr-detail__desc-card">` +
				`<div class="pr-detail__desc-head">` +
				`<span class="filter-label">Description</span>` +
				`<span class="pr-detail__desc-actions">` +
				`<a class="pr-detail__raw-link" href="${esc(_prUrl)}" target="_blank">View raw on ${_hostLabel} ↗</a>` +
				`</span>` +
				`</div>` +
				`<div id="${previewId}" class="desc-preview${isLong ? ' is-long' : ''}"><div class="markdown">${linkifyFileRefs(linkifyIssues(mdToHtml(pr.body), repo, _scm, _host), repo)}</div></div>` +
				(isLong
					? `<div class="desc-more"><button class="btn btn--clear" data-pr-body-toggle="${previewId}">Show more</button></div>`
					: '') +
				`</div>`;
		}
		const timelineHtml = `<details class="pr-timeline" id="prTimeline"><summary class="pr-timeline-head"><span class="filter-label">Conversation</span><span class="pr__muted-text" id="prTimelineCount">loading…</span><span class="pr-detail__desc-actions"><span class="pr-detail__raw-link">read-only</span></span></summary><div class="pr-timeline-body" id="prTimelineBody"><div class="pr__loading-row" role="status"><span class="spinner pr__spinner"></span><span>Loading conversation…</span></div></div></details>`;
		const _cacheKey = `${repo}:${prNum}`;
		const _cached = window._diffCache && window._diffCache[_cacheKey];
		const _cachedHtml = _cached
			? renderDiff(
					_cached.text,
					_cached.conflicted,
					diffFilesOpts(repo, prNum),
				)
			: null;
		// The header counts are real stats, not placeholders (GH #116): fill
		// from cache when available, otherwise update once the diff arrives.
		const _cachedStats = _cached ? countDiffStats(_cached.text) : null;
		const _statFiles = _cachedStats
			? `${_cachedStats.files} file${_cachedStats.files === 1 ? '' : 's'}`
			: '…';
		const _statAdds = _cachedStats ? `+${_cachedStats.adds}` : '…';
		const _statDels = _cachedStats ? `-${_cachedStats.dels}` : '…';
		const _wrapNowrap = getDiffWrapMode() === 'nowrap';
		h += `<div class="split split--padded"><div class="diff-pane">${descHtml}${timelineHtml}<div class="diff-card${descHtml ? ' is-spaced' : ''}"><div class="diff-head"><div class="queue-controls-actions"><span class="pr-detail__section-label">Diff</span><span class="pr__muted-text" id="diffFileCount">${_statFiles}</span><span class="pr__pill--success" id="diffAddCount">${_statAdds}</span><span class="pr__pill--danger" id="diffDelCount">${_statDels}</span><span class="diff-conflict-cluster"><span class="pr__pill--danger is-hidden" id="diffConflictCount" role="status"></span><button class="btn btn--clear is-hidden" id="diffConflictJump">Next conflict</button><button class="btn btn--clear is-hidden" id="diffConflictPrev">Previous conflict</button></span><button class="btn btn--clear is-hidden" id="diffExpandAll">Expand all</button><span class="sr-only" role="status" id="diffConflictLive"></span><span class="sr-only" role="status" id="diffBulkLive"></span></div><div class="diff-wrap-toggle"><span class="pr-detail__section-label">Wrap</span><label class="switch" title="Wrap long lines (off = sideways scroll, keeps lines aligned)"><input type="checkbox" id="diffWrapToggle" aria-label="Wrap long diff lines (off means sideways scroll)"${_wrapNowrap ? '' : ' checked'}><span class="switch-slider"></span></label></div></div><div class="diff-file-index is-hidden" id="diffFileIndex" role="navigation" aria-label="Files in this diff"></div><div class="pr-detail__diff-wrap diff-wrap${_wrapNowrap ? ' is-nowrap' : ''}" id="diffWrap" data-loaded="${_cachedHtml ? '1' : ''}">${_cachedHtml ? _cachedHtml : `<div class="pr__loading-row" role="status"><span class="spinner pr__spinner"></span><span>Loading diff…</span></div>`}</div></div></div>`;
		h += `<div class="right-rail">`;
		{
			const _riskHead = pr.headRefName || pr.branch || '';
			const _isScanRisk =
				String(_riskHead).includes('scan-') ||
				!!pr.riskSource ||
				!!pr.risk;
			const _risk = pr.risk ? String(pr.risk).toLowerCase() : '';
			if (
				_isScanRisk &&
				_risk &&
				['low', 'medium', 'high'].includes(_risk)
			) {
				const _riskLabel =
					_risk.charAt(0).toUpperCase() + _risk.slice(1);
				const _riskReason =
					pr.riskReason ||
					(Array.isArray(pr.riskFactors)
						? pr.riskFactors.join(' · ')
						: '');
				const _riskCls = `risk-card risk-card--${_risk}`;
				const _riskSource = pr.riskSource
					? `via ${esc(pr.riskSource)}`
					: '';
				const _factors =
					Array.isArray(pr.riskFactors) && pr.riskFactors.length
						? `<div class="risk-factors">${pr.riskFactors.map((f) => `<span class="risk-factor">${esc(f)}</span>`).join('')}</div>`
						: '';
				h += `<div class="${_riskCls}"><div class="risk-card-head"><span class="filter-label">Risk assessment</span><span class="pill pill--risk pill--risk-${_risk}">${esc(_riskLabel)}</span></div>${_riskReason ? `<div class="mini-card-note">${esc(_riskReason)}${_riskSource ? ` · ${esc(_riskSource)}` : ''}</div>` : ''}${_factors}</div>`;
			}
		}
		// Checks + Deploy moved to rail (diff-first, per mockup — no deploy command here, modal only)
		// Surface CI failures explicitly so user doesn't need to open GitHub
		{
			const rollup = pr.statusCheckRollup || [];
			const isFail = pr.ci === 'fail';
			const isPending = pr.ci === 'pending';
			const cardCls =
				'check-card' +
				(isFail ? ' is-fail' : isPending ? ' is-pending' : '') +
				(pr.mergeable === 'CONFLICTING' ? ' is-dim' : '');
			const failCount = rollup.filter((c) => {
				const v = (c.conclusion || c.state || '').toUpperCase();
				return v === 'FAILURE' || v === 'FAILED' || v === 'ERROR';
			}).length;
			const headerText = !rollup.length
				? 'Checks'
				: isFail
					? `Checks \u00b7 ${failCount} failing`
					: isPending
						? 'Checks \u00b7 pending'
						: `Checks \u00b7 ${rollup.length} passing`;
			h += `<div class="${cardCls}"><div class="check-card-head">${esc(headerText)}${isFail ? `<span class="check-flag check-flag--fail">fail</span>` : isPending ? `<span class="check-flag check-flag--pending">pending</span>` : ''}${rollup.length ? `<span class="check-ci">${esc(pr.ci || 'unknown')}</span>` : ''}</div>`;
			// folded to the header row while conflicted: dimmed and
			// unactionable, the conflict card below owns the repair.
			// the header already carries the ci verdict.
			const _checksFolded = pr.mergeable === 'CONFLICTING';
			if (!_checksFolded && !rollup.length) {
				h += `<div class="check-empty">None reported by ${_hostLabel}</div>`;
			} else if (!_checksFolded) {
				const orderForCheck = (c) => {
					const s = (c.conclusion || c.state || '').toUpperCase();
					if (s === 'FAILURE' || s === 'FAILED' || s === 'ERROR')
						return 0;
					if (
						s === 'PENDING' ||
						s === 'IN_PROGRESS' ||
						s === 'QUEUED' ||
						s === 'WAITING' ||
						s === 'ACTION_REQUIRED'
					)
						return 1;
					if (s === 'SUCCESS' || s === 'SKIPPED' || s === 'NEUTRAL')
						return 2;
					return 1;
				};
				const sorted = [...rollup].sort(
					(a, b) =>
						orderForCheck(a) - orderForCheck(b) ||
						(a.name || '').localeCompare(b.name || ''),
				);
				const toShow = sorted.slice(0, 8);
				for (const chk of toShow) {
					const raw = (
						chk.conclusion ||
						chk.state ||
						''
					).toUpperCase();
					const isChkFail =
						raw === 'FAILURE' ||
						raw === 'FAILED' ||
						raw === 'ERROR';
					const isChkPending =
						raw === 'PENDING' ||
						raw === 'IN_PROGRESS' ||
						raw === 'QUEUED' ||
						raw === 'WAITING' ||
						raw === 'ACTION_REQUIRED';
					const isChkPass =
						raw === 'SUCCESS' ||
						raw === 'SKIPPED' ||
						raw === 'NEUTRAL';
					const stateGlyph = isChkFail
						? icon('x')
						: isChkPending
							? icon('dot')
							: isChkPass
								? icon('check')
								: icon('dot');
					const rowCls =
						'pr-check-row' + (isChkFail ? ' is-fail' : ' is-pass');
					const iconCls =
						'pr-check-icon' +
						(isChkFail
							? ' pr-check-icon--fail'
							: isChkPending
								? ' pr-check-icon--pending'
								: isChkPass
									? ' pr-check-icon--ok'
									: '');
					const name = esc(chk.name || chk.workflowName || 'check');
					const conclusion = esc(chk.conclusion || chk.state || '');
					const url =
						chk.detailsUrl || chk.targetUrl || chk.url || '';
					const nameHtml = url
						? `<a class="pr-detail__check-link" href="${esc(url)}" target="_blank">${name} \u2197</a>`
						: `<span class="pr__mono-text">${name}</span>`;
					h += `<div class="${rowCls}"><span class="${iconCls}">${stateGlyph}</span>${nameHtml}<span class="pr-check-state${isChkFail ? ' pr-check-state--fail' : isChkPending ? ' pr-check-state--pending' : ' pr-check-state--ok'}">${conclusion}</span></div>`;
				}
				if (sorted.length > 8) {
					const remaining = sorted.length - 8;
					const failedRemaining = sorted.slice(8).filter((c) => {
						const s = (c.conclusion || c.state || '').toUpperCase();
						return (
							s === 'FAILURE' || s === 'FAILED' || s === 'ERROR'
						);
					}).length;
					h += `<div class="pr-detail__more-row">+${remaining} more${failedRemaining ? ` (${failedRemaining} failing)` : ''} \u2014 <a class="pr__more-link" href="${esc(_prUrl)}" target="_blank">view on ${_hostLabel} \u2197</a></div>`;
				} else if (isFail) {
					h += `<div class="pr-detail__logs-wrap"><a class="pr__error-text" href="${esc(_prUrl)}" target="_blank">View logs on ${_hostLabel} \u2197</a></div>`;
				}
			}
			// conflict takes precedence: while the PR is CONFLICTING the merge
			// stays blocked no matter what checks do, so the checks repair
			// stands down and the conflict button below is the single repair.
			if (isFail && !isMerged && pr.mergeable !== 'CONFLICTING') {
				// paint busy when a start is in flight or optimistic state says running —
				// otherwise the click handler's render() repaints an idle button (flicker).
				const _checksBusy = prAutofixBusyLabel(
					repo,
					prNum,
					pr,
					'_prChecksStarting',
				);
				h += `<div class="conflict-actions"><button class="btn primary btn--conflict" id="autofixChecksBtn" title="Run your agent to fix the failing checks on this PR"${_checksBusy ? ' disabled' : ''}>${_checksBusy ? `<span class="spinner pr__spinner--sm"></span> ${_checksBusy}` : 'Autofix PR'}</button><div id="checksAutofixBody" class="conflict-body">${prStartFailCard(repo, prNum, 'checks')}</div></div>`;
			}
			h += `</div>`;
		}
		const _deployShaNote = repoState.deployedSha
			? 'SHA ' + esc(repoState.deployedSha) + ' ' + icon('check')
			: repoState.lastRun?.at
				? 'last run ' + esc(fmtAge(repoState.lastRun.at))
				: 'unknown — no successful run recorded';
		if (!isMerged && pr.mergeable === 'CONFLICTING') {
			// order hint: the checks repair stands down while conflicted
			// (see above), so say why this button is the one to press.
			const _alsoFailing = pr.ci === 'fail';
			// paint busy when a start is in flight or optimistic state says running —
			// otherwise the click handler's render() repaints an idle button (flicker).
			const _conflictBusy = prAutofixBusyLabel(
				repo,
				prNum,
				pr,
				'_prConflictStarting',
			);
			h += `<div id="conflictWrap" class="conflict-wrap"><span class="step-num step-num--err" role="img" aria-label="Conflicts must be resolved">${icon('warning')}</span><div class="conflict-main"><div class="conflict-title">Conflicts with ${esc(pr.baseRefName || 'main')}</div><div id="conflictBody" class="conflict-body">${prStartFailCard(repo, prNum, 'conflict')}</div>${_alsoFailing ? '<div class="pr-detail__conflict-hint">Fix the conflict first — failing checks re-run after.</div>' : ''}<div class="conflict-actions"><button class="btn primary btn--conflict" id="autofixConflictBtn" title="Run your agent to resolve the conflicts on this PR"${_conflictBusy ? ' disabled' : ''}>${_conflictBusy ? `<span class="spinner pr__spinner--sm"></span> ${_conflictBusy}` : 'Autofix PR'}</button></div></div></div>`;
		}
		if (!isMerged && isDraft) {
			h += `<div id="draftWrap" class="draft-wrap"><span class="step-num step-num--warn" role="img" aria-label="Draft, not ready for review">${icon('half')}</span><div class="draft-main"><div class="draft-note">${_scm === 'github' ? 'GitHub blocks merge until this PR is marked <b>Ready for review</b>.' : 'This PR is marked as draft — mark it <b>Ready for review</b> to merge.'}</div><button class="btn primary btn--ready" id="markReadyBtn">Mark ready for review</button>${_scm === 'github' ? `<div class="draft-hint">runs <span class="mono">gh pr ready ${pr.number} --repo ${repo}</span></div>` : ''}</div></div>`;
		}
		if (isMerged) {
			h += `<div id="railStep1" class="rail-step"><span class="step-num step-num--ok" role="img" aria-label="Step 1 of 3: merged">${icon('check')}</span><div class="rail-step-title">Merged</div></div><div class="rail-step-main"><div class="mono rail-step-sub">PR #${pr.number} · ${esc(pr.state || 'merged')} · ${esc(pr.headRefName || '')}</div>${_scm === 'github' ? `<div class="mono rail-step-cmd" title="gh pr merge ${pr.number} --squash">squash merge</div>` : ''}</div></div>`;
		} else {
			// last merge attempt failed (recorded by openMergeModal) — flag it here
			// so it's still visible after the modal closes
			try {
				const _mf = getPrMergeFailure(repo, prNum);
				if (_mf) {
					const _mfWhen =
						fmtAge(_mf.at) +
						' ' +
						new Date(_mf.at).toLocaleTimeString('en-US', {
							hour: 'numeric',
							minute: '2-digit',
						});
					h += `<div id="mergeFailWrap" class="mergefail-wrap"><span class="step-num step-num--warn" role="img" aria-label="Merge failed">${icon('warning')}</span><div class="conflict-main"><div class="mergefail-title">Merge failed · ${esc(_mfWhen)}${_mf.retryable ? ' · retryable' : ''}</div><div class="mergefail-err">${esc((_mf.error || 'Merge failed').slice(0, 300))}</div><div class="mergefail-actions"><button class="btn primary btn--conflict" id="mergeFailRetry">Retry merge</button><button class="btn" id="mergeFailDismiss">Dismiss</button></div></div></div>`;
				}
			} catch {}
			// unified disabled: same card/bubble/button treatment for 1/2/3
			const isDisabled = !canMerge;
			try {
				if (mergePending) {
					h += `<div id="railStep1" class="rail-step rail-step--col is-warn"><div class="field-grid"><span class="step-num step-num--warn step-num--bordered" role="img" aria-label="Merging pull request">${icon('clock')}</span><div class="rail-step-title">Merging · PR #${pr.number}</div></div><div class="rail-step-main"><div class="rail-step-ci">background merge running — buttons unlock if it fails</div>${_scm === 'github' ? `<div class="mono rail-step-cmd">gh pr merge ${pr.number} --squash</div>` : ''}<div class="shimmer-bar pr__spaced-block"></div></div></div><button class="${mergeBtnClass}" id="mergeBtn2" title="Merge this PR (shortcut: m)" disabled><span class="spinner pr__spinner"></span>${mergeBtnLabel}</button></div>`;
				} else if (isAutoMergeQueued(repo, prNum, pr)) {
					const _autoWhen = (() => {
						try {
							const f = S._autoMergeQueued.get(
								`${repo}:${prNum}`,
							);
							return f ? fmtAge(f.at) + ' ago' : '';
						} catch {
							return '';
						}
					})();
					h += `<div id="railStep1" class="rail-step rail-step--col ${pr.ci === 'fail' ? 'is-warn' : 'is-waiting'}"><div class="field-grid"><span class="step-num step-num--warn step-num--bordered" role="img" aria-label="Auto-merge queued">${icon('clock')}</span><div class="rail-step-title">${pr.ci === 'fail' ? `Checks failing · PR #${pr.number} — auto-merge queued` : `Auto-merge queued · PR #${pr.number}`}</div></div><div class="rail-step-main"><div class="rail-step-ci">${pr.ci === 'fail' ? `push a fix or cancel below — merges automatically when green${_autoWhen ? ` · queued ${_autoWhen}` : ''}` : `waiting for checks — merges automatically when green${_autoWhen ? ` · queued ${_autoWhen}` : ''}`}</div>${_scm === 'github' ? `<div class="mono rail-step-cmd" title="gh pr merge ${pr.number} --squash --auto">gh pr merge ${pr.number} --squash --auto</div>` : ''}</div></div><button class="btn" id="cancelAutoMergeBtn">Cancel auto-merge</button></div>`;
				} else {
					// auto-merge checkbox only exists where the provider queues;
					// elsewhere the rail names the absence like the modal does.
					const _railAutoScm = [
						'github',
						'gitlab',
						'forgejo',
					].includes(_scm);
					const _railAutoSlot =
						!isDraft &&
						pr.mergeable !== 'CONFLICTING' &&
						!_blockedByReview;
					h += `<div id="railStep1" class="rail-step rail-step--col${isDisabled ? ' is-disabled' : ''}"><div class="field-grid"><span class="step-num${canMerge ? ' step-num--dark' : ' step-num--off'} step-num--bordered" role="img" aria-label="Step 1 of 3">1</span><div class="rail-step-title${isDisabled ? ' is-muted' : ''}">${isDraft ? 'Draft' : _blockedByReview ? 'Blocked: changes requested' : ciOk ? 'Ready to merge' : 'Checks pending'} · PR #${pr.number}</div></div><button class="${mergeBtnClass}" id="mergeBtn2" title="Merge this PR (shortcut: m)" ${mergeBtnDisabled ? 'disabled' : ''}>${mergeBtnLabel}</button><label class="modal-check${isDisabled ? ' is-dim' : ''}"><input type="checkbox" id="deleteBranchRail" ${isDisabled ? 'disabled' : ''}> Delete branch after merge</label>${_railAutoScm && !ciOk && _railAutoSlot ? `<label class="modal-check"><input type="checkbox" id="autoMergeRail"> Merge when checks pass</label>` : ''}${!_railAutoScm && _railAutoSlot ? `<div class="meta">Auto-merge isn't supported on ${_scm}.</div>` : ''}</div>`;
				}
			} catch {
				h += `<div id="railStep1" class="rail-step rail-step--col${isDisabled ? ' is-disabled' : ''}"><div class="field-grid"><span class="step-num${canMerge ? ' step-num--dark' : ' step-num--off'} step-num--bordered" role="img" aria-label="Step 1 of 3">1</span><div class="rail-step-title${isDisabled ? ' is-muted' : ''}">${isDraft ? 'Draft' : _blockedByReview ? 'Blocked: changes requested' : ciOk ? 'Ready to merge' : 'Checks pending'} · PR #${pr.number}</div></div><button class="${mergeBtnClass}" id="mergeBtn2" title="Merge this PR (shortcut: m)" ${mergeBtnDisabled ? 'disabled' : ''}>${mergeBtnLabel}</button></div>`;
			}
		}
		const deployEnabled = isMerged;
		// green check once a deploy launched from this PR's view succeeds —
		// same treatment as the merged/closed steps. deployEnabled only
		// gates the buttons; the check reflects this PR's own deploy.
		const _deployed = isMerged && isDeployed(repo, prNum);
		const closeEnabled =
			isMerged && (!!repoState.deployedSha || !!repoState.lastRun?.ok);
		// closed manually elsewhere (gh CLI, another session) leaves no
		// session mark — but a closed bug also leaves the queue, so absence
		// from a loaded overview counts as closed too.
		const _closeKnown = !!(_linkedBug || _linkedIssues.length);
		const _bugKnownOpen = _linkedBug
			? !!(
					(S.overview?.queue || []).find(
						(b) => b.id === _linkedBug,
					) ||
					(S.overview?.repos || []).some((r) =>
						(r.pendingBugs || []).some((b) => b.id === _linkedBug),
					)
				)
			: false;
		const _bugClosed = _linkedBug
			? isBugClosed(_linkedBug) || (S.overview ? !_bugKnownOpen : false)
			: false;
		// pre-merge both cards are dead weight (deploy needs a merge, close
		// needs a deploy), so they collapse to one slim note until step 1
		// completes. a bug closed elsewhere keeps its green card either way.
		// the note names the deploy target so the dispatch decision happens
		// before the merge click, not after.
		const _deployWhere = repoState.deployInfo?.host
			? ` to ${repoState.deployInfo.host}`
			: '';
		if (!isMerged && !_bugClosed) {
			h += `<div class="rail-step is-disabled"><div class="rail-step-main"><div class="rail-step-title is-muted">${_closeKnown ? `Deploy${_deployWhere} and close unlock after merge` : `Deploy${_deployWhere} unlocks after merge`}</div></div></div>`;
		} else {
			h += `<div class="rail-step${deployEnabled ? ' rail-step--dark' : ' is-disabled'}"><div class="field-grid"><span class="step-num${_deployed ? ' step-num--ok' : deployEnabled ? ' step-num--light' : ' step-num--off'}"${_deployed ? ' role="img" aria-label="Step 2 of 3: deployed"' : ' role="img" aria-label="Step 2 of 3"'}>${_deployed ? icon('check') : '2'}</span><div class="rail-step-title${deployEnabled ? ' rail-step-title--light' : ''}">Deploy?</div></div><div class="rail-step-main"><div class="mono rail-step-sub${deployEnabled ? ' rail-step-sub--light' : ''}" id="deployShaNote">${_deployShaNote}</div><div class="rail-btn-row"><button class="btn btn--rail${deployEnabled ? ' btn--rail-light' : ''}" id="railDeploy" ${deployEnabled ? '' : 'disabled'}>Deploy now</button><button class="btn btn--rail${deployEnabled ? ' btn--rail-light-dim' : ''}" id="railDry" ${deployEnabled ? '' : 'disabled'}>Dry run</button></div><div class="rail-hint${deployEnabled ? ' rail-hint--light' : ''}">${deployEnabled ? '' : 'Available after merge'}</div></div></div>`;
			if (_bugClosed) {
				h += `<div class="rail-step is-disabled"><div class="field-grid"><span class="step-num step-num--ok" role="img" aria-label="Step 3 of 3: closed">${icon('check')}</span><div class="rail-step-title is-muted">Close bug</div></div><div class="rail-step-main"><div class="mono rail-step-sub" title="close ${_linkedBug || ''} --state resolved">${esc(_linkedBug)} · ${icon('check')} Closed</div><button class="btn merge-btn is-blocked" id="railClose" disabled>${icon('check')} Closed</button></div></div>`;
			} else {
				h += `<div class="rail-step${closeEnabled ? '' : ' is-disabled'}"><div class="field-grid"><span class="step-num${closeEnabled ? ' step-num--dark' : ' step-num--off step-num--bordered'}" role="img" aria-label="Step 3 of 3">3</span><div class="rail-step-title${closeEnabled ? '' : ' is-muted'}">Close bug</div></div><div class="rail-step-main"><div class="mono rail-step-sub" title="close ${_linkedBug || ''} --state resolved">${esc(_linkedBug ? _linkedBug : 'Closes ' + _linkedIssues.map((n) => '#' + n).join(' '))}</div><button class="btn merge-btn${closeEnabled ? ' is-ready' : ' is-blocked'}" id="railClose" ${closeEnabled ? '' : 'disabled'}>${closeEnabled ? 'Close now' : 'Close — disabled until deploy'}</button></div></div>`;
			}
		}
		h += `</div></div>`;
		$app.innerHTML = h;
		scheduleDockUpdate();
		bindDiffWrapToggle();
		// hold-to-confirm quick actions: same gates as the buttons, options from
		// whatever the rail checkboxes are set to (falls back to false).
		const holdMergeOptions = () => {
			const del =
				document.getElementById('deleteBranchRail') ||
				document.getElementById('deleteBranchCheck');
			const auto =
				document.getElementById('autoMergeRail') ||
				document.getElementById('mergeAutoCheck');
			const supportsAuto = ['github', 'gitlab', 'forgejo'].includes(_scm);
			return {
				deleteBranch: !!del?.checked,
				auto: auto
					? !!auto.checked
					: supportsAuto && pr.ci === 'pending',
			};
		};
		// after a hold-dispatched merge, repaint from the pending mark so both
		// merge buttons lock and the rail shows the merging state
		const holdMergeDispatched = async () => {
			if (!shouldRenderPr(repo, prNum)) return;
			await renderPR();
			updateChrome();
		};
		document.getElementById('backBtn')?.addEventListener('click', () => {
			S.view = 'prs';
			pushUrl();
			render();
		});
		// single-key dispatch (m = merge, c = close) with typing/modal guards.
		// registered once — the handler reads live DOM, so re-renders never
		// stale it, and element existence is the view guard (these ids only
		// exist on the PR detail view).
		if (!window._prKeysInit) {
			window._prKeysInit = true;
			window.addEventListener('keydown', (e) => {
				if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented)
					return;
				const k = e.key.toLowerCase();
				if (k !== 'm' && k !== 'c' && k !== '?') return;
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
				if (k === '?') {
					e.preventDefault();
					openShortcutOverlay(prShortcutRows());
					return;
				}
				const btn = document.getElementById(
					k === 'm' ? 'mergeBtn2' : 'closeBtnTop',
				);
				if (!btn || btn.disabled) return;
				e.preventDefault();
				btn.click();
			});
		}
		document.getElementById('prRepoBtn')?.addEventListener('click', () => {
			S.selectedRepo = repo;
			S.view = 'repo';
			pushUrl();
			render();
		});
		// long-description toggle (was inline onclick — CSP-hostile)
		$app.querySelectorAll('[data-pr-body-toggle]').forEach((b) =>
			b.addEventListener('click', () => {
				const el = document.getElementById(b.dataset.prBodyToggle);
				if (!el) return;
				el.classList.toggle('is-long');
				b.textContent = el.classList.contains('is-long')
					? 'Show more'
					: 'Show less';
			}),
		);
		const _tl = document.getElementById('prTimeline');
		if (_tl) {
			_tl.addEventListener('toggle', async () => {
				_tl.classList.toggle('is-open', _tl.open);
				if (!_tl.open || _tl.dataset.loaded === '1') return;
				_tl.dataset.loaded = '1';
				try {
					const c = await fetchPrComments(repo, prNum);
					const countEl = document.getElementById('prTimelineCount');
					if (countEl)
						countEl.textContent = `${c.comments.length} comment${c.comments.length === 1 ? '' : 's'}`;
					const bodyEl = document.getElementById('prTimelineBody');
					if (!bodyEl) return;
					if (!c.comments.length) {
						bodyEl.innerHTML = `<div class="check-empty">${esc(c.note || 'No comments')}</div>`;
					} else {
						bodyEl.innerHTML =
							c.comments
								.map(
									(cm) =>
										`<div class="pr-comment"><div class="pr-comment-head"><span class="pr-comment-author">${esc(cm.author || 'unknown')}</span><span class="pr-comment-date">${esc(prCommentDate(cm.createdAt))}</span>${cm.url ? `<a class="pr-detail__check-link" href="${esc(cm.url)}" target="_blank">↗</a>` : ''}</div><div class="markdown pr-comment-body">${linkifyFileRefs(mdToHtml(cm.body || ''), repo)}</div></div>`,
								)
								.join('') +
							(c.more
								? `<div class="pr-detail__more-row">+${c.more} more — <a class="pr__more-link" href="${esc(c.moreLink || _prUrl)}" target="_blank">view on ${_hostLabel} ↗</a></div>`
								: '') +
							(c.note
								? `<div class="meta">${esc(c.note)}</div>`
								: '');
					}
				} catch (e) {
					_tl.dataset.loaded = '';
					const bodyEl = document.getElementById('prTimelineBody');
					if (bodyEl)
						bodyEl.innerHTML = `<div class="check-empty">Conversation failed: ${esc(e.message)}</div>`;
				}
			});
		}
		document
			.getElementById('markReadyBtn')
			?.addEventListener('click', async () => {
				const btn = document.getElementById('markReadyBtn');
				if (!btn) return;
				btn.disabled = true;
				const prev = btn.innerHTML;
				btn.innerHTML =
					'<span class="spinner pr__spinner--sm"></span> marking ready…';
				try {
					const r = await fetch(`/api/prs/${repo}/${prNum}/ready`, {
						method: 'POST',
					});
					const j = await r.json();
					if (!r.ok) throw new Error(j.error || 'failed');
					showToast(
						j.alreadyReady
							? 'Already ready for review'
							: 'Marked ready for review ✓',
					);
					await load();
					// the request may have finished after the user navigated
					// away — don't paint this PR over their current view.
					if (!shouldRenderPr(repo, prNum)) return;
					await renderPR();
					updateChrome();
					btn.innerHTML = icon('check') + ' Ready';
				} catch (e) {
					btn.disabled = false;
					btn.innerHTML = prev;
					showToast('Mark ready failed: ' + e.message, 3500);
				}
			});
		document
			.getElementById('mergeFailRetry')
			?.addEventListener('click', () =>
				openMergeModal(repo, prNum, _linkedBug),
			);
		document
			.getElementById('mergeFailDismiss')
			?.addEventListener('click', () => {
				clearPrMergeFailure(repo, prNum);
				renderPR();
				updateChrome();
			});
		document
			.getElementById('mergeBtn2')
			?.addEventListener('click', () =>
				openMergeModal(repo, prNum, _linkedBug),
			);
		if (!mergePending)
			attachQuickMerge(document.getElementById('mergeBtn2'), {
				repo,
				pr: prNum,
				isDisabled: () => !canMerge,
				getOptions: holdMergeOptions,
				onDispatched: holdMergeDispatched,
			});
		document
			.getElementById('cancelAutoMergeBtn')
			?.addEventListener('click', async () => {
				const btn = document.getElementById('cancelAutoMergeBtn');
				if (btn) {
					btn.disabled = true;
					btn.textContent = 'Cancelling…';
				}
				try {
					const r = await fetch(
						`/api/prs/${repo}/${prNum}/auto-merge`,
						{
							method: 'POST',
						},
					);
					const j = await r.json().catch(() => ({}));
					if (!r.ok) throw new Error(j.error || 'cancel failed');
					unmarkAutoMergeQueued(repo, prNum);
					showToast('Auto-merge cancelled');
				} catch (e) {
					// server cancel failed (or GH-only) — still clear the local
					// mark so the rail doesn't claim a queue that may not exist
					unmarkAutoMergeQueued(repo, prNum);
					showToast('Auto-merge cancel: ' + e.message, 3500);
				}
				await load();
				if (!shouldRenderPr(repo, prNum)) return;
				await renderPR();
				updateChrome();
			});
		document
			.getElementById('railDeploy')
			?.addEventListener('click', () => openDeployModal(repo));
		attachQuickDeploy(document.getElementById('railDeploy'), repo, {
			enabled: deployEnabled,
		});
		document
			.getElementById('railDry')
			?.addEventListener('click', () => openDeployModal(repo));
		document
			.getElementById('railClose')
			?.addEventListener('click', () => openCloseModal(_linkedBug, repo));
		attachQuickCloseBug(document.getElementById('railClose'), {
			bugId: _linkedBug,
			repo,
			isDisabled: () => !closeEnabled,
		});
		document
			.getElementById('closeBtnTop')
			?.addEventListener('click', () =>
				openPrActionModal(repo, prNum, 'close', _linkedBug),
			);
		attachQuickClosePr(document.getElementById('closeBtnTop'), {
			repo,
			pr: prNum,
			label: _tbCloseLabel,
		});
		document
			.getElementById('reviewBtnTop')
			?.addEventListener('click', () =>
				openPrActionModal(repo, prNum, 'review', _linkedBug),
			);
		document
			.getElementById('reopenBtnTop')
			?.addEventListener('click', () =>
				openPrActionModal(repo, prNum, 'reopen', _linkedBug),
			);
		const autofixBtn = document.getElementById('autofixConflictBtn');
		// Clear any intervals leaked from a previous PR detail render (stale closure would
		// otherwise keep polling for the old prNum/repo and overwrite the new PR's button
		// with the old PR's autofixing state — the bug where visiting PR B after starting
		// autofix on PR A shows B as autofixing).
		clearPrDetailPolls();
		let autofixPoll = null;
		let prPoll = null;
		async function refreshAutofixConflictState() {
			// Guard against stale closure: if user navigated to a different PR while this async fetch was in-flight,
			// don't overwrite the new PR's button with the old PR's job. Captured repo/prNum must still match globals.
			const expectedRepo = repo;
			const expectedPrNum = prNum;
			const isStale = () =>
				S.view !== 'pr' ||
				S.selectedRepo !== expectedRepo ||
				S.selectedPR !== expectedPrNum;
			if (isStale()) return;
			const fallbackKey = `${repo.replaceAll('/', '__')}__${prNum}`;
			const candidates = [];
			async function tryFetch(id) {
				if (!id) return;
				try {
					const r = await fetch(
						`/api/autofix/${encodeURIComponent(id)}`,
					);
					if (r.ok) {
						const j = await r.json();
						candidates.push(j);
					}
				} catch {}
			}
			await tryFetch(_linkedBug);
			if (fallbackKey !== _linkedBug) await tryFetch(fallbackKey);
			try {
				const r = await fetch('/api/autofix');
				if (r.ok) {
					const data = await r.json();
					const jobs = data.jobs || [];
					for (const j of jobs) {
						if (String(j.pr) === String(prNum) && j.repo === repo) {
							if (!candidates.some((c) => c.bugId === j.bugId))
								candidates.push(j);
						} else if (
							!j.pr &&
							_linkedBug &&
							j.bugId === _linkedBug &&
							!candidates.some((c) => c.bugId === j.bugId)
						)
							candidates.push(j);
					}
				}
			} catch {}
			let job =
				candidates.find((j) => j.status === 'running' || j.running) ||
				candidates[0] ||
				null;
			const btn = document.getElementById('autofixConflictBtn');
			if (!btn) return;
			if (isStale()) return;
			// POST /api/autofix-conflict takes seconds (gh S.view + fetch + merge-tree +
			// worktree before the job exists). While our own start is in flight, hold
			// the button in "starting…" instead of flashing back to idle.
			try {
				if (!job && window._prConflictStarting === `${repo}:${prNum}`) {
					btn.disabled = true;
					btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> starting…`;
					if (!autofixPoll) {
						autofixPoll = setInterval(
							refreshAutofixConflictState,
							5000,
						);
						window._prAutofixPoll = autofixPoll;
					}
					return;
				}
			} catch {}
			if (job && (job.status === 'running' || job.running)) {
				btn.disabled = true;
				btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> Autofixing…`;
				if (!autofixPoll) {
					autofixPoll = setInterval(
						refreshAutofixConflictState,
						5000,
					);
					window._prAutofixPoll = autofixPoll;
					if (!prPoll) {
						prPoll = setInterval(async () => {
							if (isStale()) return;
							try {
								const rr = await fetch(
									`/api/prs/${repo}/${prNum}`,
								);
								const jj = await rr.json();
								if (
									jj.mergeable &&
									jj.mergeable !== 'CONFLICTING'
								) {
									clearInterval(prPoll);
									window._prPrPoll = null;
									prPoll = null;
									clearInterval(autofixPoll);
									window._prAutofixPoll = null;
									autofixPoll = null;
									await load();
									if (!shouldRenderPr(repo, prNum)) return;
									await renderPR();
									updateChrome();
								}
							} catch {}
						}, 7000);
						window._prPrPoll = prPoll;
						setTimeout(() => {
							if (autofixPoll) {
								clearInterval(autofixPoll);
								window._prAutofixPoll = null;
								autofixPoll = null;
							}
							if (prPoll) {
								clearInterval(prPoll);
								window._prPrPoll = null;
								prPoll = null;
							}
						}, 600000);
					}
				}
			} else if (
				job &&
				(job.status === 'done' ||
					job.status === 'handed-off' ||
					job.status === 'no-pr' ||
					job.status === 'lookup-failed')
			) {
				btn.disabled = false;
				btn.innerHTML = `Autofix PR`;
				try {
					const rr = await fetch(`/api/prs/${repo}/${prNum}`);
					const jj = await rr.json();
					if (jj.mergeable !== 'CONFLICTING') {
						await load();
						if (!shouldRenderPr(repo, prNum)) return;
						await renderPR();
						updateChrome();
					}
				} catch {}
				if (autofixPoll) {
					clearInterval(autofixPoll);
					window._prAutofixPoll = null;
					autofixPoll = null;
				}
				if (prPoll) {
					clearInterval(prPoll);
					window._prPrPoll = null;
					prPoll = null;
				}
			} else if (
				job &&
				(job.status === 'killed' ||
					job.status === 'failed' ||
					job.status === 'timeout' ||
					job.status === 'dead' ||
					job.reason === 'timeout')
			) {
				btn.disabled = false;
				btn.innerHTML = `Retry autofix`;
				try {
					const reason = job.reason || job.status || 'failed';
					const el = document.getElementById('conflictBody');
					if (el && !el.querySelector('[data-autofix-fail]')) {
						el.innerHTML += `<div class="mergefail-wrap" data-autofix-fail="1"><span class="step-num step-num--warn" role="img" aria-label="Autofix failed">${icon('warning')}</span><div class="conflict-main"><div class="mergefail-title">Autofix ${esc(String(reason)).slice(0, 80)}</div><div class="mergefail-actions"><button class="btn primary btn--conflict" id="autofixFailRetry">Retry</button><button class="btn" id="autofixFailLog">View log</button></div></div></div>`;
						document
							.getElementById('autofixFailRetry')
							?.addEventListener('click', () =>
								document
									.getElementById('autofixConflictBtn')
									?.click(),
							);
						document
							.getElementById('autofixFailLog')
							?.addEventListener('click', async () => {
								try {
									const r = await fetch(
										`/api/autofix/${encodeURIComponent(job.bugId)}`,
									);
									const j = await r.json();
									showToast(
										(j.log || 'empty log').slice(-400),
										5000,
									);
								} catch {}
							});
					}
					showToast(
						`Autofix failed for ${job.bugId || 'this PR'} — open the bug or task log to retry`,
						4000,
					);
				} catch {}
				try {
					const rr = await fetch(`/api/prs/${repo}/${prNum}`);
					const jj = await rr.json();
					if (jj.mergeable && jj.mergeable !== 'CONFLICTING') {
						await load();
						if (!shouldRenderPr(repo, prNum)) return;
						await renderPR();
						updateChrome();
					}
				} catch {}
				if (autofixPoll) {
					clearInterval(autofixPoll);
					window._prAutofixPoll = null;
					autofixPoll = null;
				}
				if (prPoll) {
					clearInterval(prPoll);
					window._prPrPoll = null;
					prPoll = null;
				}
			} else {
				btn.disabled = false;
				btn.innerHTML = `Autofix PR`;
				if (autofixPoll) {
					clearInterval(autofixPoll);
					window._prAutofixPoll = null;
					autofixPoll = null;
				}
				if (prPoll) {
					clearInterval(prPoll);
					window._prPrPoll = null;
					prPoll = null;
				}
			}
		}
		// on load, show spinner if an autofix is already running for this PR/bug (covers navigate-away-and-back)
		refreshAutofixConflictState();
		autofixBtn?.addEventListener('click', async () => {
			const _optKey = `${repo}:${prNum}`;
			const _optBId =
				_linkedBug || `${repo.replaceAll('/', '__')}__${prNum}`;
			// Pending-start flag: render() below replaces the button DOM (detaching any
			// direct reference), and refreshAutofixConflictState() would otherwise flash
			// back to idle since the server job doesn't exist until POST returns.
			try {
				window._prConflictStarting = _optKey;
				try {
					window._prStartFail = null;
				} catch {}
			} catch {}
			const btn = document.getElementById('autofixConflictBtn');
			if (btn) {
				btn.disabled = true;
				btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> starting…`;
			}
			// Optimistic immediately — before POST, so PR list shows autofixing if you navigate away instantly
			try {
				S.autofixPrKeys.add(_optKey);
			} catch {}
			try {
				if (
					!S.autofixJobs.some(
						(x) =>
							x.repo === repo && String(x.pr) === String(prNum),
					)
				)
					S.autofixJobs.push({
						repo,
						pr: String(prNum),
						bugId: _optBId,
						status: 'running',
					});
				S.autofixRunning.add(_optBId);
				S._optimisticAutofix.set(_optKey, {
					ts: Date.now(),
					job: {
						repo,
						pr: String(prNum),
						bugId: _optBId,
						status: 'running',
					},
				});
				S._optimisticAutofix.set(_optBId, {
					ts: Date.now(),
					job: {
						bugId: _optBId,
						repo,
						pr: String(prNum),
						status: 'running',
					},
				});
				if (S.view === 'prs' || S.view === 'pr') render();
				updateChrome();
				// render() replaced the button — re-apply starting state on the live node
				const btn2 = document.getElementById('autofixConflictBtn');
				if (btn2) {
					btn2.disabled = true;
					btn2.innerHTML = `<span class="spinner pr__spinner--sm"></span> starting…`;
				}
				// fire-and-forget refresh to confirm server state quickly
				refreshAutofixRunning();
			} catch {}
			try {
				const r = await fetch('/api/autofix-conflict', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						repo,
						pr: prNum,
						bugId: _linkedBug,
					}),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				// Reconcile optimistic with server's actual bugId (may differ)
				try {
					const bId = j.bugId || _optBId;
					if (bId !== _optBId) {
						// replace optimistic entry with server's real id
						S.autofixRunning.delete(_optBId);
						S.autofixRunning.add(bId);
						// update job
						const idx = S.autofixJobs.findIndex(
							(x) =>
								x.repo === repo &&
								String(x.pr) === String(prNum),
						);
						if (idx !== -1) S.autofixJobs[idx].bugId = bId;
						S._optimisticAutofix.delete(_optBId);
						S._optimisticAutofix.delete(_optKey);
						S._optimisticAutofix.set(`${repo}:${prNum}`, {
							ts: Date.now(),
							job: {
								repo,
								pr: String(prNum),
								bugId: bId,
								status: 'running',
							},
						});
						S._optimisticAutofix.set(bId, {
							ts: Date.now(),
							job: {
								bugId: bId,
								repo,
								pr: String(prNum),
								status: 'running',
							},
						});
						if (S.view === 'prs' || S.view === 'pr') render();
						updateChrome();
					}
				} catch {}
				try {
					if (window._prConflictStarting === _optKey)
						window._prConflictStarting = null;
				} catch {}
				const btnLive = document.getElementById('autofixConflictBtn');
				if (btnLive) {
					btnLive.disabled = true;
					btnLive.innerHTML = `<span class="spinner pr__spinner--sm"></span> Autofixing…`;
				}
				const el = document.getElementById('conflictBody');
				if (el)
					el.innerHTML += `<div class="pr-detail__autofix-note">autofix started for ${esc(j.bugId || _linkedBug)} — <a href="#" data-nav="queue">view queue</a> · <a href="#" data-nav-bug="${esc(j.bugId || _linkedBug || '')}">view bug</a></div>`;
				try {
					window._prStartFail = null;
				} catch {}
				refreshAutofixConflictState();
			} catch (e) {
				try {
					if (window._prConflictStarting === _optKey)
						window._prConflictStarting = null;
				} catch {}
				// roll back optimistic entries so the button doesn't look stuck
				try {
					S.autofixRunning.delete(_optBId);
					S._optimisticAutofix.delete(_optKey);
					S._optimisticAutofix.delete(_optBId);
					const _idx = S.autofixJobs.findIndex(
						(x) =>
							x.repo === repo && String(x.pr) === String(prNum),
					);
					if (_idx !== -1) S.autofixJobs.splice(_idx, 1);
					S.autofixPrKeys.delete(_optKey);
				} catch {}
				const btnFail = document.getElementById('autofixConflictBtn');
				if (btnFail) {
					btnFail.disabled = false;
					btnFail.textContent = 'Autofix PR';
				}
				try {
					if (S.view === 'prs' || S.view === 'pr') {
						render();
						updateChrome();
					}
				} catch {}
				// stash rides the repaint above (a direct patch would be wiped)
				try {
					window._prStartFail = {
						key: `${repo}:${prNum}`,
						kind: 'conflict',
						msg: e.message,
						at: Date.now(),
					};
				} catch {}
				showToast('Autofix failed to start: ' + e.message, 5000);
			}
		});
		let checksPoll = null;
		let checksPrPoll = null;
		async function refreshAutofixChecksState() {
			const expectedRepo = repo;
			const expectedPrNum = prNum;
			const isStale = () =>
				S.view !== 'pr' ||
				S.selectedRepo !== expectedRepo ||
				S.selectedPR !== expectedPrNum;
			if (isStale()) return;
			const fallbackKey = `${repo.replaceAll('/', '__')}__${prNum}`;
			const candidates = [];
			async function tryFetch(id) {
				if (!id) return;
				try {
					const r = await fetch(
						`/api/autofix/${encodeURIComponent(id)}`,
					);
					if (r.ok) {
						const j = await r.json();
						candidates.push(j);
					}
				} catch {}
			}
			await tryFetch(_linkedBug);
			if (fallbackKey !== _linkedBug) await tryFetch(fallbackKey);
			try {
				const r = await fetch('/api/autofix');
				if (r.ok) {
					const data = await r.json();
					const jobs = data.jobs || [];
					for (const j of jobs) {
						if (String(j.pr) === String(prNum) && j.repo === repo) {
							if (!candidates.some((c) => c.bugId === j.bugId))
								candidates.push(j);
						} else if (
							!j.pr &&
							_linkedBug &&
							j.bugId === _linkedBug &&
							!candidates.some((c) => c.bugId === j.bugId)
						)
							candidates.push(j);
					}
				}
			} catch {}
			let job =
				candidates.find((j) => j.status === 'running' || j.running) ||
				candidates[0] ||
				null;
			const btn = document.getElementById('autofixChecksBtn');
			if (!btn) return;
			if (isStale()) return;
			try {
				if (!job && window._prChecksStarting === `${repo}:${prNum}`) {
					btn.disabled = true;
					btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> starting…`;
					if (!checksPoll) {
						checksPoll = setInterval(
							refreshAutofixChecksState,
							5000,
						);
						window._prChecksPoll = checksPoll;
					}
					return;
				}
			} catch {}
			if (job && (job.status === 'running' || job.running)) {
				btn.disabled = true;
				btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> Autofixing…`;
				if (!checksPoll) {
					checksPoll = setInterval(refreshAutofixChecksState, 5000);
					window._prChecksPoll = checksPoll;
					if (!checksPrPoll) {
						checksPrPoll = setInterval(async () => {
							if (isStale()) return;
							try {
								const rr = await fetch(
									`/api/prs/${repo}/${prNum}`,
								);
								const jj = await rr.json();
								if (jj.ci && jj.ci !== 'fail') {
									clearInterval(checksPrPoll);
									window._prChecksPrPoll = null;
									checksPrPoll = null;
									clearInterval(checksPoll);
									window._prChecksPoll = null;
									checksPoll = null;
									await load();
									if (!shouldRenderPr(repo, prNum)) return;
									await renderPR();
									updateChrome();
								}
							} catch {}
						}, 7000);
						window._prChecksPrPoll = checksPrPoll;
						setTimeout(() => {
							if (checksPoll) {
								clearInterval(checksPoll);
								window._prChecksPoll = null;
								checksPoll = null;
							}
							if (checksPrPoll) {
								clearInterval(checksPrPoll);
								window._prChecksPrPoll = null;
								checksPrPoll = null;
							}
						}, 600000);
					}
				}
			} else if (
				job &&
				(job.status === 'done' ||
					job.status === 'handed-off' ||
					job.status === 'no-pr' ||
					job.status === 'lookup-failed')
			) {
				btn.disabled = false;
				btn.innerHTML = `Autofix PR`;
				try {
					const rr = await fetch(`/api/prs/${repo}/${prNum}`);
					const jj = await rr.json();
					if (jj.ci !== 'fail') {
						await load();
						if (!shouldRenderPr(repo, prNum)) return;
						await renderPR();
						updateChrome();
					}
				} catch {}
				if (checksPoll) {
					clearInterval(checksPoll);
					window._prChecksPoll = null;
					checksPoll = null;
				}
				if (checksPrPoll) {
					clearInterval(checksPrPoll);
					window._prChecksPrPoll = null;
					checksPrPoll = null;
				}
			} else {
				btn.disabled = false;
				btn.innerHTML = `Autofix PR`;
				if (checksPoll) {
					clearInterval(checksPoll);
					window._prChecksPoll = null;
					checksPoll = null;
				}
				if (checksPrPoll) {
					clearInterval(checksPrPoll);
					window._prChecksPrPoll = null;
					checksPrPoll = null;
				}
			}
		}
		refreshAutofixChecksState();
		document
			.getElementById('autofixChecksBtn')
			?.addEventListener('click', async () => {
				const _optKey = `${repo}:${prNum}`;
				const _optBId =
					_linkedBug || `${repo.replaceAll('/', '__')}__${prNum}`;
				try {
					window._prChecksStarting = _optKey;
					try {
						window._prStartFail = null;
					} catch {}
				} catch {}
				const btn = document.getElementById('autofixChecksBtn');
				if (btn) {
					btn.disabled = true;
					btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> starting…`;
				}
				try {
					S.autofixPrKeys.add(_optKey);
				} catch {}
				try {
					if (
						!S.autofixJobs.some(
							(x) =>
								x.repo === repo &&
								String(x.pr) === String(prNum),
						)
					)
						S.autofixJobs.push({
							repo,
							pr: String(prNum),
							bugId: _optBId,
							status: 'running',
						});
					S.autofixRunning.add(_optBId);
					S._optimisticAutofix.set(_optKey, {
						ts: Date.now(),
						job: {
							repo,
							pr: String(prNum),
							bugId: _optBId,
							status: 'running',
						},
					});
					S._optimisticAutofix.set(_optBId, {
						ts: Date.now(),
						job: {
							bugId: _optBId,
							repo,
							pr: String(prNum),
							status: 'running',
						},
					});
					if (S.view === 'prs' || S.view === 'pr') render();
					updateChrome();
					const btn2 = document.getElementById('autofixChecksBtn');
					if (btn2) {
						btn2.disabled = true;
						btn2.innerHTML = `<span class="spinner pr__spinner--sm"></span> starting…`;
					}
					refreshAutofixRunning();
				} catch {}
				try {
					const rollup = pr.statusCheckRollup || [];
					const failingChecks = rollup
						.filter((c) => {
							const v = String(
								c.conclusion || c.state || '',
							).toUpperCase();
							return (
								v === 'FAILURE' ||
								v === 'FAILED' ||
								v === 'ERROR' ||
								v === 'TIMED_OUT' ||
								v === 'STARTUP_FAILURE'
							);
						})
						.map((c) => ({
							name: c.name || c.workflowName || 'check',
							conclusion: c.conclusion || c.state || '',
							detailsUrl:
								c.detailsUrl || c.targetUrl || c.url || '',
						}));
					const r = await fetch('/api/autofix-checks', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({
							repo,
							pr: prNum,
							bugId: _linkedBug,
							baseRef: pr.baseRefName,
							headRef: pr.headRefName,
							failingChecks,
						}),
					});
					const j = await r.json();
					if (!r.ok) throw new Error(j.error || 'failed');
					try {
						const bId = j.bugId || _optBId;
						if (bId !== _optBId) {
							S.autofixRunning.delete(_optBId);
							S.autofixRunning.add(bId);
							const idx = S.autofixJobs.findIndex(
								(x) =>
									x.repo === repo &&
									String(x.pr) === String(prNum),
							);
							if (idx !== -1) S.autofixJobs[idx].bugId = bId;
							S._optimisticAutofix.delete(_optBId);
							S._optimisticAutofix.delete(_optKey);
							S._optimisticAutofix.set(`${repo}:${prNum}`, {
								ts: Date.now(),
								job: {
									repo,
									pr: String(prNum),
									bugId: bId,
									status: 'running',
								},
							});
							S._optimisticAutofix.set(bId, {
								ts: Date.now(),
								job: {
									bugId: bId,
									repo,
									pr: String(prNum),
									status: 'running',
								},
							});
							if (S.view === 'prs' || S.view === 'pr') render();
							updateChrome();
						}
					} catch {}
					try {
						if (window._prChecksStarting === _optKey)
							window._prChecksStarting = null;
					} catch {}
					const btnLive = document.getElementById('autofixChecksBtn');
					if (btnLive) {
						btnLive.disabled = true;
						btnLive.innerHTML = `<span class="spinner pr__spinner--sm"></span> Autofixing…`;
					}
					const el = document.getElementById('checksAutofixBody');
					if (el)
						el.innerHTML += `<div class="pr-detail__autofix-note">autofix started for ${esc(j.bugId || _linkedBug)} — <a href="#" data-nav="queue">view queue</a></div>`;
					try {
						window._prStartFail = null;
					} catch {}
					refreshAutofixChecksState();
				} catch (e) {
					try {
						if (window._prChecksStarting === _optKey)
							window._prChecksStarting = null;
					} catch {}
					try {
						S.autofixRunning.delete(_optBId);
						S._optimisticAutofix.delete(_optKey);
						S._optimisticAutofix.delete(_optBId);
						const _idx = S.autofixJobs.findIndex(
							(x) =>
								x.repo === repo &&
								String(x.pr) === String(prNum),
						);
						if (_idx !== -1) S.autofixJobs.splice(_idx, 1);
						S.autofixPrKeys.delete(_optKey);
					} catch {}
					const btnFail = document.getElementById('autofixChecksBtn');
					if (btnFail) {
						btnFail.disabled = false;
						btnFail.textContent = 'Autofix PR';
					}
					try {
						if (S.view === 'prs' || S.view === 'pr') {
							render();
							updateChrome();
						}
					} catch {}
					// stash rides the repaint above (a direct patch would be wiped)
					try {
						window._prStartFail = {
							key: `${repo}:${prNum}`,
							kind: 'checks',
							msg: e.message,
							at: Date.now(),
						};
					} catch {}
					showToast('Autofix failed to start: ' + e.message, 5000);
				}
			});
		// Live CI poll — the 60s global S.overview refresh is too slow when staring at
		// a PR with running tests. While ci==='pending', hit the cheap single-PR
		// endpoint every 10s and re-render on any checks/state change. Cleared on
		// navigation via window._prCiPoll above (same pattern as the autofix polls).
		let ciPoll = null;
		let ciPollFast = false;
		let ciFetching = false;
		function ciRollupSig(rollup) {
			return (rollup || [])
				.map(
					(c) =>
						`${c.name || c.workflowName || 'check'}:${String(c.conclusion || c.status || c.state || '').toUpperCase()}`,
				)
				.sort()
				.join('|');
		}
		const _ciBase = {
			ci: pr.ci,
			mergeable: pr.mergeable,
			state: pr.state,
			rollup: ciRollupSig(pr.statusCheckRollup),
			autoMerge: !!(pr.autoMergeRequest || pr.autoMergeEnabled),
		};
		async function refreshCiState() {
			const expectedRepo = repo;
			const expectedPrNum = prNum;
			if (
				S.view !== 'pr' ||
				S.selectedRepo !== expectedRepo ||
				S.selectedPR !== expectedPrNum
			)
				return;
			if (ciFetching) return;
			ciFetching = true;
			try {
				const rr = await fetch(`/api/prs/${repo}/${prNum}`);
				if (!rr.ok) return;
				const jj = await rr.json();
				if (
					S.view !== 'pr' ||
					S.selectedRepo !== expectedRepo ||
					S.selectedPR !== expectedPrNum
				)
					return;
				const next = {
					ci: jj.ci,
					mergeable: jj.mergeable,
					state: jj.state,
					rollup: ciRollupSig(jj.statusCheckRollup),
					autoMerge: !!(jj.autoMergeRequest || jj.autoMergeEnabled),
				};
				const changed =
					next.ci !== _ciBase.ci ||
					next.mergeable !== _ciBase.mergeable ||
					next.state !== _ciBase.state ||
					next.rollup !== _ciBase.rollup ||
					next.autoMerge !== _ciBase.autoMerge;
				if (changed) {
					// full reload so S.overview + chrome stay consistent, then re-render
					// (the fresh render restarts this poll if still pending, or clears it)
					await load();
					if (!shouldRenderPr(repo, prNum)) return;
					await renderPR();
					updateChrome();
				} else if (ciPollFast && jj.ci !== 'pending') {
					// fast poll converged without a diff we track — drop to the
					// slow cadence instead of going blind, so a later push that
					// restarts checks is still picked up while staring at the page.
					if (ciPoll) {
						clearInterval(ciPoll);
						ciPoll = null;
					}
					ciPollFast = false;
					ciPoll = setInterval(refreshCiState, 30000);
					window._prCiPoll = ciPoll;
				}
			} catch {
			} finally {
				ciFetching = false;
			}
		}
		// poll while the PR is open: fast when checks are running, slow
		// otherwise so a push that restarts checks after green is picked up
		// (the view would otherwise stay stale-green until the 60s tick).
		if (String(pr.state || 'OPEN').toUpperCase() === 'OPEN') {
			ciPollFast =
				pr.ci === 'pending' || isAutoMergeQueued(repo, prNum, pr);
			ciPoll = setInterval(refreshCiState, ciPollFast ? 10000 : 30000);
			window._prCiPoll = ciPoll;
			// don't poll forever on a background tab — 30min cap, global 60s refresh takes over after
			setTimeout(() => {
				if (ciPoll) {
					clearInterval(ciPoll);
					window._prCiPoll = null;
					ciPoll = null;
				}
			}, 1800000);
		}
		// shared conflicts cache — card and diff both need it, don't fetch twice
		const _conflictsKey = `${repo}:${prNum}`;
		async function getConflictsCached(signal, refs) {
			window._conflictsCache = window._conflictsCache || {};
			if (window._conflictsCache[_conflictsKey])
				return window._conflictsCache[_conflictsKey];
			let url = `/api/prs/${repo}/${prNum}/conflicts`;
			const qs = new URLSearchParams();
			if (refs?.baseRef) qs.set('baseRef', refs.baseRef);
			if (refs?.headRef) qs.set('headRef', refs.headRef);
			const q = qs.toString();
			if (q) url += '?' + q;
			const r = await fetch(url, signal ? { signal } : {});
			const j = await r.json();
			window._conflictsCache[_conflictsKey] = j;
			return j;
		}
		if (pr.mergeable === 'CONFLICTING') {
			(async () => {
				try {
					const j = await getConflictsCached(null, {
						baseRef: pr.baseRefName,
						headRef: pr.headRefName,
					});
					const el = document.getElementById('conflictBody');
					if (!el) return;
					if (j.error)
						el.innerHTML = `<span class="repo__error-text">${esc(j.error)}</span>`;
					else if (j.conflicts && j.conflicts.length) {
						let h =
							`<div class="pr-detail__conflict-list"><div class="pr-detail__conflict-title">${j.conflicts.length} file${j.conflicts.length === 1 ? '' : 's'} with conflict markers</div>` +
							j.conflicts
								.map(
									(f) =>
										`<div class="pr-detail__conflict-file"><div class="pr-detail__conflict-file-main"><span class="pr-detail__conflict-mark">${icon('warning')}</span><span class="mono pr-detail__conflict-path">${esc(f)}</span></div><button class="btn pr-detail__conflict-view-btn" data-conflict-file="${esc(f)}">View →</button></div>`,
								)
								.join('') +
							`</div><div class="pr-detail__conflict-hint">tap View to see hunks split by file</div>`;
						el.innerHTML = h;
						el.querySelectorAll('[data-conflict-file]').forEach(
							(btn) => {
								btn.addEventListener('click', () =>
									openConflictDetailModal(
										j,
										btn.dataset.conflictFile,
									),
								);
							},
						);
					} else if (
						j.allChangedInBoth &&
						j.allChangedInBoth.length
					) {
						let h =
							`<div class="pr-detail__changed-list">` +
							j.allChangedInBoth
								.map(
									(f) =>
										`<div class="mono pr-detail__changed-file">${esc(f)}</div>`,
								)
								.join('') +
							`</div><div class="pr-detail__changed-note">changed in both — check locally</div>`;
						if (j.rawPreview)
							h += `<div class="pr-detail__preview-card"><div class="pr-detail__preview-head">Preview — ${esc(j.allChangedInBoth[0])}${j.allChangedInBoth.length > 1 ? ' +' + (j.allChangedInBoth.length - 1) + ' more' : ''}</div><div class="pr-detail__preview-body">${renderConflictPreview(j.rawPreview.slice(0, 6000))}</div></div>`;
						el.innerHTML = h;
					} else
						el.innerHTML = `<span class="repo__muted">no conflicted files parsed — try <span class="mono">git merge-tree $(git merge-base origin/${esc(pr.baseRefName)} origin/${esc(pr.headRefName)}) origin/${esc(pr.headRefName)} origin/${esc(pr.baseRefName)}</span></span>`;
				} catch (e) {
					const el = document.getElementById('conflictBody');
					if (el)
						el.innerHTML = `<span class="repo__error-text">failed: ${esc(e.message)}</span>`;
				}
			})();
		}
		// modal for per-file conflict detail — split files into separate code boxes
		function openConflictDetailModal(conflictsData, initialFile) {
			const box = document.getElementById('modalBox');
			const modalEl = document.getElementById('modal');
			const files = conflictsData.fileDetails
				?.filter((fd) => fd.hasConflicts)
				.map((fd) => fd.file).length
				? conflictsData.fileDetails
						.filter((fd) => fd.hasConflicts)
						.map((fd) => fd.file)
				: conflictsData.conflicts || [];
			const details = conflictsData.fileDetails || [];
			const activeFile = initialFile || files[0] || '';
			// build modal
			let html = `<div class="pr-detail__conflict-modal">`;
			html += `<div class="pr-detail__conflict-modal-head"><div class="pr-detail__conflict-modal-title-wrap"><div class="pr-detail__conflict-modal-title">Conflicts — ${files.length} file${files.length === 1 ? '' : 's'}</div><div class="mono pr-detail__conflict-modal-sub">${esc(conflictsData.repo || repo)}#${esc(String(conflictsData.pr || prNum))} · ${esc(conflictsData.baseRef || pr.baseRefName || 'main')} ← ${esc(conflictsData.headRef || pr.headRefName || '')}</div></div><button class="btn pr-detail__conflict-close" id="conflictDetailClose" aria-label="Close conflicts dialog">${icon('x')}</button></div>`;
			if (files.length > 1) {
				html += `<div class="pr-detail__conflict-tabs">`;
				for (const f of files) {
					const isActive = f === activeFile;
					html += `<button class="btn btn--tab${isActive ? ' is-active' : ''}" data-conflict-tab="${esc(f)}">${esc(f)}</button>`;
				}
				html += `</div>`;
			} else if (files.length === 1) {
				html += `<div class="pr-detail__conflict-file-label">${esc(files[0])}</div>`;
			}
			html += `<div class="pr-detail__conflict-body">`;
			if (details.length && details.some((d) => d.hasConflicts)) {
				let fileIdx = 0;
				for (const fd of details.filter((d) => d.hasConflicts)) {
					const isActive = fd.file === activeFile;
					const preview =
						(fd.preview || fd.rawBlock || '').slice(0, 8000) ||
						'no preview';
					const count = (preview.match(/<<<<<<</g) || []).length;
					const safeFile = fd.file.replace(/[^a-z0-9]/gi, '-');
					html += `<div data-conflict-pane="${esc(fd.file)}" class="conflict-pane${isActive ? ' is-active' : ''}"><div class="pr-detail__conflict-pane-head"><span class="pr-detail__conflict-dot"></span><span class="mono pr-detail__conflict-pane-file">${esc(fd.file)}</span><span class="pr-detail__conflict-nav"><span class="mono pr-detail__conflict-count">${count} conflict${count === 1 ? '' : 's'}</span><button class="btn btn--pg" data-conflict-prev="${esc(fd.file)}" ${count <= 1 ? 'disabled' : ''}>← Prev</button><button class="btn btn--pg" data-conflict-next="${esc(fd.file)}" ${count <= 1 ? 'disabled' : ''}>Next →</button><span class="mono pr-detail__conflict-pos" data-conflict-pos="${esc(fd.file)}">1 / ${count || 1}</span></span></div><div class="pr-detail__conflict-scroll" data-conflict-scroll="${esc(fd.file)}">${renderConflictPreview(preview, { prefix: 'conflict-' + fileIdx })}</div></div>`;
					fileIdx++;
				}
			} else {
				const raw = (conflictsData.rawPreview || '').slice(0, 8000);
				html += `<div class="pr-detail__conflict-raw">${renderConflictPreview(raw)}</div>`;
			}
			html += `</div>`;
			html += `<div class="pr-detail__conflict-foot"><button class="btn" id="conflictDetailClose2">Close</button><button class="btn primary" id="conflictDetailAutofix">Autofix PR</button></div>`;
			html += `</div>`;
			box.innerHTML = html;
			box.classList.add('modal-box--wide');
			modalEl.classList.add('open');
			const close = () => {
				modalEl.classList.remove('open');
				box.classList.remove('modal-box--wide');
			};
			document
				.getElementById('conflictDetailClose')
				?.addEventListener('click', close);
			document
				.getElementById('conflictDetailClose2')
				?.addEventListener('click', close);
			modalEl.addEventListener(
				'click',
				(e) => {
					if (e.target === modalEl) close();
				},
				{ once: true },
			);
			// tabs
			box.querySelectorAll('[data-conflict-tab]').forEach((btn) => {
				btn.addEventListener('click', () => {
					const target = btn.dataset.conflictTab;
					box.querySelectorAll('[data-conflict-tab]').forEach((b) => {
						const isActive = b.dataset.conflictTab === target;
						b.classList.toggle('is-active', isActive);
					});
					box.querySelectorAll('[data-conflict-pane]').forEach(
						(pane) => {
							const isActive =
								pane.dataset.conflictPane === target;
							pane.classList.toggle('is-active', isActive);
						},
					);
				});
			});
			// prev/next navigation per file — jumps between <<<<<<< markers
			const conflictNavState = {};
			function scrollToConflict(file, idx) {
				const pane = box.querySelector(
					`[data-conflict-pane="${CSS.escape(file)}"]`,
				);
				if (!pane) return;
				const scrollEl =
					pane.querySelector(
						`[data-conflict-scroll="${CSS.escape(file)}"]`,
					) || pane;
				const markers = pane.querySelectorAll('[data-conflict-start]');
				if (!markers.length) return;
				const clamped =
					((idx % markers.length) + markers.length) % markers.length;
				conflictNavState[file] = clamped;
				markers[clamped].scrollIntoView({
					behavior: 'smooth',
					block: 'center',
				});
				// flash highlight
				markers[clamped].classList.add('mark-flash');
				setTimeout(
					() => markers[clamped].classList.remove('mark-flash'),
					900,
				);
				const posEl = box.querySelector(
					`[data-conflict-pos="${CSS.escape(file)}"]`,
				);
				if (posEl)
					posEl.textContent = `${clamped + 1} / ${markers.length}`;
			}
			box.querySelectorAll('[data-conflict-prev]').forEach((btn) => {
				btn.addEventListener('click', () => {
					const file = btn.dataset.conflictPrev;
					const pane = box.querySelector(
						`[data-conflict-pane="${CSS.escape(file)}"]`,
					);
					const markers = pane
						? pane.querySelectorAll('[data-conflict-start]')
						: [];
					if (!markers.length) return;
					const cur = conflictNavState[file] ?? 0;
					scrollToConflict(file, cur - 1);
				});
			});
			box.querySelectorAll('[data-conflict-next]').forEach((btn) => {
				btn.addEventListener('click', () => {
					const file = btn.dataset.conflictNext;
					const pane = box.querySelector(
						`[data-conflict-pane="${CSS.escape(file)}"]`,
					);
					const markers = pane
						? pane.querySelectorAll('[data-conflict-start]')
						: [];
					if (!markers.length) return;
					const cur = conflictNavState[file] ?? 0;
					scrollToConflict(file, cur + 1);
				});
			});
			document
				.getElementById('conflictDetailAutofix')
				?.addEventListener('click', async () => {
					const mBtn = document.getElementById(
						'conflictDetailAutofix',
					);
					if (mBtn) {
						mBtn.disabled = true;
						mBtn.innerHTML = `<span class="spinner pr__spinner--sm"></span> starting…`;
					}
					try {
						document.getElementById('autofixConflictBtn')?.click();
						// give the main handler a tick to plant its optimistic "starting…" state
						await new Promise((r) => setTimeout(r, 200));
						close();
						showToast('Autofix starting…', 2500);
					} catch {
						if (mBtn) {
							mBtn.disabled = false;
							mBtn.textContent = 'Autofix PR';
						}
					}
				});
		}
		window.openConflictDetailModal = openConflictDetailModal;
		// diff cache + abort guard: don't re-fetch same PR if already painted, abort in-flight if re-entered
		const _diffKey = `${repo}:${prNum}`;
		// if we already have this diff cached, keep the initially-rendered HTML and just bind toggles
		if (window._diffCache && window._diffCache[_diffKey]) {
			window._lastDiffKey = _diffKey;
			bindDiffToggles();
			updateDiffConflictCount(window._diffCache[_diffKey].conflicted);
			// The cached render may predate conflict info — patch badges in.
			if (
				pr.mergeable === 'CONFLICTING' &&
				!window._diffCache[_diffKey].conflicted
			) {
				getConflictsCached(null, {
					baseRef: pr.baseRefName,
					headRef: pr.headRefName,
				}).then(
					(jj) => {
						try {
							if (!jj || !jj.conflicts) return;
							if (
								S.view !== 'pr' ||
								S.selectedRepo !== repo ||
								String(S.selectedPR) !== String(prNum)
							)
								return;
							const set = new Set(jj.conflicts);
							window._diffCache[_diffKey].conflicted = set;
							const el = document.getElementById('diffWrap');
							let marked = 0;
							if (el) marked = markConflictedFiles(el, set);
							updateDiffConflictCount(set);
							_conflictJumpIdx = -1;
							buildDiffFileIndex();
							if (marked > 0) {
								const live =
									document.getElementById('diffConflictLive');
								if (live)
									live.textContent = `${set.size} file${set.size === 1 ? '' : 's'} marked conflicted`;
							}
						} catch {}
					},
					() => {},
				);
			}
			return;
		}
		const _diffEl = document.getElementById('diffWrap');
		if (
			window._lastDiffKey === _diffKey &&
			_diffEl &&
			_diffEl.dataset.loaded === '1' &&
			!_diffEl.innerHTML.includes('Loading diff')
		) {
			bindDiffToggles();
			const _c = window._diffCache && window._diffCache[_diffKey];
			updateDiffConflictCount(_c && _c.conflicted);
			return;
		}
		if (window._prDiffPending) {
			try {
				window._prDiffPending.abort();
			} catch {}
		}
		const _ctrl = new AbortController();
		window._prDiffPending = _ctrl;
		// Two-phase paint (GH #116): the diff fetch starts immediately and
		// renders the moment it arrives; conflict badges patch in whenever
		// /conflicts resolves. Neither waits for the other.
		const _diffP = fetch(`/api/prs/${repo}/${prNum}/diff`, {
			signal: _ctrl.signal,
		});
		// Pre-handled so early returns below never leave an unhandled rejection.
		_diffP.catch(() => {});
		// Patch conflict badges onto the live diff (or the cache for later
		// renders). The stale-view guard keeps slow responses from marking a
		// PR the user already navigated away from.
		const _patchConflicts = (set) => {
			try {
				if (
					!set ||
					S.view !== 'pr' ||
					S.selectedRepo !== repo ||
					String(S.selectedPR) !== String(prNum)
				)
					return;
				const el = document.getElementById('diffWrap');
				// markConflictedFiles returns the newly-marked count: announce
				// late arrivals politely so a reader mid-diff hears rows turn.
				let marked = 0;
				if (el && el.dataset.loaded === '1')
					marked = markConflictedFiles(el, set);
				updateDiffConflictCount(set);
				_conflictJumpIdx = -1;
				// flags ride the file-index chips too — rebuild so the
				// ranking reflects the late arrivals.
				buildDiffFileIndex();
				if (marked > 0) {
					const live = document.getElementById('diffConflictLive');
					if (live)
						live.textContent = `${set.size} file${set.size === 1 ? '' : 's'} marked conflicted`;
				}
				const cached = window._diffCache && window._diffCache[_diffKey];
				if (cached && !cached.conflicted) cached.conflicted = set;
			} catch {}
		};
		let _conflictedForDiff = null;
		if (pr.mergeable === 'CONFLICTING') {
			getConflictsCached(_ctrl.signal, {
				baseRef: pr.baseRefName,
				headRef: pr.headRefName,
			}).then(
				(jj) => {
					if (_ctrl.signal.aborted) return;
					if (jj && jj.conflicts) {
						_conflictedForDiff = new Set(jj.conflicts);
						_patchConflicts(_conflictedForDiff);
					}
				},
				() => {},
			);
		}
		if (_ctrl.signal.aborted) return;
		// serve from cache if we raced and it appeared while we fetched conflicts
		if (window._diffCache && window._diffCache[_diffKey]) {
			const cached = window._diffCache[_diffKey];
			_conflictedForDiff = _conflictedForDiff || cached.conflicted;
			const el = document.getElementById('diffWrap');
			if (el && el.dataset.loaded !== '1') {
				el.innerHTML = renderDiff(
					cached.text,
					_conflictedForDiff,
					diffFilesOpts(repo, prNum),
				);
				el.dataset.loaded = '1';
			}
			updateDiffStats(cached.text);
			updateDiffConflictCount(_conflictedForDiff || cached.conflicted);
			bindDiffToggles();
			// Badges may still land after this paint — patch them in.
			if (
				pr.mergeable === 'CONFLICTING' &&
				!_conflictedForDiff &&
				!cached.conflicted
			) {
				getConflictsCached(null, {
					baseRef: pr.baseRefName,
					headRef: pr.headRefName,
				}).then(
					(jj) => {
						if (jj && jj.conflicts)
							_patchConflicts(new Set(jj.conflicts));
					},
					() => {},
				);
			}
			if (window._prDiffPending === _ctrl) window._prDiffPending = null;
			return;
		}
		try {
			const r = await _diffP;
			const text = await r.text();
			if (_ctrl.signal.aborted) return;
			window._diffCache = window._diffCache || {};
			window._diffCache[_diffKey] = {
				text,
				conflicted: _conflictedForDiff,
			};
			window._lastDiffKey = _diffKey;
			const el = document.getElementById('diffWrap');
			if (el) {
				el.innerHTML = renderDiff(
					text,
					_conflictedForDiff,
					diffFilesOpts(repo, prNum),
				);
				el.dataset.loaded = '1';
			}
			updateDiffStats(text);
			updateDiffConflictCount(_conflictedForDiff);
			bindDiffToggles();
		} catch (e) {
			if (e.name === 'AbortError') return;
			const el = document.getElementById('diffWrap');
			if (el)
				el.innerHTML = `<div class="pr-detail__diff-error">Diff failed: ${esc(e.message)}</div>`;
		} finally {
			if (window._prDiffPending === _ctrl) window._prDiffPending = null;
		}
	} finally {
		window._renderingPR = false;
	}
}

// Fill the diff header (file/add/del counts) once the diff text arrives.
// The header renders `…` placeholders until then (GH #116).
function updateDiffStats(diffText) {
	try {
		const s = countDiffStats(diffText);
		const f = document.getElementById('diffFileCount');
		if (f) f.textContent = `${s.files} file${s.files === 1 ? '' : 's'}`;
		const a = document.getElementById('diffAddCount');
		if (a) a.textContent = `+${s.adds}`;
		const d = document.getElementById('diffDelCount');
		if (d) d.textContent = `-${s.dels}`;
	} catch {}
}

// Expand-all head button: one press expands every truncated file (each
// follows the same step rule as its own button), then the label swaps to
// Collapse all. Hidden when nothing is truncated — a small diff keeps a
// quiet head. Label derives from the DOM, so it can never desync.
export function syncExpandAll() {
	try {
		const wrap = document.getElementById('diffWrap');
		const btn = document.getElementById('diffExpandAll');
		if (!wrap || !btn) return;
		const expandable = wrap.querySelectorAll(
			'[data-diff-expand],[data-diff-expand-rest]',
		).length;
		const collapsible = wrap.querySelectorAll(
			'[data-diff-collapse]',
		).length;
		if (!expandable && !collapsible) {
			btn.classList.add('is-hidden');
			return;
		}
		btn.classList.remove('is-hidden');
		btn.textContent = expandable ? 'Expand all' : 'Collapse all';
	} catch (e) {
		console.warn('[grom:diff] syncExpandAll failed', e);
	}
}

export function expandCollapseAll() {
	try {
		const wrap = document.getElementById('diffWrap');
		if (!wrap) return;
		const expandable = [
			...wrap.querySelectorAll(
				'[data-diff-expand],[data-diff-expand-rest]',
			),
		];
		const collapsing = !expandable.length;
		const todo = expandable.length
			? expandable
			: [...wrap.querySelectorAll('[data-diff-collapse]')];
		if (!todo.length) return;
		// one announcement, one focus move: the per-row role=status nodes
		// stay silent while the bulk swap runs, then the summary lands once.
		const statuses = [
			...wrap.querySelectorAll('.diff-more[role="status"]'),
		];
		statuses.forEach((r) => r.removeAttribute('role'));
		let done = 0;
		for (const bb of todo) {
			let ok = false;
			if (bb.dataset.diffCollapse) ok = collapseBackButton(bb, false);
			else if (bb.dataset.diffExpandRest)
				ok = expandRestButton(bb, false);
			else ok = expandMoreButton(bb, false);
			if (ok) done++;
		}
		statuses.forEach((r) => r.setAttribute('role', 'status'));
		const live = document.getElementById('diffBulkLive');
		if (live)
			live.textContent = collapsing
				? `Collapsed ${done} of ${todo.length} files`
				: `Expanded ${done} of ${todo.length} files`;
		const back = document.getElementById('diffExpandAll');
		if (back) back.focus({ preventScroll: true });
		syncExpandAll();
	} catch (e) {
		console.warn('[grom:diff] expandCollapseAll failed', e);
	}
}

// One file's expand/collapse step, shared by the delegated per-file buttons
// and the bulk Expand all. focus=false keeps bulk runs quiet: no per-file
// refocus — the bulk caller moves focus once and announces once.
function expandMoreButton(b, focus = true) {
	const id = b.dataset.diffExpand;
	if (!id) return false;
	const total = Number(b.dataset.diffTotal);
	const wrap = document.getElementById(id);
	if (!wrap) {
		console.warn('[grom:diff] expand target missing for', id);
		return false;
	}
	// past the step threshold the first expand stops partway — a 10k-line
	// lockfile jumping straight to full DOM is the freeze truncation
	// exists to prevent.
	if (total > EXPAND_STEP_LINES) {
		const part = expandDiffFilePartial(id, EXPAND_STEP_LINES);
		if (!part) {
			console.warn('[grom:diff] no stepped body for', id);
			return false;
		}
		wrap.innerHTML = `<pre class="file-pre">${part}</pre>`;
		syncNowrapTabindex();
		const row = b.closest('.diff-more');
		const count = row?.querySelector('[data-diff-count]');
		if (count)
			count.textContent = `showing first ${EXPAND_STEP_LINES} of ${total} lines`;
		b.textContent = `Show remaining ${total - EXPAND_STEP_LINES} lines`;
		b.dataset.diffExpandRest = id;
		b.setAttribute('aria-expanded', 'false');
		delete b.dataset.diffExpand;
	} else {
		const full = expandDiffFile(id);
		if (!full) {
			console.warn('[grom:diff] no expanded body for', id);
			return false;
		}
		wrap.innerHTML = `<pre class="file-pre">${full}</pre>`;
		// fresh node: re-apply nowrap tab stops (the replaced pre took
		// its tabindex with it).
		syncNowrapTabindex();
		// swap to collapse: same row announces the new state (it carries
		// role=status) and focus stays on the button that acted.
		const row = b.closest('.diff-more');
		const count = row?.querySelector('[data-diff-count]');
		if (count)
			count.textContent = `showing all ${b.dataset.diffTotal} lines`;
		b.textContent = 'Show fewer';
		b.dataset.diffCollapse = id;
		b.setAttribute('aria-expanded', 'true');
		delete b.dataset.diffExpand;
	}
	if (focus) b.focus();
	// remember across re-renders; keep the head button honest.
	rememberExpanded(
		window._lastDiffKey,
		wrap.closest('.file-block')?.dataset.diffFile,
		true,
	);
	syncExpandAll();
	return true;
}

function expandRestButton(b, focus = true) {
	const id = b.dataset.diffExpandRest;
	if (!id) return false;
	const full = expandDiffFile(id);
	const wrap = document.getElementById(id);
	if (!full || !wrap) {
		console.warn('[grom:diff] no full body for', id);
		return false;
	}
	wrap.innerHTML = `<pre class="file-pre">${full}</pre>`;
	syncNowrapTabindex();
	const row = b.closest('.diff-more');
	const count = row?.querySelector('[data-diff-count]');
	if (count) count.textContent = `showing all ${b.dataset.diffTotal} lines`;
	b.textContent = 'Show fewer';
	b.dataset.diffCollapse = id;
	b.setAttribute('aria-expanded', 'true');
	delete b.dataset.diffExpandRest;
	if (focus) b.focus();
	rememberExpanded(
		window._lastDiffKey,
		wrap.closest('.file-block')?.dataset.diffFile,
		true,
	);
	syncExpandAll();
	return true;
}

function collapseBackButton(b, focus = true) {
	const id = b.dataset.diffCollapse;
	if (!id) return false;
	const wrap = document.getElementById(id);
	const back = collapseDiffFile(id);
	if (!back || !wrap) {
		console.warn('[grom:diff] no collapsed body for', id);
		return false;
	}
	wrap.innerHTML = `<pre class="file-pre">${back}</pre>`;
	syncNowrapTabindex();
	const row = b.closest('.diff-more');
	const count = row?.querySelector('[data-diff-count]');
	if (count)
		count.textContent = `showing first ${b.dataset.diffMax} of ${b.dataset.diffTotal} lines`;
	b.textContent = `Show all ${b.dataset.diffTotal} lines`;
	b.dataset.diffExpand = id;
	b.setAttribute('aria-expanded', 'false');
	delete b.dataset.diffCollapse;
	if (focus) b.focus();
	rememberExpanded(
		window._lastDiffKey,
		wrap.closest('.file-block')?.dataset.diffFile,
		false,
	);
	syncExpandAll();
	return true;
}

// Open a file block (unhide a head-collapsed body), scroll it into view,
// and land focus on its head. Shared by the conflict jump and the file
// index — one triage motion for both.
function focusFileBlock(block) {
	try {
		if (!block) return false;
		const head = block.querySelector('[data-toggle]');
		const bodyId = head && head.dataset.toggle;
		const body = bodyId && document.getElementById(bodyId);
		if (body && body.classList.contains('is-hidden')) {
			body.classList.remove('is-hidden');
			const wrap = head.closest('.file-block-head');
			if (wrap) wrap.classList.add('is-open');
			head.setAttribute('aria-expanded', 'true');
		}
		block.scrollIntoView({ block: 'start' });
		if (head) head.focus({ preventScroll: true });
		return true;
	} catch (e) {
		console.warn('[grom:diff] focusFileBlock failed', e);
		return false;
	}
}

// File index for the diff head: one chip per file, churn-sorted, conflict
// flags riding along — the ranking a 20-file clean PR otherwise lacks.
// Hidden under two files (nothing to triage). Rebuilt on every render and
// every conflict patch; clicks reuse the shared focus motion.
export function buildDiffFileIndex() {
	try {
		const wrap = document.getElementById('diffWrap');
		const box = document.getElementById('diffFileIndex');
		if (!wrap || !box) return;
		// every render rebuilds the list, so the cycle restarts with it —
		// same staleness guard as the conflict-set patch above.
		resetConflictJump();
		const blocks = [...wrap.querySelectorAll('.file-block')];
		if (blocks.length < 2) {
			box.classList.add('is-hidden');
			box.innerHTML = '';
			return;
		}
		const rows = blocks
			.map((b) => {
				const name = (b.dataset && b.dataset.diffFile) || 'file';
				const counts =
					b.querySelector('.file-counts')?.textContent?.trim() || '';
				const m = /\+(\d+)\s*−(\d+)/.exec(counts);
				return {
					name,
					counts,
					churn: m ? Number(m[1]) + Number(m[2]) : 0,
					conflicted: b.classList.contains('is-conflicted'),
				};
			})
			// churn first, conflicted pins above clean on ties, name last —
			// the ranking answers biggest-first and, on equal churn,
			// riskiest-first.
			.sort(
				(a, b) =>
					b.churn - a.churn ||
					Number(b.conflicted) - Number(a.conflicted) ||
					(a.name < b.name ? -1 : 1),
			);
		box.innerHTML = rows
			.map(
				(r) =>
					`<button class="btn btn--clear diff-file-chip${r.conflicted ? ' is-conflicted' : ''}" data-index-file="${esc(r.name)}"><span class="mono">${esc(r.name)}</span><span class="mono diff-file-chip-counts">${esc(r.counts)}</span>${r.conflicted ? '<span class="sr-only">, conflicted</span>' : ''}</button>`,
			)
			.join('');
		box.classList.remove('is-hidden');
		box.querySelectorAll('[data-index-file]').forEach((ch) => {
			ch.addEventListener('click', () => {
				const target = [...wrap.querySelectorAll('.file-block')].find(
					(b) => b.dataset.diffFile === ch.dataset.indexFile,
				);
				focusFileBlock(target);
			});
		});
	} catch (e) {
		console.warn('[grom:diff] buildDiffFileIndex failed', e);
	}
}

// Expanded files remembered across re-renders (a poll or cache refresh
// rebuilds _pendingBodies, and an expanded file snapping back to 500 lines
// silently is the failure this exists to kill). Keyed by diff key, pruned
// to it — a stale key never resurrects bodies for another PR.
function rememberExpanded(key, name, on) {
	try {
		window._diffExpanded = window._diffExpanded || {};
		if (window._diffExpanded.key !== key)
			window._diffExpanded = { key, names: [] };
		const names = window._diffExpanded.names;
		const i = names.indexOf(name);
		if (on && i === -1) names.push(name);
		if (!on && i !== -1) names.splice(i, 1);
	} catch (e) {
		console.warn('[grom:diff] rememberExpanded failed', e);
	}
}

function reapplyExpanded(key) {
	try {
		if (!window._diffExpanded || window._diffExpanded.key !== key) return;
		const prev = document.activeElement;
		for (const name of [...window._diffExpanded.names]) {
			const block = [
				...document.querySelectorAll('#diffWrap .file-block'),
			].find((b) => b.dataset.diffFile === name);
			const btn = block?.querySelector('[data-diff-expand]');
			if (!block || !btn) {
				rememberExpanded(key, name, false);
				continue;
			}
			btn.click();
			// stepped restores finish the walk: the user already chose
			// to see more, so a re-render shouldn't park them mid-step.
			const rest = block.querySelector('[data-diff-expand-rest]');
			if (rest) rest.click();
		}
		syncExpandAll();
		if (prev && prev.focus) prev.focus({ preventScroll: true });
	} catch (e) {
		console.warn('[grom:diff] reapplyExpanded failed', e);
	}
}

// Conflict roll-up for the diff head: `N conflicted` chip + jump button.
// Hidden (is-hidden) when there is nothing to triage, so a clean PR keeps
// the head to files/adds/dels. Exported for tests; the live region doubles
// as the late-repaint announcement (P3) — a reader mid-diff hears rows turn.
export function updateDiffConflictCount(set) {
	try {
		const n = set && typeof set.size === 'number' ? set.size : 0;
		const chip = document.getElementById('diffConflictCount');
		const jump = document.getElementById('diffConflictJump');
		const prev = document.getElementById('diffConflictPrev');
		if (chip)
			if (n > 0) {
				chip.textContent = `${n} conflicted`;
				chip.classList.remove('is-hidden');
			} else {
				chip.textContent = '';
				chip.classList.add('is-hidden');
			}
		if (jump) jump.classList.toggle('is-hidden', n === 0);
		if (prev) prev.classList.toggle('is-hidden', n === 0);
		// a new conflict set restarts the cycle — otherwise Next lands
		// mid-list while announcing "i of N" as if the cycle just started.
		resetConflictJump();
	} catch (e) {
		console.warn('[grom:diff] updateDiffConflictCount failed', e);
	}
}

// The cycle index is module-global but the block list is per-render: every
// fresh list restarts at the top instead of landing mid-list.
export function resetConflictJump() {
	_conflictJumpIdx = -1;
}

// Cycle focus through conflicted file blocks. The head counts files/adds/
// dels but not conflicts — this is the triage path that answers "where does
// it hurt" without linear scanning N blocks. Anchor-jumps via scrollIntoView
// + head focus so keyboard readers land on the block, not past it.
let _conflictJumpIdx = -1;

function announceConflictJump(blocks, block) {
	const live = document.getElementById('diffConflictLive');
	if (live) {
		const name = (block.dataset && block.dataset.diffFile) || 'file';
		live.textContent = `Conflicted file ${_conflictJumpIdx + 1} of ${blocks.length}: ${name}`;
	}
}

export function jumpToNextConflict() {
	try {
		const blocks = [
			...document.querySelectorAll('#diffWrap .file-block.is-conflicted'),
		];
		if (!blocks.length) {
			announceNoConflicts();
			return false;
		}
		_conflictJumpIdx = (_conflictJumpIdx + 1) % blocks.length;
		const block = blocks[_conflictJumpIdx];
		if (!focusFileBlock(block)) return false;
		// position readout — cycling blind across N files is the complaint
		// that kept this a P1. reuses the head live region.
		announceConflictJump(blocks, block);
		return true;
	} catch (e) {
		console.warn('[grom:diff] jumpToNextConflict failed', e);
		return false;
	}
}

function announceNoConflicts() {
	try {
		const live = document.getElementById('diffConflictLive');
		if (live) live.textContent = 'No conflicted files in this diff';
	} catch {}
}

export function jumpToPrevConflict() {
	try {
		const blocks = [
			...document.querySelectorAll('#diffWrap .file-block.is-conflicted'),
		];
		if (!blocks.length) {
			announceNoConflicts();
			return false;
		}
		_conflictJumpIdx =
			(_conflictJumpIdx - 1 + blocks.length) % blocks.length;
		const block = blocks[_conflictJumpIdx];
		if (!focusFileBlock(block)) return false;
		announceConflictJump(blocks, block);
		return true;
	} catch (e) {
		console.warn('[grom:diff] jumpToPrevConflict failed', e);
		return false;
	}
}

// GROM-14: long-line mode — 'wrap' (default) or 'nowrap' (per-file h-scroll).
// Persisted so the choice survives re-renders and reloads; read before first
// paint (renderPR seeds both the switch and .is-nowrap from it) to avoid a flash.
export function getDiffWrapMode() {
	try {
		return localStorage.getItem('grom:diffWrap') === 'nowrap'
			? 'nowrap'
			: 'wrap';
	} catch {
		return 'wrap';
	}
}

// Bound right after $app.innerHTML (not in bindDiffToggles, which waits on
// the diff fetch) so the switch works while the diff is still loading. The
// dataset guard makes repeat binds a no-op; the handler itself is idempotent
// (mode derives from checkbox state), so it can never desync the class.
function bindDiffWrapToggle() {
	const el = document.getElementById('diffWrapToggle');
	if (!el || el.dataset.bound) return;
	el.dataset.bound = '1';
	el.addEventListener('change', (e) => {
		const mode = e.target.checked ? 'wrap' : 'nowrap';
		try {
			localStorage.setItem('grom:diffWrap', mode);
		} catch {}
		document
			.getElementById('diffWrap')
			?.classList.toggle('is-nowrap', mode === 'nowrap');
		syncNowrapTabindex();
		// the visible caption just says Wrap — announce the off state so
		// the effect isn't title-only for keyboard/SR switch users.
		const live = document.getElementById('diffBulkLive');
		if (live)
			live.textContent =
				mode === 'nowrap'
					? 'Sideways scroll on — swipe horizontally to read long lines'
					: 'Wrap on — long lines wrap';
	});
}

// Per-file "View on …" link for the diff renderer: real files-tab URL for
// the repo/scm at hand (without it the renderer omits the link — a fake
// affordance is worse than none).
function diffFilesOpts(repo, prNum) {
	try {
		const { scm, host } = getRepoScmHost(repo);
		return {
			filesUrl: scmPrFilesUrl(repo, prNum, scm, host),
			filesLabel: `View on ${scmLabel(scm)}`,
		};
	} catch {
		return {};
	}
}

// Sideways-scroll containers are mouse-only by default: in nowrap mode each
// .file-pre gets a tab stop + label so keyboard readers can enter the
// scrolled region; in wrap mode they come back off (no point tabbing
// through N unfocusable-at-rest blocks). Runs after every diff render and
// on every Wrap flip.
export function syncNowrapTabindex() {
	const wrap = document.getElementById('diffWrap');
	if (!wrap) return;
	const nowrap = wrap.classList.contains('is-nowrap');
	wrap.querySelectorAll('.file-pre').forEach((pre) => {
		if (nowrap) {
			pre.setAttribute('tabindex', '0');
			const block = pre.closest('.file-block');
			const name = (block && block.dataset.diffFile) || 'diff';
			pre.setAttribute(
				'aria-label',
				`Diff lines for ${name}, sideways scroll`,
			);
		} else {
			pre.removeAttribute('tabindex');
			pre.removeAttribute('aria-label');
		}
	});
}

// Delegated once: expand/collapse buttons come and go with re-renders (and
// the button itself swaps datasets on every toggle), so per-node listeners
// would miss late-added nodes and stack on re-binds. One document listener
// scoped to #diffWrap covers every present and future more-row button.
let _diffToggleDelegated = false;

export function bindDiffToggles() {
	document.querySelectorAll('[data-toggle]').forEach((h) => {
		// the head owns the is-open look (glyph chevron); the toggle owns
		// the aria state. file heads are native buttons now, but other
		// surfaces still use div toggles — hence the (head || h) fallback.
		const head = h.closest('.file-block-head');
		const syncHead = () =>
			h.setAttribute(
				'aria-expanded',
				(head || h).classList.contains('is-open') ? 'true' : 'false',
			);
		syncHead();
		h.addEventListener('click', (e) => {
			const id = h.dataset.toggle;
			const el = document.getElementById(id);
			if (!el) return;
			el.classList.toggle('is-hidden');
			(head || h).classList.toggle('is-open');
			syncHead();
		});
		// non-button toggles need the keyboard path the native buttons get
		// free. guarded so a second bindDiffToggles on the same DOM stays
		// a single listener; native buttons return early (their click
		// already covers Enter/Space — handling it here would double-fire).
		if (h.dataset.toggleKeys) return;
		h.dataset.toggleKeys = '1';
		h.addEventListener('keydown', (e) => {
			if (e.key !== 'Enter' && e.key !== ' ') return;
			if (e.target !== h) return;
			if (h.tagName === 'BUTTON') return;
			const id = h.dataset.toggle;
			const el = document.getElementById(id);
			if (!el) return;
			e.preventDefault();
			el.classList.toggle('is-hidden');
			(head || h).classList.toggle('is-open');
			syncHead();
		});
	});
	// per-render refresh: unlike the delegation below, these run on every
	// bind. (they used to sit after the once-guard and silently never ran.)
	syncNowrapTabindex();
	syncExpandAll();
	buildDiffFileIndex();
	// head buttons live in the re-rendered head — a refresh replaces the
	// nodes, so the bound-check runs every bind, not just the first. the
	// dataset flag keeps it idempotent; only the document delegation below
	// is truly once-only.
	const _jump = document.getElementById('diffConflictJump');
	if (_jump && !_jump.dataset.bound) {
		_jump.dataset.bound = '1';
		_jump.addEventListener('click', () => jumpToNextConflict());
	}
	const _prev = document.getElementById('diffConflictPrev');
	if (_prev && !_prev.dataset.bound) {
		_prev.dataset.bound = '1';
		_prev.addEventListener('click', () => jumpToPrevConflict());
	}
	const _all = document.getElementById('diffExpandAll');
	if (_all && !_all.dataset.bound) {
		_all.dataset.bound = '1';
		_all.addEventListener('click', () => expandCollapseAll());
	}
	if (_diffToggleDelegated) {
		reapplyExpanded(window._lastDiffKey);
		syncExpandAll();
		return;
	}
	_diffToggleDelegated = true;
	document.addEventListener('click', (e) => {
		const b =
			e.target instanceof Element
				? e.target.closest(
						'[data-diff-expand],[data-diff-expand-rest],[data-diff-collapse]',
					)
				: null;
		if (!b || !document.getElementById('diffWrap')?.contains(b)) return;
		e.stopPropagation();
		if (b.dataset.diffExpand) expandMoreButton(b);
		else if (b.dataset.diffExpandRest) expandRestButton(b);
		else if (b.dataset.diffCollapse) collapseBackButton(b);
	});
	// conflict jump lives in the diff head (outside #diffWrap) — bound
	// above on every render, since re-renders replace the node. the
	// delegation below is the only truly once-only work here.
	// delegation is attached above, so remembered expansions can replay now.
	reapplyExpanded(window._lastDiffKey);
	syncExpandAll();
}

export function openMergeModal(repo, pr, bugId) {
	const railDel =
		document.getElementById('deleteBranchRail')?.checked || false;
	const railAuto = document.getElementById('autoMergeRail')?.checked || false;
	let branchName = '';
	let _blocked = false;
	let _ciPending = false;
	try {
		const r = S.overview?.repos.find((x) => x.repo === repo);
		const p = r?.openPRs.find((x) => String(x.number) === String(pr));
		branchName = p?.headRefName || '';
		_ciPending = p?.ci === 'pending';
		const _mc = getMergeCfg(repo);
		_blocked =
			_mc.blockOnChangesRequested &&
			String(p?.reviewDecision || '').toUpperCase() ===
				'CHANGES_REQUESTED';
	} catch {}
	if (!branchName && bugId) branchName = 'fix/' + bugId;
	const _scmForHeader = (() => {
		try {
			const _r = S.overview?.repos.find((x) => x.repo === repo);
			return (
				_r?.scm ||
				getRepoScmHost(repo).scm ||
				'github'
			).toLowerCase();
		} catch {
			return 'github';
		}
	})();
	const _supportsAuto = ['github', 'gitlab', 'forgejo'].includes(
		_scmForHeader,
	);
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="modal-pad">${modalHeaderHtml(`Merge PR #${pr}?`, `provider: ${_scmForHeader}`)}${_blocked ? `<div class="meta">Blocked: changes requested — resolve or force</div>` : ''}<div class="mono pr-detail__merge-branch-line">Branch <span class="pr__strong">${esc(branchName || 'fix/' + (bugId || ''))}</span> → ${esc(repo)}</div>${_scmForHeader === 'github' ? `<pre class="pr-detail__merge-cmd">gh pr merge ${pr} --repo ${repo} --squash<span id="mPreSuffix"></span></pre>` : ''}<label class="pr-detail__merge-check"><input type="checkbox" id="deleteBranchCheck"${railDel ? ' checked' : ''}> Delete branch after merge</label><label class="pr-detail__merge-check"><input type="checkbox" id="mergeBg"> Run in background</label>${_supportsAuto ? `<label class="pr-detail__merge-check"><input type="checkbox" id="mergeAutoCheck"${railAuto || _ciPending ? ' checked' : ''}> Merge when checks pass (queue auto-merge)</label>` : `<div class="meta">Auto-merge isn't supported on ${_scmForHeader}.</div>`}<div class="pr-detail__merge-actions"><button class="btn" id="mCancel">Cancel</button><button class="btn primary" id="mDo">Merge now</button></div></div>`;
	const _modalEl = document.getElementById('modal');
	_modalEl.classList.add('is-drawer');
	_modalEl.classList.add('open');
	const delCheck = document.getElementById('deleteBranchCheck');
	const autoCheck = document.getElementById('mergeAutoCheck');
	const mDoBtn0 = document.getElementById('mDo');
	const updateCmd = () => {
		const auto = !!autoCheck?.checked;
		const suffix =
			(delCheck.checked ? ' --delete-branch' : '') +
			(auto ? ' --auto' : '');
		const s2 = document.getElementById('mPreSuffix');
		if (s2) s2.textContent = suffix;
		if (mDoBtn0)
			mDoBtn0.textContent = auto ? 'Queue auto-merge' : 'Merge now';
	};
	delCheck.addEventListener('change', updateCmd);
	autoCheck?.addEventListener('change', updateCmd);
	updateCmd();
	document.getElementById('mCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	document.getElementById('mDo').onclick = async () => {
		const deleteBranch = delCheck.checked;
		const bg = !!document.getElementById('mergeBg')?.checked;
		const auto =
			_supportsAuto &&
			!!document.getElementById('mergeAutoCheck')?.checked;
		const btn = document.getElementById('mDo');
		openDrawer(ansiToHtml(auto ? 'Queueing auto-merge…' : 'Merging…'));
		btn.disabled = true;
		btn.innerHTML = ansiToHtml(auto ? 'Queueing…' : 'Merging…');
		const stepEl = document.getElementById('railStep1');
		if (stepEl) {
			stepEl.classList.add('is-warn');
			const suffix =
				(deleteBranch ? ' --delete-branch' : '') +
				(auto ? ' --auto' : '');
			stepEl.innerHTML = `<span class="pr-detail__merge-status-icon"><span class="spinner pr__spinner"></span></span><div class="pr__flex-fill"><div class="pr-detail__merge-status-title">${auto ? 'Queueing auto-merge…' : 'Merging…'}</div>${_scmForHeader === 'github' ? `<div class="mono pr-detail__merge-status-cmd">gh pr merge ${pr} --squash${suffix}</div>` : ''}<div class="shimmer-bar pr__spaced-block"></div></div>`;
		}
		try {
			const r = await fetch('/api/merge', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					repo,
					pr,
					deleteBranch,
					background: bg,
					auto,
				}),
			});
			const j = await r.json();
			if (j.background && j.taskId) {
				if (auto) {
					try {
						markAutoMergeQueued(repo, pr);
					} catch {}
				}
				closeDrawer({ clear: true });
				const _m2 = document.getElementById('modal');
				_m2.classList.remove('is-drawer');
				_m2.classList.remove('open');
				trackBackgroundTask(
					j.taskId,
					'merge',
					'Merging ' + repo + '#' + pr,
				);
				return;
			}
			if (j.ok) {
				if (j.autoQueued) {
					try {
						markAutoMergeQueued(repo, pr);
					} catch {}
					try {
						clearPrMergeFailure(repo, pr);
					} catch {}
					openDrawer(
						ansiToHtml(
							'Auto-merge queued ✓\nPR #' +
								pr +
								' will merge the moment checks go green — no need to wait around.\n\n' +
								JSON.stringify(j, null, 2),
						),
						{ log: true },
					);
					setTimeout(async () => {
						closeDrawer({ clear: true });
						const _m3 = document.getElementById('modal');
						_m3.classList.remove('is-drawer');
						_m3.classList.remove('open');
						await load();
						if (!shouldRenderPr(repo, pr)) return;
						S.view = 'pr';
						await renderPR();
						updateChrome();
					}, 600);
					btn.innerHTML = icon('check') + ' Queued';
					return;
				}
				if (j.alreadyMerged)
					openDrawer(
						ansiToHtml(
							(j.warning ||
								'PR already merged — treating as success.') +
								'\n\n' +
								JSON.stringify(j, null, 2),
						),
						{ log: true },
					);
				else
					openDrawer(
						ansiToHtml(
							'Merged ✓\n' +
								(j.result?.stdout || '') +
								'\n' +
								JSON.stringify(j, null, 2),
						),
						{ log: true },
					);
				const chk = document.getElementById('check-merge');
				if (chk) {
					chk.classList.add('done');
					chk.innerHTML = icon('check');
				}
				try {
					prunePrFromOverview(repo, pr);
					markPrSettled(repo, pr);
					clearPrMergeFailure(repo, pr);
					unmarkAutoMergeQueued(repo, pr);
					updateChrome();
				} catch {}
				setTimeout(async () => {
					closeDrawer({ clear: true });
					const _m3 = document.getElementById('modal');
					_m3.classList.remove('is-drawer');
					_m3.classList.remove('open');
					await load();
					// the merge may have finished after the user navigated away —
					// don't yank them back: load() already refreshed their view.
					if (!shouldRenderPr(repo, pr)) return;
					S.view = 'pr';
					await renderPR();
					updateChrome();
				}, 600);
				btn.innerHTML = ansiToHtml('Merged');
				return;
			}
			let msg = j.error || 'Merge failed';
			const isConflict =
				String(j.mergeable || '').toUpperCase() === 'CONFLICTING' ||
				/conflict|conflicting|merge conflicts|is a draft|draft —/i.test(
					j.error || '',
				) ||
				/conflict/i.test(j.raw || '');
			// persist so the PR list row + detail rail still flag it after the modal closes
			try {
				recordPrMergeFailure(repo, pr, {
					error: j.error,
					raw: j.raw,
					retryable: !!j.retryable,
				});
			} catch {}
			if (j.retryable)
				msg +=
					'\n\nThis was a transient GitHub hiccup — retry in a few seconds, or check https://github.com/' +
					repo +
					'/pull/' +
					pr;
			if (isConflict)
				msg +=
					'\n\nFix conflicts or mark ready before retrying — "Retry" would fail again.';
			openDrawer(
				ansiToHtml(
					msg +
						'\n\n' +
						(j.raw
							? j.raw.slice(0, 1200)
							: JSON.stringify(j, null, 2)),
				),
				{ log: true },
			);
			btn.disabled = false;
			if (isConflict) {
				btn.innerHTML = ansiToHtml('Close');
				btn.onclick = () => {
					closeDrawer({ clear: true });
					const _m4 = document.getElementById('modal');
					_m4.classList.remove('is-drawer');
					_m4.classList.remove('open');
				};
			} else {
				btn.innerHTML = ansiToHtml('Retry merge');
			}
		} catch (e) {
			try {
				recordPrMergeFailure(repo, pr, {
					error: e.message,
					raw: '',
					retryable: /timeout|network|failed to fetch|502|504/i.test(
						e.message || '',
					),
				});
			} catch {}
			openDrawer(ansiToHtml('Failed: ' + e.message), { log: true });
			btn.disabled = false;
			const isConflictErr = /conflict|draft/i.test(e.message || '');
			if (isConflictErr) {
				btn.innerHTML = ansiToHtml('Close');
				btn.onclick = () => {
					closeDrawer({ clear: true });
					const _m5 = document.getElementById('modal');
					_m5.classList.remove('is-drawer');
					_m5.classList.remove('open');
				};
			} else {
				btn.innerHTML = ansiToHtml('Retry merge');
			}
		}
	};
}
export function openDeployModal(repo) {
	const rInfo = S.overview?.repos.find((x) => x.repo === repo);
	const cmd =
		rInfo?.deployInfo?.sshCmd ||
		rInfo?.deployInfo?.cmd ||
		'no deploy configured';
	const _scmForDeploy = (() => {
		try {
			const _r = S.overview?.repos.find((x) => x.repo === repo);
			return (
				_r?.scm ||
				getRepoScmHost(repo).scm ||
				'github'
			).toLowerCase();
		} catch {
			return 'github';
		}
	})();
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="modal-pad">${modalHeaderHtml(`Deploy ${esc(repo)}?`, `provider: ${_scmForDeploy}`)}<div class="mono repo__cmd-box">${esc(cmd)}</div><label class="modal-check modal-check--spaced"><input type="checkbox" id="deployBg"> Run in background</label><div class="repo__modal-actions"><button class="btn" id="dCancel">Cancel</button><button class="btn" id="dDry">Dry run</button><button class="btn primary" id="dDo">Deploy now</button></div></div>`;
	const _modalDeploy = document.getElementById('modal');
	_modalDeploy.classList.add('is-drawer');
	_modalDeploy.classList.add('open');
	document.getElementById('dCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	document.getElementById('dDry').onclick = async () => {
		const r = S.overview?.repos.find((x) => x.repo === repo);
		openDrawer(
			ansiToHtml(
				'Deploy type: ' +
					(r?.deployConfigured ? 'configured' : 'none') +
					' — ' +
					(r?.deployConfigured
						? JSON.stringify(
								S.overview.repos.find((x) => x.repo === repo),
								null,
								2,
							)
						: 'no deploy configured'),
			),
			{ log: true },
		);
	};
	document.getElementById('dDo').onclick = async () => {
		const btn = document.getElementById('dDo');
		const cancelBtn = document.getElementById('dCancel');
		const dryBtn = document.getElementById('dDry');
		openDrawer(
			`<div class="repo__status-row"><span class="spinner pr__spinner"></span><span>Deploying…</span></div><div class="shimmer-bar repo__section--spaced"></div><div class="mono repo__foot-note">${esc(cmd)}</div><div class="repo__live-log" id="dLive"></div>`,
			{ log: true },
		);
		const live = document.getElementById('dLive');
		const drawerInner = document.getElementById('modalDrawerInner');
		btn.disabled = true;
		btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> Deploying…`;
		if (cancelBtn) cancelBtn.disabled = true;
		if (dryBtn) dryBtn.disabled = true;
		const bg0 = !!document.getElementById('deployBg')?.checked;
		// attribute background runs to this PR so the step-2 check can flip
		// when the task finishes (server carries payload.pr onto the job).
		const deployPr =
			S.view === 'pr' && S.selectedRepo === repo && S.selectedPR != null
				? String(S.selectedPR)
				: null;
		if (bg0) {
			try {
				const br = await fetch('/api/deploy', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(
						deployPr
							? { repo, background: true, pr: deployPr }
							: { repo, background: true },
					),
				});
				const bj = await br.json();
				if (!br.ok && !bj.background)
					throw new Error(bj.error || 'deploy failed');
				closeDrawer({ clear: true });
				const _mBg = document.getElementById('modal');
				_mBg.classList.remove('is-drawer');
				_mBg.classList.remove('open');
				trackBackgroundTask(bj.taskId, 'deploy', 'Deploying ' + repo);
				return;
			} catch (be) {
				openDrawer(ansiToHtml('Failed: ' + be.message), { log: true });
				btn.disabled = false;
				return;
			}
		}
		let all = '';
		// Self-restarting deploys (e.g. `grom serve restart` as the last
		// script step) kill the server holding this stream: read() throws or
		// returns done with no terminal event. That's ambiguous, not failure —
		// verify instead of reporting either outcome blindly.
		let gotDone = false;
		let gotServerError = null;
		const deployStartedAt = Date.now();
		const preDeploySha =
			S.overview?.repos.find((x) => x.repo === repo)?.deployedSha || null;
		const RESTART_MARKERS =
			/pull ok - restarting|stopping old server|restarted on|listening on|serve restart/i;
		const isTransportAbort = (err) => {
			if (gotServerError) return false;
			const m = String(err?.message || '');
			return (
				err?.name === 'TypeError' ||
				/failed to fetch|load failed|network error|terminated|aborted|socket hang up|econnreset|econnrefused|connection reset|connection closed|fetch failed/i.test(
					m,
				)
			);
		};
		const freshDeployEvidence = () => {
			const cur = S.overview?.repos.find((x) => x.repo === repo);
			const lr = cur?.lastRun;
			if (
				lr &&
				lr.ok &&
				new Date(lr.at).getTime() >= deployStartedAt - 5000
			)
				return true;
			if (cur?.deployedSha && cur.deployedSha !== preDeploySha)
				return true;
			return false;
		};
		const showDeploySuccess = (reload = true) => {
			btn.innerHTML = icon('check') + ' Deployed';
			try {
				if (
					S.view === 'pr' &&
					S.selectedRepo === repo &&
					S.selectedPR != null
				)
					markDeployed(repo, S.selectedPR);
			} catch {}
			openDrawer(
				`<div class="pr__bulk-result--ok"><span class="repo__check-badge">${icon('check')}</span> Deployed</div>` +
					ansiToHtml(all),
				{ log: true },
			);
			const closeBtn2 = document.getElementById('railClose');
			if (closeBtn2 && closeBtn2.textContent !== 'Closed') {
				closeBtn2.disabled = false;
				closeBtn2.textContent = 'Close now';
				closeBtn2.classList.remove('is-blocked');
				closeBtn2.classList.add('is-ready');
				const card2 = closeBtn2.closest('.rail-step');
				if (card2) card2.classList.remove('is-disabled');
			}
			if (cancelBtn) {
				cancelBtn.disabled = false;
				cancelBtn.textContent = 'Close';
				cancelBtn.onclick = () => {
					closeDrawer({ clear: true });
					const _m = document.getElementById('modal');
					_m.classList.remove('is-drawer');
					_m.classList.remove('open');
				};
			}
			// reconverge rail step 2 (deploy note) and step 3 with the fresh
			// overview — otherwise the cards keep their pre-deploy snapshot.
			// self-restarting deploys kill the server ~5s after success while
			// a slow overview build is still in flight, so retry after it
			// comes back instead of leaving the cards stale forever.
			if (reload) {
				try {
					const note = document.getElementById('deployShaNote');
					if (note)
						note.textContent =
							(preDeploySha ? preDeploySha + ' · ' : '') +
							'deployed just now';
				} catch {}
				(async () => {
					try {
						await load();
						return;
					} catch {}
					const deadline = Date.now() + 30000;
					while (Date.now() < deadline) {
						try {
							const h = await fetch('/api/health', {
								cache: 'no-store',
							});
							if (h.ok) break;
						} catch {}
						await new Promise((r) => setTimeout(r, 1000));
					}
					try {
						await load();
					} catch {}
				})();
			}
		};
		const verifyDeployRecovery = async () => {
			openDrawer(
				`<div class="repo__status-row"><span class="spinner pr__spinner"></span><span>Connection lost — server may be restarting, verifying…</span></div><div class="shimmer-bar repo__section--spaced"></div>` +
					(all ? ansiToHtml(all) : ''),
				{ log: true },
			);
			const up = async () => {
				try {
					const h = await fetch('/api/health', { cache: 'no-store' });
					return h.ok;
				} catch {
					return false;
				}
			};
			if (await up()) {
				// server never went down — the break came from elsewhere.
				// only trust it with fresh deploy evidence in the overview.
				await load();
				if (freshDeployEvidence()) return;
				throw new Error(
					'deploy stream broke but the server is still up — outcome unknown. Check the server log, or re-run with "Run in background".',
				);
			}
			const deadline = Date.now() + 30000;
			let back = false;
			while (Date.now() < deadline) {
				if (await up()) {
					back = true;
					break;
				}
				await new Promise((r) => setTimeout(r, 1000));
			}
			if (!back)
				throw new Error(
					'deploy stream broke and the server did not come back within 30s — check the server log.',
				);
			await load();
			if (freshDeployEvidence()) return;
			// server went down mid-deploy and came back: with `cmd && restart`
			// chains the kill only runs after the pull succeeded, and a live
			// server means the restart completed — trust it when the
			// pre-abort output shows the pull verified and restart happening
			// (the delayed-restart cmd echoes "pull ok - restarting…" into
			// the stream for exactly this check).
			if (RESTART_MARKERS.test(all)) return;
			throw new Error(
				'server restarted during deploy but no deploy evidence found — verify the deploy manually.',
			);
		};
		try {
			const r = await fetch('/api/deploy?stream=1', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ repo }),
			});
			const ct = r.headers.get('content-type') || '';
			if (!r.ok && ct.includes('application/json')) {
				const j = await r.json();
				throw new Error(j.error || 'deploy failed');
			}
			if (!r.body || !ct.includes('text/event-stream')) {
				const j = await r.json();
				if (j.ok) {
					all = (j.result?.stdout || '') + (j.result?.stderr || '');
					if (live)
						live.innerHTML = ansiToHtml(
							all || JSON.stringify(j, null, 2),
						);
					if (!all) all = JSON.stringify(j, null, 2);
					showDeploySuccess();
				} else {
					throw new Error(j.error || JSON.stringify(j));
				}
				return;
			}
			const reader = r.body.getReader();
			const decoder = new TextDecoder();
			let buf = '';
			const liveEl = document.getElementById('dLive') || live;
			const append = (s) => {
				all += s;
				if (liveEl) {
					liveEl.innerHTML = ansiToHtml(all);
					liveEl.scrollTop = liveEl.scrollHeight;
					if (drawerInner)
						drawerInner.scrollTop = drawerInner.scrollHeight;
				} else if (drawerInner) {
					drawerInner.innerHTML = ansiToHtml(all);
					drawerInner.scrollTop = drawerInner.scrollHeight;
				}
			};
			while (true) {
				const { done, value } = await reader.read();
				if (done) break;
				buf += decoder.decode(value, { stream: true });
				let parts = buf.split('\n\n');
				buf = parts.pop() || '';
				for (const part of parts) {
					if (!part.startsWith('data: ')) continue;
					let data;
					try {
						data = JSON.parse(part.slice(6));
					} catch {
						continue;
					}
					if (data.type === 'stdout' || data.type === 'stderr') {
						append(data.chunk);
					} else if (data.type === 'error') {
						append('\n\n✗ ' + data.error + '\n');
						gotServerError = data.error;
						throw new Error(data.error);
					} else if (data.type === 'done') {
						gotDone = true;
						append('\n\n✓ Done\n');
					}
				}
			}
			if (buf.startsWith('data: ')) {
				try {
					const data = JSON.parse(buf.slice(6));
					if (data.type === 'stdout' || data.type === 'stderr')
						append(data.chunk);
				} catch {}
			}
			if (!gotDone) await verifyDeployRecovery();
			showDeploySuccess();
		} catch (e) {
			if (isTransportAbort(e)) {
				try {
					await verifyDeployRecovery();
					showDeploySuccess(false);
					return;
				} catch (ve) {
					e = ve;
				}
			}
			const live3 = document.getElementById('dLive');
			if (all) {
				if (live3)
					live3.innerHTML = ansiToHtml(all + '\n\n✗ ' + e.message);
				else
					openDrawer(ansiToHtml(all + '\n\n✗ ' + e.message), {
						log: true,
					});
			} else {
				openDrawer(ansiToHtml('Deploy failed:\n' + e.message), {
					log: true,
				});
			}
			btn.disabled = false;
			btn.innerHTML = `Deploy now`;
			if (cancelBtn) cancelBtn.disabled = false;
			if (dryBtn) dryBtn.disabled = false;
		}
	};
}
export function openCloseModal(bugId, repo) {
	if (!bugId) {
		showToast('No linked bug id on this PR — cannot close.', 3500);
		return;
	}
	const _bugSrcClose = (() => {
		const id = String(bugId || '');
		if (id.startsWith('grom-')) return 'grom';
		if (id.startsWith('gh-')) return 'github';
		if (id.startsWith('gl-')) return 'gitlab';
		if (id.startsWith('forgejo-')) return 'forgejo';
		if (id.startsWith('scan-')) return 'scan';
		return 'detail';
	})();
	let _closeCmdClose = `detail bugs close ${bugId} --state resolved`;
	if (_bugSrcClose === 'grom')
		_closeCmdClose = `grom bug close ${bugId} --repo ${repo} --where grom --state resolved`;
	else if (_bugSrcClose === 'github')
		_closeCmdClose = `gh issue close ${String(bugId).replace(/^gh-/, '')} --repo ${repo}`;
	else if (_bugSrcClose === 'gitlab')
		_closeCmdClose = `glab issue close ${String(bugId).replace(/^gl-/, '')} --repo ${repo}`;
	else if (_bugSrcClose === 'forgejo')
		_closeCmdClose = `forgejo issue close ${String(bugId).replace(/^forgejo-/, '')} --repo ${repo}`;
	else if (_bugSrcClose === 'scan')
		_closeCmdClose = `grom scan dismiss ${bugId} --repo ${repo}`;
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="modal-pad pr-action-modal">${modalHeaderHtml(`Close trackers for ${esc(bugId)}?`, `provider: ${_bugSrcClose}`)}<div class="pr-action-stack"><div class="meta">Runs <span class="mono">${esc(_closeCmdClose)}</span>${_bugSrcClose === 'detail' ? ' and <span class="mono">gh issue close</span> for linked issues' : ''}.</div><label class="modal-check"><input type="checkbox" id="cBg"> Run in background</label></div><div class="modal-row modal-row--spaced"><button class="btn" id="cCancel">Cancel</button><button class="btn primary" id="cDo">Close Issue</button></div></div>`;
	const _modalClose = document.getElementById('modal');
	_modalClose.classList.add('is-drawer');
	_modalClose.classList.add('open');
	const closeThisModal = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	document.getElementById('cCancel').onclick = () => {
		closeThisModal();
	};
	document.getElementById('cDo').onclick = async () => {
		const btn = document.getElementById('cDo');
		const cancelBtn = document.getElementById('cCancel');
		const bg = !!document.getElementById('cBg')?.checked;
		openDrawer(
			`<div class="repo__status-row"><span class="spinner pr__spinner"></span><span>Closing…</span></div><div class="shimmer-bar repo__section--spaced"></div>`,
		);
		btn.disabled = true;
		btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> Closing…`;
		if (cancelBtn) cancelBtn.disabled = true;
		try {
			const r = await fetch('/api/close', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					...(repo ? { bugId, repo } : { bugId }),
					...(bg ? { background: true } : {}),
				}),
			});
			const j = await r.json();
			if (!r.ok && !j.background)
				throw new Error(j.error || 'close failed');
			if (j.background && j.taskId) {
				closeThisModal();
				try {
					pruneBugFromOverview(bugId);
					markBugClosed(bugId);
					updateChrome();
				} catch {}
				trackBackgroundTask(j.taskId, 'bug-close', 'Closing ' + bugId);
				return;
			}
			if (j.error) throw new Error(j.error);
			try {
				pruneBugFromOverview(bugId);
				markBugClosed(bugId);
				updateChrome();
			} catch {}
			openDrawer(
				`<div class="pr__bulk-result--ok"><span class="repo__check-badge">${icon('check')}</span> Closed</div>` +
					ansiToHtml(JSON.stringify(j, null, 2)),
				{ log: true },
			);
			btn.innerHTML = icon('check') + ' Closed';
			const railBtn = document.getElementById('railClose');
			if (railBtn) {
				railBtn.disabled = true;
				railBtn.innerHTML = icon('check') + ' Closed';
				railBtn.classList.remove('is-ready');
				railBtn.classList.add('is-blocked');
			}
			if (cancelBtn) {
				cancelBtn.disabled = false;
				cancelBtn.textContent = 'Close';
				cancelBtn.onclick = () => {
					closeThisModal();
				};
			}
			setTimeout(async () => {
				closeThisModal();
				try {
					await load();
				} catch {}
			}, 600);
		} catch (e) {
			openDrawer(ansiToHtml('Failed: ' + e.message), { log: true });
			btn.disabled = false;
			btn.innerHTML = `Close Issue`;
			if (cancelBtn) cancelBtn.disabled = false;
		}
	};
}

export function openPrActionModal(repo, prNum, action, bugId) {
	const rInfo = S.overview?.repos.find((x) => x.repo === repo);
	const scm = rInfo?.scm || 'github';
	const closeLabel = scm === 'bitbucket' ? 'Decline' : 'Close';
	const titles = {
		close: `${closeLabel} PR #${prNum}?`,
		reopen: `Reopen PR #${prNum}?`,
		review: `Request changes on PR #${prNum}?`,
	};
	const endpoints = {
		close: `/api/prs/${repo}/${prNum}/close`,
		reopen: `/api/prs/${repo}/${prNum}/reopen`,
		review: `/api/prs/${repo}/${prNum}/review`,
	};
	const confirmLabels = {
		close: closeLabel,
		reopen: 'Reopen',
		review: 'Request changes',
	};
	const box = document.getElementById('modalBox');
	const linkedRow =
		action === 'close'
			? `<label class="modal-check${bugId ? '' : ' is-dim'}"><input type="checkbox" id="prActionCloseIssue" ${bugId ? '' : 'disabled'}> Also close linked issue · ${bugId ? esc(bugId) : 'none on this PR'} → </label><select id="prActionCloseState" class="config-input pr-action-state" ${bugId ? '' : 'disabled'}><option value="resolved" selected>Resolve (fixed)</option><option value="dismissed">Dismiss (won't fix)</option></select>`
			: '';
	const branchRow =
		action === 'close'
			? `<label class="modal-check"><input type="checkbox" id="prActionDeleteBranch"> Delete branch after ${closeLabel.toLowerCase()}</label>`
			: '';
	box.innerHTML = `<div class="modal-pad pr-action-modal">${modalHeaderHtml(titles[action] || action, `provider: ${scm}`)}<div class="pr-action-stack"><textarea id="prActionBody" class="config-input pr-action-text" placeholder="${action === 'review' ? 'What needs to change? (required)' : 'Reason (optional — posted as a comment before the action)'}"></textarea>${branchRow}${linkedRow}</div><div class="modal-row modal-row--spaced"><button class="btn" id="prActionCancel">Cancel</button><button class="btn ${action === 'close' ? 'btn--destructive' : 'primary'}" id="prActionDo">${esc(confirmLabels[action] || action)}</button></div></div>`;
	const _modalPA = document.getElementById('modal');
	_modalPA.classList.add('is-drawer');
	_modalPA.classList.add('open');
	document.getElementById('prActionCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	document.getElementById('prActionDo').onclick = async () => {
		const btn = document.getElementById('prActionDo');
		const cancelBtn = document.getElementById('prActionCancel');
		const body = (
			document.getElementById('prActionBody')?.value || ''
		).trim();
		if (action === 'review' && !body) {
			showToast(
				'Request changes needs a reason — body is required',
				3000,
			);
			return;
		}
		const alreadyMsg = (kind) => `Already ${kind} — refreshed.`;
		const disableToolbar = (hint) => {
			const ids =
				action === 'close'
					? ['closeBtnTop', 'reviewBtnTop']
					: action === 'reopen'
						? ['reopenBtnTop']
						: ['reviewBtnTop'];
			for (const id of ids) {
				const el = document.getElementById(id);
				if (el) {
					el.disabled = true;
					el.classList.add('is-disabled');
					el.title = hint;
				}
			}
			const ci = document.querySelector(
				'.pr-detail__toolbar .pr-detail__toolbar-meta',
			);
			if (ci) {
				ci.classList.add('is-faint');
				ci.textContent = hint;
			}
		};
		const refreshAndLock = async (kind, hint) => {
			showToast(alreadyMsg(kind), 2500);
			closeDrawer({ clear: true });
			const _mRL = document.getElementById('modal');
			_mRL.classList.remove('is-drawer');
			_mRL.classList.remove('open');
			if (window._prCommentsCache)
				delete window._prCommentsCache[`${repo}:${prNum}`];
			await load();
			// already in the target state, or the user navigated away mid-flight —
			// don't yank them back to this PR: load() refreshed their view.
			if (!shouldRenderPr(repo, prNum)) return;
			S.view = 'pr';
			await renderPR();
			updateChrome();
			disableToolbar(hint || alreadyMsg(kind));
		};
		// Preflight (client) — cached state may be ~60s stale, so toast says refreshed + unconditional reload
		try {
			const cached = S.overview?.repos
				.find((x) => x.repo === repo)
				?.openPRs.find((p) => String(p.number) === String(prNum));
			const cs = cached
				? String(cached.state || 'OPEN').toUpperCase()
				: null;
			if (cs) {
				if (
					action === 'close' &&
					(cs === 'CLOSED' || cs === 'DECLINED' || cs === 'MERGED')
				) {
					await refreshAndLock(cs === 'MERGED' ? 'merged' : 'closed');
					return;
				}
				if (action === 'reopen' && cs === 'OPEN') {
					await refreshAndLock('open');
					return;
				}
				if (
					action === 'review' &&
					(cs === 'CLOSED' || cs === 'DECLINED' || cs === 'MERGED')
				) {
					await refreshAndLock(cs === 'MERGED' ? 'merged' : 'closed');
					return;
				}
			}
		} catch {}
		const payload =
			action === 'close'
				? {
						comment: body || null,
						deleteBranch: !!document.getElementById(
							'prActionDeleteBranch',
						)?.checked,
						closeLinkedIssue:
							!!document.getElementById('prActionCloseIssue')
								?.checked,
						closeState:
							document.getElementById('prActionCloseState')
								?.value || 'dismissed',
					}
				: action === 'reopen'
					? { comment: body || null }
					: { event: 'REQUEST_CHANGES', body };
		openDrawer(
			ansiToHtml(
				action === 'close'
					? closeLabel + '…'
					: action === 'reopen'
						? 'Reopening…'
						: 'Requesting changes…',
			),
		);
		btn.disabled = true;
		if (cancelBtn) cancelBtn.disabled = true;
		try {
			const r = await fetch(endpoints[action], {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload),
			});
			const j = await r.json();
			if (!r.ok) {
				const code = j.code || '';
				if (
					r.status === 409 &&
					(code === 'ALREADY_CLOSED' ||
						code === 'ALREADY_MERGED' ||
						code === 'ALREADY_OPEN')
				) {
					const kind =
						code === 'ALREADY_MERGED'
							? 'merged'
							: code === 'ALREADY_OPEN'
								? 'open'
								: 'closed';
					await refreshAndLock(kind);
					return;
				}
				const err = new Error(
					j.error || `${action} failed (${r.status})`,
				);
				err.code = code;
				throw err;
			}
			const doneMsg =
				action === 'close'
					? `${closeLabel}d ✓`
					: action === 'reopen'
						? 'Reopened ✓'
						: `Changes requested ✓${j.reviewDecision ? ' · ' + j.reviewDecision : ''}`;
			if (window._prCommentsCache)
				delete window._prCommentsCache[`${repo}:${prNum}`];
			if (j.closeWarning) showToast(j.closeWarning, 3500);
			else
				showToast(
					doneMsg + (j.deletedBranch ? ' · branch deleted' : ''),
					2500,
				);
			openDrawer(
				ansiToHtml(doneMsg) +
					(j.warning
						? `<div class="meta">branch: ${esc(j.warning)}</div>`
						: '') +
					closeResultSummaryHtml(j.closeResult),
				{ log: true },
			);
			btn.innerHTML = icon('check') + ' Done';
			try {
				if (action === 'close') {
					prunePrFromOverview(repo, prNum);
					markPrSettled(repo, prNum);
					if (j.closeResult?.bugId)
						pruneBugFromOverview(j.closeResult.bugId);
				}
				updateChrome();
			} catch {}
			setTimeout(async () => {
				const _tlWasOpen =
					!!document.getElementById('prTimeline')?.open;
				closeDrawer({ clear: true });
				const _mPA2 = document.getElementById('modal');
				_mPA2.classList.remove('is-drawer');
				_mPA2.classList.remove('open');
				await load();
				// the action may have finished after the user navigated away —
				// don't yank them back: load() already refreshed their view.
				if (!shouldRenderPr(repo, prNum)) return;
				S.view = 'pr';
				await renderPR();
				updateChrome();
				if (_tlWasOpen) {
					const t = document.getElementById('prTimeline');
					if (t && !t.open) t.open = true;
				}
			}, 600);
		} catch (e) {
			openDrawer(ansiToHtml('Failed: ' + e.message), { log: true });
			btn.disabled = false;
			btn.innerHTML = ansiToHtml(confirmLabels[action] || action);
			if (cancelBtn) cancelBtn.disabled = false;
		}
	};
}
