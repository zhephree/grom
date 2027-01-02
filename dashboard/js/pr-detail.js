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
	canonicalBugRef,
	normalizeMergeConfigClient,
	getMergeCfg,
	closeResultSummaryHtml,
	mdToHtml,
	ansiToHtml,
	stripAnsi,
	renderConflictPreview,
	deployTagHtml,
	flashFresh,
} from './utils.js';
import {
	prefetchTags,
	nameProblem,
	submitTag,
	tagErrorCopy,
	mountTagForm,
} from './tag-release.js';
import { fetchPrComments, peekPrComments, postPrComment } from './api.js';
import { skeletonFor } from './skeleton.js';
import { emptyState, errorState } from './empty-state.js';
import { hydrateDiscussionSlot } from './discussions.js';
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
	recordStaleBaseOverride,
	getStaleBaseOverride,
	markAutoMergeQueued,
	unmarkAutoMergeQueued,
	isAutoMergeQueued,
	isPrMergePending,
	markPrMergePending,
} from './overview-store.js';
import {
	trackBackgroundTask,
	autofixFailureToast,
	taskLog,
	refreshTasks,
	isTaskActive,
} from './tasks.js';
import { ensureFreshView } from './stale-banner.js';
import { isPrAutofixing, refreshAutofixRunning } from './autofix.js';
import {
	ensureBranches,
	markBranchHasOpenPr,
	branchHasMergedPr,
	stackedChildPrs,
	stackedChildPrText,
} from './branches.js';
import { openDrawer, closeDrawer, modalHeaderHtml } from './modal-drawer.js';
import {
	attachQuickDeploy,
	attachQuickMerge,
	attachQuickClosePr,
	attachQuickCloseBug,
} from './quick-actions.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import { highlightCodeBlocks } from './highlight.js';
import { prStackInfo, stackFullText } from './stacked.js';
import { showBugCloseUndoToast, showPrCloseUndoToast } from './undo-actions.js';

// survives the full re-render renderPR() does on every update (grom-114) —
// keyed per PR so navigating to another one doesn't inherit the open state
let _prTimelineOpenFor = null;
// half-typed comments survive a poll-driven re-render, keyed `repo#prNum`
const _prCommentDrafts = {};
// collapsible description/diff cards, keyed `repo#prNum` for the session
const _prCardCollapsed = {};
const _prCardDefs = {
	desc: {
		toggle: 'prDescToggle',
		body: 'prDescBody',
		card: '.pr-detail__desc-card',
		noun: 'description',
	},
	diff: {
		toggle: 'diffCardToggle',
		body: 'diffWrap',
		card: '.diff-card',
		noun: 'diff',
	},
};
function isPrCardCollapsed(repo, prNum, kind) {
	return !!_prCardCollapsed[`${repo}#${prNum}`]?.[kind];
}
function setPrCardCollapsed(repo, prNum, kind, collapsed) {
	const key = `${repo}#${prNum}`;
	const entry = (_prCardCollapsed[key] ||= {});
	entry[kind] = collapsed;
}
function applyPrCardState(kind, collapsed) {
	const def = _prCardDefs[kind];
	if (!def) return;
	const btn = document.getElementById(def.toggle);
	const body = document.getElementById(def.body);
	if (!btn || !body) return;
	body.classList.toggle('is-hidden', collapsed);
	btn.setAttribute('aria-expanded', String(!collapsed));
	btn.setAttribute(
		'aria-label',
		`${collapsed ? 'Expand' : 'Collapse'} ${def.noun}`,
	);
	btn.closest(def.card)?.classList.toggle('is-collapsed', collapsed);
}

