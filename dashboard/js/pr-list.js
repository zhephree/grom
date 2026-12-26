// pr-list.js — PR list view + bulk merge/close modals (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import {
	esc,
	ciDot,
	fmtAge,
	fmtDate,
	listHeadHtml,
	flashFresh,
	animateRowIn,
	animateRowOut,
} from './utils.js';
import { icon } from './icons.js';
import {
	getFilteredPRs,
	syncPRFilterPanel,
	setPrSort,
	syncPrSortHeaders,
	nextPrSort,
	PR_SORT_LABELS,
	PR_SORT_GROUPS,
	activePrFilters,
	clearPrFilter,
	filterChipHtml,
} from './filters.js';
import { pushUrl, replaceUrl } from './router.js';
import { render, renderBarMorph } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import {
	load,
	recordPrMergeFailure,
	getPrMergeFailure,
	clearPrMergeFailure,
	isAutoMergeQueued,
	isPrMergePending,
	markPrMergePending,
	unmarkPrMergePending,
	prBulkMergeState,
} from './overview-store.js';
import { trackBackgroundTask } from './tasks.js';
import { renderTaskBar } from './tasks.js';
import { openDrawer, closeDrawer } from './modal-drawer.js';
import { isPrAutofixing } from './autofix.js';
import {
	mountCreatePrSlot,
	stackedChildPrs,
	stackedChildPrText,
} from './branches.js';
import { prStackInfo, stackShortText, stackFullText } from './stacked.js';
import { attachDragSelect } from './drag-select.js';
import { trackRowPress, isRowOpenClick, openShortcutOverlay } from './queue.js';
import { skeletonFor } from './skeleton.js';
import { emptyState, errorState } from './empty-state.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import { showPrCloseUndoToast } from './undo-actions.js';
import { isGeneratedPr, partitionGeneratedPRs } from './generated-prs.js';

// one enhancer per rendered PR list; destroyed at the top of renderPRsList()
let prDrag = null;
let prAnchorKey = null;
let showAllPrChips = false;
let generatedExpanded = false;
let genOpening = false;
let genAnimTimer = null;
const GEN_CLOSE_MS = 170;
// vim-style row surfing — document listener bound once; rows re-render often
let prKeysBound = false;

function prefersReducedMotion() {
	try {
		return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
	} catch {
		return false;
	}
}

function toggleGeneratedExpanded() {
	if (genAnimTimer) return;
	if (generatedExpanded) {
		const group = document.getElementById('prGenRows');
		if (
			group &&
			group.querySelector('[data-pr-row]') &&
			!prefersReducedMotion()
		) {
			group.classList.add('is-closing');
			genAnimTimer = setTimeout(() => {
				genAnimTimer = null;
				generatedExpanded = false;
				render();
				document
					.getElementById('prGenToggle')
					?.focus({ preventScroll: true });
			}, GEN_CLOSE_MS);
			return;
		}
		generatedExpanded = false;
		render();
		document.getElementById('prGenToggle')?.focus({ preventScroll: true });
		return;
	}
	generatedExpanded = true;
	genOpening = true;
	render();
	document.getElementById('prGenToggle')?.focus({ preventScroll: true });
}

function isPrEditableTarget(t) {
	return (
		t &&
		(t.tagName === 'INPUT' ||
			t.tagName === 'TEXTAREA' ||
			t.tagName === 'SELECT' ||
			t.isContentEditable)
	);
}

function focusPrRowAt(rows, i) {
	const row = rows[i];
	if (row) row.focus();
}

function bindPrRowKeys() {
	if (prKeysBound) return;
	prKeysBound = true;
	document.addEventListener('keydown', (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		if (isPrEditableTarget(e.target)) return;
		if (document.querySelector('#modal.open')) return;
		if (e.key === '?') {
			if (!document.getElementById('prKbdOverlayBtn')) return;
			e.preventDefault();
			openShortcutOverlay();
			return;
		}
		if (e.key === '/') {
			if (!document.getElementById('prFilterSearch')) return;
			e.preventDefault();
			document.getElementById('prFilterSearch')?.focus();
			return;
		}
		if (e.key !== 'j' && e.key !== 'k') return;
		if (e.target?.closest?.('[data-pr-row]')) return;
		// topbar focus (palette, search, nav) is an explicit context —
		// don't yank it into the list on a stray keystroke
		if (e.target?.closest?.('.topbar')) return;
		const rows = $app.querySelectorAll('[data-pr-row]');
		if (!rows.length) return;
		e.preventDefault();
		rows[0].focus();
	});
}

export function bulkKey(pr) {
	return `${pr.repo}:${pr.number}`;
}

let statusPopReturnFocus = null;

function hideStatusPop(returnFocus) {
	const pop = document.getElementById('statusPop');
	if (pop) pop.classList.remove('is-open');
	document.querySelectorAll('.pr-status[data-di].is-open').forEach((c) => {
		c.classList.remove('is-open');
		c.setAttribute('aria-expanded', 'false');
	});
	if (returnFocus && statusPopReturnFocus?.isConnected) {
		try {
			statusPopReturnFocus.focus({ preventScroll: true });
		} catch {}
	}
	statusPopReturnFocus = null;
}

// Tap-pinned status detail — one dialog, no hover-only path. Anchor
// positioning (anchor-name on the open cell, position-anchor on the
// dialog) keeps it next to the initiating pill with no JS geometry, so
// touch, keyboard and SR share the on-demand path. Click,
// Enter or Space pins it; Esc, Close, or outside click dismisses.
// Keyboard opens move focus into the dialog (APG menu-button gating:
// e.detail === 0); mouse opens leave focus on the cell.
function toggleStatusPop(cell, moveFocus) {
	let pop = document.getElementById('statusPop');
	if (!pop) {
		pop = document.createElement('div');
		pop.id = 'statusPop';
		pop.className = 'status-pop';
		pop.setAttribute('role', 'dialog');
		pop.setAttribute('aria-label', 'PR status details');
		document.body.appendChild(pop);
		// Tab trap: keep keyboard users inside the dialog until they
		// dismiss it (Esc, Close, outside click). One focusable
		// control today, so Tab wraps onto it.
		pop.addEventListener('keydown', (e) => {
			if (e.key !== 'Tab') return;
			const focusables = [
				...pop.querySelectorAll(
					'button, [href], input, [tabindex]:not([tabindex="-1"])',
				),
			].filter((el) => !el.disabled && el.getClientRects().length);
			if (!focusables.length) {
				e.preventDefault();
				return;
			}
			const first = focusables[0];
			const last = focusables[focusables.length - 1];
			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		});
		bindStatusPopOnce();
	}
	const isOpen = cell.classList.contains('is-open');
	if (isOpen) {
		hideStatusPop(true);
		return;
	}
	const html = (window._prStatusDetails || [])[Number(cell.dataset.di)];
	if (!html) return;
	hideStatusPop(false);
	statusPopReturnFocus = cell;
	const label = cell.dataset.prLabel || 'PR';
	pop.innerHTML =
		`<div class="status-pop-head"><span class="mono status-pop-title">${esc(label)}</span><button type="button" class="status-pop-close" id="statusPopClose" aria-label="Close status details">${icon('x')}</button></div>` +
		html;
	pop.classList.add('is-open');
	cell.classList.add('is-open');
	cell.setAttribute('aria-expanded', 'true');
	document
		.getElementById('statusPopClose')
		?.addEventListener('click', () => hideStatusPop(true));
	if (moveFocus) {
		try {
			document
				.getElementById('statusPopClose')
				?.focus({ preventScroll: true });
		} catch {}
	}
}

