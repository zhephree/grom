// repo-views.js — repos list + repo detail views (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import {
	esc,
	badge,
	fmtAge,
	fmtDate,
	ciDot,
	scmLabel,
	getRepoScmHost,
	scmPrUrl,
	scmRepoUrl,
	reviewBadgeHtml,
} from './utils.js';
import { pushUrl } from './router.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import { load } from './overview-store.js';
import { mountCreatePrSlot } from './branches.js';
import { bindRepoBugEvents } from './queue.js';
import { openAddRepoModal } from './diagnostics.js';
import { openDeployModal } from './pr-detail.js';
import { attachQuickDeploy } from './quick-actions.js';
import { skeletonFor } from './skeleton.js';

// mobile cards show the path tail — every checkout shares the same
// $HOME prefix, so the leaf carries the information.
function repoPathTail(path) {
	const segs = String(path || '')
		.split('/')
		.filter(Boolean);
	if (segs.length < 2) return path || 'no path';
	return '…/' + segs.slice(-2).join('/');
}

export function renderReposList() {
	if (!S.overview) {
		$app.innerHTML = skeletonFor('queue');
		return;
	}
	let h =
		'<div class="page-toolbar"><button class="btn" id="backBtn" aria-label="Back to queue">← <span class="btn-label">Queue</span></button></div><div class="page-stack"><div class="list-card">';
	h +=
		'<div class="list-head"><span class="filter-label">Repos · ' +
		S.overview.repos.length +
		'</span><button class="btn primary btn--add" id="addRepoBtn">+ Add repo</button></div>';
	for (const r of S.overview.repos) {
		const dep = r.deployConfigured
			? '<span class="mini-pill mini-pill--ok">deploy</span>'
			: '<span class="mini-pill mini-pill--muted">no deploy</span>';
		const enabled = r.enabled !== false;
		const isFocus = S.globalRepo != null && r.repo === S.globalRepo;
		const rowCls =
			'repo-row' +
			(isFocus ? ' is-focus' : '') +
			(enabled ? '' : ' is-disabled');
		const toggleHtml = `<label class="switch" title="${enabled ? 'Enabled' : 'Disabled'}"><input type="checkbox" data-toggle-enabled="${esc(r.repo)}" ${enabled ? 'checked' : ''} aria-label="Enable ${esc(r.repo)}"><span class="switch-slider"></span></label>`;
		const bugsLabel = enabled
			? `${r.pendingBugs.length} bugs · ${r.openPRs.length} PRs`
			: `disabled`;
		h += `<div class="${rowCls}" data-repo-row="${esc(r.repo)}"><span class="mono repo-name">${esc(r.repo)}</span><span class="mono repo-path repo-path--full" title="${esc(r.path || '')}">${esc(r.path || 'no path')}</span><span class="mono repo-path repo-path--tail" title="${esc(r.path || '')}">${esc(repoPathTail(r.path))}</span><span class="repo-meta">${bugsLabel}</span>${dep}${toggleHtml}<button class="btn btn--open" data-repo="${esc(r.repo)}">Open</button></div>`;
	}
	h += '</div>';
	// diagnostics sections — gaps / ignored / scan roots
	const d = S.overview.diagnostics;
	if (d) {
		if (d.detailMode && d.gaps && d.gaps.length) {
			h += `<div class="notice notice--warn"><div class="notice-head"><span class="state-dot state-dot--amber"></span><span class="filter-label filter-label--warn">Gaps — Detail without local checkout · ${d.gaps.length}</span></div>`;
			for (const g of d.gaps) {
				h += `<div class="notice-row"><span class="mono repo-name">${esc(g.fullName)}</span><span class="repo-meta">${esc(g.reason || 'no local checkout found')}</span><span class="repo-hint">Add in Config → Repos</span></div>`;
			}
			h += `</div>`;
		} else if (d.detailMode) {
			h += `<div class="notice notice--ok"><div class="notice-head"><span class="state-dot state-dot--ok"></span><span class="filter-label filter-label--ok">All Detail repos have a local checkout ✓</span></div></div>`;
		}
		if (d.detailMode && d.ignored && d.ignored.length) {
			h += `<div class="notice notice--plain"><div class="notice-head notice-head--muted"><span class="filter-label">Local checkouts not in Detail scope · ${d.ignoredCount}</span><span class="repo-hint">hybrid mode would track these</span></div>`;
			for (const ig of d.ignored) {
				h += `<div class="notice-row notice-row--sm"><span class="mono repo-path-ellipsis">${esc(ig.path)}</span><span class="mono repo-path">${esc(ig.fullName || ig.origin || '')}</span></div>`;
			}
			if (d.ignoredCount > d.ignored.length)
				h += `<div class="notice-more">…and ${d.ignoredCount - d.ignored.length} more</div>`;
			h += `</div>`;
		}
		if (d.truncated) {
			h += `<div class="notice notice--warn notice--pad"><span class="notice-strong">${esc(String(d.truncated.totalDiscovered))} repos discovered, showing ${esc(String(d.truncated.shown))} (maxAutoDiscovered=${esc(String(d.truncated.maxAutoDiscovered))})</span><span class="repo-meta">— narrow scanRoots or raise limit in Config</span></div>`;
		}
		if (d.missingRoots && d.missingRoots.length) {
			h += `<div class="notice notice--err notice--pad"><span class="notice-strong-err">Scan root missing:</span><span class="mono code-chip code-chip--err">${esc(d.missingRoots.join(', '))}</span></div>`;
		}
		if (!d.detailMode && d.detailError) {
			h += `<div class="notice notice--err notice--pad"><span class="dot dot--fail"></span><span class="notice-strong-err-sm">Detail unavailable — ${esc(d.detailError.slice(0, 160))}</span></div>`;
		}
		// scan roots footer
		h += `<div class="notice notice--muted notice--pad notice--wrap"><span class="filter-label">Scan</span><span class="mono repo-path">${d.scanRoots.length ? esc(d.scanRoots.join(', ')) : 'no scan roots'}</span><span class="repo-hint">· ${d.localFindingsCount} checkouts found</span><a href="#" id="editScanRoots" class="diag-link diag-link--push">Edit in Config →</a></div>`;
	}
	h += '</div>';
	$app.innerHTML = h;
	document.getElementById('backBtn').addEventListener('click', () => {
		S.view = 'queue';
		pushUrl();
		render();
	});
	document.getElementById('editScanRoots')?.addEventListener('click', (e) => {
		e.preventDefault();
		S.view = 'config';
		S.configSection = 'discovery';
		pushUrl();
		render();
	});
	document
		.getElementById('addRepoBtn')
		?.addEventListener('click', () => openAddRepoModal(null));
	$app.querySelectorAll('[data-repo]').forEach((b) =>
		b.addEventListener('click', () => {
			S.selectedRepo = b.dataset.repo;
			S.view = 'repo';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-repo-row]').forEach((row) => {
		row.addEventListener('click', (e) => {
			if (
				e.target.closest('button') ||
				e.target.closest('input') ||
				e.target.closest('label')
			)
				return;
			S.selectedRepo = row.dataset.repoRow;
			S.view = 'repo';
			pushUrl();
			render();
		});
	});
	$app.querySelectorAll('[data-toggle-enabled]').forEach((cb) => {
		const label = cb.closest('label.switch');
		// stop label clicks from bubbling to row
		if (label) label.addEventListener('click', (e) => e.stopPropagation());
		cb.addEventListener('click', (e) => e.stopPropagation());
		cb.addEventListener('change', async () => {
			const repo = cb.dataset.toggleEnabled;
			const on = cb.checked;
			// disable the live input (and label) immediately to prevent double-clicks
			const liveInput = () =>
				document.querySelector(
					'[data-toggle-enabled="' + CSS.escape(repo) + '"]',
				);
			const cur = liveInput();
			if (cur) cur.disabled = true;
			if (label) label.classList.add('is-disabled');
			try {
				const rc = await fetch('/api/config');
				const j = await rc.json();
				const cfg = j.config || {};
				cfg.repos = cfg.repos || {};
				cfg.repos[repo] = cfg.repos[repo] || {};
				if (on) delete cfg.repos[repo].enabled;
				else cfg.repos[repo].enabled = false;
				if (
					!on &&
					Object.keys(cfg.repos[repo]).length === 1 &&
					cfg.repos[repo].enabled === false
				) {
				}
				const r = await fetch('/api/config', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(cfg),
				});
				const jr = await r.json();
				if (!r.ok)
					throw new Error((jr.errors || [jr.error]).join(', '));
				await load();
				render();
			} catch (e) {
				alert('Toggle failed: ' + e.message);
				const cur2 = liveInput();
				if (cur2) cur2.checked = !on;
			} finally {
				const cur3 = liveInput();
				if (cur3) cur3.disabled = false;
				if (label) label.classList.remove('is-disabled');
				// also clear the stale closure's disabled in case this handler's cb is still in DOM (no render happened)
				cb.disabled = false;
			}
		});
	});
	if (S.globalRepo)
		$app.querySelector(`[data-repo-row="${S.globalRepo}"]`)?.scrollIntoView(
			{ behavior: 'smooth', block: 'center' },
		);
}