// GROM-15: every PR-detail interval lives here so nav teardown (app.js) can't
// drift from what renderPR arms — a missing key keeps a stale closure ticking
// and painting PR detail over whatever view the user moved to.
export function clearPrDetailPolls() {
	for (const k of [
		'_prAutofixPoll',
		'_prPrPoll',
		'_prChecksPoll',
		'_prChecksPrPoll',
		'_prStaleBasePoll',
		'_prStaleBasePrPoll',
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
// stale-base block: the merge is refused because the branch's content is an
// older version of the target's. Both codes mean the same thing to the UI —
// the second one just says force was tried without a reason.
function isStaleBaseCode(code) {
	return code === 'STALE_BASE' || code === 'STALE_BASE_REASON_REQUIRED';
}

// one markup path for the file + dropped-commit list, shared by the rail card
// and the merge-blocked drawer so the two never drift.
function staleBaseFilesHtml(files) {
	if (!Array.isArray(files) || !files.length) return '';
	const shown = files.slice(0, 6);
	const rows = shown
		.map((f) => {
			// accepts both shapes: the server's flagged detail (discarded.*) and
			// the trimmed record persisted by recordPrMergeFailure (flat)
			const all = f.commits || f.discarded?.commits || [];
			const count = f.count ?? f.discarded?.count ?? all.length;
			const commits = all
				.slice(0, 3)
				.map(
					(c) =>
						`<span class="mergefail-commit"><code>${esc(c.sha)}</code> ${esc(c.subject)}</span>`,
				)
				.join('');
			const rest = count - Math.min(all.length, 3);
			const more =
				rest > 0
					? `<span class="mergefail-commit">+${rest} more</span>`
					: '';
			return `<li class="mergefail-file"><code>${esc(f.file)}</code>${commits || more ? `<div class="mergefail-commits">${commits}${more}</div>` : ''}</li>`;
		})
		.join('');
	const extra =
		files.length > shown.length
			? `<li class="mergefail-file">… +${files.length - shown.length} more files</li>`
			: '';
	return `<ul class="mergefail-files">${rows}${extra}</ul>`;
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
// one runner for both PR repairs (conflict + failing checks). The two cards
// are mutually exclusive by mergeable state, but the flows were copy-paste
// twins: same candidate fetch, optimistic mark, starting/running paint,
// follow-up PR poll, done reload, fail card, rollback. cfg carries the seams
// so the next behavior change lands once, not twice. Window poll keys and
// button/body ids stay exactly as before (clearPrDetailPolls + tests pin
// them); checks keeps its current no-rail-card failure path via fail: null.
const PR_AUTOFIX_DONE = ['done', 'handed-off', 'no-pr', 'lookup-failed'];
const PR_AUTOFIX_FAILED = ['killed', 'failed', 'timeout', 'dead'];
function makePrAutofixRunner(cfg, ctx) {
	const { repo, prNum } = ctx;
	const key = `${repo}:${prNum}`;
	let poll = null;
	let prPoll = null;
	const isStale = () =>
		S.view !== 'pr' || S.selectedRepo !== repo || S.selectedPR !== prNum;
	function clearPolls() {
		if (poll) {
			clearInterval(poll);
			try {
				window[cfg.pollKey] = null;
			} catch {}
			poll = null;
		}
		if (prPoll) {
			clearInterval(prPoll);
			try {
				window[cfg.prPollKey] = null;
			} catch {}
			prPoll = null;
		}
	}
	function paintBusy(btn, label) {
		btn.disabled = true;
		btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> ${label}`;
	}
	function paintIdle(btn, label) {
		btn.disabled = false;
		btn.innerHTML = label;
	}
	async function fetchJob() {
		const fallbackKey = `${repo.replaceAll('/', '__')}__${prNum}`;
		// list first: per-id detail fetches 404 for jobless bugs (server log
		// spam, grom-71), so only detail-fetch ids the list actually reports.
		// The narrow list-vs-detail race can still 404 — caught below.
		let listed = null;
		try {
			const r0 = await fetch('/api/autofix');
			if (r0.ok) listed = (await r0.json()).jobs || [];
		} catch {}
		const known =
			listed && new Set(listed.map((j) => j && j.bugId).filter(Boolean));
		const candidates = [];
		async function tryFetch(id) {
			if (!id) return;
			if (known && !known.has(id)) return;
			try {
				const r = await fetch(`/api/autofix/${encodeURIComponent(id)}`);
				if (r.ok) {
					const j = await r.json();
					candidates.push(j);
				}
			} catch {}
		}
		await tryFetch(ctx.linkedBug);
		if (fallbackKey !== ctx.linkedBug) await tryFetch(fallbackKey);
		for (const j of listed || []) {
			if (String(j.pr) === String(prNum) && j.repo === repo) {
				if (!candidates.some((c) => c.bugId === j.bugId))
					candidates.push(j);
			} else if (
				!j.pr &&
				ctx.linkedBug &&
				j.bugId === ctx.linkedBug &&
				!candidates.some((c) => c.bugId === j.bugId)
			)
				candidates.push(j);
		}
		const mine = cfg.matchesJob
			? candidates.filter(cfg.matchesJob)
			: candidates;
		return (
			mine.find((j) => j.status === 'running' || j.running) ||
			mine[0] ||
			null
		);
	}
	async function refresh() {
		if (isStale()) return;
		const job = await fetchJob();
		const btn = document.getElementById(cfg.btnId);
		if (!btn) return;
		if (isStale()) return;
		// POST answers 202 at once now, but the first poll may still land
		// before the record exists. While our own start is in flight, hold
		// the button in "starting…" instead of flashing back to idle.
		try {
			if (!job && window[cfg.startingFlag] === key) {
				paintBusy(btn, 'starting…');
				if (!poll) {
					poll = setInterval(refresh, 5000);
					try {
						window[cfg.pollKey] = poll;
					} catch {}
				}
				return;
			}
		} catch {}
		if (
			job &&
			(job.status === 'running' ||
				job.status === 'starting' ||
				job.running)
		) {
			paintBusy(
				btn,
				job.status === 'starting' ? 'starting…' : 'Autofixing…',
			);
			if (!poll) {
				poll = setInterval(refresh, 5000);
				try {
					window[cfg.pollKey] = poll;
				} catch {}
				if (!prPoll) {
					prPoll = setInterval(async () => {
						if (isStale()) return;
						try {
							const rr = await fetch(`/api/prs/${repo}/${prNum}`);
							const jj = await rr.json();
							if (cfg.isRepaired(jj)) {
								clearInterval(prPoll);
								try {
									window[cfg.prPollKey] = null;
								} catch {}
								prPoll = null;
								clearPolls();
								await load();
								if (!shouldRenderPr(repo, prNum)) return;
								await renderPR();
								updateChrome();
							}
						} catch {}
					}, 7000);
					try {
						window[cfg.prPollKey] = prPoll;
					} catch {}
					setTimeout(() => {
						clearPolls();
					}, 600000);
				}
			}
		} else if (job && PR_AUTOFIX_DONE.includes(job.status)) {
			paintIdle(btn, 'Autofix PR');
			try {
				cfg.onDone?.(job);
			} catch {}
			try {
				const rr = await fetch(`/api/prs/${repo}/${prNum}`);
				const jj = await rr.json();
				if (cfg.needsReload(jj)) {
					await load();
					if (!shouldRenderPr(repo, prNum)) return;
					await renderPR();
					updateChrome();
				}
			} catch {}
			clearPolls();
		} else if (
			cfg.fail &&
			job &&
			(PR_AUTOFIX_FAILED.includes(job.status) || job.reason === 'timeout')
		) {
			paintIdle(btn, 'Retry Autofix');
			try {
				const reason = job.reason || job.status || 'failed';
				// plain-language title for the known terminal states; the raw
				// server reason rides below as detail, not diagnosis.
				const title =
					job.status === 'killed'
						? 'Autofix stopped'
						: job.status === 'timeout' || job.reason === 'timeout'
							? 'Autofix timed out'
							: job.status === 'dead'
								? 'Autofix stopped unexpectedly'
								: 'Autofix failed';
				const el = document.getElementById(cfg.fail.bodyId);
				if (el && !el.querySelector('[data-autofix-fail]')) {
					el.innerHTML += `<div class="mergefail-wrap" data-autofix-fail="1"><span class="step-num step-num--warn" role="img" aria-label="${title}">${icon('warning')}</span><div class="conflict-main"><div class="mergefail-title">${title}</div><div class="mergefail-err">${esc(String(reason)).slice(0, 200)}</div><div class="mergefail-actions"><button class="btn primary btn--conflict" id="${cfg.fail.retryId}" title="Retry the autofix run (shortcut: a)">Retry Autofix</button><button class="btn" id="${cfg.fail.logId}">View log</button></div></div></div>`;
					document
						.getElementById(cfg.fail.retryId)
						?.addEventListener('click', () =>
							document.getElementById(cfg.btnId)?.click(),
						);
					document
						.getElementById(cfg.fail.logId)
						?.addEventListener('click', () => {
							taskLog(job.bugId);
						});
				}
				autofixFailureToast(job.bugId);
			} catch {}
			try {
				const rr = await fetch(`/api/prs/${repo}/${prNum}`);
				const jj = await rr.json();
				if (cfg.needsReload(jj)) {
					await load();
					if (!shouldRenderPr(repo, prNum)) return;
					await renderPR();
					updateChrome();
				}
			} catch {}
			clearPolls();
		} else {
			paintIdle(btn, 'Autofix PR');
			clearPolls();
		}
	}
	function markOptimistic() {
		const _optBId =
			ctx.linkedBug || `${repo.replaceAll('/', '__')}__${prNum}`;
		try {
			S.autofixPrKeys.add(key);
		} catch {}
		try {
			if (
				!S.autofixJobs.some(
					(x) => x.repo === repo && String(x.pr) === String(prNum),
				)
			)
				S.autofixJobs.push({
					repo,
					pr: String(prNum),
					bugId: _optBId,
					status: 'running',
				});
			S.autofixRunning.add(_optBId);
			S._optimisticAutofix.set(key, {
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
			const live = document.getElementById(cfg.btnId);
			if (live) paintBusy(live, 'starting…');
			// fire-and-forget refresh to confirm server state quickly
			refreshAutofixRunning();
		} catch {}
		return _optBId;
	}
	function reconcileOptimistic(_optBId, serverBugId) {
		// Reconcile optimistic with server's actual bugId (may differ)
		try {
			const bId = serverBugId || _optBId;
			if (bId !== _optBId) {
				S.autofixRunning.delete(_optBId);
				S.autofixRunning.add(bId);
				const idx = S.autofixJobs.findIndex(
					(x) => x.repo === repo && String(x.pr) === String(prNum),
				);
				if (idx !== -1) S.autofixJobs[idx].bugId = bId;
				S._optimisticAutofix.delete(_optBId);
				S._optimisticAutofix.delete(key);
				S._optimisticAutofix.set(key, {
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
	}
	function rollbackOptimistic(_optBId) {
		// roll back optimistic entries so the button doesn't look stuck
		try {
			S.autofixRunning.delete(_optBId);
			S._optimisticAutofix.delete(key);
			S._optimisticAutofix.delete(_optBId);
			const _idx = S.autofixJobs.findIndex(
				(x) => x.repo === repo && String(x.pr) === String(prNum),
			);
			if (_idx !== -1) S.autofixJobs.splice(_idx, 1);
			S.autofixPrKeys.delete(key);
		} catch {}
	}
	async function start() {
		// Pending-start flag: render() below replaces the button DOM (detaching
		// any direct reference), and refresh() would otherwise flash back to
		// idle on the first poll before the server record appears.
		const _optBId =
			ctx.linkedBug || `${repo.replaceAll('/', '__')}__${prNum}`;
		try {
			window[cfg.startingFlag] = key;
			try {
				window._prStartFail = null;
			} catch {}
		} catch {}
		const btn = document.getElementById(cfg.btnId);
		if (btn) paintBusy(btn, 'starting…');
		// Optimistic immediately — before POST, so PR list shows autofixing if you navigate away instantly
		const optBId = markOptimistic();
		try {
			const r = await fetch(cfg.endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(cfg.postBody(ctx, optBId)),
			});
			const j = await r.json();
			if (!r.ok) throw new Error(j.error || 'failed');
			reconcileOptimistic(optBId, j.bugId);
			try {
				if (window[cfg.startingFlag] === key)
					window[cfg.startingFlag] = null;
			} catch {}
			const btnLive = document.getElementById(cfg.btnId);
			if (btnLive)
				paintBusy(
					btnLive,
					j.status === 'starting' ? 'starting…' : 'Autofixing…',
				);
			const el = document.getElementById(cfg.noteBodyId);
			if (el) el.innerHTML += cfg.noteHtml(j, ctx);
			try {
				window._prStartFail = null;
			} catch {}
			refresh();
		} catch (e) {
			try {
				if (window[cfg.startingFlag] === key)
					window[cfg.startingFlag] = null;
			} catch {}
			rollbackOptimistic(optBId);
			const btnFail = document.getElementById(cfg.btnId);
			if (btnFail) paintIdle(btnFail, 'Autofix PR');
			try {
				if (S.view === 'prs' || S.view === 'pr') {
					render();
					updateChrome();
				}
			} catch {}
			// stash rides the repaint above (a direct patch would be wiped)
			try {
				window._prStartFail = {
					key,
					kind: cfg.kind,
					msg: e.message,
					at: Date.now(),
				};
			} catch {}
			showToast('Autofix failed to start: ' + e.message, 5000);
		}
	}
	return { refresh, start };
}
// GROM-GR-111: patch the PR rail in place on the global auto-refresh tick
// instead of raising the banner. Only the checks card and the merge step-1
// title are safe to patch without a rebuild — every structural swap
// (conflicts, draft, merged, merge-pending, failing checks with its repair
// buttons) still falls through to the banner/render path.
export function patchPrRail(diff) {
	try {
		// Deploy env rows live in this rail but have no surgical patch — a new
		// env or live sha must fall through to the banner + full render.
		try {
			if (
				diff &&
				Array.isArray(diff.updated) &&
				diff.updated.some((id) =>
					String(id || '').startsWith('deploy:'),
				)
			)
				return false;
		} catch {}
		const repo = S.selectedRepo;
		const prNum = S.selectedPR;
		const pr = (S.overview?.repos || [])
			.find((r) => r.repo === repo)
			?.openPRs?.find((p) => String(p.number) === String(prNum));
		if (!pr) return false;
		if (String(pr.state || 'OPEN').toUpperCase() !== 'OPEN') return false;
		if (pr.isDraft || pr.mergeable === 'CONFLICTING') return false;
		if (pr.ci === 'fail') return false;
		if (isPrMergePending(repo, prNum)) return false;
		if (isAutoMergeQueued(repo, prNum, pr)) return false;
		const step = document.getElementById('railStep1');
		const mergeBtn = document.getElementById('mergeBtn2');
		// only the plain numbered step is patchable — the warn/waiting/merged
		// variants are different cards entirely
		if (!step || !mergeBtn) return false;
		if (!step.querySelector('.step-num--bordered')) return false;
		const rollup = pr.statusCheckRollup || [];
		const isPending = pr.ci === 'pending';
		const ciOk = pr.ci === 'pass' || pr.ci === 'unknown';
		const blocked =
			getMergeCfg(repo).blockOnChangesRequested &&
			String(pr.reviewDecision || '').toUpperCase() ===
				'CHANGES_REQUESTED';
		const approvalBlocked = approvalBlocking(pr.approvalDecision);
		let changed = false;
		const titleEl = step.querySelector('.rail-step-title');
		const wantTitle = `${blocked ? 'Blocked: changes requested' : approvalBlocked ? `Blocked: approvals — ${pr.approvalDecision.reason || pr.approvalDecision.code || ''}` : ciOk ? 'Ready to merge' : 'Checks pending'} · PR #${pr.number}`;
		if (titleEl && titleEl.textContent !== wantTitle) {
			titleEl.textContent = wantTitle;
			titleEl.classList.toggle('is-muted', blocked || approvalBlocked);
			changed = true;
		}
		const card = $app.querySelector('[data-bind="rail"] .check-card');
		const head = card?.querySelector('.check-card-head');
		let cardChanged = false;
		if (head) {
			const headerText = !rollup.length
				? 'Checks'
				: isPending
					? 'Checks · pending'
					: `Checks · ${rollup.length} passing`;
			const want =
				esc(headerText) +
				(isPending
					? '<span class="check-flag check-flag--pending">pending</span>'
					: '') +
				(rollup.length
					? `<span class="check-ci">${esc(pr.ci || 'unknown')}</span>`
					: '');
			if (head.innerHTML !== want) {
				head.innerHTML = want;
				cardChanged = true;
			}
			card.classList.toggle('is-pending', isPending);
			if (cardChanged) flashFresh(card);
		}
		if (changed) flashFresh(step);
		return true;
	} catch {
		return false;
	}
}

function approvalBlocking(d) {
	return d?.mode === 'enforce' && d?.ok === false && !d?.stale;
}

function approvalsRailHtml(decision) {
	const d = decision && typeof decision === 'object' ? decision : null;
	const ap = d?.approver || null;
	const findings = (ap?.findings || [])
		.slice(0, 5)
		.map(
			(f) =>
				`<div class="meta">[${esc(f.severity)}] ${esc(f.file)}: ${esc(f.issue)}</div>`,
		)
		.join('');
	const warnings = (d?.warnings || [])
		.map((w) => `<div class="mergefail-err">${esc(w)}</div>`)
		.join('');
	let body = '';
	if (d) {
		const code = String(d.code || 'UNKNOWN');
		const mode = String(d.mode || 'shadow');
		const staleNote = d.stale
			? `<div class="meta">stale — PR changed since this check; run approval check</div>`
			: '';
		const label =
			mode === 'shadow'
				? `shadow · ${code === 'APPROVED' ? 'would pass' : `would ${code.toLowerCase().replaceAll('_', ' ')}`}`
				: code;
		const signers =
			Array.isArray(d.signers) && d.signers.length
				? ` · ${esc(d.signers.join(', '))}`
				: '';
		const apLine = ap
			? `<div class="meta">approver: ${esc(ap.verdict)}${ap.summary ? ` — ${esc(String(ap.summary).slice(0, 180))}` : ''}${ap.shadow ? ' (shadow)' : ap.approved ? ' (written)' : ap.writeError ? ' (write failed)' : ''}</div>${ap.writeError ? `<div class="mergefail-err">approval write failed: ${esc(ap.writeError)}</div>` : ''}`
			: '';
		body += `${staleNote}<div class="rail-step-ci">${esc(label)}${d.reason ? ` — ${esc(d.reason)}` : ''}</div><div class="mono rail-step-sub">${esc(String(d.seats ?? 0))}/${esc(String(d.requiredSeats ?? 0))} seats${signers}</div>${apLine}${findings}${warnings}`;
	} else {
		body += `<div class="meta">No approval check recorded yet.</div>`;
	}
	return `<div class="rail-step rail-step--col"><div class="field-grid"><span class="step-num step-num--light step-num--bordered" role="img" aria-label="Approvals">${icon('check')}</span><div class="rail-step-title">Approvals${d ? ` · ${esc(d.mode || 'shadow')}${d.stale ? ' · stale' : ''}` : ''}</div></div><div class="rail-step-main">${body}<div class="rail-btn-row"><button class="btn btn--tiny" id="runApprovalsBtn" title="Run the separate approver agent for this PR">Run approval check</button></div></div></div>`;
}

function chaperoneRailHtml(repo, prNum) {
	const tasks = (S.tasksCache || []).filter(
		(t) =>
			t &&
			t.type === 'chaperone' &&
			t.repo === repo &&
			String(t.pr) === String(prNum),
	);
	const active = tasks.find(isTaskActive);
	const latest = tasks
		.slice()
		.sort((a, b) =>
			String(b.startedAt || '').localeCompare(String(a.startedAt || '')),
		)[0];
	const last = latest && !isTaskActive(latest) ? latest : null;
	let body = '';
	if (active) {
		const rounds = active.payload?.rounds || 0;
		const max = active.payload?.maxRounds || 3;
		const agentName = active.agent?.name
			? ` · ${esc(String(active.agent.name))}`
			: '';
		body = `<div class="rail-step-ci">running${active.agent?.name ? agentName : ''} — round ${esc(String(rounds))}/${esc(String(max))}</div>`;
	} else if (
		last &&
		(last.status === 'waiting-human' || last.status === 'needs-human')
	) {
		const h = last.handoff;
		const actor = h?.requestedBy || last.agent?.name || 'agent';
		const text = h
			? `${esc(String(actor))} waiting on ${esc(String(h.responder || 'a human'))}${h.state === 'acknowledged' ? ' (acknowledged)' : ''} — ${esc(String(h.decision || 'needs a decision'))}${h.resolution ? ` → ${esc(String(h.resolution))}` : ''}`
			: `waiting on a person — ${esc(String(last.reason || 'check the task log'))}`;
		body = `<div class="meta">${text}</div>`;
	} else {
		body = `<div class="meta">Watches this PR, fixes blockers up to the round cap, then stops.</div>`;
	}
	const btn = active
		? `<button class="btn btn--tiny" id="chaperoneStopBtn" title="Stop the chaperone task for this PR">Stop chaperone</button>`
		: `<button class="btn btn--tiny" id="chaperoneStartBtn" title="Watch this PR and fix blockers up to the round cap">Start chaperone</button>`;
	return `<div class="rail-step rail-step--col"><div class="field-grid"><span class="step-num step-num--light step-num--bordered" role="img" aria-label="Chaperone">${icon('clock')}</span><div class="rail-step-title">Chaperone${active ? ' · running' : ''}</div></div><div class="rail-step-main">${body}<div class="rail-btn-row">${btn}</div></div></div>`;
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
		// A PR we just settled (merged/closed) can still read OPEN in a stale
		// overview copy — trust the single-PR endpoint then instead of painting
		// "Ready to merge" after a successful merge.
		const _settledRead = isPrSettled(repo, prNum);
		if (
			!pr ||
			(_settledRead &&
				String(pr.state || 'OPEN').toUpperCase() === 'OPEN')
		) {
			// PR may be merged and no longer in open list — fetch directly
			try {
				const r = await fetch(`/api/prs/${repo}/${prNum}`);
				if (r.ok) {
					const fresh = await r.json();
					// normalize already done server-side, but ensure fields
					if (fresh && typeof fresh === 'object') pr = fresh;
					// create a synthetic repoState if missing (for merged PRs)
					if (!repoState)
						repoState = { repo, deployedSha: null, lastRun: null };
				}
			} catch {}
		}
		if (!pr) {
			$app.innerHTML = errorState({
				title: 'PR not found',
				retryId: 'backBtn',
				retryLabel: '← PRs',
			});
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
		const _deleteBranch = pr.headRefName || pr.branch || '';
		const _deleteChildren = stackedChildPrs(repo, _deleteBranch, prNum);
		const _stackInfo = prStackInfo(pr, repoState?.openPRs || []);
		// GROM-GR-68 slice 3: the shell stamps views/pr-detail.html. Plain-text
		// fields use textContent (no esc needed); conditional cards and the rail
		// stay as already-escaped string islands via fragFromHtml.
		const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
		if (!isViewReady('pr-detail')) {
			ensureView('pr-detail')
				.then(() => {
					if (shouldRenderPr(repo, prNum)) {
						renderPR();
						updateChrome();
					}
				})
				.catch((e) => {
					try {
						console.warn('[pr-detail] view load failed', e);
					} catch {}
					if (shouldRenderPr(repo, prNum))
						showToast(
							`PR view failed to load (${e?.message || 'unknown error'})`,
							3500,
						);
				});
			return;
		}
		const viewFrag = clone('pr-detail-view');
		const closesHtml = (() => {
			if (!_linkedIssues.length) return '';
			return (
				' · ' +
				_linkedIssues
					.map(
						(n) =>
							`<a class="pr__link" href="${esc(scmIssueUrl(repo, n, _scm, _host))}" target="_blank">Closes #${esc(n)} ${icon('external', { size: 12 })}</a>`,
					)
					.join(' ')
			);
		})();
		const linkedBadgeHtml = (() => {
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
				let mod = 'none',
					label = '';
				if (p === 'P1') {
					mod = 'p1';
					label = 'P1' + (sec ? ' · SECURITY' : '');
				} else if (p === 'P2') {
					mod = 'p2';
					label = 'P2' + (sec ? ' · SEC' : '');
				} else if (p === 'P3') {
					mod = 'p3';
					label = 'P3';
				} else if (sec) {
					label = 'SEC';
				}
				if (bug.source === 'scan' && bug.category)
					label = bug.category + (sec ? ' · SEC' : '');
				if (label)
					badgeHtml = `<span class="pr-detail__linked-prio pr-detail__linked-prio--${mod}">${esc(label)}</span>`;
			}
			const bugHref = `/bugs/${encodeURIComponent(canonicalBugRef(_lb, bug?.repo || repo))}`;
			return (
				badgeHtml +
				`<a class="pr-detail__linked-link" href="${esc(bugHref)}" data-nav-bug="${esc(_lb)}" data-nav-bug-repo="${esc(bug?.repo || repo)}" title="Open bug ${esc(_lb)}">${esc(_lb)} ${icon('external', { size: 12 })}</a>`
			);
		})();
		viewFrag
			.querySelector('#prRepoBtn')
			.setAttribute('aria-label', `Open repo ${repo}`);
		viewFrag.querySelector('[data-bind="repoName"]').textContent = repo;
		{
			const bm = viewFrag.querySelector('[data-bind="branchMeta"]');
			bm.setAttribute(
				'title',
				`Worktree ${repo.split('/')[1]}/${String(_linkedBug || pr.number)} — created on demand`,
			);
			bm.replaceChildren(
				fragFromHtml(
					`${esc(pr.headRefName || '')} → ${esc(pr.baseRefName || 'main')}${closesHtml}`,
				),
			);
		}
		viewFrag
			.querySelector('[data-bind="linkedBadge"]')
			.replaceChildren(fragFromHtml(linkedBadgeHtml));
		{
			const stackMeta = viewFrag.querySelector('#prStackMeta');
			if (stackMeta) {
				const chips = [];
				const pushChip = (p, label, prefix) => {
					const num = String(p.number ?? '');
					if (!num) return;
					chips.push(
						`<button type="button" class="pr-stack-chip" data-nav-pr="${esc(num)}" data-nav-repo="${esc(repo)}" title="${esc(`${label} #${num}${p.title ? ` — ${p.title}` : ''}`)}">${icon('stack', { size: 11 })}<span>${esc(`${prefix} #${num}`)}</span></button>`,
					);
				};
				if (_stackInfo.parent)
					pushChip(_stackInfo.parent, 'Stacked on PR', 'child of');
				const kids = _stackInfo.children || [];
				for (const kid of kids.slice(0, 4))
					pushChip(kid, 'Parent of PR', 'parent of');
				if (kids.length > 4) {
					const extra = kids.length - 4;
					chips.push(
						`<span class="pr-stack-chip pr-stack-chip--more" title="${esc(stackFullText(_stackInfo))}">+${extra} more</span>`,
					);
				}
				stackMeta.replaceChildren(fragFromHtml(chips.join('')));
			}
		}
		viewFrag.querySelector('[data-bind="title"]').textContent =
			pr.title || '';
		const isMerged = String(pr.state || 'OPEN').toUpperCase() === 'MERGED';
		const isDraft = !!pr.isDraft;
		const ciOk = pr.ci === 'pass' || pr.ci === 'unknown';
		const _mergeCfg = getMergeCfg(repo);
		const _blockedByReview =
			_mergeCfg.blockOnChangesRequested &&
			String(pr.reviewDecision || '').toUpperCase() ===
				'CHANGES_REQUESTED';
		const _approvalBlock = approvalBlocking(pr.approvalDecision)
			? pr.approvalDecision.reason ||
				pr.approvalDecision.code ||
				'blocked'
			: null;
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
		viewFrag.querySelector('[data-bind="pushLink"]').href = _prUrl;
		viewFrag.querySelector('[data-bind="hostLabel"]').textContent =
			_hostLabel;
		if (isMerged) {
			viewFrag
				.querySelector('[data-bind="toolbarActions"]')
				.replaceChildren(
					fragFromHtml(
						'<span class="pr-detail__toolbar-meta">merged</span>',
					),
				);
		} else if (_tbState === 'CLOSED') {
			viewFrag
				.querySelector('[data-bind="toolbarActions"]')
				.replaceChildren(
					fragFromHtml(
						'<button class="btn primary" id="reopenBtnTop">Reopen</button>',
					),
				);
		} else {
			viewFrag
				.querySelector('[data-bind="toolbarActions"]')
				.replaceChildren(
					fragFromHtml(
						`<button class="btn btn--danger-secondary" id="closeBtnTop" title="Close this PR (shortcut: c)" ${mergePending ? 'disabled' : ''}>${_tbCloseLabel}</button><button class="btn" id="reviewBtnTop" ${mergePending ? 'disabled' : ''}>Request changes</button>`,
					),
				);
		}
		// build description card for left column (alongside rail, below header)
		let descHtml = '';
		if (pr.body) {
			const isLong = pr.body.length > 1800;
			const previewId = 'pr-body-' + pr.number;
			const descCollapsed = isPrCardCollapsed(repo, prNum, 'desc');
			descHtml =
				`<div class="pr-detail__desc-card${descCollapsed ? ' is-collapsed' : ''}">` +
				`<div class="pr-detail__desc-head">` +
				`<button type="button" class="pr-detail__card-toggle" id="prDescToggle" data-pr-card-toggle="desc" aria-expanded="${descCollapsed ? 'false' : 'true'}" aria-controls="prDescBody" aria-label="${descCollapsed ? 'Expand' : 'Collapse'} description"><span class="pr-detail__card-chevron" aria-hidden="true">${icon('chevron-down', { size: 12 })}</span><span class="filter-label">Description</span></button>` +
				`<span class="pr-detail__desc-actions">` +
				`<a class="pr-detail__raw-link" href="${esc(_prUrl)}" target="_blank">View raw on ${_hostLabel} ${icon('external', { size: 12 })}</a>` +
				`</span>` +
				`</div>` +
				`<div id="prDescBody" class="pr-detail__card-body${descCollapsed ? ' is-hidden' : ''}">` +
				`<div id="${previewId}" class="desc-preview${isLong ? ' is-long' : ''}"><div class="markdown">${linkifyFileRefs(
					linkifyIssues(mdToHtml(pr.body), repo, _scm, _host, (id) =>
						canonicalBugRef(id, repo),
					),
					repo,
				)}</div></div>` +
				(isLong
					? `<div class="desc-more"><button class="btn btn--clear" data-pr-body-toggle="${previewId}">Show more</button></div>`
					: '') +
				`</div>` +
				`</div>`;
		}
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
		{
			const dp = viewFrag.querySelector('[data-bind="diffPane"]');
			const descSlot = dp.querySelector('[data-bind="desc"]');
			if (descHtml) descSlot.replaceChildren(fragFromHtml(descHtml));
			else descSlot.remove();
			dp.querySelector('[data-bind="diffCard"]').classList.toggle(
				'is-spaced',
				!!descHtml,
			);
			if (_cachedStats) {
				dp.querySelector('#diffFileCount').textContent = _statFiles;
				dp.querySelector('#diffAddCount').textContent = _statAdds;
				dp.querySelector('#diffDelCount').textContent = _statDels;
			}
			dp.querySelector('#diffWrapToggle').checked = !_wrapNowrap;
			const dw = dp.querySelector('#diffWrap');
			if (_wrapNowrap) dw.classList.add('is-nowrap');
			dw.dataset.loaded = _cachedHtml ? '1' : '';
			if (_cachedHtml)
				dw.querySelector('[data-bind="diffBody"]').replaceChildren(
					fragFromHtml(_cachedHtml),
				);
		}
		// Rail steps stay string islands (six merge/deploy/close variants with
		// provider-specific gates) — the template owns the rail shell.
		let h = '';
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
				h += emptyState({
					icon: 'check',
					title: `None reported by ${_hostLabel}`,
					compact: true,
				});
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
				let checkRowsHtml = '';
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
						? `<a class="pr-detail__check-link" href="${esc(url)}" target="_blank">${name} ${icon('external', { size: 12 })}</a>`
						: `<span class="pr__mono-text">${name}</span>`;
					checkRowsHtml += `<div class="${rowCls}"><span class="${iconCls}">${stateGlyph}</span>${nameHtml}<span class="pr-check-state${isChkFail ? ' pr-check-state--fail' : isChkPending ? ' pr-check-state--pending' : ' pr-check-state--ok'}">${conclusion}</span></div>`;
				}
				h += `<div class="pr-check-list">${checkRowsHtml}</div>`;
				if (sorted.length > 8) {
					const remaining = sorted.length - 8;
					const failedRemaining = sorted.slice(8).filter((c) => {
						const s = (c.conclusion || c.state || '').toUpperCase();
						return (
							s === 'FAILURE' || s === 'FAILED' || s === 'ERROR'
						);
					}).length;
					h += `<div class="pr-detail__more-row">+${remaining} more${failedRemaining ? ` (${failedRemaining} failing)` : ''} \u2014 <a class="pr__more-link" href="${esc(_prUrl)}" target="_blank">view on ${_hostLabel} ${icon('external', { size: 12 })}</a></div>`;
				} else if (isFail) {
					h += `<div class="pr-detail__logs-wrap"><a class="pr__error-text" href="${esc(_prUrl)}" target="_blank">View logs on ${_hostLabel} ${icon('external', { size: 12 })}</a></div>`;
				}
			}
			// conflict takes precedence: while the PR is CONFLICTING the merge
			// stays blocked no matter what checks do, so the checks repair
			// stands down and the conflict button below is the single repair.
			if (isFail && !isMerged && pr.mergeable !== 'CONFLICTING') {
				// paint busy when a recheck is in flight or the autofix runner
				// is starting — otherwise a poll repaint mid-POST resets the
				// button to idle and invites a double-fire.
				const _rechecking = (() => {
					try {
						return window._prRechecking === `${repo}:${prNum}`;
					} catch {
						return false;
					}
				})();
				const _checksBusy = prAutofixBusyLabel(
					repo,
					prNum,
					pr,
					'_prChecksStarting',
				);
				h += `<div class="conflict-actions"><button class="btn primary btn--conflict" id="autofixChecksBtn" title="Run your agent to fix the failing checks on this PR (shortcut: a)"${_checksBusy ? ' disabled' : ''}>${_checksBusy ? `<span class="spinner pr__spinner--sm"></span> ${_checksBusy}` : 'Autofix PR'}</button>${pr.recheckAvailable ? `<button class="btn btn--conflict" id="recheckBtn" title="Re-run the failed checks on this PR via the provider"${_rechecking || _checksBusy ? ' disabled' : ''}>${_rechecking ? `<span class="spinner pr__spinner--sm"></span> Re-running…` : 'Recheck failed'}</button>` : ''}<div id="checksAutofixBody" class="conflict-body">${prStartFailCard(repo, prNum, 'checks')}</div></div>`;
			}
			h += `</div>`;
		}
		// Deploy step copy, built below once the live/PR sha comparison exists.
		// Never claim "this PR is live" off a bare sha: the live sha is usually
		// the viewed PR's own merge commit, so an unlabelled it reads as done.
		const _deployShaNote = repoState.deployedTag
			? 'live: ' + esc(repoState.deployedTag) + ' ' + icon('check')
			: repoState.deployedSha
				? 'live: ' +
					esc(String(repoState.deployedSha || '').slice(0, 7)) +
					' ' +
					icon('check')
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
			h += `<div id="conflictWrap" class="conflict-wrap"><span class="step-num step-num--err" role="img" aria-label="Conflicts must be resolved">${icon('warning')}</span><div class="conflict-main"><div class="conflict-title">Conflicts with ${esc(pr.baseRefName || 'main')}</div><div id="conflictBody" class="conflict-body">${prStartFailCard(repo, prNum, 'conflict')}</div>${_alsoFailing ? '<div class="pr-detail__conflict-hint">Fix the conflict first — failing checks re-run after.</div>' : ''}<div class="conflict-actions"><button class="btn primary btn--conflict" id="autofixConflictBtn" title="Run your agent to resolve the conflicts on this PR (shortcut: a)"${_conflictBusy ? ' disabled' : ''}>${_conflictBusy ? `<span class="spinner pr__spinner--sm"></span> ${_conflictBusy}` : 'Autofix PR'}</button></div></div></div>`;
		}
		if (!isMerged && isDraft) {
			h += `<div id="draftWrap" class="draft-wrap"><span class="step-num step-num--warn" role="img" aria-label="Draft, not ready for review">${icon('half')}</span><div class="draft-main"><div class="draft-note">${_scm === 'github' ? 'GitHub blocks merge until this PR is marked <b>Ready for review</b>.' : 'This PR is marked as draft — mark it <b>Ready for review</b> to merge.'}</div><button class="btn primary btn--ready" id="markReadyBtn">Mark ready for review</button>${_scm === 'github' ? `<div class="draft-hint">runs <span class="mono">gh pr ready ${pr.number} --repo ${repo}</span></div>` : ''}</div></div>`;
		}
		if (isMerged) {
			// a merge that went through over a stale-base block keeps its reason here
			const _sbo = (() => {
				try {
					return getStaleBaseOverride(repo, prNum);
				} catch {
					return null;
				}
			})();
			const _sboHtml = _sbo
				? `<div class="mergefail-err">Merged over a stale-base block: “${esc(_sbo.reason)}”</div>`
				: '';
			h += `<div id="railStep1" class="rail-step"><span class="step-num step-num--ok" role="img" aria-label="Step 1 of 3: merged">${icon('check')}</span><div class="rail-step-title">Merged</div><div class="rail-step-main"><div class="mono rail-step-sub">PR #${pr.number} · ${esc(pr.state || 'merged')} · ${esc(pr.headRefName || '')}</div>${_scm === 'github' ? `<div class="mono rail-step-cmd" title="gh pr merge ${pr.number} --squash">squash merge</div>` : ''}${_sboHtml}</div></div>`;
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
					if (isStaleBaseCode(_mf.code)) {
						const _sbFiles = Array.isArray(_mf.staleBase)
							? _mf.staleBase
							: [];
						const _sbBase = pr.baseRefName || 'main';
						h += `<div id="mergeFailWrap" class="mergefail-wrap"><span class="step-num step-num--warn" role="img" aria-label="Merge blocked">${icon('warning')}</span><div class="conflict-main"><div class="mergefail-title">Merge blocked · stale base · ${esc(_mfWhen)}</div><div class="mergefail-err">This branch keeps an older version of ${_sbFiles.length} file${_sbFiles.length === 1 ? '' : 's'} on ${esc(_sbBase)} — merging would drop commits that are already there.</div>${staleBaseFilesHtml(_sbFiles)}<div class="mergefail-actions"><button class="btn primary btn--conflict" id="staleBaseFixBtn" title="Restore ${esc(_sbBase)}'s version of these files and push">Repair branch</button><button class="btn" id="staleBaseForceBtn" title="Merge despite the revert — needs a written reason">Merge anyway…</button><button class="btn" id="mergeFailDismiss">Dismiss</button></div><div id="staleBaseFixBody">${prStartFailCard(repo, prNum, 'stale-base')}</div></div></div>`;
					} else {
						h += `<div id="mergeFailWrap" class="mergefail-wrap"><span class="step-num step-num--warn" role="img" aria-label="Merge failed">${icon('warning')}</span><div class="conflict-main"><div class="mergefail-title">Merge failed · ${esc(_mfWhen)}${_mf.retryable ? ' · retryable' : ''}</div><div class="mergefail-err">${esc((_mf.error || 'Merge failed').slice(0, 300))}</div><div class="mergefail-actions"><button class="btn primary btn--conflict" id="mergeFailRetry">Retry merge</button><button class="btn" id="mergeFailDismiss">Dismiss</button></div></div></div>`;
					}
				}
			} catch {}
			// unified disabled: same card/bubble/button treatment for 1/2/3
			const isDisabled = !canMerge;
			try {
				if (mergePending) {
					h += `<div id="railStep1" class="rail-step rail-step--col is-warn"><div class="field-grid"><span class="step-num step-num--warn step-num--bordered" role="img" aria-label="Merging pull request">${icon('clock')}</span><div class="rail-step-title">Merging · PR #${pr.number}</div></div><div class="rail-step-main"><div class="rail-step-ci">background merge running — buttons unlock if it fails</div>${_scm === 'github' ? `<div class="mono rail-step-cmd">gh pr merge ${pr.number} --squash</div>` : ''}<div class="shimmer-bar pr__spaced-block"></div></div><button class="${mergeBtnClass}" id="mergeBtn2" title="Merge this PR (shortcut: m)" disabled><span class="spinner pr__spinner"></span>${mergeBtnLabel}</button></div>`;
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
					h += `<div id="railStep1" class="rail-step rail-step--col ${pr.ci === 'fail' ? 'is-warn' : 'is-waiting'}"><div class="field-grid"><span class="step-num step-num--warn step-num--bordered" role="img" aria-label="Auto-merge queued">${icon('clock')}</span><div class="rail-step-title">${pr.ci === 'fail' ? `Checks failing · PR #${pr.number} — auto-merge queued` : `Auto-merge queued · PR #${pr.number}`}</div></div><div class="rail-step-main"><div class="rail-step-ci">${pr.ci === 'fail' ? `push a fix or cancel below — merges automatically when green${_autoWhen ? ` · queued ${_autoWhen}` : ''}` : `waiting for checks — merges automatically when green${_autoWhen ? ` · queued ${_autoWhen}` : ''}`}</div>${_scm === 'github' ? `<div class="mono rail-step-cmd" title="gh pr merge ${pr.number} --squash --auto">gh pr merge ${pr.number} --squash --auto</div>` : ''}</div><button class="btn" id="cancelAutoMergeBtn">Cancel auto-merge</button></div>`;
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
					h += `<div id="railStep1" class="rail-step rail-step--col${isDisabled ? ' is-disabled' : ''}"><div class="field-grid"><span class="step-num${canMerge ? ' step-num--dark' : ' step-num--off'} step-num--bordered" role="img" aria-label="Step 1 of 3">1</span><div class="rail-step-title${isDisabled ? ' is-muted' : ''}">${isDraft ? 'Draft' : _blockedByReview ? 'Blocked: changes requested' : _approvalBlock ? `Blocked: approvals — ${_approvalBlock}` : ciOk ? 'Ready to merge' : 'Checks pending'} · PR #${pr.number}</div></div><button class="${mergeBtnClass}" id="mergeBtn2" title="Merge this PR (shortcut: m)" ${mergeBtnDisabled ? 'disabled' : ''}>${mergeBtnLabel}</button><label class="modal-check${isDisabled ? ' is-dim' : ''}"><input type="checkbox" id="deleteBranchRail" ${isDisabled ? 'disabled' : ''}> Delete branch after merge</label>${_deleteChildren.length && !isDisabled ? '<div class="pr-detail__merge-warn" id="deleteBranchRailWarn" role="alert" hidden></div>' : ''}${_railAutoScm && !ciOk && _railAutoSlot ? `<label class="modal-check"><input type="checkbox" id="autoMergeRail"> Merge when checks pass</label>` : ''}${!_railAutoScm && _railAutoSlot ? `<div class="meta">Auto-merge isn't supported on ${_scm}.</div>` : ''}</div>`;
				}
			} catch {
				h += `<div id="railStep1" class="rail-step rail-step--col${isDisabled ? ' is-disabled' : ''}"><div class="field-grid"><span class="step-num${canMerge ? ' step-num--dark' : ' step-num--off'} step-num--bordered" role="img" aria-label="Step 1 of 3">1</span><div class="rail-step-title${isDisabled ? ' is-muted' : ''}">${isDraft ? 'Draft' : _blockedByReview ? 'Blocked: changes requested' : _approvalBlock ? `Blocked: approvals — ${_approvalBlock}` : ciOk ? 'Ready to merge' : 'Checks pending'} · PR #${pr.number}</div></div><button class="${mergeBtnClass}" id="mergeBtn2" title="Merge this PR (shortcut: m)" ${mergeBtnDisabled ? 'disabled' : ''}>${mergeBtnLabel}</button></div>`;
			}
		}
		const deployEnabled = isMerged;
		// "deployed" means *this PR's commit* is what's live, not that some
		// deploy happened at some point: compare the probed live sha against
		// the PR's merge commit (exact match only — a later PR's merge commit
		// is also "live" and we can't tell inclusion without walking history).
		const _prMergeSha = pr.mergeSha || pr.merge_commit_sha || null;
		const _shaSame = (a, b) =>
			!!a &&
			!!b &&
			(String(a).startsWith(String(b)) ||
				String(b).startsWith(String(a)));
		const _deployEnvCount = Array.isArray(repoState.deployEnvironments)
			? repoState.deployEnvironments.length
			: 0;
		const _liveShaFor = (env) =>
			(_deployEnvCount
				? repoState.deployedShas?.[env]
				: repoState.deployedSha) || null;
		const _envIsPrLive = (env) =>
			isMerged && _shaSame(_liveShaFor(env), _prMergeSha);
		const _prLiveAll =
			!!_prMergeSha &&
			isMerged &&
			(_deployEnvCount
				? repoState.deployEnvironments.every((e) => _envIsPrLive(e))
				: _envIsPrLive(null));
		// green check once a deploy launched from this PR's view succeeds, or
		// once the probe proves this PR's merge commit is the live one.
		const _deployed = isMerged && (isDeployed(repo, prNum) || _prLiveAll);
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
		const _deployWhereHost =
			repoState.deployInfo?.host ||
			Object.values(repoState.deployInfos || {}).find((i) => i?.host)
				?.host ||
			'';
		const _deployWhere = _deployWhereHost ? ` to ${_deployWhereHost}` : '';
		const _deployEnvNames =
			Array.isArray(repoState.deployEnvironments) &&
			repoState.deployEnvironments.length
				? ` (${repoState.deployEnvironments.map((e) => esc(e)).join(', ')})`
				: '';
		const _deployEnvRows =
			deployEnabled &&
			Array.isArray(repoState.deployEnvironments) &&
			repoState.deployEnvironments.length
				? repoState.deployEnvironments
						.map((e) => {
							const lr = repoState.lastRun?.byEnv?.[e];
							const ref = deployTagHtml(repoState, e);
							// green "live" only when the ref IS this PR's merge
							// commit; anything else is just "something is deployed
							// here" and gets a neutral badge.
							const isPrLive = _envIsPrLive(e);
							const deployed = !!(ref || lr?.ok);
							const value = ref
								? ref + (isPrLive ? ' ' + icon('check') : '')
								: lr?.ok
									? 'last run ' + esc(fmtAge(lr.at))
									: 'unknown';
							const label = isPrLive
								? 'live'
								: deployed
									? 'deployed'
									: 'unknown';
							const cls = isPrLive ? ' is-live' : '';
							return `<label class="deploy-line deploy-envpick"><input type="checkbox" data-rail-env="${esc(e)}"${deployEnabled ? ' checked' : ' disabled'}> <span class="mono">${esc(e)}</span><span class="mono deploy-live">${value}</span><span class="deploy-state${cls}">${label}</span></label>`;
						})
						.join('')
				: '';
		// built only for a merged PR: until then what's live is unrelated to
		// this branch, and showing it here is what made an open PR look shipped.
		let _deployNoteHtml = '';
		if (isMerged) {
			const _prShort = _prMergeSha
				? esc(String(_prMergeSha).slice(0, 7))
				: '';
			const _liveShort = _deployEnvCount
				? ''
				: esc(String(_liveShaFor(null) || '').slice(0, 7) || '');
			let _noteLine = '';
			if (_prShort && _prLiveAll)
				// env rows already say "live · this sha" per target
				_noteLine = _deployEnvCount
					? ''
					: `merged as ${_prShort} ${icon('check')} live`;
			else if (_prShort)
				_noteLine = `merged as ${_prShort}${_liveShort ? ` · live ${_liveShort}` : ''}`;
			else if (!_deployEnvCount) _noteLine = _deployShaNote;
			if (_noteLine)
				_deployNoteHtml = `<div class="mono rail-step-sub${deployEnabled ? ' rail-step-sub--light' : ''}" id="deployShaNote">${_noteLine}</div>`;
		}
		if (!isMerged && !_bugClosed) {
			h += `<div class="rail-step is-disabled"><div class="rail-step-main"><div class="rail-step-title is-muted">${_closeKnown ? `Deploy${_deployWhere}${_deployEnvNames} and close unlock after merge` : `Deploy${_deployWhere}${_deployEnvNames} unlocks after merge`}</div></div></div>`;
		} else {
			h += `<div class="rail-step${deployEnabled ? ' rail-step--dark' : ' is-disabled'}"><div class="field-grid"><span class="step-num${_deployed ? ' step-num--ok' : deployEnabled ? ' step-num--light' : ' step-num--off'}"${_deployed ? ' role="img" aria-label="Step 2 of 3: deployed"' : ' role="img" aria-label="Step 2 of 3"'}>${_deployed ? icon('check') : '2'}</span><div class="rail-step-title${deployEnabled ? ' rail-step-title--light' : ''}">Deploy?</div></div><div class="rail-step-main">${_deployNoteHtml}${_deployEnvRows}<div class="rail-btn-row"><button class="btn btn--rail${deployEnabled ? ' btn--rail-light' : ''}" id="railDeploy" ${deployEnabled ? '' : 'disabled'}>Deploy now</button><button class="btn btn--rail${deployEnabled ? ' btn--rail-light-dim' : ''}" id="railDry" ${deployEnabled ? '' : 'disabled'}>Dry run</button></div><div class="rail-btn-row"><button class="btn btn--rail btn--rail-light-dim" id="railTag" ${deployEnabled && repoState.path ? '' : 'disabled'}${!repoState.path ? ' title="Needs a local checkout"' : ''}>Tag release…</button></div><div class="rail-hint${deployEnabled ? ' rail-hint--light' : ''}">${deployEnabled ? '' : 'Available after merge'}</div></div></div>`;
			if (_bugClosed) {
				h += `<div class="rail-step is-disabled"><div class="field-grid"><span class="step-num step-num--ok" role="img" aria-label="Step 3 of 3: closed">${icon('check')}</span><div class="rail-step-title is-muted">Close bug</div></div><div class="rail-step-main"><div class="mono rail-step-sub" title="close ${_linkedBug || ''} --state resolved">${esc(_linkedBug)} · ${icon('check')} Closed</div><button class="btn merge-btn is-blocked" id="railClose" disabled>${icon('check')} Closed</button></div></div>`;
			} else {
				h += `<div class="rail-step${closeEnabled ? '' : ' is-disabled'}"><div class="field-grid"><span class="step-num${closeEnabled ? ' step-num--dark' : ' step-num--off step-num--bordered'}" role="img" aria-label="Step 3 of 3">3</span><div class="rail-step-title${closeEnabled ? '' : ' is-muted'}">Close bug</div></div><div class="rail-step-main"><div class="mono rail-step-sub" title="close ${_linkedBug || ''} --state resolved">${esc(_linkedBug ? _linkedBug : 'Closes ' + _linkedIssues.map((n) => '#' + n).join(' '))}</div><button class="btn merge-btn${closeEnabled ? ' is-ready' : ' is-blocked'}" id="railClose" ${closeEnabled ? '' : 'disabled'}>${closeEnabled ? 'Close now' : 'Close — disabled until deploy'}</button></div></div>`;
			}
		}
		if (!isMerged) h += approvalsRailHtml(pr.approvalDecision);
		if (!isMerged) h += chaperoneRailHtml(repo, prNum);
		h += '<div id="prDiscussionSlot" class="pr-detail__discussion"></div>';
		viewFrag
			.querySelector('[data-bind="rail"]')
			.replaceChildren(fragFromHtml(h));
		// GROM-107: highlight fenced code blocks in the body and comments
		// (same frag-mount pattern as the bug detail).
		highlightCodeBlocks(viewFrag);
		$app.replaceChildren(viewFrag);
		hydrateDiscussionSlot('prDiscussionSlot', {
			kind: 'pr',
			repo,
			id: String(prNum),
		});
		(() => {
			const railDel = document.getElementById('deleteBranchRail');
			const railWarn = document.getElementById('deleteBranchRailWarn');
			if (!railDel || !railWarn) return;
			const syncRailWarn = () => {
				const on = !!railDel.checked && _deleteChildren.length > 0;
				railWarn.hidden = !on;
				railWarn.textContent = on
					? stackedChildPrText(_deleteBranch, _deleteChildren)
					: '';
			};
			railDel.addEventListener('change', syncRailWarn);
			syncRailWarn();
		})();
		applyPrCardState('desc', isPrCardCollapsed(repo, prNum, 'desc'));
		applyPrCardState('diff', isPrCardCollapsed(repo, prNum, 'diff'));
		bindPrCardToggles(repo, prNum);
		try {
			const ms = performance.now() - t0;
			if (ms > 30)
				console.warn(`[pr-detail] slow render ${Math.round(ms)}ms`);
		} catch {}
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
				allowDeleteParentBranch:
					!!del?.checked && _deleteChildren.length > 0,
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
		document
			.getElementById('runApprovalsBtn')
			?.addEventListener('click', async () => {
				const btn = document.getElementById('runApprovalsBtn');
				if (btn) {
					btn.disabled = true;
					btn.textContent = 'Checking…';
				}
				try {
					const r = await fetch('/api/approvals/run', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ repo, pr: prNum }),
					});
					const j = await r.json();
					if (!r.ok)
						throw new Error(j.error || 'approval check failed');
					if (j.skipped && !j.verdict)
						showToast(`Approvals skipped — ${j.skipped}`);
					else if (!j.ok && j.error)
						showToast(`Approvals failed — ${j.error}`, 5000);
					else if (j.shadow)
						showToast(
							`Approvals shadow — would ${j.verdict?.verdict === 'approve' ? 'approve' : j.verdict?.verdict || 'review'}`,
						);
					else if (j.approved) showToast('Approved');
					else
						showToast(
							`Approvals: ${j.verdict?.verdict || 'no write'}`,
						);
					if (j.decision) {
						const rs = S.overview?.repos.find(
							(r) => r.repo === repo,
						);
						const p = rs?.openPRs?.find(
							(x) => String(x.number) === String(prNum),
						);
						if (p) p.approvalDecision = j.decision;
					}
					await renderPR();
				} catch (e) {
					showToast('Approvals failed: ' + (e.message || e));
					if (btn) {
						btn.disabled = false;
						btn.textContent = 'Run approval check';
					}
				}
			});
		document
			.getElementById('chaperoneStartBtn')
			?.addEventListener('click', async () => {
				const btn = document.getElementById('chaperoneStartBtn');
				if (btn) {
					btn.disabled = true;
					btn.textContent = 'Starting…';
				}
				try {
					const r = await fetch('/api/chaperone', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ repo, pr: prNum }),
					});
					const j = await r.json();
					if (!r.ok)
						throw new Error(j.error || 'chaperone failed to start');
					showToast(
						j.alreadyRunning
							? 'Chaperone already running'
							: 'Chaperone started',
					);
					await refreshTasks();
					await renderPR();
				} catch (e) {
					showToast(`Chaperone failed: ${e.message || e}`, 5000);
					if (btn) {
						btn.disabled = false;
						btn.textContent = 'Start chaperone';
					}
				}
			});
		document
			.getElementById('chaperoneStopBtn')
			?.addEventListener('click', async () => {
				const btn = document.getElementById('chaperoneStopBtn');
				if (btn) {
					btn.disabled = true;
					btn.textContent = 'Stopping…';
				}
				try {
					const r = await fetch('/api/chaperone/stop', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ repo, pr: prNum }),
					});
					const j = await r.json();
					if (!r.ok)
						throw new Error(j.error || 'chaperone failed to stop');
					showToast(
						j.stopped === false
							? 'No active chaperone'
							: 'Chaperone stopped',
					);
					await refreshTasks();
					await renderPR();
				} catch (e) {
					showToast(`Chaperone stop failed: ${e.message || e}`, 5000);
					if (btn) {
						btn.disabled = false;
						btn.textContent = 'Stop chaperone';
					}
				}
			});
		document.getElementById('backBtn')?.addEventListener('click', () => {
			S.view = 'prs';
			pushUrl();
			render();
		});
		// single-key dispatch (m = merge, c = close, a = autofix,
		// f = file select) with typing/modal guards. registered once — the
		// handler reads live DOM, so re-renders never stale it, and element
		// existence is the view guard (these ids only exist on the PR detail
		// view). a prefers the fail-card Retry (it is the failure moment),
		// else the repair button.
		if (!window._prKeysInit) {
			window._prKeysInit = true;
			window.addEventListener('keydown', (e) => {
				if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented)
					return;
				const k = e.key.toLowerCase();
				if (
					k !== 'm' &&
					k !== 'c' &&
					k !== 'a' &&
					k !== 'f' &&
					k !== 't' &&
					k !== '?'
				)
					return;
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
				if (k === 't') {
					document.getElementById('railTag')?.click();
					return;
				}
				// f parks focus in the file dropdown (hidden under two
				// files — absent/hidden means nothing to jump to). the
				// select itself is a typing guard above, so native
				// type-ahead keeps working once focus lands.
				if (k === 'f') {
					const sel = document.getElementById('diffFileSelect');
					if (!sel || sel.classList.contains('is-hidden')) return;
					e.preventDefault();
					sel.focus();
					return;
				}
				let btn = null;
				if (k === 'a') {
					// fail card first (one repair renders at a time, so at
					// most one of these exists), then the repair button
					btn =
						document.getElementById('autofixFailRetryConflict') ||
						document.getElementById('autofixFailRetryChecks') ||
						document.getElementById('autofixConflictBtn') ||
						document.getElementById('autofixChecksBtn');
					if (btn && btn.disabled) {
						showToast('Autofix is already running');
						return;
					}
				} else {
					btn = document.getElementById(
						k === 'm' ? 'mergeBtn2' : 'closeBtnTop',
					);
				}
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
			const countEl = document.getElementById('prTimelineCount');
			const bodyEl = document.getElementById('prTimelineBody');
			const tlKey = `${repo}#${prNum}`;
			const paintPrTimeline = (c) => {
				if (countEl)
					countEl.textContent = `${c.comments.length} comment${c.comments.length === 1 ? '' : 's'}`;
				if (!bodyEl) return;
				if (!c.comments.length) {
					bodyEl.innerHTML = emptyState({
						title: c.note || 'No comments',
						compact: true,
					});
				} else {
					bodyEl.innerHTML =
						c.comments
							.map(
								(cm) =>
									`<div class="pr-comment"><div class="pr-comment-head"><span class="pr-comment-author">${esc(cm.author || 'unknown')}</span><span class="pr-comment-date">${esc(prCommentDate(cm.createdAt))}</span>${cm.url ? `<a class="pr-detail__check-link" href="${esc(cm.url)}" target="_blank" aria-label="View comment">${icon('external', { size: 12 })}</a>` : ''}</div><div class="markdown pr-comment-body">${linkifyFileRefs(mdToHtml(cm.body || ''), repo)}</div></div>`,
							)
							.join('') +
						(c.more
							? `<div class="pr-detail__more-row">+${c.more} more — <a class="pr__more-link" href="${esc(c.moreLink || _prUrl)}" target="_blank">view on ${_hostLabel} ${icon('external', { size: 12 })}</a></div>`
							: '') +
						(c.note
							? `<div class="meta">${esc(c.note)}</div>`
							: '');
				}
			};
			_tl.addEventListener('toggle', async () => {
				_prTimelineOpenFor = _tl.open ? tlKey : null;
				if (!_tl.open || _tl.dataset.loaded === '1') return;
				try {
					const c = await fetchPrComments(repo, prNum);
					_tl.dataset.loaded = '1';
					paintPrTimeline(c);
				} catch (e) {
					_tl.dataset.loaded = '';
					_prTimelineOpenFor = null;
					if (bodyEl)
						bodyEl.innerHTML = errorState({
							title: 'Conversation failed',
							sub: e.message,
							compact: true,
						});
				}
			});
			const known = peekPrComments(repo, prNum);
			if (known) {
				_tl.dataset.loaded = '1';
				paintPrTimeline(known);
				if (_prTimelineOpenFor === tlKey) _tl.open = true;
			}
			const ta = document.getElementById('prCommentBody');
			const sendBtn = document.getElementById('prCommentSubmit');
			const errEl = document.getElementById('prCommentError');
			if (ta && sendBtn && errEl) {
				ta.value = _prCommentDrafts[tlKey] || '';
				sendBtn.disabled = !ta.value.trim();
				const syncDraft = () => {
					_prCommentDrafts[tlKey] = ta.value;
					sendBtn.disabled =
						!ta.value.trim() || sendBtn.dataset.busy === '1';
				};
				const sendComment = async () => {
					const text = ta.value.trim();
					if (!text || sendBtn.dataset.busy === '1') return;
					sendBtn.dataset.busy = '1';
					sendBtn.disabled = true;
					sendBtn.innerHTML =
						'<span class="spinner pr__spinner--sm"></span> Sending…';
					errEl.classList.add('is-hidden');
					try {
						await postPrComment(repo, prNum, text);
						_prCommentDrafts[tlKey] = '';
						ta.value = '';
						const c = await fetchPrComments(repo, prNum, {
							force: true,
						});
						_tl.dataset.loaded = '1';
						paintPrTimeline(c);
						showToast('Comment posted', 2000);
					} catch (e) {
						errEl.textContent = e.message;
						errEl.classList.remove('is-hidden');
					} finally {
						sendBtn.dataset.busy = '';
						sendBtn.textContent = 'Comment';
						sendBtn.disabled = !ta.value.trim();
					}
				};
				ta.addEventListener('input', syncDraft);
				ta.addEventListener('keydown', (e) => {
					if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						sendComment();
					}
				});
				sendBtn.addEventListener('click', sendComment);
			}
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
			.getElementById('staleBaseForceBtn')
			?.addEventListener('click', () =>
				openStaleBaseOverrideModal(repo, prNum, _linkedBug),
			);
		document
			.getElementById('mergeFailDismiss')
			?.addEventListener('click', () => {
				clearPrMergeFailure(repo, prNum);
				renderPR();
				updateChrome();
			});
		document
			.getElementById('recheckBtn')
			?.addEventListener('click', async () => {
				// the button only renders when the provider has a clean
				// rerun path (recheckAvailable) — no fallback, no web link.
				const key = `${repo}:${prNum}`;
				try {
					if (window._prRechecking === key) return;
				} catch {}
				try {
					window._prRechecking = key;
				} catch {}
				const btn = document.getElementById('recheckBtn');
				if (btn) {
					btn.disabled = true;
					btn.innerHTML =
						'<span class="spinner pr__spinner--sm"></span> Re-running…';
				}
				try {
					const r = await fetch(`/api/prs/${repo}/${prNum}/recheck`, {
						method: 'POST',
					});
					const j = await r.json();
					if (!r.ok) throw new Error(j.error || 'failed');
					showToast(
						Array.isArray(j.retried) && j.retried.length
							? `Re-running ${j.retried.length} failed check${j.retried.length === 1 ? '' : 's'}`
							: 'Failed checks re-queued ✓',
					);
				} catch (e) {
					showToast('Recheck failed: ' + e.message, 3500);
				}
				try {
					if (window._prRechecking === key)
						window._prRechecking = null;
				} catch {}
				// the request may have finished after the user navigated
				// away — don't paint this PR over their current view.
				if (!shouldRenderPr(repo, prNum)) return;
				await renderPR();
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
		const railEnvs = () =>
			[...document.querySelectorAll('[data-rail-env]')]
				.filter((n) => n.checked)
				.map((n) => n.getAttribute('data-rail-env'))
				.filter(Boolean);
		const hasRailPicker = !!document.querySelector('[data-rail-env]');
		document
			.getElementById('railDeploy')
			?.addEventListener('click', () =>
				openDeployModal(repo, hasRailPicker ? railEnvs() : null),
			);
		const railDeployBtn = document.getElementById('railDeploy');
		railDeployBtn
			?.closest('.rail-step-main')
			?.addEventListener('change', () => {
				if (hasRailPicker)
					railDeployBtn.disabled = railEnvs().length === 0;
			});
		attachQuickDeploy(document.getElementById('railDeploy'), repo, {
			enabled: deployEnabled,
			getEnvs: hasRailPicker ? railEnvs : undefined,
		});
		document
			.getElementById('railDry')
			?.addEventListener('click', () =>
				openDeployModal(repo, hasRailPicker ? railEnvs() : null),
			);
		if (repoState.path) prefetchTags(repo).catch(() => {});
		document.getElementById('railTag')?.addEventListener('click', (e) => {
			const btn = e.currentTarget;
			if (btn.disabled) return;
			const main = btn.closest('.rail-step-main');
			if (!main) return;
			if (main.querySelector('[data-tag-form]')) {
				main.querySelector('[data-tag-name]')?.focus();
				return;
			}
			mountTagForm(main, { repo, targetNoun: 'main', invoker: btn });
		});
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
		// one runner for the conflict repair (checks has its own below with
		// the same shape, different diagnosis) — see makePrAutofixRunner.
		clearPrDetailPolls();
		const conflictFix = makePrAutofixRunner(
			{
				kind: 'conflict',
				btnId: 'autofixConflictBtn',
				noteBodyId: 'conflictBody',
				startingFlag: '_prConflictStarting',
				pollKey: '_prAutofixPoll',
				prPollKey: '_prPrPoll',
				endpoint: '/api/autofix-conflict',
				postBody: (c) => ({
					repo: c.repo,
					pr: c.prNum,
					bugId: c.linkedBug,
					baseRef: c.pr.baseRefName,
					headRef: c.pr.headRefName,
				}),
				// one PR can now have three job shapes; each runner claims only
				// its own so the wrong card never adopts another repair's state
				matchesJob: (j) => !j?.staleBase && j?.kind !== 'checks',
				noteHtml: (j, c) =>
					`<div class="pr-detail__autofix-note">Autofix started for ${esc(j.bugId || c.linkedBug)} — <a href="#" data-nav="queue">view queue</a> · <a href="#" data-nav-bug="${esc(j.bugId || c.linkedBug || '')}" data-nav-bug-repo="${esc(repo)}">view bug</a></div>`,
				isRepaired: (jj) =>
					jj.mergeable && jj.mergeable !== 'CONFLICTING',
				needsReload: (jj) => jj.mergeable !== 'CONFLICTING',
				fail: {
					bodyId: 'conflictBody',
					retryId: 'autofixFailRetryConflict',
					logId: 'autofixFailLogConflict',
				},
			},
			{ repo, prNum, linkedBug: _linkedBug, pr },
		);
		// on load, show spinner if an autofix is already running for this PR/bug (covers navigate-away-and-back)
		conflictFix.refresh();
		document
			.getElementById('autofixConflictBtn')
			?.addEventListener('click', () => conflictFix.start());

		const checksFix = makePrAutofixRunner(
			{
				kind: 'checks',
				btnId: 'autofixChecksBtn',
				noteBodyId: 'checksAutofixBody',
				startingFlag: '_prChecksStarting',
				pollKey: '_prChecksPoll',
				prPollKey: '_prChecksPrPoll',
				endpoint: '/api/autofix-checks',
				matchesJob: (j) => !j?.staleBase,
				postBody: (c) => ({
					repo: c.repo,
					pr: c.prNum,
					bugId: c.linkedBug,
					baseRef: c.pr.baseRefName,
					headRef: c.pr.headRefName,
					failingChecks: (c.pr.statusCheckRollup || [])
						.filter((cc) => {
							const v = String(
								cc.conclusion || cc.state || '',
							).toUpperCase();
							return (
								v === 'FAILURE' ||
								v === 'FAILED' ||
								v === 'ERROR' ||
								v === 'TIMED_OUT' ||
								v === 'STARTUP_FAILURE'
							);
						})
						.map((cc) => ({
							name: cc.name || cc.workflowName || 'check',
							conclusion: cc.conclusion || cc.state || '',
							detailsUrl:
								cc.detailsUrl || cc.targetUrl || cc.url || '',
						})),
				}),
				noteHtml: (j, c) =>
					`<div class="pr-detail__autofix-note">Autofix started for ${esc(j.bugId || c.linkedBug)} — <a href="#" data-nav="queue">view queue</a> · <a href="#" data-nav-bug="${esc(j.bugId || c.linkedBug || '')}" data-nav-bug-repo="${esc(repo)}">view bug</a></div>`,
				isRepaired: (jj) => jj.ci && jj.ci !== 'fail',
				needsReload: (jj) => jj.ci !== 'fail',
				// same rail card as conflict: the two repair sections are
				// mutually exclusive by mergeable state, so the shared
				// retry/log ids can never collide in one render.
				fail: {
					bodyId: 'checksAutofixBody',
					retryId: 'autofixFailRetryChecks',
					logId: 'autofixFailLogChecks',
				},
			},
			{ repo, prNum, linkedBug: _linkedBug, pr },
		);
		checksFix.refresh();
		document
			.getElementById('autofixChecksBtn')
			?.addEventListener('click', () => checksFix.start());
		// stale-base repair: same runner, different prompt (the branch merges
		// cleanly but its content reverts the target). Only rendered while the
		// block is on record, so the button is usually absent.
		const staleBaseFix = makePrAutofixRunner(
			{
				kind: 'stale-base',
				btnId: 'staleBaseFixBtn',
				noteBodyId: 'staleBaseFixBody',
				startingFlag: '_prStaleBaseStarting',
				pollKey: '_prStaleBasePoll',
				prPollKey: '_prStaleBasePrPoll',
				endpoint: '/api/autofix-conflict',
				postBody: (c) => ({
					repo,
					pr: prNum,
					bugId: _linkedBug,
					baseRef: c.pr.baseRefName,
					headRef: c.pr.headRefName,
					staleBase: true,
				}),
				noteHtml: () =>
					'<div class="pr-detail__autofix-note">Repair started — restoring the target’s version of those files, then pushing.</div>',
				matchesJob: (j) => j?.staleBase === true,
				// the PR already reads MERGEABLE, so completion is the job, not
				// the mergeable flag; the next merge attempt is the real proof.
				isRepaired: () => false,
				needsReload: () => true,
				onDone: () => {
					try {
						clearPrMergeFailure(repo, prNum);
					} catch {}
					showToast('Repair finished — try the merge again');
				},
				fail: {
					bodyId: 'staleBaseFixBody',
					retryId: 'staleBaseFailRetry',
					logId: 'staleBaseFailLog',
				},
			},
			{ repo, prNum, linkedBug: _linkedBug, pr },
		);
		staleBaseFix.refresh();
		document
			.getElementById('staleBaseFixBtn')
			?.addEventListener('click', () => staleBaseFix.start());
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
			if (!r.ok) {
				if (_ctrl.signal.aborted) return;
				let msg = 'diff failed';
				let code = null;
				try {
					const t = await r.text();
					try {
						const j = JSON.parse(t);
						if (j && j.error) msg = String(j.error).slice(0, 300);
						if (j && j.code) code = String(j.code);
					} catch {
						if (t.trim()) msg = t.slice(0, 300);
					}
				} catch {}
				const isTooLarge = code === 'DIFF_TOO_LARGE';
				const el = document.getElementById('diffWrap');
				if (el) {
					el.innerHTML = diffErrorHtml(
						isTooLarge
							? 'Diff too large to show'
							: "Diff didn't load",
						msg,
						diffFilesOpts(repo, prNum),
						!isTooLarge,
					);
					el.dataset.loaded = '1';
				}
				updateDiffStats('');
				if (window._prDiffPending === _ctrl)
					window._prDiffPending = null;
				return;
			}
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
				el.innerHTML = diffErrorHtml(
					"Diff didn't load",
					e.message || 'diff failed',
					diffFilesOpts(repo, prNum),
					true,
				);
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

// Diff error card (GROM-g-77): the fetch failed or GitHub capped the diff,
// so paint a titled wash band with a real action — never the raw payload
// as a fake file block. Warn wash for the expected too-large cap, error
// wash for genuine failures.
function diffErrorHtml(title, note, opts, isError) {
	const link =
		opts && opts.filesUrl
			? `<a class="btn btn--slim" href="${esc(opts.filesUrl)}" target="_blank" rel="noopener"><span>View on ${esc(opts.filesLabel || 'GitHub')}</span> ${icon('external', { size: 12 })}</a>`
			: '';
	return `<div class="pr-detail__diff-error${isError ? ' is-error' : ''}" role="status"><span class="pr-detail__diff-error-icon" aria-hidden="true">${icon('warning', { size: 16 })}</span><div class="pr-detail__diff-error-body"><div class="pr-detail__diff-error-title">${esc(title)}</div><div class="pr-detail__diff-error-note">${esc(note)}</div></div>${link}</div>`;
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
// index — one triage motion for both. Parks below the sticky bars (topbar
// + diff head), measured live: a bare scrollIntoView start tucks the file
// head underneath them.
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
		const topbarH =
			document.querySelector('.topbar')?.getBoundingClientRect().height ||
			0;
		const stickyH =
			block
				.closest('.diff-card')
				?.querySelector('.diff-head')
				?.getBoundingClientRect().height || 0;
		const y =
			block.getBoundingClientRect().top +
			window.scrollY -
			topbarH -
			stickyH -
			8;
		const reduced = window.matchMedia?.(
			'(prefers-reduced-motion: reduce)',
		).matches;
		window.scrollTo({
			top: Math.max(0, y),
			behavior: reduced ? 'auto' : 'smooth',
		});
		if (head) head.focus({ preventScroll: true });
		return true;
	} catch (e) {
		console.warn('[grom:diff] focusFileBlock failed', e);
		return false;
	}
}

// File index for the diff head: one dropdown option per file, in display
// order, conflict flags riding along in the label. A select instead of the
// old chip cloud: with a dozen files the chips wrapped the sticky head
// into a wall and scrolled out of reach. Display order, not churn — the
// dropdown is navigation, so option N must be block N. Hidden under two
// files (nothing to triage). Rebuilt on every render and every conflict
// patch; choosing an option reuses the shared focus motion, then resets
// to the placeholder so the same file can be picked again.
export function buildDiffFileIndex() {
	try {
		const wrap = document.getElementById('diffWrap');
		const sel = document.getElementById('diffFileSelect');
		if (!wrap || !sel) return;
		// every render rebuilds the list, so the cycle restarts with it —
		// same staleness guard as the conflict-set patch above.
		resetConflictJump();
		const blocks = [...wrap.querySelectorAll('.file-block')];
		if (blocks.length < 2) {
			sel.classList.add('is-hidden');
			sel.innerHTML = '';
			return;
		}
		const rows = blocks.map((b) => {
			const name = (b.dataset && b.dataset.diffFile) || 'file';
			const counts =
				b.querySelector('.file-counts')?.textContent?.trim() || '';
			return {
				name,
				counts,
				conflicted: b.classList.contains('is-conflicted'),
			};
		});
		sel.innerHTML =
			`<option value="">${blocks.length} files…</option>` +
			rows
				.map(
					(r) =>
						`<option value="${esc(r.name)}">${esc(r.name)} ${esc(r.counts)}${r.conflicted ? ' — conflicted' : ''}</option>`,
				)
				.join('');
		sel.classList.remove('is-hidden');
		sel.value = '';
		sel.onchange = () => {
			if (!sel.value) return;
			const target = [...wrap.querySelectorAll('.file-block')].find(
				(b) => b.dataset.diffFile === sel.value,
			);
			focusFileBlock(target);
			sel.value = '';
		};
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

// Card headers toggle on click; the explicit button is the keyboard/AT
// target. Interactive controls inside the header keep their own behavior.
function bindPrCardToggles(repo, prNum) {
	$app.querySelectorAll('[data-pr-card-toggle]').forEach((btn) => {
		if (btn.dataset.bound) return;
		btn.dataset.bound = '1';
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			const kind = btn.dataset.prCardToggle;
			const collapsed = !isPrCardCollapsed(repo, prNum, kind);
			setPrCardCollapsed(repo, prNum, kind, collapsed);
			applyPrCardState(kind, collapsed);
		});
	});
	for (const [sel, kind] of [
		['.pr-detail__desc-head', 'desc'],
		['.diff-head', 'diff'],
	]) {
		const head = $app.querySelector(sel);
		if (!head || head.dataset.prCardHeadBound) continue;
		head.dataset.prCardHeadBound = '1';
		head.addEventListener('click', (e) => {
			if (!(e.target instanceof Element)) return;
			if (
				e.target.closest(
					'button, a, input, select, textarea, label, .diff-wrap-toggle, .pr-detail__desc-actions',
				)
			)
				return;
			const collapsed = !isPrCardCollapsed(repo, prNum, kind);
			setPrCardCollapsed(repo, prNum, kind, collapsed);
			applyPrCardState(kind, collapsed);
		});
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

async function postStaleBaseRepair({ repo, pr, bugId }) {
	const r = await fetch('/api/autofix-conflict', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ repo, pr, bugId, staleBase: true }),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || 'could not start the repair');
	return j;
}

// Merge refused because the branch reverts the target: name the files and the
// commits that would be dropped, then offer the two ways forward. The repair is
// the default — an override has to be typed out.
export function openStaleBaseReport({ repo, pr, bugId, res }) {
	const detail = Array.isArray(res?.staleBase?.detail)
		? res.staleBase.detail
		: [];
	const base = res?.staleBase?.base || 'main';
	const needsReason = res?.code === 'STALE_BASE_REASON_REQUIRED';
	openDrawer(
		`<div class="mergefail-wrap"><span class="step-num step-num--warn" role="img" aria-label="Merge blocked">${icon('warning')}</span><div class="conflict-main"><div class="mergefail-title">Merge blocked · stale base</div><div class="mergefail-err">This branch keeps an older version of ${detail.length || res?.staleBase?.files?.length || 'some'} file${detail.length === 1 ? '' : 's'} on ${esc(base)}. Merging would drop commits that are already there:</div>${staleBaseFilesHtml(detail)}${needsReason ? '<div class="mergefail-err">Forcing this merge needs a written reason (10+ characters).</div>' : ''}<div class="mergefail-actions"><button class="btn primary" id="sbRepair">Repair branch</button><button class="btn" id="sbForce">Merge anyway…</button><button class="btn" id="sbClose">Close</button></div></div></div>`,
		{ log: true },
	);
	const closeAll = () => {
		closeDrawer({ clear: true });
		const m = document.getElementById('modal');
		m.classList.remove('is-drawer');
		m.classList.remove('open');
	};
	const repaint = async () => {
		await load();
		if (!shouldRenderPr(repo, pr)) return;
		await renderPR();
		updateChrome();
	};
	document.getElementById('sbClose')?.addEventListener('click', async () => {
		closeAll();
		// the rail still shows the "Merging…" state this attempt painted
		await repaint();
	});
	document
		.getElementById('sbRepair')
		?.addEventListener('click', async (e) => {
			const btn = e.currentTarget;
			btn.disabled = true;
			btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> Starting…`;
			try {
				await postStaleBaseRepair({ repo, pr, bugId });
				showToast(
					'Repair started — the branch will be restored and pushed',
				);
				closeAll();
				await repaint();
			} catch (err) {
				btn.disabled = false;
				btn.textContent = 'Repair branch';
				const body = document.querySelector(
					'#modalDrawerInner .conflict-main',
				);
				if (body)
					body.insertAdjacentHTML(
						'beforeend',
						`<div class="mergefail-err">Repair failed to start: ${esc(String(err.message || err))}</div>`,
					);
			}
		});
	document.getElementById('sbForce')?.addEventListener('click', async () => {
		closeDrawer({ clear: true });
		await repaint();
		openStaleBaseOverrideModal(repo, pr, bugId);
	});
}

// The override is a written choice to drop landed commits: the reason is
// required here, kept on the PR locally, and carried into the merge task when
// it runs in the background.
export function openStaleBaseOverrideModal(repo, pr, bugId) {
	ensureFreshView();
	let baseName = 'main';
	let files = [];
	try {
		const p = S.overview?.repos
			.find((x) => x.repo === repo)
			?.openPRs.find((x) => String(x.number) === String(pr));
		baseName = p?.baseRefName || 'main';
		const mf = getPrMergeFailure(repo, pr);
		if (Array.isArray(mf?.staleBase)) files = mf.staleBase;
	} catch {}
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="modal-pad">${modalHeaderHtml(`Merge PR #${pr} anyway?`, 'stale-base override')}<div class="meta">This merges a branch that reverts ${files.length || 'target'} file${files.length === 1 ? '' : 's'} on ${esc(baseName)}. Write why that is right — the reason is kept with the merge.</div>${staleBaseFilesHtml(files)}<label class="pr-detail__merge-check" for="sbReason">Reason</label><textarea id="sbReason" class="config-input sb-reason" rows="3" placeholder="e.g. this PR deliberately reverts the old cron path — see #812"></textarea><div class="mergefail-err" id="sbReasonErr" hidden></div><label class="pr-detail__merge-check"><input type="checkbox" id="sbBg"> Run in background</label><div class="pr-detail__merge-actions"><button class="btn" id="sbCancel">Cancel</button><button class="btn primary" id="sbDo">Merge anyway</button></div></div>`;
	const modalEl = document.getElementById('modal');
	modalEl.classList.add('is-drawer');
	modalEl.classList.add('open');
	document.getElementById('sbCancel').onclick = () => {
		modalEl.classList.remove('is-drawer');
		modalEl.classList.remove('open');
	};
	document.getElementById('sbDo').onclick = async () => {
		const btn = document.getElementById('sbDo');
		const errEl = document.getElementById('sbReasonErr');
		const reason = String(
			document.getElementById('sbReason')?.value || '',
		).trim();
		if (reason.length < 10) {
			if (errEl) {
				errEl.textContent =
					'Write at least 10 characters so the reason survives the merge.';
				errEl.hidden = false;
			}
			document.getElementById('sbReason')?.focus();
			return;
		}
		const bg = !!document.getElementById('sbBg')?.checked;
		btn.disabled = true;
		btn.innerHTML = `<span class="spinner pr__spinner--sm"></span> Merging…`;
		try {
			const r = await fetch('/api/merge', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					repo,
					pr,
					force: true,
					staleBaseReason: reason,
					background: bg,
				}),
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok || j.ok === false)
				throw new Error(j.error || 'merge failed');
			try {
				recordStaleBaseOverride(repo, pr, {
					reason,
					files: files.map((f) => f.file),
				});
				clearPrMergeFailure(repo, pr);
			} catch {}
			modalEl.classList.remove('is-drawer');
			modalEl.classList.remove('open');
			if (j.background && j.taskId) {
				try {
					markPrMergePending(repo, pr);
				} catch {}
				trackBackgroundTask(
					j.taskId,
					'merge',
					'Merging ' + repo + '#' + pr,
				);
				showToast('Merging with the override on record');
				return;
			}
			showToast('Merged ✓ — override reason kept');
			await load();
			if (!shouldRenderPr(repo, pr)) return;
			await renderPR();
			updateChrome();
		} catch (e) {
			btn.disabled = false;
			btn.textContent = 'Merge anyway';
			if (errEl) {
				errEl.textContent = String(e.message || e).slice(0, 400);
				errEl.hidden = false;
			}
		}
	};
}

export function openMergeModal(repo, pr, bugId) {
	// act on fresh paint: the decision may have formed on a stale view
	ensureFreshView();
	const railDel =
		document.getElementById('deleteBranchRail')?.checked || false;
	const railAuto = document.getElementById('autoMergeRail')?.checked || false;
	let branchName = '';
	let _blocked = false;
	let _approvalReason = '';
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
		if (approvalBlocking(p?.approvalDecision))
			_approvalReason =
				p.approvalDecision.reason ||
				p.approvalDecision.code ||
				'blocked';
	} catch {}
	if (!branchName && bugId) branchName = 'fix/' + bugId;
	let childPrs = stackedChildPrs(repo, branchName, pr);
	let allowParentDelete = false;
	let serverChildWarn = '';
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
	box.innerHTML = `<div class="modal-pad">${modalHeaderHtml(`Merge PR #${pr}?`, `provider: ${_scmForHeader}`)}${_blocked ? `<div class="meta">Blocked: changes requested — resolve or force</div>` : ''}${_approvalReason ? `<div class="meta">Approvals: ${esc(_approvalReason)} — merge is refused until approved (force overrides)</div>` : ''}<div class="pr-detail__merge-branch-line">Branch <span class="pr__strong">${esc(branchName || 'fix/' + (bugId || ''))}</span> → ${esc(repo)}</div>${_scmForHeader === 'github' ? `<pre class="pr-detail__merge-cmd">gh pr merge ${pr} --repo ${repo} --squash<span id="mPreSuffix"></span></pre>` : ''}<label class="pr-detail__merge-check"><input type="checkbox" id="deleteBranchCheck"${railDel ? ' checked' : ''}> Delete branch after merge</label><div class="pr-detail__merge-warn" id="deleteBranchWarn" role="alert" hidden></div><label class="pr-detail__merge-check"><input type="checkbox" id="mergeBg"> Run in background</label>${(() => {
		const ri = (S.overview?.repos || []).find((x) => x.repo === repo);
		const envs = Object.keys(ri?.deployInfos || {});
		return envs.length
			? `<label class="pr-detail__merge-check"><input type="checkbox" id="mergeDeploy"> Deploy after merge (${esc(envs.join(', '))})</label>`
			: '';
	})()}${_supportsAuto ? `<label class="pr-detail__merge-check"><input type="checkbox" id="mergeAutoCheck"${railAuto || _ciPending ? ' checked' : ''}> Merge when checks pass (queue auto-merge)</label>` : `<div class="meta">Auto-merge isn't supported on ${_scmForHeader}.</div>`}<div class="pr-detail__merge-actions"><button class="btn" id="mCancel">Cancel</button><button class="btn primary" id="mDo">Merge now</button></div></div>`;
	const _modalEl = document.getElementById('modal');
	_modalEl.classList.add('is-drawer');
	_modalEl.classList.add('open');
	const delCheck = document.getElementById('deleteBranchCheck');
	const autoCheck = document.getElementById('mergeAutoCheck');
	const mDoBtn0 = document.getElementById('mDo');
	const syncDeleteWarn = () => {
		const warnEl = document.getElementById('deleteBranchWarn');
		if (!warnEl) return;
		const on =
			!!delCheck?.checked && (childPrs.length > 0 || !!serverChildWarn);
		warnEl.hidden = !on;
		warnEl.textContent = !on
			? ''
			: serverChildWarn || stackedChildPrText(branchName, childPrs);
	};
	const updateCmd = () => {
		const auto = !!autoCheck?.checked;
		const suffix =
			(delCheck.checked ? ' --delete-branch' : '') +
			(auto ? ' --auto' : '');
		const s2 = document.getElementById('mPreSuffix');
		if (s2) s2.textContent = suffix;
		if (mDoBtn0)
			mDoBtn0.textContent = auto ? 'Queue auto-merge' : 'Merge now';
		syncDeleteWarn();
	};
	delCheck.addEventListener('change', () => {
		allowParentDelete = false;
		serverChildWarn = '';
		updateCmd();
	});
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
		const allowDeleteParentBranch =
			deleteBranch && (childPrs.length > 0 || allowParentDelete);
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
					...(allowDeleteParentBranch
						? { allowDeleteParentBranch: true }
						: {}),
					background: bg,
					auto,
					...(document.getElementById('mergeDeploy')?.checked
						? { deploy: true }
						: {}),
				}),
			});
			const j = await r.json();
			if (r.status === 409 && j.code === 'DELETE_PARENT_BRANCH') {
				closeDrawer({ clear: true });
				const info = j.deleteParentBranch || {};
				if (Array.isArray(info.children) && info.children.length)
					childPrs = info.children;
				allowParentDelete = true;
				serverChildWarn = childPrs.length
					? stackedChildPrText(info.branch || branchName, childPrs)
					: j.error || '';
				updateCmd();
				syncDeleteWarn();
				btn.disabled = false;
				btn.textContent = 'Merge anyway';
				try {
					await renderPR();
					updateChrome();
				} catch {}
				return;
			}
			if (j.background && j.taskId) {
				if (auto) {
					try {
						markAutoMergeQueued(repo, pr);
					} catch {}
				} else {
					try {
						markPrMergePending(repo, pr);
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
								(j.deploy
									? '\n' +
										(j.deploy.ok
											? 'Deployed: ' +
												(j.deploy.results || [])
													.map(
														(d) =>
															(d.env ||
																'default') +
															(d.ok
																? ' ✓'
																: ' ✗'),
													)
													.join(', ')
											: 'Deploy failed: ' +
												((j.deploy.results || []).find(
													(d) => !d.ok,
												)?.error || 'unknown'))
									: '') +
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
			if (isStaleBaseCode(j.code)) {
				// the merge is refused because the branch reverts the target —
				// name the files instead of dumping the response at the user
				try {
					recordPrMergeFailure(repo, pr, {
						error: j.error,
						code: j.code,
						staleBase: j.staleBase?.detail,
						retryable: false,
					});
				} catch {}
				openStaleBaseReport({ repo, pr, bugId, res: j });
				btn.disabled = false;
				btn.innerHTML = ansiToHtml('Close');
				btn.onclick = async () => {
					closeDrawer({ clear: true });
					const m = document.getElementById('modal');
					m.classList.remove('is-drawer');
					m.classList.remove('open');
					await load();
					if (!shouldRenderPr(repo, pr)) return;
					await renderPR();
					updateChrome();
				};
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
export function openDeployModal(repo, presetEnvs = null) {
	ensureFreshView();
	const rInfo = S.overview?.repos.find((x) => x.repo === repo);
	const cmdForEnv = (env) => {
		const info = env ? rInfo?.deployInfos?.[env] : rInfo?.deployInfo;
		return info?.sshCmd || info?.cmd || '';
	};
	// one command line per selected target — an env-only config has no legacy
	// `deploy`, so a single box used to claim "no deploy configured" on a repo
	// that deploys fine.
	const cmdRowsHtml = (envs) => {
		if (Array.isArray(envs) && !envs.length)
			return `<div class="mono repo__cmd-box">no environment selected</div>`;
		const list = Array.isArray(envs) && envs.length ? envs : [null];
		return list
			.map((e) => {
				const c = cmdForEnv(e);
				const body = c ? esc(c) : 'no deploy configured';
				return `<div class="mono repo__cmd-box">${e ? `<span class="deploy-cmd-env">${esc(e)}</span> ${body}` : body}</div>`;
			})
			.join('');
	};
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
	const deployEnvs = Array.isArray(rInfo?.deployEnvironments)
		? rInfo.deployEnvironments
		: [];
	const envChecks = deployEnvs.length
		? `<div class="repo__section--spaced">${deployEnvs
				.map(
					(e) =>
						`<label class="modal-check"><input type="checkbox" data-deploy-env="${esc(e)}"${!presetEnvs || presetEnvs.includes(e) ? ' checked' : ''}> ${esc(e)}${(() => {
							const _t = deployTagHtml(rInfo, e);
							return _t
								? ` <span class="deploy-live-now">currently live ${_t}</span>`
								: '';
						})()}</label>`,
				)
				.join('')}</div>`
		: '';
	const selectedDeployEnvs = () => {
		const nodes = [...document.querySelectorAll('[data-deploy-env]')];
		if (!nodes.length) return null;
		const picked = nodes
			.filter((n) => n.checked)
			.map((n) => n.getAttribute('data-deploy-env'))
			.filter(Boolean);
		return picked.length ? picked : [];
	};
	// preset envs narrow the command list; the checkboxes re-render it live so
	// what you're about to run is always the thing on screen.
	const initialEnvs = deployEnvs.length
		? presetEnvs && presetEnvs.length
			? deployEnvs.filter((e) => presetEnvs.includes(e))
			: deployEnvs
		: null;
	box.innerHTML = `<div class="modal-pad">${modalHeaderHtml(`Deploy ${esc(repo)}?`, `provider: ${_scmForDeploy}`)}<div class="deploy-cmd-list" data-bind="deployCmds">${cmdRowsHtml(initialEnvs)}</div>${envChecks}<div class="repo__section--spaced"><label class="config-label" for="dTagName">Tag</label><input id="dTagName" class="config-input" placeholder="vX.Y.Z" autocomplete="off" spellcheck="false" maxlength="200"><div class="mono field-err is-hidden" data-tag-error></div></div><label class="modal-check modal-check--spaced"><input type="checkbox" id="deployBg"> Run in background</label><div class="repo__modal-actions"><button class="btn" id="dCancel">Cancel</button><button class="btn" id="dDry">Dry run</button><button class="btn primary" id="dDo">Deploy now</button></div></div>`;
	const cmdBox = box.querySelector('[data-bind="deployCmds"]');
	const refreshCmdRows = () => {
		const picked = selectedDeployEnvs();
		if (cmdBox)
			cmdBox.innerHTML = cmdRowsHtml(
				picked === null ? null : picked.length ? picked : [],
			);
	};
	for (const n of box.querySelectorAll('[data-deploy-env]'))
		n.addEventListener('change', refreshCmdRows);
	const _modalDeploy = document.getElementById('modal');
	_modalDeploy.classList.add('is-drawer');
	_modalDeploy.classList.add('open');
	let tagHead = null;
	prefetchTags(repo)
		.then((d) => {
			tagHead = d?.head || null;
			if (d?.suggestion) {
				const input = document.getElementById('dTagName');
				if (input && !input.value) input.placeholder = d.suggestion;
			}
		})
		.catch(() => {});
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
		let tagDone = null;
		const tagInput = document.getElementById('dTagName');
		const tagName = (tagInput?.value || '').trim();
		const tagErrBox = () => document.querySelector('[data-tag-error]');
		const showTagError = (msg) => {
			const box = tagErrBox();
			if (!box) return;
			box.textContent = msg || '';
			box.classList.toggle('is-hidden', !msg);
		};
		showTagError('');
		// Explicit-empty envs would 400 on the server — bail before tagging
		// so a validation miss can't leave an orphan tag behind.
		const preEnvs = selectedDeployEnvs();
		if (preEnvs && preEnvs.length === 0) {
			openDrawer(ansiToHtml('Failed: pick at least one environment.'), {
				log: true,
			});
			return;
		}
		if (tagName) {
			const problem = nameProblem(tagName);
			if (!problem && !tagHead) {
				try {
					const fresh = await prefetchTags(repo);
					tagHead = fresh.head || null;
				} catch {}
			}
			const err =
				problem ||
				(!tagHead
					? 'Still loading tag info — try again in a moment.'
					: '');
			if (err) {
				showTagError(err);
				tagInput?.focus();
				return;
			}
			btn.disabled = true;
			btn.textContent = 'Tagging…';
			try {
				tagDone = await submitTag(repo, tagName, tagHead.sha);
			} catch (e) {
				showTagError(
					tagErrorCopy(e.code, tagName, e.message) +
						(e.code === 'TAG_AUTH' || e.code === 'TAG_PUSH_FAILED'
							? ` Run \`${e.cleanup || `git tag -d ${tagName}`}\` to clean up.`
							: ''),
				);
				btn.disabled = false;
				btn.textContent = 'Deploy now';
				return;
			}
			btn.disabled = false;
			btn.textContent = 'Deploy now';
		}
		openDrawer(
			`<div class="repo__status-row"><span class="spinner pr__spinner"></span><span>Deploying…</span></div><div class="shimmer-bar repo__section--spaced"></div><div class="mono repo__foot-note">${cmdRowsHtml(preEnvs)}</div><div class="repo__live-log" id="dLive"></div>`,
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
				const bgEnvs = selectedDeployEnvs();
				const br = await fetch('/api/deploy', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						repo,
						background: true,
						...(deployPr ? { pr: deployPr } : {}),
						...(bgEnvs ? { envs: bgEnvs } : {}),
					}),
				});
				const bj = await br.json();
				if (!br.ok && !bj.background)
					throw new Error(bj.error || 'deploy failed');
				closeDrawer({ clear: true });
				const _mBg = document.getElementById('modal');
				_mBg.classList.remove('is-drawer');
				_mBg.classList.remove('open');
				trackBackgroundTask(bj.taskId, 'deploy', 'Deploying ' + repo);
				if (tagDone)
					showToast(
						tagDone.reused
							? `Tag ${tagDone.tag} already in place · deploy queued`
							: `Tagged ${tagDone.tag} · deploy queued`,
					);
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
					(tagDone
						? `<div class="mono">${tagDone.reused ? `Tag ${esc(tagDone.tag)} already in place` : `Tagged ${esc(tagDone.tag)}`} ${icon('check')}</div>`
						: '') +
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
			const streamEnvs = selectedDeployEnvs();
			const r = await fetch('/api/deploy?stream=1', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(
					streamEnvs ? { repo, envs: streamEnvs } : { repo },
				),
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
	ensureFreshView();
	const _bugSrcClose = (() => {
		const id = String(bugId || '');
		if (id.startsWith('grom-')) return 'grom';
		if (id.startsWith('gh-')) return 'github';
		if (id.startsWith('gl-')) return 'gitlab';
		if (id.startsWith('forgejo-')) return 'forgejo';
		if (id.startsWith('monday-')) return 'monday';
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
	else if (_bugSrcClose === 'monday')
		_closeCmdClose = `monday item ${String(bugId).replace(/^monday-/, '')}: set status resolved`;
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
			const alreadyClosed =
				j.detailResult?.alreadyClosed ||
				j.githubResult?.alreadyClosed ||
				j.gitlabResult?.alreadyClosed ||
				j.forgejoResult?.alreadyClosed ||
				j.mondayResult?.alreadyClosed;
			if (!alreadyClosed)
				showBugCloseUndoToast({
					items: [{ bugId, repo }],
					note: j.warning || null,
				});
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
	// any state-changing modal opens on fresh paint, not just close: the
	// decision may have formed on a stale view while S.overview kept moving
	ensureFreshView();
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
	box.innerHTML = `<div class="modal-pad pr-action-modal">${modalHeaderHtml(titles[action] || action, `provider: ${scm}`)}<div class="pr-action-stack"><textarea id="prActionBody" class="config-input pr-action-text" placeholder="${action === 'review' ? 'What needs to change? (required)' : 'Reason (optional — posted as a comment before the action)'}"></textarea>${branchRow}${linkedRow}</div><div class="modal-row modal-row--spaced"><button class="btn" id="prActionCancel">Cancel</button><button class="btn ${action === 'close' ? 'danger' : 'primary'}" id="prActionDo">${esc(confirmLabels[action] || action)}</button></div></div>`;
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
			if (action === 'close') {
				const note = [
					j.closeWarning,
					j.deletedBranch ? 'branch deleted' : '',
				]
					.filter(Boolean)
					.join(' · ');
				const shown = showPrCloseUndoToast({
					items: [{ repo, pr: prNum }],
					label: `${closeLabel}d`,
					note: note || null,
				});
				if (!shown) {
					if (j.closeWarning) showToast(j.closeWarning, 3500);
					else
						showToast(
							doneMsg +
								(j.deletedBranch ? ' · branch deleted' : ''),
							2500,
						);
				}
			} else if (j.closeWarning) showToast(j.closeWarning, 3500);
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
			}, 600);
		} catch (e) {
			openDrawer(ansiToHtml('Failed: ' + e.message), { log: true });
			btn.disabled = false;
			btn.innerHTML = ansiToHtml(confirmLabels[action] || action);
			if (cancelBtn) cancelBtn.disabled = false;
		}
	};
}