function bindStatusPopOnce() {
	if (window._statusPopDocBound) return;
	window._statusPopDocBound = true;
	document.addEventListener('click', (e) => {
		const pop = document.getElementById('statusPop');
		if (!pop?.classList.contains('is-open')) return;
		if (e.target.closest?.('#statusPop')) return;
		if (e.target.closest?.('.pr-status[data-di]')) return;
		hideStatusPop(false);
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') hideStatusPop(true);
	});
}
export function openBulkMergeModal() {
	let selected = getFilteredPRs().filter((pr) =>
		S.bulkSelected.has(bulkKey(pr)),
	);
	// if some selected are outside filtered (e.g. after filter change), also include them from S.overview
	if (selected.length !== S.bulkSelected.size) {
		const all = S.overview.repos.flatMap((r) =>
			(r.openPRs || []).map((pr) => ({ ...pr, repo: r.repo })),
		);
		for (const k of S.bulkSelected) {
			if (!selected.some((p) => bulkKey(p) === k)) {
				const found = all.find((p) => bulkKey(p) === k);
				if (found) selected.push(found);
			}
		}
	}
	if (!selected.length) {
		showToast('No PRs selected');
		return;
	}
	const ready = selected.filter(
		(pr) =>
			String(pr.mergeable || '').toUpperCase() === 'MERGEABLE' &&
			String(pr.state || 'OPEN').toUpperCase() === 'OPEN',
	);
	const checking = selected.filter(
		(pr) =>
			String(pr.mergeable || '').toUpperCase() !== 'CONFLICTING' &&
			String(pr.mergeable || '').toUpperCase() !== 'MERGEABLE' &&
			String(pr.state || 'OPEN').toUpperCase() === 'OPEN',
	);
	const conflicting = selected.filter(
		(pr) => String(pr.mergeable || '').toUpperCase() === 'CONFLICTING',
	);
	const box = document.getElementById('modalBox');
	const offFilterCount = selected.filter(
		(pr) => !getFilteredPRs().some((p) => bulkKey(p) === bulkKey(pr)),
	).length;
	const bulkChildWarn = (() => {
		const by = new Map();
		for (const pr of selected) {
			const branch = pr.headRefName || pr.branch || '';
			const kids = stackedChildPrs(pr.repo, branch, pr.number);
			if (!kids.length) continue;
			const key = `${pr.repo}:${branch}`;
			if (!by.has(key)) by.set(key, { branch, kids });
		}
		return [...by.values()]
			.map(({ branch, kids }) => stackedChildPrText(branch, kids))
			.join('\n');
	})();
	let h = `<div class="pr__bulk-modal"><h3 class="pr__bulk-title">Merge ${selected.length} PRs?</h3><div class="mono pr__bulk-meta">${ready.length} ready to merge${checking.length ? ` · ${checking.length} checking` : ''} · ${conflicting.length} has conflicts${conflicting.length ? ' (needs Force to merge)' : ''}${checking.length ? ' — checking usually means GitHub is still recomputing after merges land' : ''}${offFilterCount ? ` · ${offFilterCount} outside current filter` : ''}</div>`;
	h += `<div class="pr__bulk-list">`;
	for (const pr of selected) {
		const isConflict =
			String(pr.mergeable || '').toUpperCase() === 'CONFLICTING';
		const isChecking =
			String(pr.mergeable || '').toUpperCase() !== 'CONFLICTING' &&
			String(pr.mergeable || '').toUpperCase() !== 'MERGEABLE';
		const ciColor = ciDot(pr.ci);
		h += `<div class="pr-inline-head${isConflict ? ' is-conflict' : ''}"><span class="mono bulk-num">#${pr.number}</span><span class="bulk-title">${esc(pr.title)}</span><span class="mono bulk-repo">${esc(pr.repo)}</span>${isConflict ? `<span class="mini-flag mini-flag--err">conflicts</span>` : isChecking ? `<span class="mini-flag">checking…</span>` : `<span class="ci-dot ci-dot--${pr.ci || 'unknown'}"></span><span class="mono bulk-ci">${esc(pr.ci || 'unknown')}</span>`}</div>`;
	}
	h += `</div>`;
	const deployEnvText = [...new Set(selected.map((pr) => pr.repo))]
		.map((repo) => {
			const r = (S.overview?.repos || []).find((x) => x.repo === repo);
			const envs = Object.keys(r?.deployInfos || {});
			return envs.length
				? `${repo} → ${envs.join(', ')}`
				: `${repo} → no deploy`;
		})
		.join(' · ');
	h += `<label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkForce"> Force (merge even if checks fail or branches conflict)</label><label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkDeleteBranch"> Delete branches after merge</label><div class="pr-detail__merge-warn" id="bulkDeleteWarn" role="alert" hidden></div><label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkDeploy"> Deploy each repo once after all merges finish</label><div class="mono pr__bulk-meta">${esc(deployEnvText)}</div><label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkBg"> Run in background</label>`;
	h += `<div class="modal-row"><button class="btn" id="bulkCancel">Cancel</button><button class="btn primary" id="bulkDo">Merge ${selected.length} PRs</button></div></div>`;
	box.innerHTML = h;
	const bulkDelCheck = document.getElementById('bulkDeleteBranch');
	const bulkDelWarn = document.getElementById('bulkDeleteWarn');
	const syncBulkDeleteWarn = () => {
		if (!bulkDelWarn) return;
		const on = !!bulkDelCheck?.checked && !!bulkChildWarn;
		bulkDelWarn.hidden = !on;
		bulkDelWarn.textContent = on ? bulkChildWarn : '';
	};
	bulkDelCheck?.addEventListener('change', syncBulkDeleteWarn);
	syncBulkDeleteWarn();
	const _modalBulk = document.getElementById('modal');
	_modalBulk.classList.add('is-drawer');
	_modalBulk.classList.add('open');
	document.getElementById('bulkCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	let bulkMinKey = null;
	let allowBulkParentDelete = false;
	let dispatchedMerges = [];
	document.getElementById('bulkDo').onclick = async () => {
		const force = document.getElementById('bulkForce')
			? document.getElementById('bulkForce').checked
			: false;
		const deleteBranch =
			document.getElementById('bulkDeleteBranch').checked;
		const bg = !!document.getElementById('bulkBg')?.checked;
		const deploy = !!document.getElementById('bulkDeploy')?.checked;
		const btn = document.getElementById('bulkDo');
		S.bulkMerging = true;
		btn.disabled = true;
		btn.innerHTML =
			'<span class="spinner pr__spinner--sm"></span> Merging…';
		openDrawer(
			`<div class="busy-row"><span class="spinner spinner--lg"></span><span>Merging ${selected.length} PRs…</span></div>`,
		);
		const moveTimer = setTimeout(() => {
			const o = document.getElementById('modalDrawerInner');
			if (!o || !o.isConnected || o.querySelector('#bulkMinBtn')) return;
			o.insertAdjacentHTML(
				'beforeend',
				`<div class="modal-row modal-row--spaced"><button class="btn btn--slim" id="bulkMinBtn">Move to background</button></div>`,
			);
			document
				.getElementById('bulkMinBtn')
				?.addEventListener('click', () => {
					bulkMinKey = 'blocking-bulk-merge-' + Date.now();
					S._optimisticTasks.set(bulkMinKey, {
						ts: Date.now(),
						job: {
							id: bulkMinKey,
							type: 'bulk-merge',
							status: 'running',
							progress: {
								total: selected.length,
								done: 0,
								succeeded: 0,
								failed: 0,
							},
							startedAt: new Date().toISOString(),
						},
					});
					closeDrawer({ clear: true });
					const _mMin = document.getElementById('modal');
					_mMin.classList.remove('is-drawer');
					_mMin.classList.remove('open');
					renderTaskBar();
					showToast('Bulk merge moved to background');
				});
		}, 2000);
		try {
			// drop PRs whose merge went in flight while the modal was open
			// (GROM-g-89) — merging them again would double-dispatch. reassign
			// so labels/counts below describe what was actually sent; skipped
			// ones stay selected for a later retry.
			const skippedMerging = selected.filter((pr) =>
				isPrMergePending(pr.repo, pr.number),
			);
			selected = selected.filter(
				(pr) => !isPrMergePending(pr.repo, pr.number),
			);
			const merges = selected.map((pr) => ({
				repo: pr.repo,
				pr: String(pr.number),
			}));
			if (!merges.length) {
				clearTimeout(moveTimer);
				S.bulkMerging = false;
				btn.disabled = false;
				btn.textContent = 'Merge PRs';
				showToast(
					'Merge already in progress — wait for it to settle',
					4000,
				);
				return;
			}
			if (skippedMerging.length)
				showToast(
					`Skipping ${skippedMerging.length} PR${skippedMerging.length === 1 ? '' : 's'} with a merge already in progress`,
					4000,
				);
			// blocking request has no task to read progress from, so give
			// every dispatched PR the same in-flight mark as a hold merge.
			// the background path derives Merging/Queued from the task.
			dispatchedMerges = bg ? [] : merges;
			for (const m of dispatchedMerges) markPrMergePending(m.repo, m.pr);
			if (dispatchedMerges.length) render();
			const r = await fetch('/api/merge/bulk', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					merges,
					force,
					deleteBranch,
					...(deleteBranch && (bulkChildWarn || allowBulkParentDelete)
						? { allowDeleteParentBranch: true }
						: {}),
					background: bg,
					...(deploy ? { deploy: true } : {}),
				}),
			});
			const j = await r.json();
			clearTimeout(moveTimer);
			if (bulkMinKey) {
				S._optimisticTasks.delete(bulkMinKey);
				bulkMinKey = null;
				renderTaskBar();
			}
			if (j.background && j.taskId) {
				S.bulkMerging = false;
				closeDrawer({ clear: true });
				const _mBg = document.getElementById('modal');
				_mBg.classList.remove('is-drawer');
				_mBg.classList.remove('open');
				trackBackgroundTask(
					j.taskId,
					'bulk-merge',
					`Bulk merge of ${selected.length} PRs`,
					{
						total: selected.length,
					},
				);
				return;
			}
			if (!r.ok && !j.results)
				throw new Error(j.error || 'bulk merge failed');
			const results = j.results || [];
			if (results.some((rr) => rr.code === 'DELETE_PARENT_BRANCH'))
				allowBulkParentDelete = true;
			// blocking path: every dispatched PR has settled, so drop the
			// in-flight marks before the list repaints (failures included).
			for (const m of dispatchedMerges)
				unmarkPrMergePending(m.repo, m.pr);
			// persist merge failures so the list rows stay flagged after the modal closes
			for (const rr of results) {
				try {
					if (rr.ok) clearPrMergeFailure(rr.repo, rr.pr);
					else
						recordPrMergeFailure(rr.repo, rr.pr, {
							error: rr.error,
							raw: rr.raw,
							retryable: rr.retryable,
							code: rr.code,
							staleBase: rr.staleBase?.detail,
						});
				} catch {}
			}
			let html = `<div class="pr__bulk-results">`;
			for (const rr of results) {
				const ok = rr.ok;
				const label = `${esc(rr.repo)}#${esc(String(rr.pr))}`;
				if (ok)
					html += `<div class="pr__bulk-result--ok"><span>${icon('check')}</span><span class="mono pr__small-text">${label}</span><span class="pr__small-text">${rr.alreadyMerged ? 'already merged' : 'merged'}${rr.warning ? ' · ' + esc(rr.warning) : ''}</span></div>`;
				else
					html += `<div class="pr__bulk-result--err"><span>${icon('x')}</span><span class="mono pr__small-text">${label}</span><span class="pr__small-text">${esc(rr.error || 'failed')}</span></div>`;
			}
			html += `</div><div class="pr__bulk-summary">${j.summary ? `${j.summary.succeeded} succeeded · ${j.summary.failed} failed of ${j.summary.total}` : ''}</div>`;
			if (j.deploy?.results?.length) {
				html += `<div class="pr__bulk-summary">Deploy</div>`;
				for (const d of j.deploy.results) {
					const label = `${esc(d.repo)}${d.env ? ` [${esc(d.env)}]` : ''}`;
					if (d.ok)
						html += `<div class="pr__bulk-result--ok"><span>${icon('check')}</span><span class="mono pr__small-text">${label}</span><span class="pr__small-text">deployed</span></div>`;
					else
						html += `<div class="pr__bulk-result--err"><span>${icon('x')}</span><span class="mono pr__small-text">${label}</span><span class="pr__small-text">${esc(d.error || d.skipped || 'failed')}</span></div>`;
				}
			}
			openDrawer(html, { log: true });
			// optimistic list update — remove merged PRs immediately and patch failed PRs' conflict/CI status so the list reflects reality before the next autorefresh
			const succeededKeys = new Set(
				results.filter((r) => r.ok).map((r) => `${r.repo}:${r.pr}`),
			);
			const failedResults = results.filter((r) => !r.ok);
			let didPatchFailed = false;
			if (S.overview) {
				if (succeededKeys.size) {
					for (const repo of S.overview.repos) {
						repo.openPRs = (repo.openPRs || []).filter(
							(pr) =>
								!succeededKeys.has(`${repo.repo}:${pr.number}`),
						);
					}
					// keep failures selected, drop successes
					for (const k of [...S.bulkSelected])
						if (succeededKeys.has(k)) S.bulkSelected.delete(k);
				}
				// patch failed PRs that are now conflicted (or CI changed) so the row flips to "⚠ conflicts" instantly
				for (const r of failedResults) {
					if (!r.mergeable && !r.ci && !r.state) continue;
					const repo = S.overview.repos.find(
						(rr) => rr.repo === r.repo,
					);
					if (!repo) continue;
					const pr = (repo.openPRs || []).find(
						(p) => String(p.number) === String(r.pr),
					);
					if (!pr) continue;
					if (r.mergeable && pr.mergeable !== r.mergeable) {
						pr.mergeable = r.mergeable;
						didPatchFailed = true;
					}
					if (r.ci && pr.ci !== r.ci) {
						pr.ci = r.ci;
						didPatchFailed = true;
					}
					if (r.state && pr.state !== r.state) {
						pr.state = r.state;
						didPatchFailed = true;
					}
				}
			}
			S.bulkMerging = false;
			if (j.summary && j.summary.failed === 0) {
				btn.innerHTML = 'Done ✓';
				// update list instantly, then revalidate in background — don't wait for the 60s autorefresh
				setTimeout(() => {
					closeDrawer({ clear: true });
					const _mOk = document.getElementById('modal');
					_mOk.classList.remove('is-drawer');
					_mOk.classList.remove('open');
					// render already reflects removal; re-render to sync counts
					render();
					updateChrome();
					showToast(
						`Merged ${j.summary.succeeded} PRs ✓ — rest rechecking conflict status`,
					);
					// background revalidation to reconcile with GitHub (in case GH hasn't indexed yet)
					load().then(() => {
						render();
						updateChrome();
					});
				}, 450);
			} else {
				// partial/failure: show the updated list immediately (merged gone, failed patched to conflicted if needed, still selected)
				if (succeededKeys.size || didPatchFailed) {
					render();
					updateChrome();
				}
				// keep only failed PRs for retry
				const failedKeys = new Set(
					failedResults.map((r) => `${r.repo}:${r.pr}`),
				);
				selected = selected.filter((pr) => failedKeys.has(bulkKey(pr)));
				// update modal header to reflect remaining
				const hdr = document.querySelector('#modalBox h3');
				if (hdr)
					hdr.textContent = `Merge ${selected.length} PRs? (retry)`;
				btn.disabled = false;
				btn.textContent = `Retry ${j.summary.failed} PRs`;
				if (j.summary)
					showToast(
						`${j.summary.succeeded} merged, ${j.summary.failed} failed — retry covers the ${j.summary.failed} failed · rest rechecking`,
					);
				S.bulkMerging = false;
				// revalidate in background so CI/conflict state is fresh even when nothing succeeded
				load().then(() => {
					render();
					updateChrome();
				});
			}
		} catch (e) {
			clearTimeout(moveTimer);
			for (const m of dispatchedMerges)
				unmarkPrMergePending(m.repo, m.pr);
			render();
			if (bulkMinKey) {
				S._optimisticTasks.delete(bulkMinKey);
				bulkMinKey = null;
				renderTaskBar();
			}
			openDrawer(
				`<span class="pr__error-text">Failed: ${esc(e.message)}</span>`,
				{
					log: true,
				},
			);
			btn.disabled = false;
			btn.textContent = `Retry`;
			S.bulkMerging = false;
		}
	};
}

