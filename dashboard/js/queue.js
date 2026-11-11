// queue.js — queue view + bug bulk bar/modal (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc, badge, fmtAge, fmtDate, ciDot } from './utils.js';
import { getFilteredQueue, syncFilterPanel } from './filters.js';
import { pushUrl, replaceUrl } from './router.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import { load, pruneBugFromOverview } from './overview-store.js';
import { trackBackgroundTask, refreshTasks, renderTaskBar } from './tasks.js';
import { topBug, setGlobalRepo } from './repo-focus.js';

export function renderBugBulkBar() {
	const wrap = document.getElementById('bugBulkBarWrap');
	if (!wrap) return;
	if (S.view !== 'queue' || !S.overview) {
		wrap.innerHTML = '';
		return;
	}
	const all = getFilteredQueue();
	const selectedCount = S.bulkSelectedBugs.size;
	const filteredSelectedCount = all.filter((b) =>
		S.bulkSelectedBugs.has(b.id),
	).length;
	const allFilteredSelected =
		all.length > 0 && all.every((b) => S.bulkSelectedBugs.has(b.id));
	const someFilteredSelected =
		!allFilteredSelected && all.some((b) => S.bulkSelectedBugs.has(b.id));
	let h = '<div class="bulk-bar' + (selectedCount ? ' is-active' : '') + '">';
	h += `<label class="bulk-select"><input type="checkbox" id="bugBulkSelectAll" ${allFilteredSelected ? 'checked' : ''}> <span class="strong">Select all</span> <span class="bulk-meta">· ${all.length} filtered · ${filteredSelectedCount} / ${selectedCount} selected</span></label>`;
	if (all.length)
		h += `<span class="bulk-some">${someFilteredSelected ? 'some selected' : ''}</span>`;
	if (selectedCount) {
		h += '<div class="bulk-actions">';
		h += `<span class="bulk-count">${selectedCount} selected</span>`;
		h +=
			'<button class="btn btn--bulk-clear" id="bugBulkClear">Clear</button>';
		h += `<button class="btn primary" id="bugBulkClose" ${S.bulkBugging ? 'disabled' : ''}>${S.bulkBugging ? '<span class="spinner"></span> Closing…' : 'Close selected →'}</button>`;
		h += '<button class="btn" id="bugBulkReopen">Reopen selected</button>';
		h += '</div>';
	} else {
		h +=
			'<span class="bulk-hint">tick bugs to close or reopen several at once — no deploy gate for bugs</span>';
	}
	h += '</div>';
	wrap.innerHTML = h;
	const allCb = document.getElementById('bugBulkSelectAll');
	if (allCb) {
		allCb.indeterminate = someFilteredSelected;
		allCb.addEventListener('change', () => {
			if (allCb.checked) {
				for (const b of all) S.bulkSelectedBugs.add(b.id);
			} else {
				for (const b of all) S.bulkSelectedBugs.delete(b.id);
			}
			render();
		});
	}
	document.getElementById('bugBulkClear')?.addEventListener('click', () => {
		S.bulkSelectedBugs.clear();
		render();
	});
	document
		.getElementById('bugBulkClose')
		?.addEventListener('click', () => openBulkBugModal('close'));
	document
		.getElementById('bugBulkReopen')
		?.addEventListener('click', () => openBulkBugModal('reopen'));
}