export function renderRepo() {
	const r = S.overview.repos.find((x) => x.repo === S.selectedRepo);
	if (!r) {
		$app.innerHTML = `<div class="repo-missing"><div class="empty-card"><h1 class="empty-title">Repo not found</h1><p class="empty-sub">“${esc(S.selectedRepo || '')}” isn’t in the overview — it may have been removed, renamed, or never discovered.</p><button class="btn primary" id="backBtn" aria-label="Return to queue">← <span class="btn-label">Queue</span></button></div></div>`;
		document.getElementById('backBtn')?.addEventListener('click', () => {
			S.view = 'queue';
			pushUrl();
			render();
		});
		return;
	}
	const enabled = r.enabled !== false;
	const bugCount = r.pendingBugs.length;
	const openPRsOnly = (r.openPRs || []).filter(
		(pr) => String(pr.state).toUpperCase() === 'OPEN',
	);
	const prCount = openPRsOnly.length;
	let h = `<div class="detail-head"><button class="btn" id="backBtn" aria-label="Back to repos">← <span class="btn-label">Repos</span></button><span class="detail-title">${esc(r.repo)}</span><span class="detail-sub">· ${bugCount} bug${bugCount === 1 ? '' : 's'} · ${prCount} PR${prCount === 1 ? '' : 's'}</span></div>`;
	h += `<div class="repo-detail-layout repo-detail-body">`;
	// Left: lists
	h += `<div class="detail-main">`;
	h += `<div id="createPrSlot"></div>`;
	// Pending bugs card
	h += `<div class="panel-card"><div class="panel-head"><span class="filter-label">Pending bugs · ${bugCount}</span><div id="autoFixNextHeader" class="autofix-next${bugCount ? '' : ' is-off'}"><span class="autofix-next-label">Auto-fix next</span><span class="autofix-next-arrow">→</span></div></div>`;
	if (!r.pendingBugs.length)
		h += `<div class="empty-note">No pending bugs.</div>`;
	for (let i = 0; i < r.pendingBugs.length; i++) {
		const b = r.pendingBugs[i];
		const prio = b.priority || 'none';
		let badgeCls = 'prio-tag prio-tag--none',
			badgeLabel = '—';
		if (prio === 'P1') {
			badgeCls = 'prio-tag prio-tag--p1';
			badgeLabel = 'P1';
		} else if (prio === 'P2') {
			badgeCls = 'prio-tag prio-tag--p2';
			badgeLabel = 'P2';
		} else if (prio === 'P3') {
			badgeCls = 'prio-tag prio-tag--p3';
			badgeLabel = 'P3';
		}
		const isLast = i === r.pendingBugs.length - 1;
		h += `<div class="queue-row${isLast ? ' is-last' : ''}" data-bug-row="${esc(b.id)}"><span class="${badgeCls}">${badgeLabel}</span><div class="queue-main"><div class="queue-title">${esc(b.title)}</div><div class="mono queue-sub">${esc(b.filePath || 'no file')} · ${esc(b.id.slice(0, 8))} · fix/${esc(b.id.slice(0, 8))}</div></div><span class="queue-age">${fmtAge(b.createdAt)}</span><button class="btn btn--open-strong" data-bug-open="${esc(b.id)}">Open →</button></div>`;
	}
	h += `</div>`;
	// Open PRs card
	h += `<div class="panel-card"><div class="panel-head"><span class="filter-label">Open PRs · ${openPRsOnly.length}</span><span class="panel-note">Sort: Newest</span></div>`;
	if (!openPRsOnly.length) h += `<div class="empty-note">No open PRs.</div>`;
	for (let i = 0; i < openPRsOnly.length; i++) {
		const pr = openPRsOnly[i];
		const isLast = i === openPRsOnly.length - 1;
		const isConflict =
			String(pr.mergeable || '').toUpperCase() === 'CONFLICTING';
		const ciColor = ciDot(pr.ci);
		const ciPill = isConflict
			? `<span class="pill pill--conflict"><span class="ci-dot ci-dot--on-dark"></span>conflicts</span>`
			: pr.ci && pr.ci !== 'unknown'
				? `<span class="pill pill--ci"><span class="ci-dot ci-dot--${pr.ci}"></span>${esc(pr.ci)}${pr.mergeable && String(pr.mergeable).toLowerCase() !== pr.ci ? ' · ' + esc(String(pr.mergeable).toLowerCase()) : ''}</span>`
				: '';
		const updatedStr = pr.updatedAt
			? new Date(pr.updatedAt).toLocaleDateString('en-US', {
					month: 'short',
					day: 'numeric',
				})
			: fmtAge(pr.updatedAt);
		h += `<div class="pr-row${isConflict ? ' is-conflict' : ''}${isLast ? ' is-last' : ''}" data-pr-row="${esc(r.repo)}:${pr.number}">${isConflict ? `<span class="conflict-dot"></span>` : ''}<span class="mono ${isConflict ? 'pr-num is-conflict' : 'pr-num'}">#${pr.number}</span><div class="pr-main"><div class="${isConflict ? 'pr-title is-conflict' : 'pr-title'} pr-title--clip">${esc(pr.title)}</div><div class="mono pr-sub">${esc(pr.headRefName || pr.branch || '')} ${pr.linkedBugId || pr.detailBugId ? '· ' + esc((pr.linkedBugId || pr.detailBugId).slice(0, 8)) : ''} · ${esc(updatedStr)}</div></div><div class="pr-action-slot">${ciPill}<button class="btn btn--open-strong${isConflict ? ' is-conflict' : ''}" data-pr="${pr.number}" data-repo="${esc(r.repo)}">Review →</button></div></div>`;
	}
	h += `</div>`;
	h += `</div>`;
	// Right rail
	const deployLive = r.deployedSha
		? esc(r.deployedSha) + ' ✓'
		: r.lastRun?.ok
			? 'last run ' + new Date(r.lastRun.at).toLocaleDateString() + ' ✓'
			: 'unknown';
	h += `<div class="repo-detail-rail repo-rail">`;
	// Repo card
	h += `<div class="panel-card"><div class="panel-head"><span class="filter-label">Repo</span></div><div class="panel-body"><div class="repo-title">${esc(r.repo)}</div><div class="path-row"><span class="mono path-chip">${esc(r.path || 'no path')}</span><button class="btn btn--copy" id="copyPathBtn">Copy</button></div><div class="enabled-row"><span class="repo-meta">Enabled</span><label class="switch switch--push"><input type="checkbox" data-toggle-enabled="${esc(r.repo)}" ${enabled ? 'checked' : ''} aria-label="Enable ${esc(r.repo)}"><span class="switch-slider"></span></label></div></div></div>`;
	// Deploy card (black)
	const mergeLabel = r.merge || 'squash';
	h += `<div class="deploy-card"><div class="deploy-card-head"><span class="filter-label">Deploy</span><span class="deploy-merge">merge: ${esc(mergeLabel)}</span></div><div class="deploy-card-body"><div class="mono deploy-line"><span>main</span><span class="deploy-sha">${esc((r.mainSha || '').slice(0, 7) || '?')}</span><span class="deploy-sha">→</span><span class="deploy-live">${esc(deployLive)}</span><span class="deploy-state${r.deployedSha || r.lastRun?.ok ? ' is-live' : ''}">${r.deployedSha || r.lastRun?.ok ? 'live' : 'unknown'}</span></div><button class="btn btn--deploy" id="deployBtn">Deploy now</button></div></div>`;
	// Next card
	h += `<div class="next-card"><div class="filter-label">Next</div><button class="btn primary btn--autofix-next${bugCount ? '' : ' is-off'}" id="autoFixRepoBtn" ${bugCount ? '' : 'disabled'}>Auto-fix next bug →</button></div>`;
	h += `</div>`;
	h += `</div>`;
	$app.innerHTML = h;
	document.getElementById('backBtn')?.addEventListener('click', () => {
		S.view = 'repos';
		pushUrl();
		render();
	});
	document
		.getElementById('copyPathBtn')
		?.addEventListener('click', async () => {
			try {
				await navigator.clipboard.writeText(r.path || '');
				const b = document.getElementById('copyPathBtn');
				b.textContent = 'Copied!';
				setTimeout(() => (b.textContent = 'Copy'), 1200);
			} catch {
				prompt('Copy path', r.path || '');
			}
		});
	document
		.getElementById('deployBtn')
		?.addEventListener('click', () => openDeployModal(r.repo));
	attachQuickDeploy(document.getElementById('deployBtn'), r.repo, {
		enabled: !!r.deployConfigured,
	});
	document
		.getElementById('autoFixNextHeader')
		?.addEventListener('click', () => {
			const next = r.pendingBugs[0];
			if (!next) return;
			S.selectedBugId = next.id;
			S.view = 'bug';
			pushUrl();
			render();
		});
	$app.querySelectorAll('[data-pr]').forEach((btn) =>
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			S.selectedRepo = btn.dataset.repo;
			S.selectedPR = btn.dataset.pr;
			S.view = 'pr';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-pr-row]').forEach((row) =>
		row.addEventListener('click', (e) => {
			if (e.target.closest('button')) return;
			const [repo, num] = row.dataset.prRow.split(':');
			S.selectedRepo = repo;
			S.selectedPR = num;
			S.view = 'pr';
			pushUrl();
			render();
		}),
	);
	bindRepoBugEvents();
	const autoBtn = document.getElementById('autoFixRepoBtn');
	if (autoBtn) {
		autoBtn.addEventListener('click', () => {
			const next = r.pendingBugs[0];
			if (!next) {
				alert('No pending bugs in this repo');
				return;
			}
			S.selectedBugId = next.id;
			S.view = 'bug';
			pushUrl();
			render();
		});
	}
	// enabled toggle (same logic as repos list, reuse)
	$app.querySelectorAll('[data-toggle-enabled]').forEach((cb) => {
		const label = cb.closest('label.switch');
		if (label) label.addEventListener('click', (e) => e.stopPropagation());
		cb.addEventListener('click', (e) => e.stopPropagation());
		cb.addEventListener('change', async () => {
			const repo = cb.dataset.toggleEnabled;
			const on = cb.checked;
			const liveInput = () =>
				document.querySelector(
					'[data-toggle-enabled="' + CSS.escape(repo) + '"]',
				);
			const cur = liveInput();
			if (cur) cur.disabled = true;
			if (label) label.classList.add('is-disabled');
			try {
				const rc = await fetch('/api/config');
				const j = await rc.json();
				const cfg = j.config || {};
				cfg.repos = cfg.repos || {};
				cfg.repos[repo] = cfg.repos[repo] || {};
				if (on) delete cfg.repos[repo].enabled;
				else cfg.repos[repo].enabled = false;
				const resp = await fetch('/api/config', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(cfg),
				});
				const jr = await resp.json();
				if (!resp.ok)
					throw new Error((jr.errors || [jr.error]).join(', '));
				await load();
				render();
			} catch (e) {
				alert('Toggle failed: ' + e.message);
				const cur2 = liveInput();
				if (cur2) cur2.checked = !on;
			} finally {
				const cur3 = liveInput();
				if (cur3) cur3.disabled = false;
				if (label) label.classList.remove('is-disabled');
				cb.disabled = false;
			}
		});
	});
	mountCreatePrSlot(S.selectedRepo, 'createPrSlot');
}