export function openBulkCloseModal() {
	let selected = getFilteredPRs().filter((pr) =>
		S.bulkSelected.has(bulkKey(pr)),
	);
	if (selected.length !== S.bulkSelected.size) {
		const all = S.overview.repos.flatMap((r) =>
			(r.openPRs || []).map((pr) => ({
				...pr,
				repo: r.repo,
				scm: r.scm || 'github',
			})),
		);
		for (const k of S.bulkSelected) {
			if (!selected.some((p) => bulkKey(p) === k)) {
				const found = all.find((p) => bulkKey(p) === k);
				if (found) selected.push(found);
			}
		}
	}
	selected = selected.filter(
		(pr) => String(pr.state || 'OPEN').toUpperCase() === 'OPEN',
	);
	if (!selected.length) {
		showToast('No open PRs selected');
		return;
	}
	const allBB = selected.every(
		(pr) =>
			(S.overview.repos.find((r) => r.repo === pr.repo)?.scm ||
				'github') === 'bitbucket',
	);
	const label = allBB ? 'Decline' : 'Close';
	const box = document.getElementById('modalBox');
	const offFilterCloseCount = selected.filter(
		(pr) => !getFilteredPRs().some((p) => bulkKey(p) === bulkKey(pr)),
	).length;
	let h = `<div class="pr__bulk-modal"><h3 class="pr__bulk-title">${label} ${selected.length} PRs?</h3><div class="mono pr__bulk-meta">${selected.length} open · already-closed ones are skipped per item${offFilterCloseCount ? ` · ${offFilterCloseCount} outside current filter` : ''}</div>`;
	h += `<div class="pr__bulk-list">`;
	for (const pr of selected) {
		h += `<div class="pr-inline-head"><span class="mono bulk-num">#${pr.number}</span><span class="bulk-title">${esc(pr.title)}</span><span class="mono bulk-repo">${esc(pr.repo)}</span></div>`;
	}
	h += `</div>`;
	h += `<label class="field-col modal-check--spaced"><span class="field-label">Reason (optional — posted as a comment before the action)</span><input id="bulkCloseReason" class="config-input"></label><label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkCloseDeleteBranch"> Delete branches after ${label.toLowerCase()}</label>`;
	h += `<label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkCloseBg"> Run in background</label><div class="modal-row"><button class="btn" id="bulkCloseCancel">Cancel</button><button class="btn btn--destructive" id="bulkCloseDo">${label} ${selected.length} PRs</button></div></div>`;
	box.innerHTML = h;
	const _modalBulkClose = document.getElementById('modal');
	_modalBulkClose.classList.add('is-drawer');
	_modalBulkClose.classList.add('open');
	document.getElementById('bulkCloseCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	let bulkCloseMinKey = null;
	document.getElementById('bulkCloseDo').onclick = async () => {
		const comment =
			(document.getElementById('bulkCloseReason')?.value || '').trim() ||
			null;
		const deleteBranch = !!document.getElementById('bulkCloseDeleteBranch')
			?.checked;
		const bg = !!document.getElementById('bulkCloseBg')?.checked;
		const btn = document.getElementById('bulkCloseDo');
		S.bulkClosing = true;
		btn.disabled = true;
		btn.innerHTML =
			'<span class="spinner pr__spinner--sm"></span> Closing…';
		openDrawer(
			`<div class="busy-row"><span class="spinner spinner--lg"></span><span>${label}ing ${selected.length} PRs…</span></div>`,
		);
		const moveTimer = setTimeout(() => {
			const o = document.getElementById('modalDrawerInner');
			if (!o || !o.isConnected || o.querySelector('#bulkCloseMinBtn'))
				return;
			o.insertAdjacentHTML(
				'beforeend',
				`<div class="modal-row modal-row--spaced"><button class="btn btn--slim" id="bulkCloseMinBtn">Move to background</button></div>`,
			);
			document
				.getElementById('bulkCloseMinBtn')
				?.addEventListener('click', () => {
					bulkCloseMinKey = 'blocking-bulk-close-' + Date.now();
					S._optimisticTasks.set(bulkCloseMinKey, {
						ts: Date.now(),
						job: {
							id: bulkCloseMinKey,
							type: 'bulk-close',
							status: 'running',
							progress: {
								total: selected.length,
								done: 0,
								succeeded: 0,
								failed: 0,
							},
							startedAt: new Date().toISOString(),
						},
					});
					closeDrawer({ clear: true });
					const _mMinC = document.getElementById('modal');
					_mMinC.classList.remove('is-drawer');
					_mMinC.classList.remove('open');
					renderTaskBar();
					showToast(
						'Bulk ' + label.toLowerCase() + ' moved to background',
					);
				});
		}, 2000);
		try {
			const items = selected.map((pr) => ({
				repo: pr.repo,
				pr: String(pr.number),
			}));
			const r = await fetch('/api/prs/bulk-close', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					items,
					comment,
					deleteBranch,
					background: bg,
				}),
			});
			const j = await r.json();
			clearTimeout(moveTimer);
			if (bulkCloseMinKey) {
				S._optimisticTasks.delete(bulkCloseMinKey);
				bulkCloseMinKey = null;
				renderTaskBar();
			}
			if (j.background && j.taskId) {
				S.bulkClosing = false;
				closeDrawer({ clear: true });
				const _mBgC = document.getElementById('modal');
				_mBgC.classList.remove('is-drawer');
				_mBgC.classList.remove('open');
				trackBackgroundTask(
					j.taskId,
					'bulk-close',
					`${label} of ${selected.length} PRs`,
					{
						total: selected.length,
					},
				);
				return;
			}
			if (!r.ok && !j.results)
				throw new Error(j.error || 'bulk close failed');
			const results = j.results || [];
			const closedItems = results
				.filter((x) => x.ok)
				.map((x) => ({ repo: x.repo, pr: String(x.pr) }));
			let html = `<div class="pr__bulk-results">`;
			for (const rr of results) {
				const ok = rr.ok;
				const lbl = `${esc(rr.repo || '')}#${esc(String(rr.pr || ''))}`;
				if (ok)
					html += `<div class="pr__bulk-result--ok"><span>${icon('check')}</span><span class="mono pr__small-text">${lbl}</span><span class="pr__small-text">${rr.alreadyClosed ? 'already closed' : label.toLowerCase() + 'd'}${rr.warning ? ' · ' + esc(rr.warning) : ''}</span></div>`;
				else
					html += `<div class="pr__bulk-result--err"><span>${icon('x')}</span><span class="mono pr__small-text">${lbl}</span><span class="pr__small-text">${esc(rr.error || rr.code || 'failed')}</span></div>`;
			}
			html += `</div><div class="pr__bulk-summary">${j.summary ? `${j.summary.succeeded} succeeded · ${j.summary.failed} failed of ${j.summary.total}` : ''}</div>`;
			openDrawer(html, { log: true });
			const closedKeys = new Set(
				results.filter((x) => x.ok).map((x) => `${x.repo}:${x.pr}`),
			);
			let didPatch = false;
			if (S.overview && closedKeys.size) {
				for (const repo of S.overview.repos) {
					for (const pr of repo.openPRs || []) {
						if (
							closedKeys.has(`${repo.repo}:${pr.number}`) &&
							String(pr.state || 'OPEN').toUpperCase() === 'OPEN'
						) {
							pr.state = 'CLOSED';
							didPatch = true;
						}
					}
				}
				for (const k of [...S.bulkSelected])
					if (closedKeys.has(k)) S.bulkSelected.delete(k);
			}
			S.bulkClosing = false;
			if (j.summary && j.summary.failed === 0) {
				btn.innerHTML = 'Done ✓';
				setTimeout(() => {
					closeDrawer({ clear: true });
					const _mOkC = document.getElementById('modal');
					_mOkC.classList.remove('is-drawer');
					_mOkC.classList.remove('open');
					render();
					updateChrome();
					if (
						!showPrCloseUndoToast({
							items: closedItems,
							label: `${label}d`,
						})
					)
						showToast(`${label}d ${j.summary.succeeded} PRs ✓`);
					load().then(() => {
						render();
						updateChrome();
					});
				}, 450);
			} else {
				if (didPatch) {
					render();
					updateChrome();
				}
				const failedKeys = new Set(
					results
						.filter((x) => !x.ok)
						.map((x) => `${x.repo}:${x.pr}`),
				);
				selected = selected.filter((pr) => failedKeys.has(bulkKey(pr)));
				const hdr = document.querySelector('#modalBox h3');
				if (hdr)
					hdr.textContent = `${label} ${selected.length} PRs? (retry)`;
				btn.disabled = false;
				btn.textContent = `Retry ${j.summary.failed} PRs`;
				if (j.summary) {
					const undoShown = showPrCloseUndoToast({
						items: closedItems,
						label: `${label}d`,
						failed: j.summary.failed,
					});
					if (!undoShown)
						showToast(
							`${j.summary.succeeded} closed, ${j.summary.failed} failed — retry will only retry the ${j.summary.failed} failed`,
						);
				}
				load().then(() => {
					render();
					updateChrome();
				});
			}
		} catch (e) {
			clearTimeout(moveTimer);
			if (bulkCloseMinKey) {
				S._optimisticTasks.delete(bulkCloseMinKey);
				bulkCloseMinKey = null;
				renderTaskBar();
			}
			openDrawer(
				`<span class="pr__error-text">Failed: ${esc(e.message)}</span>`,
				{
					log: true,
				},
			);
			btn.disabled = false;
			btn.textContent = `Retry`;
			S.bulkClosing = false;
		}
	};
}

