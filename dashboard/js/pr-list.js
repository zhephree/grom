// pr-list.js — PR list view + bulk merge/close modals (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc, ciDot, fmtAge, fmtDate } from './utils.js';
import {
	getFilteredPRs,
	syncPRFilterPanel,
	setPrSort,
	syncPrSortHeaders,
	nextPrSort,
} from './filters.js';
import { pushUrl } from './router.js';
import { render, renderBarMorph } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import {
	load,
	recordPrMergeFailure,
	getPrMergeFailure,
	clearPrMergeFailure,
	isAutoMergeQueued,
} from './overview-store.js';
import { trackBackgroundTask } from './tasks.js';
import { renderTaskBar } from './tasks.js';
import { openDrawer, closeDrawer } from './modal-drawer.js';
import { isPrAutofixing } from './autofix.js';
import { mountCreatePrSlot } from './branches.js';
import { setGlobalRepo } from './repo-focus.js';
import { attachDragSelect } from './drag-select.js';
import { skeletonFor } from './skeleton.js';

// one enhancer per rendered PR list; destroyed at the top of renderPRsList()
let prDrag = null;
let prAnchorKey = null;
// vim-style row surfing — document listener bound once; rows re-render often
let prKeysBound = false;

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
		if (e.key !== 'j' && e.key !== 'k') return;
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		if (isPrEditableTarget(e.target)) return;
		if (document.querySelector('#modal.open')) return;
		if (e.target?.closest?.('[data-pr-row]')) return;
		const rows = $app.querySelectorAll('[data-pr-row]');
		if (!rows.length) return;
		e.preventDefault();
		rows[0].focus();
	});
}

export function bulkKey(pr) {
	return `${pr.repo}:${pr.number}`;
}

function hideStatusPop() {
	document.getElementById('statusPop')?.classList.remove('is-open');
}