export function openBulkBugModal(action) {
	let selected = getFilteredQueue().filter((b) =>
		S.bulkSelectedBugs.has(b.id),
	);
	if (selected.length !== S.bulkSelectedBugs.size) {
		const all = S.overview.queue || [];
		for (const k of S.bulkSelectedBugs) {
			if (!selected.some((b) => b.id === k)) {
				const found = all.find((b) => b.id === k);
				if (found) selected.push(found);
			}
		}
	}
	if (!selected.length) {
		showToast(
			action === 'reopen' ? 'No bugs selected' : 'No bugs selected',
		);
		return;
	}
	const box = document.getElementById('modalBox');
	const isClose = action === 'close';
	let lastState = 'resolved';
	try {
		lastState = localStorage.getItem('devflow:bugCloseState') || 'resolved';
	} catch {}
	if (lastState !== 'resolved' && lastState !== 'dismissed')
		lastState = 'resolved';
	let h = `<div class="modal-pad"><h3 class="modal-title">${isClose ? `Close ${selected.length} bugs?` : `Reopen ${selected.length} bugs?`}</h3><div class="mono modal-sub">${selected.length} selected · ${isClose ? 'already-closed stays green per item' : 'already-open stays green per item'}</div>`;
	h += `<div class="modal-stack">`;
	for (const b of selected.slice(0, 12)) {
		h += `<div class="pr-inline-head"><span class="mono bulk-num">${esc(b.id.slice(0, 8))}</span><span class="bulk-title">${esc((b.title || '').slice(0, 60))}</span><span class="mono bulk-repo">${esc(b.repo || '')}</span></div>`;
	}
	if (selected.length > 12)
		h += `<div class="mono modal-sub">…and ${selected.length - 12} more</div>`;
	if (isClose) {
		h += `<div class="field-col"><span class="field-label">Close as</span><label class="modal-check"><input type="radio" name="bulkBugState" value="resolved" ${lastState === 'resolved' ? 'checked' : ''}> <span class="strong">Resolved</span> <span class="muted">— fixed</span></label><label class="modal-check"><input type="radio" name="bulkBugState" value="dismissed" ${lastState === 'dismissed' ? 'checked' : ''}> <span class="strong">Dismissed</span> <span class="muted">— won't fix</span></label></div>`;
	}
	h += `<label class="field-col"><span class="field-label">Reason (optional — posted as a comment before the action)</span><input id="bulkBugReason" class="config-input" placeholder="reason"></label>`;
	if (isClose)
		h += `<label class="modal-check"><input type="checkbox" id="bulkBugDeleteBranch"> Delete linked branch after close (only where a linked PR branch exists)</label>`;
	h += `<label class="modal-check"><input type="checkbox" id="bulkBugBg" ${selected.length > 5 ? 'checked' : ''}> Run in background</label>`;
	h += `</div><div class="modal-row modal-row--spaced"><button class="btn" id="bulkBugCancel">Cancel</button><button class="btn ${isClose ? 'btn--destructive' : 'primary'}" id="bulkBugDo">${isClose ? `Close ${selected.length} bugs` : `Reopen ${selected.length} bugs`}</button></div><div id="bulkBugOut" class="stream modal-output"></div></div>`;
	box.innerHTML = h;
	document.getElementById('modal').classList.add('open');
	document.getElementById('bulkBugCancel').onclick = () =>
		document.getElementById('modal').classList.remove('open');
	let bulkBugMinKey = null;
	document.getElementById('bulkBugDo').onclick = async () => {
		const closeState = isClose
			? document.querySelector('input[name="bulkBugState"]:checked')
					?.value || 'resolved'
			: undefined;
		if (isClose) {
			try {
				localStorage.setItem('devflow:bugCloseState', closeState);
			} catch {}
		}
		const comment =
			(document.getElementById('bulkBugReason')?.value || '').trim() ||
			null;
		const deleteBranch = isClose
			? !!document.getElementById('bulkBugDeleteBranch')?.checked
			: false;
		const bg = !!document.getElementById('bulkBugBg')?.checked;
		const btn = document.getElementById('bulkBugDo');
		const out = document.getElementById('bulkBugOut');
		S.bulkBugging = true;
		btn.disabled = true;
		btn.innerHTML = `<span class="spinner"></span> ${isClose ? 'Closing' : 'Reopening'}…`;
		out.classList.add('is-visible');
		out.innerHTML = `<div class="busy-row"><span class="spinner spinner--lg"></span><span>${isClose ? 'Closing' : 'Reopening'} ${selected.length} bugs…</span></div>`;
		const moveTimer = setTimeout(() => {
			const o = document.getElementById('bulkBugOut');
			if (!o || !o.isConnected || o.querySelector('#bulkBugMinBtn'))
				return;
			o.insertAdjacentHTML(
				'beforeend',
				`<div class="modal-row modal-row--spaced"><button class="btn btn--slim" id="bulkBugMinBtn">Move to background</button></div>`,
			);
			document
				.getElementById('bulkBugMinBtn')
				?.addEventListener('click', () => {
					bulkBugMinKey = 'blocking-bulk-bug-' + Date.now();
					S._optimisticTasks.set(bulkBugMinKey, {
						ts: Date.now(),
						job: {
							id: bulkBugMinKey,
							type: isClose
								? 'bulk-bug-close'
								: 'bulk-bug-reopen',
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
					document.getElementById('modal').classList.remove('open');
					renderTaskBar();
					showToast(
						'Bulk bug ' +
							(isClose ? 'close' : 'reopen') +
							' moved to background',
					);
				});
		}, 2000);
		try {
			const endpoint = isClose
				? '/api/bugs/bulk-close'
				: '/api/bugs/bulk-reopen';
			const payload = isClose
				? {
						items: selected.map((b) => ({
							bugId: b.id,
							repo: b.repo,
						})),
						closeState,
						comment,
						deleteBranch,
						background: bg,
					}
				: {
						items: selected.map((b) => ({
							bugId: b.id,
							repo: b.repo,
						})),
						comment,
						background: bg,
					};
			const r = await fetch(endpoint, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(payload),
			});
			const j = await r.json();
			clearTimeout(moveTimer);
			if (bulkBugMinKey) {
				S._optimisticTasks.delete(bulkBugMinKey);
				bulkBugMinKey = null;
				renderTaskBar();
			}
			if (j.background && j.taskId) {
				S.bulkBugging = false;
				document.getElementById('modal').classList.remove('open');
				trackBackgroundTask(
					j.taskId,
					isClose ? 'bulk-bug-close' : 'bulk-bug-reopen',
					`Bulk ${isClose ? 'close' : 'reopen'} of ${selected.length} bugs`,
				);
				return;
			}
			if (!r.ok && !j.results)
				throw new Error(
					j.error ||
						'bulk bug ' +
							(isClose ? 'close' : 'reopen') +
							' failed',
				);
			const results = j.results || [];
			let html = `<div class="x-pr-06">`;
			for (const rr of results) {
				const lbl = `${esc(rr.bugId || '')}`;
				if (rr.ok)
					html += `<div class="x-pr-07"><span>✓</span><span class="mono x-pr-08">${lbl}</span><span class="x-pr-08">${rr.alreadyClosed ? 'already closed' : rr.alreadyOpen ? 'already open' : isClose ? 'closed ✓' : 'reopened ✓'}${rr.warning ? ' · ' + esc(rr.warning) : ''}</span></div>`;
				else
					html += `<div class="x-pr-09"><span>✗</span><span class="mono x-pr-08">${lbl}</span><span class="x-pr-08">${esc(rr.error || rr.code || 'failed')}</span></div>`;
			}
			html += `</div><div class="x-pr-10">${j.summary ? `${j.summary.succeeded} succeeded · ${j.summary.failed} failed of ${j.summary.total}` : ''}</div>`;
			out.innerHTML = html;
			const doneIds = new Set(
				results.filter((x) => x.ok).map((x) => x.bugId),
			);
			if (S.overview && doneIds.size && isClose) {
				for (const k of [...S.bulkSelectedBugs])
					if (doneIds.has(k)) S.bulkSelectedBugs.delete(k);
				for (const bId of doneIds) {
					try {
						pruneBugFromOverview(bId);
					} catch {}
				}
			}
			if (S.overview && doneIds.size && !isClose) {
				for (const k of [...S.bulkSelectedBugs])
					if (doneIds.has(k)) S.bulkSelectedBugs.delete(k);
			}
			S.bulkBugging = false;
			if (j.summary && j.summary.failed === 0) {
				btn.innerHTML = 'Done ✓';
				setTimeout(() => {
					document.getElementById('modal').classList.remove('open');
					render();
					updateChrome();
					showToast(
						`${isClose ? 'Closed' : 'Reopened'} ${j.summary.succeeded} bugs ✓`,
					);
					load().then(() => {
						render();
						updateChrome();
					});
				}, 450);
			} else {
				if (doneIds.size) {
					render();
					updateChrome();
				}
				const failedIds = new Set(
					results.filter((x) => !x.ok).map((x) => x.bugId),
				);
				selected = selected.filter((b) => failedIds.has(b.id));
				const hdr = document.querySelector('#modalBox h3');
				if (hdr)
					hdr.textContent = `${isClose ? 'Close' : 'Reopen'} ${selected.length} bugs? (retry)`;
				btn.disabled = false;
				btn.textContent = `Retry ${j.summary.failed} bugs`;
				if (j.summary)
					showToast(
						`${j.summary.succeeded} ${isClose ? 'closed' : 'reopened'}, ${j.summary.failed} failed — retry will only retry the ${j.summary.failed} failed`,
					);
				load().then(() => {
					render();
					updateChrome();
				});
			}
		} catch (e) {
			clearTimeout(moveTimer);
			if (bulkBugMinKey) {
				S._optimisticTasks.delete(bulkBugMinKey);
				bulkBugMinKey = null;
				renderTaskBar();
			}
			out.innerHTML = `<span class="x-pr-11">Failed: ${esc(e.message)}</span>`;
			btn.disabled = false;
			btn.textContent = `Retry`;
			S.bulkBugging = false;
		}
	};
}

export function renderQueue() {
	// prune bulk selections that no longer exist (e.g. after close they drop from S.overview)
	if (S.overview) {
		const qIds = new Set((S.overview.queue || []).map((b) => b.id));
		for (const k of [...S.bulkSelectedBugs])
			if (!qIds.has(k)) S.bulkSelectedBugs.delete(k);
	}
	const wasSearchFocused =
		document.activeElement && document.activeElement.id === 'filterSearch';
	const wasSearchSelection = wasSearchFocused
		? [
				document.activeElement.selectionStart,
				document.activeElement.selectionEnd,
			]
		: null;
	const prevScrollY = window.scrollY;
	renderBugBulkBar();
	const q = getFilteredQueue();
	if (!S.overview.queue.length) {
		$app.innerHTML = `<div class="queue-empty"><div class="empty-card">No pending bugs — all clear.</div></div>`;
		return;
	}
	if (!q.length) {
		if (S.globalRepo != null) {
			const repoHasBugs = S.overview.queue.some(
				(b) => b.repo === S.globalRepo,
			);
			if (repoHasBugs) {
				$app.innerHTML = `<div class="queue-empty"><div class="empty-card">No bugs match filters — <button class="btn" onclick="document.getElementById('filterClear').click()">Clear filters</button></div></div>`;
			} else {
				$app.innerHTML = `<div class="queue-empty"><div class="empty-card">No pending bugs in ${esc(S.globalRepo)} — <button class="btn btn--clear" id="clearFocusQueueBtn">Clear focus</button></div></div>`;
				document
					.getElementById('clearFocusQueueBtn')
					?.addEventListener('click', () => setGlobalRepo(null));
			}
			syncFilterPanel();
			return;
		}
		$app.innerHTML = `<div class="queue-empty"><div class="empty-card">No bugs match filters — <button class="btn" onclick="document.getElementById('filterClear').click()">Clear filters</button></div></div>`;
		syncFilterPanel();
		return;
	}
	// index PRs by bugId for quick lookup
	const prByBug = new Map();
	for (const r of S.overview.repos)
		for (const pr of r.openPRs || [])
			if (pr.linkedBugId || pr.detailBugId)
				prByBug.set(pr.linkedBugId || pr.detailBugId, {
					pr,
					repo: r.repo,
				});
	let html = '';
	for (const b of q) {
		const repoShort = b.repo.split('/')[1];
		const hit = prByBug.get(b.id);
		const isAutofix = S.autofixRunning.has(b.id);
		const autofixHtml = isAutofix
			? `<div class="autofix-mini"><span class="spinner spinner--sm"></span><span class="autofix-mini-label">autofix</span></div>`
			: '';
		const isScan = b.source === 'scan' || String(b.id).startsWith('scan-');
		const src = String(b.source || '').toLowerCase();
		const isGh =
			!isScan && (src === 'github' || String(b.id).startsWith('gh-'));
		const isForgejo =
			!isScan &&
			!isGh &&
			(src === 'forgejo' || String(b.id).startsWith('forgejo-'));
		const issueNum =
			b.number ?? String(b.id).match(/^(?:gh|forgejo)-(\d+)/i)?.[1] ?? '';
		const linkedMeta = isScan
			? `Scan ${b.category || 'finding'}`
			: isGh
				? `GH #${issueNum}`
				: isForgejo
					? `Forgejo #${issueNum}`
					: b.linkedIssues?.[0]
						? `Detail bug ${b.id.slice(4, 8)} · introduced in PR #${b.introducedIn?.prNumber || '—'} by ${b.introducedIn?.author || '—'}`
						: `Detail bug ${b.id.slice(4, 8)}`;
		const hasPR = !!hit;
		const isPromoted =
			isScan && (b.status === 'promoted' || b.raw?.status === 'promoted');
		const isStaged =
			isScan &&
			(b.status === 'staged' || b.raw?.status === 'staged' || !b.status);
		const isSel = S.bulkSelectedBugs.has(b.id);
		let scanActions = '';
		if (isScan && !hasPR) {
			if (isPromoted) {
				const url = b.raw?.promotedUrl || '';
				const num = url ? url.split('/').pop() : '';
				scanActions = url
					? `<a class="btn btn--promoted" href="${esc(url)}" target="_blank">Promoted → #${esc(num)} ↗</a><button class="btn btn--mini" data-scan-dismiss="${esc(b.id)}" data-scan-repo="${esc(b.repo)}">Dismiss</button>`
					: `<span class="mini-pill mini-pill--done">Promoted</span><button class="btn btn--mini" data-scan-dismiss="${esc(b.id)}" data-scan-repo="${esc(b.repo)}">Dismiss</button>`;
			} else if (isStaged) {
				scanActions = `<button class="btn btn--promote" data-scan-promote="${esc(b.id)}" data-scan-repo="${esc(b.repo)}">Promote</button><button class="btn btn--mini" data-scan-dismiss="${esc(b.id)}" data-scan-repo="${esc(b.repo)}">Dismiss</button>`;
			}
		}
		html += `<div class="bug-row${b.isSecurityVulnerability ? ' sec' : ''}${isAutofix ? ' is-autofix' : ''}${isScan ? ' is-scan' : ''}${isSel ? ' is-selected' : ''}" data-bug-row="${esc(b.id)}">
      <input type="checkbox" class="bulk-check bulk-check--plain" data-bug-bulk="${esc(b.id)}" ${isSel ? 'checked' : ''} aria-label="Select ${esc(b.id)}">
      <div class="row-prio">${badge(b)}${isScan ? `<span class="scan-tag">SCAN</span>` : isGh ? `<span class="src-tag">GH</span>` : isForgejo ? `<span class="src-tag">FORGEJO</span>` : ''}${autofixHtml}</div>
      <div class="row-repo"><div class="r1">${esc(repoShort)}</div><div class="r2">${esc(b.repo)}</div><div class="r3">fix/${b.id.slice(0, 8)} · worktree</div></div>
      <div class="row-bug"><div class="t">${esc(b.title)}</div><div class="m">${esc(b.filePath || '')}: ${esc(linkedMeta)}${isScan ? ` · fingerprint ${esc(String(b.fingerprint || '').slice(7, 13))}` : ''}</div></div>
      <div class="row-age"><div class="d">${fmtAge(b.createdAt)}</div><div class="d2">${fmtDate(b.createdAt)} · oldest</div></div>
      <div class="row-action row-action--queue">${hasPR ? `<button class="btn btn--pr" data-pr="${hit.pr.number}" data-repo="${esc(hit.repo)}">PR #${hit.pr.number} →</button>` : scanActions}<button class="btn-review${isAutofix ? ' is-busy' : ''}" data-bug-open="${esc(b.id)}" ${isAutofix ? 'disabled title="autofix running — check jobs/logs"' : ''}>${hit ? `View bug →` : `Open →`}</button></div>
    </div>`;
	}
	$app.innerHTML = html;
	bindQueueEvents();
	bindBugBulkEvents();
	syncFilterPanel();
	// auto-refresh safe — preserve search focus + scroll like the PR list
	if (wasSearchFocused) {
		const el = document.getElementById('filterSearch');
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
	if (typeof prevScrollY === 'number' && window.scrollY !== prevScrollY) {
		window.scrollTo(0, prevScrollY);
	}
}

export function bindBugBulkEvents() {
	$app.querySelectorAll('[data-bug-bulk]').forEach((cb) => {
		cb.addEventListener('click', (e) => e.stopPropagation());
		cb.addEventListener('change', (e) => {
			e.stopPropagation();
			const k = cb.dataset.bugBulk;
			if (cb.checked) S.bulkSelectedBugs.add(k);
			else S.bulkSelectedBugs.delete(k);
			render();
		});
	});
}

export function bindQueueEvents() {
	$app.querySelectorAll('[data-bug]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			S.selectedBugId = el.dataset.bug;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-bug-open]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			S.selectedBugId = el.dataset.bugOpen;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-bug-row]').forEach((el) =>
		el.addEventListener('click', () => {
			S.selectedBugId = el.dataset.bugRow;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-pr][data-repo]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			S.selectedRepo = el.dataset.repo;
			S.selectedPR = el.dataset.pr;
			S.view = 'pr';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-scan-promote]').forEach((el) =>
		el.addEventListener('click', async (e) => {
			e.stopPropagation();
			const id = el.dataset.scanPromote,
				repo = el.dataset.scanRepo;
			el.textContent = 'Promoting…';
			el.disabled = true;
			try {
				const r = await fetch('/api/scan/promote', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo, findingId: id }),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				showToast('Promoted ' + id + ' → ' + (j.url || 'issue'));
				await load();
				render();
			} catch (err) {
				alert('Promote failed: ' + err.message);
				el.textContent = 'Promote';
				el.disabled = false;
			}
		}),
	);
	$app.querySelectorAll('[data-scan-dismiss]').forEach((el) =>
		el.addEventListener('click', async (e) => {
			e.stopPropagation();
			const id = el.dataset.scanDismiss,
				repo = el.dataset.scanRepo;
			if (!confirm('Dismiss ' + id + '?')) return;
			el.textContent = 'Dismissing…';
			el.disabled = true;
			try {
				const r = await fetch('/api/scan/dismiss', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo, findingId: id }),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				if (pruneBugFromOverview(id)) {
					render();
					updateChrome();
				}
				showToast('Dismissed ' + id);
				load().then(() => {
					render();
				});
			} catch (err) {
				alert('Dismiss failed: ' + err.message);
				el.textContent = 'Dismiss';
				el.disabled = false;
			}
		}),
	);
}
export function bindRepoBugEvents() {
	$app.querySelectorAll('[data-bug]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			S.selectedBugId = el.dataset.bug;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-bug-open]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			S.selectedBugId = el.dataset.bugOpen;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-bug-row]').forEach((el) =>
		el.addEventListener('click', () => {
			S.selectedBugId = el.dataset.bugRow;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
}