// row-state builders shared by renderPRsList and the GROM-g-91 in-place
// auto-refresh patch (patchPrRows) — one definition, so a patched pill can
// never drift from a fresh render.
function prRowFlags(pr) {
	const isConflict =
		String(pr.mergeable || '').toUpperCase() === 'CONFLICTING';
	// GitHub reports UNKNOWN while it recomputes mergeability after a base
	// moves — render that as checking, never as clean, so a bulk merge can't
	// flip conflicted rows back to looking mergeable.
	const mUp = String(pr.mergeable || '').toUpperCase();
	const isChecking = mUp === 'UNKNOWN' || mUp === '';
	const isAutofix = isPrAutofixing(pr);
	const isDraft = !!pr.isDraft;
	const mergeFail = getPrMergeFailure(pr.repo, pr.number);
	const autoQueued = isAutoMergeQueued(pr.repo, pr.number, pr);
	// a hold-to-confirm merge is in flight for this PR (GROM-g-89) — the
	// mark self-prunes when the PR leaves OPEN, so no state guard needed.
	// background bulk merges derive their current/queued state from the task.
	const bulkState = prBulkMergeState(pr.repo, pr.number);
	const isMerged = bulkState === 'merged';
	const isMerging =
		!isMerged &&
		(bulkState === 'merging' || isPrMergePending(pr.repo, pr.number));
	const isQueued = !isMerged && !isMerging && bulkState === 'queued';
	return {
		isConflict,
		isChecking,
		isAutofix,
		isDraft,
		mergeFail,
		autoQueued,
		isMerged,
		isMerging,
		isQueued,
	};
}
function prWashClass(f) {
	if (f.isMerged) return 'is-merged';
	if (f.isMerging) return 'is-merging';
	if (f.isQueued) return 'is-queued';
	if (f.isAutofix) return 'is-autofix';
	if (f.isDraft) return 'is-draft';
	if (f.isConflict) return 'is-conflict';
	if (f.mergeFail) return 'is-mergefail';
	if (f.autoQueued) return 'is-automerge';
	return '';
}
function prToneClass(f) {
	if (f.isMerged) return 'plain';
	if (f.isAutofix || f.isDraft || f.mergeFail) return 'warn';
	if (f.isConflict) return 'err';
	return 'plain';
}
export function prStatusPill(pr, f = prRowFlags(pr)) {
	const headName = pr.headRefName || pr.branch || '';
	const isScanPr =
		String(headName).includes('scan-') || !!pr.riskSource || !!pr.risk;
	const riskVal = pr.risk ? String(pr.risk).toLowerCase() : '';
	const ciPill = `<span class="pill pill--ci"><span class="ci-dot ci-dot--${pr.ci}"></span>${esc(pr.ci)}</span>`;
	const riskTip =
		pr.riskReason ||
		(Array.isArray(pr.riskFactors) ? pr.riskFactors.join(' · ') : '');
	const riskPill =
		isScanPr && riskVal && ['low', 'medium', 'high'].includes(riskVal)
			? `<span class="pill pill--risk pill--risk-${riskVal}" title="${esc(riskTip || `risk: ${riskVal}`)}">risk:${esc(riskVal)}</span>`
			: '';
	// single status cluster, worst-of: state > failed CI > notable risk > passing CI > low risk
	// (in-flight merge beats everything — it is the freshest signal)
	const pill = f.isMerged
		? `<span class="pill pill--ok" title="Merged in the current bulk merge">merged</span>`
		: f.isMerging
			? `<span class="pill pill--warn"><span class="spinner spinner--sm"></span>Merging…</span>`
			: f.isQueued
				? `<span class="pill pill--ci" title="Queued behind the current bulk merge"><span class="ci-dot ci-dot--pending"></span>queued</span>`
				: f.isAutofix
					? `<span class="pill pill--warn"><span class="spinner spinner--sm"></span>Autofix</span>`
					: f.isDraft
						? `<span class="pill pill--warn pill--strong">◐ draft</span>`
						: f.isConflict
							? `<span class="pill pill--conflict"><span class="ci-dot ci-dot--on-dark"></span>conflicts</span>`
							: f.mergeFail
								? String(f.mergeFail.code || '').startsWith(
										'STALE_BASE',
									)
									? `<span class="pill pill--warn" title="Merge blocked · the branch reverts files on the target">${icon('warning')} stale base</span>`
									: `<span class="pill pill--warn" title="Merge failed · ${esc(f.mergeFail.error || 'Merge failed')}">${icon('warning')} merge failed</span>`
								: f.isChecking
									? `<span class="pill pill--ci" title="GitHub is still computing mergeability (usually right after merges land) — refreshes automatically"><span class="ci-dot ci-dot--pending"></span>checking</span>`
									: f.autoQueued
										? `<span class="pill pill--auto" title="Auto-merge queued — merges when checks go green">◷ auto-merge</span>`
										: pr.ci === 'fail'
											? `<span class="pill pill--ci"><span class="ci-dot ci-dot--fail"></span>fail</span>`
											: (riskVal === 'medium' ||
														riskVal === 'high') &&
												  isScanPr
												? riskPill
												: pr.ci === 'pass' ||
													  pr.ci === 'pending'
													? ciPill
													: riskVal === 'low' &&
														  isScanPr
														? riskPill
														: `<span class="pr-empty" title="No failing signals">—</span>`;
	const stack = prStackInfo(
		pr,
		(S.overview?.repos || []).find((r) => r.repo === pr.repo)?.openPRs ||
			[],
	);
	const stackText = stackShortText(stack);
	const stackHtml = stackText
		? `<span class="pr-status__stack" title="${esc(stackFullText(stack))}">${icon('stack', { size: 11 })}<span>${esc(stackText)}</span></span>`
		: '';
	return `<span class="pr-status__body">${pill}${stackHtml}</span>`;
}
export function prStatusDetail(pr, f = prRowFlags(pr)) {
	const headName = pr.headRefName || pr.branch || '';
	const isScanPr =
		String(headName).includes('scan-') || !!pr.riskSource || !!pr.risk;
	const riskVal = pr.risk ? String(pr.risk).toLowerCase() : '';
	const riskTip =
		pr.riskReason ||
		(Array.isArray(pr.riskFactors) ? pr.riskFactors.join(' · ') : '');
	let html = '';
	let count = 0;
	let rich = false;
	const dRow = (label, text, isRich) => {
		html += `<div class="status-pop-row"><span class="status-pop-label">${esc(label)}</span><span class="status-pop-value">${esc(text)}</span></div>`;
		count += 1;
		if (isRich) rich = true;
	};
	// rich row: caller passes already-escaped safeHtml (static markup +
	// esc()'d data), so verdict pills/dots never re-escape.
	const dRowHtml = (label, safeHtml, isRich) => {
		html += `<div class="status-pop-row"><span class="status-pop-label">${esc(label)}</span><span class="status-pop-value">${safeHtml}</span></div>`;
		count += 1;
		if (isRich) rich = true;
	};
	if (f.isMerged) dRow('State', 'Merged in bulk merge');
	if (f.isMerging) dRow('State', 'Merge in progress');
	if (f.isQueued) dRow('State', 'Queued for bulk merge');
	if (f.isAutofix) dRow('State', 'Autofix running');
	if (f.isDraft) dRow('State', 'Draft — not mergeable');
	if (f.isConflict)
		dRow('State', `Conflicting with ${pr.baseRefName || 'main'}`);
	if (f.isChecking && !f.isConflict)
		dRow(
			'State',
			'Merge status checking — GitHub recomputes after merges land',
		);
	if (f.mergeFail)
		dRow(
			'State',
			String(f.mergeFail.code || '').startsWith('STALE_BASE')
				? `Merge blocked — stale base${
						Array.isArray(f.mergeFail.staleBase) &&
						f.mergeFail.staleBase.length
							? `: ${f.mergeFail.staleBase.map((x) => x.file).join(', ')}`
							: ''
					}`
				: `Merge failed — ${f.mergeFail.error || 'Merge failed'}`,
			true,
		);
	if (f.autoQueued)
		dRow('State', 'Auto-merge queued — merges when checks go green');
	if (pr.ci === 'fail' || pr.ci === 'pass' || pr.ci === 'pending') {
		const dot =
			pr.ci === 'pass'
				? 'ci-dot--pass'
				: pr.ci === 'fail'
					? 'ci-dot--fail'
					: 'ci-dot--pending';
		const verdict = pr.ci === 'fail' ? 'Checks failing' : `Checks ${pr.ci}`;
		dRowHtml(
			'CI',
			`<span class="status-pop-lead"><span class="ci-dot ${dot}" aria-hidden="true"></span><span>${esc(verdict)}</span></span>`,
		);
	}
	if (isScanPr && riskVal) {
		const pill = ['low', 'medium', 'high'].includes(riskVal)
			? `<span class="pill pill--risk pill--risk-${riskVal}">risk:${esc(riskVal)}</span>`
			: `<span>${esc(riskVal)}</span>`;
		dRowHtml(
			'Risk',
			riskTip
				? `<span class="status-pop-lead">${pill}</span><span class="status-pop-note">${esc(riskTip)}</span>`
				: `<span class="status-pop-lead">${pill}</span>`,
			!!riskTip,
		);
	}
	const stack = prStackInfo(
		pr,
		(S.overview?.repos || []).find((r) => r.repo === pr.repo)?.openPRs ||
			[],
	);
	const stackText = stackFullText(stack);
	if (stackText) {
		dRow('Stack', stackText);
		rich = true;
	}
	return { html, count, rich };
}
// GROM-g-91 / GROM-GR-111: patch status pills in place on auto-refresh, and
// let one row arrive or leave without repainting the list. Returns true only
// when the screen fully matches live data; anything the patch cannot express
// (reorder, a batch of arrivals, an open overlay) keeps the banner path.
export function patchPrRows(diff) {
	try {
		if (!S.overview) return false;
		if (document.getElementById('modal')?.classList.contains('open'))
			return false;
		if (document.querySelector('.status-pop.is-open')) return false;
		if (document.querySelector('.ds-band[data-shown]')) return false;
		if (document.querySelector('#prGenRows.is-closing')) return false;
		const all = getFilteredPRs();
		if (!all.length) return false;
		const { plain, generated } = partitionGeneratedPRs(all);
		const searchActive = !!String(S.prFilterState.search || '').trim();
		const expanded =
			generatedExpanded || (searchActive && generated.length > 0);
		const visible = expanded ? [...plain, ...generated] : plain;
		const group = $app.querySelector('#prGenRows');
		const toggle = document.getElementById('prGenToggle');
		if (!!toggle !== (generated.length > 0 && !searchActive)) return false;
		if (generated.length > 0) {
			if (!group || group.dataset.genCount !== String(generated.length))
				return false;
		} else if (group) return false;
		if (!visible.length) return true;
		// rows already folding away are gone as far as the live list is concerned
		const rows = [...$app.querySelectorAll('[data-pr-row]')].filter(
			(r) => !r.hasAttribute('data-exiting'),
		);
		if (diff?.moved) return false;
		const liveKeys = visible.map(bulkKey);
		const domKeys = rows.map((r) => r.getAttribute('data-pr-row'));
		const domSet = new Set(domKeys);
		const liveSet = new Set(liveKeys);
		const missing = liveKeys.filter((k) => !domSet.has(k));
		const stale = rows.filter(
			(r) => !liveSet.has(r.getAttribute('data-pr-row')),
		);
		if (missing.length > 1 || stale.length > 1) return false;
		const genKeys = new Set(generated.map(bulkKey));
		if (missing.some((k) => genKeys.has(k))) return false;
		const staleKeys = stale.map((r) => r.getAttribute('data-pr-row'));
		if (staleKeys.some((k) => genKeys.has(k))) return false;
		const liveByKey = new Map(all.map((p) => [bulkKey(p), p]));
		if (staleKeys.some((k) => isGeneratedPr(liveByKey.get(k))))
			return false;
		if (!missing.length && !stale.length) {
			for (let i = 0; i < rows.length; i++)
				if (domKeys[i] !== liveKeys[i]) return false;
			return patchPrCells(visible, rows);
		}
		const table = $app.querySelector('[data-bind="table"]');
		if (!table) return false;
		// build arrivals first — a bailout then leaves the DOM untouched
		const arrivals = new Map();
		for (const key of missing) {
			const pr = visible.find((p) => bulkKey(p) === key);
			if (!pr) return false;
			const frag = prRowFrag(pr);
			const node = frag.querySelector('[data-pr-row]');
			if (!node) return false;
			arrivals.set(key, node);
		}
		for (let i = 0; i < liveKeys.length; i++) {
			const node = arrivals.get(liveKeys[i]);
			if (!node) continue;
			let anchor = null;
			for (let k = i + 1; k < liveKeys.length; k++) {
				anchor = rows.find(
					(r) => r.getAttribute('data-pr-row') === liveKeys[k],
				);
				if (anchor) break;
			}
			// generated rows live inside #prGenRows, not the table slot —
			// insert plain arrivals before the group, never inside it.
			if (anchor && anchor.parentNode !== table) anchor = null;
			if (!anchor) anchor = group || null;
			table.insertBefore(node, anchor);
			bindPrRow(node);
			animateRowIn(node);
		}
		for (const row of stale) {
			S.bulkSelected.delete(row.getAttribute('data-pr-row'));
			animateRowOut(row);
		}
		const after = [...$app.querySelectorAll('[data-pr-row]')].filter(
			(r) => !r.hasAttribute('data-exiting'),
		);
		if (after.length !== liveKeys.length) return false;
		for (let i = 0; i < after.length; i++)
			if (after[i].getAttribute('data-pr-row') !== liveKeys[i])
				return false;
		return patchPrCells(visible, after);
	} catch {
		return false;
	}
}