function showStatusPop(cell) {
	const html = (window._prStatusDetails || [])[Number(cell.dataset.di)];
	if (!html) return;
	let pop = document.getElementById('statusPop');
	if (!pop) {
		pop = document.createElement('div');
		pop.id = 'statusPop';
		pop.className = 'status-pop';
		pop.setAttribute('role', 'status');
		document.body.appendChild(pop);
		if (!window._statusPopDocBound) {
			window._statusPopDocBound = true;
			window.addEventListener('scroll', hideStatusPop, {
				capture: true,
				passive: true,
			});
			document.addEventListener('keydown', (e) => {
				if (e.key === 'Escape') hideStatusPop();
			});
		}
	}
	pop.innerHTML = html;
	pop.classList.add('is-open');
	pop.style.visibility = 'hidden';
	const r = cell.getBoundingClientRect();
	const w = pop.offsetWidth;
	const h = pop.offsetHeight;
	const left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8));
	let top = r.bottom + 6;
	if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 6);
	pop.style.left = `${left}px`;
	pop.style.top = `${top}px`;
	pop.style.visibility = '';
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
	const mergeable = selected.filter(
		(pr) =>
			String(pr.mergeable || '').toUpperCase() !== 'CONFLICTING' &&
			String(pr.state || 'OPEN').toUpperCase() === 'OPEN',
	);
	const conflicting = selected.filter(
		(pr) => String(pr.mergeable || '').toUpperCase() === 'CONFLICTING',
	);
	const box = document.getElementById('modalBox');
	let h = `<div class="pr__bulk-modal"><h3 class="pr__bulk-title">Merge ${selected.length} PRs?</h3><div class="mono pr__bulk-meta">${mergeable.length} mergeable · ${conflicting.length} conflicting${conflicting.length ? ' (blocked unless force)' : ''}</div>`;
	h += `<div class="pr__bulk-list">`;
	for (const pr of selected) {
		const isConflict =
			String(pr.mergeable || '').toUpperCase() === 'CONFLICTING';
		const ciColor = ciDot(pr.ci);
		h += `<div class="pr-inline-head${isConflict ? ' is-conflict' : ''}"><span class="mono bulk-num">#${pr.number}</span><span class="bulk-title">${esc(pr.title)}</span><span class="mono bulk-repo">${esc(pr.repo)}</span>${isConflict ? `<span class="mini-flag mini-flag--err">conflicts</span>` : `<span class="ci-dot ci-dot--${pr.ci || 'unknown'}"></span><span class="mono bulk-ci">${esc(pr.ci || 'unknown')}</span>`}</div>`;
	}
	h += `</div>`;
	h += `<label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkForce"> Force (ignore CI / conflicts)</label><label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkDeleteBranch"> Delete branches after merge</label><label class="modal-check modal-check--spaced"><input type="checkbox" id="bulkBg"> Run in background</label>`;
	h += `<div class="modal-row"><button class="btn" id="bulkCancel">Cancel</button><button class="btn primary" id="bulkDo">Merge ${selected.length} PRs</button></div></div>`;
	box.innerHTML = h;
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
	document.getElementById('bulkDo').onclick = async () => {
		const force = document.getElementById('bulkDeleteBranch')
			? document.getElementById('bulkForce').checked
			: false;
		const deleteBranch =
			document.getElementById('bulkDeleteBranch').checked;
		const bg = !!document.getElementById('bulkBg')?.checked;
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
			const merges = selected.map((pr) => ({
				repo: pr.repo,
				pr: String(pr.number),
			}));
			const r = await fetch('/api/merge/bulk', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					merges,
					force,
					deleteBranch,
					background: bg,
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
			// persist merge failures so the list rows stay flagged after the modal closes
			for (const rr of results) {
				try {
					if (rr.ok) clearPrMergeFailure(rr.repo, rr.pr);
					else
						recordPrMergeFailure(rr.repo, rr.pr, {
							error: rr.error,
							raw: rr.raw,
							retryable: rr.retryable,
						});
				} catch {}
			}
			let html = `<div class="pr__bulk-results">`;
			for (const rr of results) {
				const ok = rr.ok;
				const label = `${esc(rr.repo)}#${esc(String(rr.pr))}`;
				if (ok)
					html += `<div class="pr__bulk-result--ok"><span>✓</span><span class="mono pr__small-text">${label}</span><span class="pr__small-text">${rr.alreadyMerged ? 'already merged' : 'merged ✓'}${rr.warning ? ' · ' + esc(rr.warning) : ''}</span></div>`;
				else
					html += `<div class="pr__bulk-result--err"><span>✗</span><span class="mono pr__small-text">${label}</span><span class="pr__small-text">${esc(rr.error || 'failed')}</span></div>`;
			}
			html += `</div><div class="pr__bulk-summary">${j.summary ? `${j.summary.succeeded} succeeded · ${j.summary.failed} failed of ${j.summary.total}` : ''}</div>`;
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
					showToast(`Merged ${j.summary.succeeded} PRs ✓`);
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
						`${j.summary.succeeded} merged, ${j.summary.failed} failed — retry will only retry the ${j.summary.failed} failed`,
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
	let h = `<div class="pr__bulk-modal"><h3 class="pr__bulk-title">${label} ${selected.length} PRs?</h3><div class="mono pr__bulk-meta">${selected.length} open · already-closed ones are skipped per item</div>`;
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
			let html = `<div class="pr__bulk-results">`;
			for (const rr of results) {
				const ok = rr.ok;
				const lbl = `${esc(rr.repo || '')}#${esc(String(rr.pr || ''))}`;
				if (ok)
					html += `<div class="pr__bulk-result--ok"><span>✓</span><span class="mono pr__small-text">${lbl}</span><span class="pr__small-text">${rr.alreadyClosed ? 'already closed' : label.toLowerCase() + 'd ✓'}${rr.warning ? ' · ' + esc(rr.warning) : ''}</span></div>`;
				else
					html += `<div class="pr__bulk-result--err"><span>✗</span><span class="mono pr__small-text">${lbl}</span><span class="pr__small-text">${esc(rr.error || rr.code || 'failed')}</span></div>`;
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
				if (j.summary)
					showToast(
						`${j.summary.succeeded} closed, ${j.summary.failed} failed — retry will only retry the ${j.summary.failed} failed`,
					);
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

export function renderPRsList() {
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
	const allFilteredKeys = all.map((pr) => bulkKey(pr));
	const allFilteredSelected =
		all.length > 0 && all.every((pr) => S.bulkSelected.has(bulkKey(pr)));
	const someFilteredSelected =
		!allFilteredSelected &&
		all.some((pr) => S.bulkSelected.has(bulkKey(pr)));
	let h =
		'<div class="list-toolbar"><button class="btn" id="backBtn">← Queue</button><div class="list-toolbar-right"><span class="list-count" id="prFilterCount"></span></div></div>';
	h += '<div class="list-wrap">';
	if (S.globalRepo != null) h += `<div id="createPrSlot"></div>`;
	h += '<div class="list-card">';
	h +=
		'<div class="list-head"><span class="filter-label">Open PRs</span><div class="list-head-right"><span class="list-sort-label">Sort:</span><select id="prSort" class="sort-select" aria-label="Sort PRs"><option value="updated_desc">Newest first</option><option value="updated_asc">Oldest first</option><option value="repo">Repo A→Z</option><option value="repo_desc">Repo Z→A</option><option value="number_desc">PR # high→low</option><option value="number_asc">PR # low→high</option><option value="ci">Status: pass → fail</option><option value="mergeable">Mergeable → conflicts</option><option value="risk_asc">Risk: low → high</option><option value="risk_desc">Risk: high → low</option><option value="title">Title A→Z</option><option value="title_desc">Title Z→A</option><option value="status_asc">Status: worst first</option><option value="status_desc">Status: clean first</option></select><button class="btn btn--filter" id="prFilterBtn">Filter</button></div></div>';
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
	if (all.length)
		h +=
			'<span class="bulk-some">' +
			(someFilteredSelected ? 'some selected' : '') +
			'</span>';
	h += '<div class="bulk-side">';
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
			(S.bulkMerging ? 'disabled' : '') +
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
	h += '<span class="bulk-hint">green gate applies</span>';
	h += '</div>';
	h += '</div>';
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
		'<label class="filter-check"><input type="checkbox" data-pr-filter-merge="MERGEABLE" checked> mergeable</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-merge="CONFLICTING" checked> conflicting</label>';
	h +=
		'<label class="filter-check"><input type="checkbox" data-pr-filter-merge="UNKNOWN" checked> unknown</label></div>';
	h += '<div class="filter-col"><span class="filter-label">Risk</span>';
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
	if (!allRaw.length) {
		h += '<div class="empty-note">No open PRs</div>';
	} else if (!all.length) {
		h +=
			'<div class="empty-note">No PRs match filters — <button class="btn btn--clear" id="prFilterClear2">Clear filters</button></div>';
	} else {
		window._prStatusDetails = [];
		h +=
			'<div class="pr-table-head"><span class="col-check"></span><button type="button" class="col-head col-num" data-sort-col="number" aria-sort="none" title="Sort by PR number">#<span class="sort-arrow"></span></button><button type="button" class="col-head col-repo" data-sort-col="repo" aria-sort="none">Repo<span class="sort-arrow"></span></button><button type="button" class="col-head col-main" data-sort-col="title" aria-sort="none" title="Sort by title">PR · branch<span class="sort-arrow"></span></button><button type="button" class="col-head col-status" data-sort-col="status" aria-sort="none">Status<span class="sort-arrow"></span></button><button type="button" class="col-head col-age" data-sort-col="updated" aria-sort="none">Age<span class="sort-arrow"></span></button><span class="col-action"></span></div>';
		for (const pr of all) {
			const sel = S.bulkSelected.has(bulkKey(pr));
			const isConflict =
				String(pr.mergeable || '').toUpperCase() === 'CONFLICTING';
			const isAutofix = isPrAutofixing(pr);
			const isDraft = !!pr.isDraft;
			const mergeFail = getPrMergeFailure(pr.repo, pr.number);
			const autoQueued = isAutoMergeQueued(pr.repo, pr.number, pr);
			const rowCls =
				'pr-row' +
				(isAutofix
					? ' is-autofix'
					: isDraft
						? ' is-draft'
						: isConflict
							? ' is-conflict'
							: mergeFail
								? ' is-mergefail'
								: autoQueued
									? ' is-automerge'
									: '') +
				(sel ? ' is-selected' : '');
			const headName = pr.headRefName || pr.branch || '';
			const isScanPr =
				String(headName).includes('scan-') ||
				!!pr.riskSource ||
				!!pr.risk;
			const riskVal = pr.risk ? String(pr.risk).toLowerCase() : '';
			const ciPill = `<span class="pill pill--ci"><span class="ci-dot ci-dot--${pr.ci}"></span>${esc(pr.ci)}</span>`;
			const riskTip =
				pr.riskReason ||
				(Array.isArray(pr.riskFactors)
					? pr.riskFactors.join(' · ')
					: '');
			const riskPill =
				isScanPr &&
				riskVal &&
				['low', 'medium', 'high'].includes(riskVal)
					? `<span class="pill pill--risk pill--risk-${riskVal}" title="${esc(riskTip || `risk: ${riskVal}`)}">risk:${esc(riskVal)}</span>`
					: '';
			// single status cluster, worst-of: state > failed CI > notable risk > passing CI > low risk
			const statusPill = isAutofix
				? `<span class="pill pill--warn"><span class="spinner spinner--sm"></span>autofix</span>`
				: isDraft
					? `<span class="pill pill--warn pill--strong">◐ draft</span>`
					: isConflict
						? `<span class="pill pill--conflict"><span class="ci-dot ci-dot--on-dark"></span>conflicts</span>`
						: mergeFail
							? `<span class="pill pill--warn" title="Merge failed · ${esc(mergeFail.error || 'Merge failed')}">⚠ merge failed</span>`
							: autoQueued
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
											: riskVal === 'low' && isScanPr
												? riskPill
												: `<span class="pr-empty">—</span>`;
			// hover detail: every signal behind the worst-of pill, revealed on hover/focus
			let statusDetail = '';
			let statusDetailCount = 0;
			let statusDetailRich = false;
			const dRow = (label, text, rich) => {
				statusDetail += `<div class="status-pop-row"><span class="status-pop-label">${esc(label)}</span><span>${esc(text)}</span></div>`;
				statusDetailCount += 1;
				if (rich) statusDetailRich = true;
			};
			if (isAutofix) dRow('State', 'Autofix running');
			if (isDraft) dRow('State', 'Draft — not mergeable');
			if (isConflict)
				dRow('State', `Conflicting with ${pr.baseRefName || 'main'}`);
			if (mergeFail)
				dRow(
					'State',
					`Merge failed — ${mergeFail.error || 'Merge failed'}`,
					true,
				);
			if (autoQueued)
				dRow(
					'State',
					'Auto-merge queued — merges when checks go green',
				);
			if (pr.ci === 'fail') dRow('CI', 'Checks failing');
			else if (pr.ci === 'pass' || pr.ci === 'pending')
				dRow('CI', `Checks ${pr.ci}`);
			if (isScanPr && riskVal)
				dRow(
					'Risk',
					`${riskVal}${riskTip ? ` — ${riskTip}` : ''}`,
					!!riskTip,
				);
			let statusDi = -1;
			if (statusDetail && (statusDetailCount > 1 || statusDetailRich)) {
				statusDi = window._prStatusDetails.length;
				window._prStatusDetails.push(statusDetail);
			}
			const ageRel = pr.updatedAt ? fmtAge(pr.updatedAt) : '—';
			const ageDate = pr.updatedAt ? fmtDate(pr.updatedAt) : '';
			const bugFrag =
				pr.linkedBugId || pr.detailBugId
					? ' · ' +
						esc((pr.linkedBugId || pr.detailBugId).slice(0, 8))
					: '';

			h +=
				`<div class="${rowCls}" data-pr-row="${pr.repo}:${pr.number}" tabindex="0" role="link">` +
				`<label class="bulk-check-hit"><input type="checkbox" class="bulk-check bulk-check--${isAutofix || isDraft || mergeFail ? 'warn' : isConflict ? 'err' : 'plain'}" data-bulk="${esc(pr.repo)}:${pr.number}" ${sel ? 'checked' : ''} aria-label="Select PR #${pr.number}"></label>` +
				`<span class="mono pr-num">#${pr.number}</span>` +
				`<span class="mono pr-repo" title="${esc(pr.repo)}">${esc(pr.repo.split('/')[1] || pr.repo)}</span>` +
				`<div class="pr-main"><div class="pr-title pr-title--clip">${esc(pr.title)}</div><div class="mono pr-sub">${esc(headName)}${bugFrag}</div></div>` +
				`<div class="pr-status"${statusDi >= 0 ? ` tabindex="0" role="button" aria-label="Status details" data-di="${statusDi}"` : ''}>${statusPill}</div>` +
				`<div class="pr-age"><div class="d">${esc(ageRel)}</div>${ageDate ? `<div class="d2">${esc(ageDate)}</div>` : ''}</div>` +
				`<div class="pr-action-slot"><button class="btn btn--review-pr${isAutofix || isDraft || mergeFail ? ' is-warn' : isConflict ? ' is-conflict' : ''}" data-pr="${pr.number}" data-repo="${esc(pr.repo)}">Review →</button></div></div>`;
		}
	}
	h += '</div></div>';
	$app.innerHTML = h;
	// filter panel sits between title header and bulk bar, next to its button
	const prPanel = document.getElementById('prFilterPanel');
	const prBulk = $app.querySelector('.list-card > .bulk-bar');
	if (prPanel && prBulk) prBulk.before(prPanel);
	document.getElementById('backBtn').addEventListener('click', () => {
		S.view = 'queue';
		pushUrl();
		render();
	});
	// sync controls to state
	const sortEl = document.getElementById('prSort');
	if (sortEl) {
		sortEl.value = S.prFilterState.sort;
		sortEl.addEventListener('change', (e) => {
			setPrSort(e.target.value);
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
		if (S.globalRepo) setGlobalRepo(null); // clearing filters drops focus too — otherwise header and list disagree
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
	$app.querySelectorAll('[data-pr]').forEach((btn) =>
		btn.addEventListener('click', () => {
			S.selectedRepo = btn.dataset.repo;
			S.selectedPR = btn.dataset.pr;
			S.view = 'pr';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('.pr-status[data-di]').forEach((cell) => {
		cell.addEventListener('mouseenter', () => showStatusPop(cell));
		cell.addEventListener('mouseleave', hideStatusPop);
		cell.addEventListener('focusin', () => showStatusPop(cell));
		cell.addEventListener('focusout', hideStatusPop);
	});
	$app.querySelectorAll('[data-pr-row]').forEach((row) =>
		row.addEventListener('click', (e) => {
			if (
				e.target.closest('button') ||
				e.target.closest('.bulk-check-hit') ||
				e.target.closest('input[type="checkbox"]')
			)
				return;
			const [repo, num] = row.dataset.prRow.split(':');
			S.selectedRepo = repo;
			S.selectedPR = num;
			S.view = 'pr';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-pr-row]').forEach((row) =>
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
			const dir =
				e.key === 'ArrowDown' || e.key === 'j'
					? 1
					: e.key === 'ArrowUp' || e.key === 'k'
						? -1
						: 0;
			if (!dir || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)
				return;
			e.preventDefault();
			const rows = [...$app.querySelectorAll('[data-pr-row]')];
			focusPrRowAt(rows, rows.indexOf(row) + dir);
		}),
	);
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
		onSync: (selected, total) => {
			const meta = document.querySelector('.bulk-bar .bulk-meta');
			if (meta)
				meta.textContent = `· ${total} filtered · ${selected} / ${S.bulkSelected.size} selected`;
		},
		noun: 'PR',
	});
}