// cell-only patch for rows that already exist.
function patchPrCells(all, rows) {
	const washes = [
		'is-merged',
		'is-merging',
		'is-queued',
		'is-autofix',
		'is-draft',
		'is-conflict',
		'is-mergefail',
		'is-automerge',
	];
	for (let i = 0; i < all.length; i++) {
		const pr = all[i];
		const row = rows[i];
		const f = prRowFlags(pr);
		const cell =
			row.querySelector('[data-bind="status"]') ||
			row.querySelector('.pr-status');
		if (!cell) return false;
		if (cell.contains(document.activeElement)) return false;
		const det = prStatusDetail(pr, f);
		const hasDetail = !!(det.html && (det.count > 1 || det.rich));
		const curDi = cell.hasAttribute('data-di')
			? Number(cell.getAttribute('data-di'))
			: -1;
		// detail presence flips (or slot bookkeeping changed) — a tap
		// target appeared/vanished, treat as layout and banner it
		if (curDi >= 0 !== hasDetail) return false;
		if (
			curDi >= 0 &&
			(!Array.isArray(window._prStatusDetails) ||
				window._prStatusDetails[curDi] !== det.html)
		)
			window._prStatusDetails[curDi] = det.html;
		const want =
			prStatusPill(pr, f) +
			(hasDetail
				? '<span class="status-caret" aria-hidden="true"></span>'
				: '');
		let changed = false;
		if (cell.innerHTML !== want) {
			cell.innerHTML = want;
			changed = true;
		}
		const wash = prWashClass(f);
		for (const w of washes)
			if (row.classList.contains(w) !== (w === wash)) {
				row.classList.toggle(w, w === wash);
				changed = true;
			}
		const tone = prToneClass(f);
		const box = row.querySelector('input[data-bulk]');
		if (box)
			for (const t of ['warn', 'err', 'plain'])
				if (
					box.classList.contains(`bulk-check--${t}`) !==
					(t === tone)
				) {
					box.classList.toggle(`bulk-check--${t}`, t === tone);
					changed = true;
				}
		const review = row.querySelector('.pr-action-slot .btn');
		if (review) {
			if (review.classList.contains('is-warn') !== (tone === 'warn')) {
				review.classList.toggle('is-warn', tone === 'warn');
				changed = true;
			}
			if (review.classList.contains('is-conflict') !== (tone === 'err')) {
				review.classList.toggle('is-conflict', tone === 'err');
				changed = true;
			}
		}
		if (changed) flashFresh(row);
	}
	return true;
}

// per-row wiring, shared by a full render and the auto-refresh insert patch
// (a patched-in row must behave exactly like a painted one) — Queue parity
// via bindBugRow in queue.js.
export function bindPrRow(row) {
	row.querySelectorAll('[data-pr]').forEach((btn) =>
		btn.addEventListener('click', () => {
			S.selectedRepo = btn.dataset.repo;
			S.selectedPR = btn.dataset.pr;
			S.view = 'pr';
			pushUrl();
			render();
		}),
	);
	row.querySelectorAll('.pr-status[data-di]').forEach((cell) => {
		cell.addEventListener('click', (e) => {
			e.stopPropagation();
			// APG menu-button gating: keyboard opens (detail 0) move
			// focus into the dialog; mouse opens leave focus alone.
			toggleStatusPop(cell, e.detail === 0);
		});
		cell.addEventListener('keydown', (e) => {
			if (e.target !== cell) return;
			if (
				(e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar') &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.altKey
			) {
				e.preventDefault();
				e.stopPropagation();
				toggleStatusPop(cell, true);
			}
		});
	});
	trackRowPress(row);
	row.addEventListener('click', (e) => {
		if (!isRowOpenClick(e, row)) return;
		const [repo, num] = row.dataset.prRow.split(':');
		S.selectedRepo = repo;
		S.selectedPR = num;
		S.view = 'pr';
		pushUrl();
		render();
	});
	row.addEventListener('keydown', (e) => {
		if (e.target !== row) return;
		if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
			const [repo, num] = row.dataset.prRow.split(':');
			S.selectedRepo = repo;
			S.selectedPR = num;
			S.view = 'pr';
			pushUrl();
			render();
			return;
		}
		// Space toggles bulk on the focused row — the mouse-free
		// equivalent of clicking its checkbox (Queue parity).
		if (
			(e.key === ' ' || e.key === 'Spacebar') &&
			!e.ctrlKey &&
			!e.metaKey &&
			!e.altKey
		) {
			e.preventDefault();
			const key = row.dataset.prRow;
			if (S.bulkSelected.has(key)) S.bulkSelected.delete(key);
			else {
				S.bulkSelected.add(key);
				prAnchorKey = key;
			}
			const label = row.getAttribute('aria-label');
			renderBarMorph();
			updateChrome();
			if (label) {
				try {
					document
						.querySelector(`[aria-label="${CSS.escape(label)}"]`)
						?.focus({ preventScroll: true });
				} catch {}
			}
			return;
		}
		const dir =
			e.key === 'ArrowDown' || e.key === 'j'
				? 1
				: e.key === 'ArrowUp' || e.key === 'k'
					? -1
					: 0;
		// Shift+arrows extends the bulk range from the anchor —
		// the keyboard equivalent of drag-select (Queue parity).
		if (dir && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			const rows = [...$app.querySelectorAll('[data-pr-row]')];
			const curIdx = rows.indexOf(row);
			const nextIdx = curIdx + dir;
			if (nextIdx < 0 || nextIdx >= rows.length) return;
			const anchorId = prAnchorKey ?? row.dataset.prRow;
			const anchorIdx = rows.findIndex(
				(r) => r.dataset.prRow === anchorId,
			);
			const lo = Math.min(anchorIdx < 0 ? curIdx : anchorIdx, nextIdx);
			const hi = Math.max(anchorIdx < 0 ? curIdx : anchorIdx, nextIdx);
			for (let i = lo; i <= hi; i++)
				S.bulkSelected.add(rows[i].dataset.prRow);
			prAnchorKey = anchorId;
			const label = rows[nextIdx].getAttribute('aria-label');
			renderBarMorph();
			updateChrome();
			if (label) {
				try {
					document
						.querySelector(`[aria-label="${CSS.escape(label)}"]`)
						?.focus({ preventScroll: true });
				} catch {}
			}
			return;
		}
		if (!dir || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
		e.preventDefault();
		const rows = [...$app.querySelectorAll('[data-pr-row]')];
		focusPrRowAt(rows, rows.indexOf(row) + dir);
	});
}

// one row definition shared by renderPRsList and the auto-refresh insert
// patch, so a patched-in row can never drift from a freshly painted one.
function prRowFrag(pr) {
	const sel = S.bulkSelected.has(bulkKey(pr));
	const f = prRowFlags(pr);
	const wash = prWashClass(f);
	const tone = prToneClass(f);
	const headName = pr.headRefName || pr.branch || '';
	const statusPill = prStatusPill(pr, f);
	const det = prStatusDetail(pr, f);
	const rowFrag = clone('pr-row');
	const row = rowFrag.querySelector('[data-pr-row]');
	row.dataset.prRow = `${pr.repo}:${pr.number}`;
	row.setAttribute(
		'aria-label',
		`PR #${pr.number} in ${pr.repo}: ${pr.title} — activate to open`,
	);
	if (wash) row.classList.add(wash);
	if (sel) row.classList.add('is-selected');
	const box = row.querySelector('[data-bulk]');
	box.classList.add(`bulk-check--${tone}`);
	box.dataset.bulk = `${pr.repo}:${pr.number}`;
	if (sel) box.checked = true;
	box.setAttribute('aria-label', `Select PR #${pr.number}`);
	row.querySelector('[data-bind="num"]').textContent = `#${pr.number}`;
	const repoEl = row.querySelector('[data-bind="repo"]');
	repoEl.textContent = pr.repo.split('/')[1] || pr.repo;
	repoEl.setAttribute('title', pr.repo);
	row.querySelector('[data-bind="title"]').textContent = pr.title;
	const linkedId = pr.linkedBugId || pr.detailBugId;
	row.querySelector('[data-bind="sub"]').textContent =
		headName + (linkedId ? ` · ${linkedId.slice(0, 8)}` : '');
	const statusEl = row.querySelector('[data-bind="status"]');
	let statusDi = -1;
	if (det.html && (det.count > 1 || det.rich)) {
		statusDi = window._prStatusDetails.length;
		window._prStatusDetails.push(det.html);
	}
	if (statusDi >= 0) {
		statusEl.tabIndex = 0;
		statusEl.setAttribute('role', 'button');
		statusEl.setAttribute('aria-expanded', 'false');
		statusEl.setAttribute(
			'aria-label',
			`Status details for PR #${pr.number}`,
		);
		statusEl.setAttribute('title', 'Show status details');
		statusEl.dataset.di = String(statusDi);
		statusEl.dataset.prLabel = `${pr.repo}#${pr.number}`;
		statusEl.replaceChildren(
			fragFromHtml(
				statusPill +
					'<span class="status-caret" aria-hidden="true"></span>',
			),
		);
	} else {
		statusEl.replaceChildren(fragFromHtml(statusPill));
	}
	row.querySelector('[data-bind="age"]').textContent = pr.updatedAt
		? fmtAge(pr.updatedAt)
		: '—';
	const dateEl = row.querySelector('[data-bind="date"]');
	if (pr.updatedAt) dateEl.textContent = fmtDate(pr.updatedAt);
	else dateEl.remove();
	const actionEl = row.querySelector('[data-bind="action"]');
	const reviewBtn = document.createElement('button');
	reviewBtn.className =
		'btn btn--review-pr' +
		(tone === 'warn' ? ' is-warn' : tone === 'err' ? ' is-conflict' : '');
	reviewBtn.dataset.pr = String(pr.number);
	reviewBtn.dataset.repo = pr.repo;
	reviewBtn.textContent = 'Review →';
	actionEl.appendChild(reviewBtn);
	return rowFrag;
}

export function renderPRsList() {
	if (genAnimTimer) {
		clearTimeout(genAnimTimer);
		genAnimTimer = null;
		generatedExpanded = false;
	}
	prDrag?.destroy();
	prDrag = null;
	hideStatusPop();
	if (!S.overview) {
		$app.innerHTML = skeletonFor('prs');
		return;
	}
	const wasSearchFocused =
		document.activeElement &&
		document.activeElement.id === 'prFilterSearch';
	const wasSearchSelection = wasSearchFocused
		? [
				document.activeElement.selectionStart,
				document.activeElement.selectionEnd,
			]
		: null;
	const prevScrollY = window.scrollY;
	const prevRepoScroll =
		document.getElementById('prFilterRepoList')?.scrollTop ?? 0;
	const allRaw = S.overview.repos.flatMap((r) =>
		(r.openPRs || []).map((pr) => ({ ...pr, repo: r.repo, path: r.path })),
	);
	const all = getFilteredPRs();
	const { plain: plainPrs, generated: genPrs } = partitionGeneratedPRs(all);
	const searchActive = !!String(S.prFilterState.search || '').trim();
	const showGen = generatedExpanded || (searchActive && genPrs.length > 0);
	const visiblePrs = showGen ? [...plainPrs, ...genPrs] : plainPrs;
	const hiddenGenSelected = !showGen
		? genPrs.filter((pr) => S.bulkSelected.has(bulkKey(pr))).length
		: 0;
	// prune selections that no longer exist (e.g. after merge they drop from S.overview)
	const allKeys = new Set(
		S.overview.repos.flatMap((r) =>
			(r.openPRs || []).map((pr) => `${r.repo}:${pr.number}`),
		),
	);
	for (const k of [...S.bulkSelected])
		if (!allKeys.has(k)) S.bulkSelected.delete(k);
	const selectedCount = S.bulkSelected.size;
	const filteredSelectedCount = all.filter((pr) =>
		S.bulkSelected.has(bulkKey(pr)),
	).length;
	const allFilteredSelected =
		visiblePrs.length > 0 &&
		visiblePrs.every((pr) => S.bulkSelected.has(bulkKey(pr)));
	// GROM-GR-68 slice 2: the shell stamps views/pr-list.html, rows stamp
	// views/shared/pr-row.html. Text slots use textContent (no esc needed);
	// list head, bulk bar, filter panel and status pills stay as
	// already-escaped string islands, sliced into slots at the end.
	const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
	if (!isViewReady('pr-list')) {
		$app.innerHTML = skeletonFor('prs');
		ensureView('pr-list')
			.then(() => {
				if (S.view === 'prs') {
					render();
					updateChrome();
				}
			})
			.catch((e) => {
				try {
					console.warn('[pr-list] view load failed', e);
				} catch {}
				const why = esc(e?.message || 'unknown error');
				$app.innerHTML = errorState({
					title: 'Failed to load PR list view',
					sub: why,
					retryId: 'prListViewRetry',
				});
				document
					.getElementById('prListViewRetry')
					?.addEventListener('click', () => render());
			});
		return;
	}
	const viewFrag = clone('pr-list-view');
	{
		const slot = viewFrag.querySelector('[data-bind="createSlot"]');
		if (S.globalRepo != null) {
			const d = document.createElement('div');
			d.id = 'createPrSlot';
			slot.replaceChildren(d);
		} else slot.remove();
	}
	let h = '';
	const prSortItems = PR_SORT_GROUPS.map(
		(g) =>
			`<div class="sort-group" role="group" aria-label="Sort by ${esc(g.label.toLowerCase())}"><div class="sort-group-label" aria-hidden="true">${esc(g.label)}</div>` +
			g.values
				.map(
					(v) =>
						`<button type="button" role="menuitemradio" aria-checked="${v === S.prFilterState.sort}" data-pr-sort="${v}">${esc(PR_SORT_LABELS[v] || v)}</button>`,
				)
				.join('') +
			'</div>',
	).join('');
	const prSortControl = `<div class="sort-menu-wrap"><button type="button" class="ctrl-pill ctrl-pill--btn" id="prSortPill" title="Sort PRs" aria-haspopup="menu" aria-expanded="false">${esc(PR_SORT_LABELS[S.prFilterState.sort] || 'Newest first')}</button><div class="dropdown is-hidden" id="prSortMenu" role="menu" aria-label="Sort PRs">${prSortItems}</div></div>`;
	const activePrChips = activePrFilters();
	if (activePrChips.length <= 8) showAllPrChips = false;
	const shownPrChips =
		!showAllPrChips && activePrChips.length > 8
			? activePrChips.slice(0, 8)
			: activePrChips;
	const prChipsToggle =
		activePrChips.length > 8
			? `<button type="button" class="filter-chip filter-chip--more" id="prChipsExpand" aria-expanded="${showAllPrChips}">${showAllPrChips ? 'Show less' : `+${activePrChips.length - 8} more`}</button>`
			: '';
	const prKbdBtn = `<button type="button" class="btn btn--mini kbd-head-btn" id="prKbdOverlayBtn" aria-label="Show all keyboard shortcuts" title="Keyboard shortcuts: j/k move · Enter open · Space select · / search">?</button>`;
	const genToggleBtn =
		genPrs.length > 0 && !searchActive
			? `<button type="button" class="btn btn--mini pr-gen-toggle" id="prGenToggle" aria-expanded="${showGen}" aria-controls="prGenRows" title="Auto-generated and bot PRs">${showGen ? 'Fold' : 'Show'} generated (${genPrs.length})</button>`
			: '';
	h += listHeadHtml({
		title: 'Open PRs',
		sortLabel: 'Sort:',
		sortControl: prSortControl,
		filterId: 'prFilterBtn',
		filterLabel: 'Filter',
		filterActive: activePrChips.length,
		actions: genToggleBtn + prKbdBtn,
	});
	const chipsStart = h.length;
	if (activePrChips.length)
		h +=
			'<div class="active-filters" id="activePrFilters" role="group" aria-label="Active filters">' +
			shownPrChips.map(filterChipHtml).join('') +
			prChipsToggle +
			'</div>';
	const bulkStart = h.length;
	// bulk action bar
	h += '<div class="bulk-bar' + (selectedCount ? ' is-active' : '') + '">';
	h +=
		'<label class="bulk-select"><input type="checkbox" id="bulkSelectAll" ' +
		(allFilteredSelected ? 'checked' : '') +
		'> <span class="strong">Select all</span> <span class="bulk-meta">· ' +
		all.length +
		' filtered · ' +
		filteredSelectedCount +
		' / ' +
		selectedCount +
		' selected</span></label>';
	h +=
		'<div class="bulk-side" title="Merges wait until checks are green; Force merges even if checks fail or branches conflict">';
	{
		const mergeableCount = (() => {
			let c = 0;
			for (const k of S.bulkSelected) {
				const pr = S.overview.repos
					.flatMap((r) =>
						(r.openPRs || []).map((p) => ({ ...p, repo: r.repo })),
					)
					.find((p) => bulkKey(p) === k);
				if (
					pr &&
					String(pr.mergeable || '').toUpperCase() !== 'CONFLICTING'
				)
					c++;
			}
			return c;
		})();
		const openSelected = (() => {
			const out = [];
			for (const k of S.bulkSelected) {
				const pr = S.overview.repos
					.flatMap((r) =>
						(r.openPRs || []).map((p) => ({
							...p,
							repo: r.repo,
							scm: r.scm || 'github',
						})),
					)
					.find((p) => bulkKey(p) === k);
				if (pr && String(pr.state || 'OPEN').toUpperCase() === 'OPEN')
					out.push(pr);
			}
			return out;
		})();
		const bulkCloseLabel =
			openSelected.length &&
			openSelected.every((p) => p.scm === 'bitbucket')
				? 'Decline'
				: 'Close';
		// a hold-to-confirm merge in flight for any selected PR (GROM-g-89) —
		// block a second bulk merge of it until the task settles
		const mergingSelected = (() => {
			let c = 0;
			for (const k of S.bulkSelected) {
				const [repo, num] = String(k).split(':');
				if (repo && num && isPrMergePending(repo, num)) c++;
			}
			return c;
		})();
		h += '<div class="bulk-actions">';
		h +=
			'<span class="bulk-count">' +
			selectedCount +
			' selected' +
			(mergeableCount !== selectedCount
				? ` · ${mergeableCount} mergeable`
				: '') +
			'</span>';
		h +=
			'<button class="btn btn--bulk-clear" id="bulkClear">Clear</button>';
		h +=
			'<button class="btn primary btn--bulk-merge" id="bulkMergeBtn" ' +
			(S.bulkMerging || mergingSelected ? 'disabled' : '') +
			(mergingSelected && !S.bulkMerging
				? ` title="Merge in progress for ${mergingSelected} selected PR${mergingSelected === 1 ? '' : 's'} — wait for it to settle"`
				: '') +
			'>' +
			(S.bulkMerging
				? '<span class="spinner"></span> Merging…'
				: 'Merge selected →') +
			'</button>';
		h +=
			'<button class="btn danger btn--bulk-close" id="bulkCloseBtn" ' +
			(!openSelected.length || S.bulkClosing ? 'disabled' : '') +
			'>' +
			(S.bulkClosing
				? '<span class="spinner"></span> Closing…'
				: bulkCloseLabel + ' selected') +
			'</button>';
		h += '</div>';
	}
	h += '</div>';
	h += '</div>';
	const panelStart = h.length;
	h +=
		'<div id="prFilterPanel" class="filter-panel filter-panel--inner' +
		(S.prFilterPanelOpen ? ' is-visible' : '') +
		'">';
	h += '<div class="pr__filter-col"><span class="filter-label">State</span>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-state="OPEN" checked> open</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-state="MERGED"> merged</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-state="CLOSED"> closed</label></div>';
	h += '<div class="filter-col"><span class="filter-label">CI status</span>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-ci="pass" checked> <span class="ci-dot ci-dot--pass"></span> pass</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-ci="pending" checked> <span class="ci-dot ci-dot--pending"></span> pending</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-ci="fail" checked> <span class="ci-dot ci-dot--fail"></span> fail</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-ci="unknown" checked> unknown</label></div>';
	h += '<div class="filter-col"><span class="filter-label">Mergeable</span>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-merge="MERGEABLE" checked> ready to merge</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-merge="CONFLICTING" checked> has conflicts</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-merge="UNKNOWN" checked> unknown</label></div>';
	h +=
		'<div class="filter-col"><span class="filter-label" title="Unrated PRs always show — their risk is unknown">Risk</span>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-risk="low" checked> low</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-risk="medium" checked> medium</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-risk="high" checked> high</label></div>';
	h +=
		'<div class="filter-col"><span class="filter-label">Review</span><div id="prFilterReviewList" class="filter-repo-list"></div></div>';
	h += '<div class="filter-col"><span class="filter-label">Linked bug</span>';
	h +=
		'<select id="prFilterLinked" class="filter-select" aria-label="Filter by linked bug"><option value="all">All PRs</option><option value="with">With linked bug</option><option value="without">Without linked bug</option></select></div>';
	h +=
		'<div class="filter-col filter-col--wide"><div class="filter-repo-head"><span class="filter-label">Repo</span><button class="btn btn--tiny" id="prFilterRepoAll">All</button></div><div id="prFilterRepoList" class="filter-repo-list"></div><span id="prFilterRepoHint" class="filter-hint is-hidden"></span></div>';
	h +=
		'<div class="filter-col filter-col--wide"><span class="filter-label">Search</span><input id="prFilterSearch" class="filter-input" placeholder="title, repo, branch, # or bug" value="' +
		esc(S.prFilterState.search) +
		'"><button class="btn btn--clear btn--clear-mt" id="prFilterClear">Clear filters</button></div>';
	h += '</div>';
	const tableStart = h.length;
	const rowsFrag = document.createDocumentFragment();
	if (!allRaw.length) {
		h += emptyState({
			icon: 'git-branch',
			title: 'No open PRs',
			compact: true,
		});
	} else if (!all.length) {
		h += emptyState({
			icon: 'search',
			title: 'No PRs match filters',
			compact: true,
			actionHtml: `<button class="btn btn--clear" id="prFilterClear2">Clear filters</button>`,
		});
	} else {
		window._prStatusDetails = [];
		h +=
			'<div class="pr-table-head"><span class="col-check" aria-hidden="true"></span><button type="button" class="col-head col-num" data-sort-col="number" aria-sort="none" aria-label="Sort by PR number" title="Sort by PR number">#<span class="sort-arrow"></span></button><button type="button" class="col-head col-repo" data-sort-col="repo" aria-sort="none">Repo<span class="sort-arrow"></span></button><button type="button" class="col-head col-main" data-sort-col="title" aria-sort="none" title="Sort by title">PR · branch<span class="sort-arrow"></span></button><button type="button" class="col-head col-status" data-sort-col="status" aria-sort="none">Status<span class="sort-arrow"></span></button><button type="button" class="col-head col-age" data-sort-col="updated" aria-sort="none">Age<span class="sort-arrow"></span></button><span class="col-action" aria-hidden="true"></span></div>';
		for (const pr of plainPrs) rowsFrag.appendChild(prRowFrag(pr));
		if (genPrs.length) {
			const groupEl = document.createElement('div');
			groupEl.className =
				'pr-gen-group' + (genOpening ? ' is-opening' : '');
			groupEl.id = 'prGenRows';
			groupEl.dataset.genCount = String(genPrs.length);
			if (showGen) {
				const inner = document.createElement('div');
				inner.className = 'pr-gen-inner';
				const head = document.createElement('div');
				head.className = 'pr-gen-head';
				const label = document.createElement('span');
				label.className = 'pr-gen-head__label';
				label.textContent = 'Generated PRs';
				const count = document.createElement('span');
				count.className = 'pr-gen-count';
				count.textContent = String(genPrs.length);
				head.append(label, count);
				inner.appendChild(head);
				for (const pr of genPrs) inner.appendChild(prRowFrag(pr));
				groupEl.appendChild(inner);
			} else {
				const fold = document.createElement('button');
				fold.type = 'button';
				fold.className = 'pr-gen-fold';
				fold.id = 'prGenFoldRow';
				fold.setAttribute('aria-expanded', 'false');
				const label = document.createElement('span');
				label.className = 'pr-gen-head__label';
				label.textContent = 'Generated PRs';
				const count = document.createElement('span');
				count.className = 'pr-gen-count';
				count.textContent = String(genPrs.length);
				fold.append(label, count);
				if (hiddenGenSelected) {
					const sel = document.createElement('span');
					sel.className = 'pr-gen-fold__sel';
					sel.textContent = `${hiddenGenSelected} selected`;
					fold.appendChild(sel);
				}
				const hint = document.createElement('span');
				hint.className = 'pr-gen-fold__hint';
				hint.textContent = 'Show';
				fold.appendChild(hint);
				fold.setAttribute(
					'aria-label',
					`Generated PRs: ${genPrs.length}${hiddenGenSelected ? `, ${hiddenGenSelected} selected` : ''} — show`,
				);
				groupEl.appendChild(fold);
			}
			rowsFrag.appendChild(groupEl);
			const clearOpening = (e) => {
				if (e.target !== groupEl) return;
				groupEl.removeEventListener('animationend', clearOpening);
				groupEl.classList.remove('is-opening');
			};
			groupEl.addEventListener('animationend', clearOpening);
		}
		genOpening = false;
	}
	// Islands (list head, chips, bulk bar, filter panel, table head or
	// empty note) were built as strings above — slice them into the view
	// shell's slots, rows stamped from the shared partial alongside.
	viewFrag
		.querySelector('[data-bind="listHead"]')
		.replaceChildren(fragFromHtml(h.slice(0, chipsStart)));
	const prFiltersSlot = viewFrag.querySelector('[data-bind="activeFilters"]');
	if (activePrChips.length)
		prFiltersSlot.replaceChildren(
			fragFromHtml(h.slice(chipsStart, bulkStart)),
		);
	else prFiltersSlot.remove();
	viewFrag
		.querySelector('[data-bind="bulkBar"]')
		.replaceChildren(fragFromHtml(h.slice(bulkStart, panelStart)));
	viewFrag
		.querySelector('[data-bind="filterPanel"]')
		.replaceChildren(fragFromHtml(h.slice(panelStart, tableStart)));
	viewFrag
		.querySelector('[data-bind="table"]')
		.replaceChildren(fragFromHtml(h.slice(tableStart)), rowsFrag);
	$app.replaceChildren(viewFrag);
	try {
		const ms = performance.now() - t0;
		if (ms > 30)
			console.warn(
				`[pr-list] slow render ${Math.round(ms)}ms for ${all.length} rows`,
			);
	} catch {}
	// filter panel sits between title header and bulk bar, next to its button
	const prPanel = document.getElementById('prFilterPanel');
	const prBulk = $app.querySelector('.list-card > .bulk-bar');
	if (prPanel && prBulk) prBulk.before(prPanel);
	document.getElementById('backBtn').addEventListener('click', () => {
		S.view = 'queue';
		pushUrl();
		render();
	});
	// sync controls to state — heads quick-toggle, pill menu chooses
	const prPill = document.getElementById('prSortPill');
	const prMenu = document.getElementById('prSortMenu');
	if (prPill && prMenu) {
		const close = (returnFocus) => {
			prMenu.classList.add('is-hidden');
			prPill.setAttribute('aria-expanded', 'false');
			if (returnFocus) prPill.focus();
		};
		const open = (moveFocus) => {
			prMenu.classList.remove('is-hidden');
			prPill.setAttribute('aria-expanded', 'true');
			// same card-clip flip as the queue sort menu (class only).
			const card = prPill.closest('.list-card');
			if (card) {
				const mr = prMenu.getBoundingClientRect();
				const cr = card.getBoundingClientRect();
				prMenu.classList.toggle('is-flip', mr.left < cr.left + 4);
			}
			// vertical flip against the viewport — same contract as the
			// queue sort menu. composes with .is-flip.
			prMenu.classList.toggle('is-above', false);
			{
				const r = prMenu.getBoundingClientRect();
				prMenu.classList.toggle(
					'is-above',
					r.bottom > window.innerHeight - 4 && r.top > r.height + 8,
				);
			}
			if (!moveFocus) return;
			const cur =
				prMenu.querySelector('[aria-checked="true"]') ||
				prMenu.querySelector('[role="menuitemradio"]');
			cur?.focus();
		};
		prPill.addEventListener('click', (e) => {
			e.stopPropagation();
			if (prMenu.classList.contains('is-hidden')) open(e.detail === 0);
			else close(true);
		});
		prMenu.addEventListener('click', (e) => {
			const item = e.target.closest('[data-pr-sort]');
			if (!item) return;
			e.stopPropagation();
			setPrSort(item.dataset.prSort);
			document.getElementById('prSortPill')?.focus();
		});
		document.addEventListener('click', (e) => {
			if (prMenu.classList.contains('is-hidden')) return;
			if (prPill.contains(e.target) || prMenu.contains(e.target)) return;
			close(false);
		});
		document.addEventListener('keydown', (e) => {
			if (prMenu.classList.contains('is-hidden')) return;
			if (e.key === 'Escape') {
				e.preventDefault();
				close(true);
				return;
			}
			if (!prMenu.contains(document.activeElement)) return;
			const items = [
				...prMenu.querySelectorAll('[role="menuitemradio"]'),
			];
			if (!items.length) return;
			let idx = items.indexOf(document.activeElement);
			if (e.key === 'ArrowDown') idx = (idx + 1) % items.length;
			else if (e.key === 'ArrowUp')
				idx = (idx - 1 + items.length) % items.length;
			else if (e.key === 'Home') idx = 0;
			else if (e.key === 'End') idx = items.length - 1;
			else return;
			e.preventDefault();
			items[idx]?.focus();
		});
	}
	document.querySelector('.pr-table-head')?.addEventListener('click', (e) => {
		const btn = e.target.closest('[data-sort-col]');
		if (!btn) return;
		e.preventDefault();
		setPrSort(nextPrSort(btn.dataset.sortCol));
	});
	syncPrSortHeaders();
	document.getElementById('prFilterBtn')?.addEventListener('click', () => {
		S.prFilterPanelOpen = !S.prFilterPanelOpen;
		const p = document.getElementById('prFilterPanel');
		if (p) p.classList.toggle('is-visible', S.prFilterPanelOpen);
		if (S.prFilterPanelOpen) syncPRFilterPanel();
	});
	document.querySelectorAll('[data-pr-filter-state]').forEach((cb) => {
		const v = cb.dataset.prFilterState;
		cb.checked = S.prFilterState.state.has(v);
		cb.addEventListener('change', () => {
			if (cb.checked) S.prFilterState.state.add(v);
			else S.prFilterState.state.delete(v);
			replaceUrl();
			render();
		});
	});
	document.querySelectorAll('[data-pr-filter-ci]').forEach((cb) => {
		const v = cb.dataset.prFilterCi;
		cb.checked = S.prFilterState.ci.has(v);
		cb.addEventListener('change', () => {
			if (cb.checked) S.prFilterState.ci.add(v);
			else S.prFilterState.ci.delete(v);
			replaceUrl();
			render();
		});
	});
	document.querySelectorAll('[data-pr-filter-merge]').forEach((cb) => {
		const v = cb.dataset.prFilterMerge;
		cb.checked = S.prFilterState.mergeable.has(v);
		cb.addEventListener('change', () => {
			if (cb.checked) S.prFilterState.mergeable.add(v);
			else S.prFilterState.mergeable.delete(v);
			replaceUrl();
			render();
		});
	});
	document.querySelectorAll('[data-pr-filter-risk]').forEach((cb) => {
		const v = cb.dataset.prFilterRisk;
		if (!S.prFilterState.risk)
			S.prFilterState.risk = new Set(['low', 'medium', 'high']);
		cb.checked = S.prFilterState.risk.has(v);
		cb.addEventListener('change', () => {
			if (!S.prFilterState.risk)
				S.prFilterState.risk = new Set(['low', 'medium', 'high']);
			if (cb.checked) S.prFilterState.risk.add(v);
			else S.prFilterState.risk.delete(v);
			replaceUrl();
			render();
		});
	});
	const linkedEl = document.getElementById('prFilterLinked');
	if (linkedEl) {
		linkedEl.value = S.prFilterState.linked;
		linkedEl.addEventListener('change', (e) => {
			S.prFilterState.linked = e.target.value;
			replaceUrl();
			render();
		});
	}
	const searchEl = document.getElementById('prFilterSearch');
	if (searchEl) {
		searchEl.addEventListener('input', (e) => {
			S.prFilterState.search = e.target.value;
			replaceUrl();
			render();
		});
	}
	const resetPrFilters = () => {
		// panel-only reset: repo focus is a header-level scope with its own chip, so clearing the panel must not silently drop it.
		S.prFilterState = {
			repos: new Set(),
			state: new Set(['OPEN']),
			ci: new Set(['pass', 'pending', 'fail', 'unknown']),
			mergeable: new Set(['MERGEABLE', 'CONFLICTING', 'UNKNOWN']),
			review: new Set(),
			risk: new Set(['low', 'medium', 'high']),
			linked: 'all',
			search: '',
			sort: 'updated_desc',
		};
		replaceUrl();
		render();
	};
	document
		.getElementById('prFilterClear')
		?.addEventListener('click', resetPrFilters);
	document
		.getElementById('prFilterClear2')
		?.addEventListener('click', resetPrFilters);
	document.getElementById('prChipsExpand')?.addEventListener('click', () => {
		showAllPrChips = !showAllPrChips;
		render();
	});
	document
		.getElementById('prGenToggle')
		?.addEventListener('click', toggleGeneratedExpanded);
	document
		.getElementById('prGenFoldRow')
		?.addEventListener('click', toggleGeneratedExpanded);
	document
		.getElementById('prKbdOverlayBtn')
		?.addEventListener('click', openShortcutOverlay);
	// bulk selection handlers — the header box and the per-row boxes are driven
	// by attachDragSelect below (drag, shift+click, shift+arrows, keyboard)
	document.getElementById('bulkClear')?.addEventListener('click', () => {
		S.bulkSelected.clear();
		renderBarMorph();
	});
	document
		.getElementById('bulkMergeBtn')
		?.addEventListener('click', () => openBulkMergeModal());
	document
		.getElementById('bulkCloseBtn')
		?.addEventListener('click', () => openBulkCloseModal());
	$app.querySelectorAll('.bulk-check-hit').forEach((hit) => {
		hit.addEventListener('click', (e) => e.stopPropagation());
	});
	// shift-click range selection for bulk checkboxes — track last clicked index
	syncPRFilterPanel();
	if (wasSearchFocused) {
		const el = document.getElementById('prFilterSearch');
		if (el) {
			el.focus();
			if (wasSearchSelection)
				try {
					el.setSelectionRange(
						wasSearchSelection[0],
						wasSearchSelection[1],
					);
				} catch {}
		}
	}
	// keep page position — repo checkbox toggles call render() which rebuilds $app and would otherwise jump to top
	if (typeof prevScrollY === 'number' && window.scrollY !== prevScrollY) {
		window.scrollTo(0, prevScrollY);
	}
	// also preserve the repo list's own scrollTop if it was scrolled
	const repoList2 = document.getElementById('prFilterRepoList');
	if (repoList2) repoList2.scrollTop = prevRepoScroll;
	$app.querySelectorAll('[data-pr-row]').forEach(bindPrRow);
	bindPrRowKeys();
	if (S.globalRepo != null) mountCreatePrSlot(S.globalRepo, 'createPrSlot');
	prDrag = attachDragSelect($app.querySelector('.list-card'), {
		rows: () => [...$app.querySelectorAll('[data-pr-row]')],
		boxOf: (row) => row.querySelector('[data-bulk]'),
		cellOf: (row) => row.querySelector('.bulk-check-hit'),
		headerBox: document.getElementById('bulkSelectAll'),
		aboveEl: $app.querySelector('.pr-table-head'),
		keyOf: (row) => row.dataset.prRow,
		getAnchor: () => prAnchorKey,
		setAnchor: (key) => {
			prAnchorKey = key;
		},
		onToggle: (key, checked) => {
			if (checked) S.bulkSelected.add(key);
			else S.bulkSelected.delete(key);
		},
		onSettle: () => {
			// render() rebuilds the rows, so keep keyboard users on the same box
			const label = document.activeElement?.getAttribute?.('aria-label');
			renderBarMorph();
			updateChrome();
			if (label) {
				try {
					document
						.querySelector(`[aria-label="${CSS.escape(label)}"]`)
						?.focus({ preventScroll: true });
				} catch {}
			}
		},
		onSync: (selected) => {
			const meta = document.querySelector('.bulk-bar .bulk-meta');
			if (meta)
				meta.textContent = `· ${getFilteredPRs().length} filtered · ${selected} / ${S.bulkSelected.size} selected`;
		},
		noun: 'PR',
	});
}
