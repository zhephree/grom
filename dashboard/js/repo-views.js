// repo-views.js — repos list + repo detail views (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { esc, fmtAge, ciDot, deployTagHtml } from './utils.js';
import { pushUrl } from './router.js';
import { render } from './app.js';
import { showToast } from './chrome.js';
import { setGlobalRepo } from './repo-focus.js';
import { icon } from './icons.js';
import {
	load,
	beginOverviewMutation,
	endOverviewMutation,
} from './overview-store.js';
import { mountCreatePrSlot } from './branches.js';
import { mountMissingCard } from './missing.js';
import { bindRepoBugEvents } from './queue.js';
import { openAddRepoModal, diagCheckedAgo } from './diagnostics.js';
import { openDeployModal } from './pr-detail.js';
import { attachQuickDeploy } from './quick-actions.js';
import { mountTagForm, prefetchTags } from './tag-release.js';
import { skeletonFor } from './skeleton.js';
import { emptyState, errorState } from './empty-state.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import { armCopyFeedback, flashCopied } from './copy-feedback.js';

// strip the leading segments every visible row shares (same checkout
// root) so the leaf stays in view instead of a wall of identical prefixes.
// the full path stays in the row's title tooltip; phones keep the tail span.
function commonRootSegs(paths) {
	const split = paths.map((p) =>
		String(p || '')
			.split('/')
			.filter(Boolean),
	);
	const min = paths.length ? Math.min(...split.map((s) => s.length)) : 0;
	let n = 0;
	while (n < min && split.every((s) => s[n] === split[0][n])) n++;
	return Math.max(0, Math.min(n, min - 1));
}
// mobile cards show the path tail — every checkout shares the same
// $HOME prefix, so the leaf carries the information.
function repoPathTail(path) {
	const segs = String(path || '')
		.split('/')
		.filter(Boolean);
	if (segs.length < 2) return path || 'no path';
	return '…/' + segs.slice(-2).join('/');
}

// repos-list ranking state — persisted (a map keeps its zoom; the queue's
// ephemeral drafts are the session, this is the map).
let _repoSort = 'attention';
let _repoFilter = '';
try {
	if (
		['attention', 'bugs', 'alpha'].includes(
			localStorage.getItem('grom:repoSort'),
		)
	)
		_repoSort = localStorage.getItem('grom:repoSort');
	_repoFilter = localStorage.getItem('grom:repoFilter') || '';
} catch {}
function persistRepoRank() {
	try {
		localStorage.setItem('grom:repoSort', _repoSort);
		localStorage.setItem('grom:repoFilter', _repoFilter);
	} catch {}
}

function repoP1Count(r) {
	return (r.pendingBugs || []).filter((b) => b.priority === 'P1').length;
}

function repoSortRows(rows) {
	return rows.sort((a, b) => {
		const ae = a.enabled !== false;
		const be = b.enabled !== false;
		if (ae !== be) return ae ? -1 : 1;
		if (_repoSort === 'alpha') return a.repo.localeCompare(b.repo);
		if (_repoSort === 'bugs') {
			const d =
				(b.pendingBugs || []).length - (a.pendingBugs || []).length;
			if (d) return d;
			return a.repo.localeCompare(b.repo);
		}
		// attention: P1s first, then volume, then alpha
		const p = repoP1Count(b) - repoP1Count(a);
		if (p) return p;
		const e = (b.pendingBugs || []).length - (a.pendingBugs || []).length;
		if (e) return e;
		const f = (b.openPRs || []).length - (a.openPRs || []).length;
		if (f) return f;
		return a.repo.localeCompare(b.repo);
	});
}

// The enabled-first / attention order is calculated once when the list is
// first shown (disabled repos settle at the bottom). Toggling a repo later
// must leave its row where it is — re-sorting on every render made the row
// jump across the viewport while the user was flipping switches.
let _repoOrder = null;

function orderedRepos(all) {
	if (!_repoOrder) {
		_repoOrder = repoSortRows([...all]).map((r) => r.repo);
	} else {
		const live = new Set(all.map((r) => r.repo));
		_repoOrder = _repoOrder.filter((name) => live.has(name));
		const seen = new Set(_repoOrder);
		for (const r of repoSortRows(all.filter((r) => !seen.has(r.repo)))) {
			_repoOrder.push(r.repo);
			seen.add(r.repo);
		}
	}
	const byName = new Map(all.map((r) => [r.repo, r]));
	return _repoOrder.map((name) => byName.get(name)).filter(Boolean);
}

export function renderReposList() {
	if (!S.overview) {
		$app.innerHTML = skeletonFor('queue');
		return;
	}
	// GROM-GR-68 slice 4: the shell stamps views/repos.html. Count, sort,
	// and filter controls fill via DOM; rows + diagnostics stay as
	// already-escaped string islands via fragFromHtml.
	const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
	const prevScrollY = window.scrollY;
	if (!isViewReady('repos')) {
		$app.innerHTML = skeletonFor('queue');
		ensureView('repos')
			.then(() => {
				if (S.view === 'repos') render();
			})
			.catch((e) => {
				try {
					console.warn('[repos] view load failed', e);
				} catch {}
				$app.innerHTML = errorState({
					title: 'Failed to load repos view',
					sub: e?.message || 'unknown error',
					retryId: 'reposViewRetry',
				});
				document
					.getElementById('reposViewRetry')
					?.addEventListener('click', () => render());
			});
		return;
	}
	const viewFrag = clone('repos-view');
	// ranking: worst-first so the dispatcher sees burning repos, not volume.
	const _q = _repoFilter.trim().toLowerCase();
	const _total = S.overview.repos.length;
	const _rows = orderedRepos(S.overview.repos).filter(
		(r) =>
			!_q ||
			r.repo.toLowerCase().includes(_q) ||
			String(r.path || '')
				.toLowerCase()
				.includes(_q),
	);
	viewFrag.querySelector('[data-bind="count"]').textContent =
		`Repos · ${_rows.length}${_q ? ` of ${_total}` : ''}`;
	viewFrag.querySelector('#repoSort').value = _repoSort;
	viewFrag.querySelector('#repoFilter').value = _repoFilter;
	{
		const clearSlot = viewFrag.querySelector('[data-bind="clearBtn"]');
		if (_q)
			clearSlot.replaceChildren(
				fragFromHtml(
					`<button class="btn btn--clear" id="repoFilterClear" aria-label="Clear repo filter">${icon('x', { size: 12 })} Clear</button>`,
				),
			);
		else clearSlot.remove();
	}
	let rowsHtml = '';
	const _common = commonRootSegs(_rows.map((r) => r.path));
	const _dispPath = (p) => {
		const segs = String(p || '')
			.split('/')
			.filter(Boolean);
		if (!segs.length) return 'no path';
		if (_common > 0 && segs.length > _common)
			return '…/' + segs.slice(_common).join('/');
		return p;
	};
	if (!_rows.length)
		rowsHtml += _q
			? emptyState({
					icon: 'search',
					title: `No repos match “${_repoFilter.trim()}”.`,
					compact: true,
				})
			: emptyState({
					icon: 'folder',
					title: 'No repos tracked yet',
					sub: 'Add scanRoots or add one below.',
					compact: true,
				});
	for (const r of _rows) {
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
		const p1 = enabled ? repoP1Count(r) : 0;
		const bugsLabel = enabled
			? `${p1 ? `P1 ${p1} · ` : ''}${r.pendingBugs.length} bugs · ${r.openPRs.length} PRs`
			: `disabled`;
		rowsHtml += `<div class="${rowCls}" data-repo-row="${esc(r.repo)}" tabindex="0" role="group" aria-label="${esc(r.repo)} — activate to open"><div class="row-slide"><span class="mono repo-name" title="${esc(r.repo)}">${esc(r.repo)}</span><span class="mono repo-path repo-path--full" title="${esc(r.path || '')}">${esc(_dispPath(r.path))}</span><span class="mono repo-path repo-path--tail" title="${esc(r.path || '')}">${esc(repoPathTail(r.path))}</span><span class="repo-meta">${bugsLabel}</span>${dep}<span class="queue-controls-actions">${toggleHtml}<button class="btn btn--slim" data-repo-focus="${esc(r.repo)}" aria-label="Focus ${esc(r.repo)} — scope queue to this repo">Focus</button><button class="btn btn--open" data-repo="${esc(r.repo)}">Open</button></span></div></div>`;
	}
	// diagnostics sections — gaps / ignored / scan roots. This island keeps
	// the `h` accumulator name so the block below stays byte-identical.
	let h = '';
	const d = S.overview.diagnostics;
	if (d) {
		if (d.detailMode && d.gaps && d.gaps.length) {
			const _checked = d.generatedAt
				? ` · checked ${diagCheckedAgo(d.generatedAt)}`
				: '';
			h += `<div class="notice notice--warn"><div class="notice-head"><span class="state-dot state-dot--amber"></span><span class="filter-label filter-label--warn">Gaps — repos tracked in Detail (your bug tracker) without a local checkout · ${d.gaps.length}${_checked}</span>`;
			// bulk repair for small piles: walks the modal gap by gap.
			// capped — past this count the paths need individual attention.
			if (d.gaps.length > 1 && d.gaps.length <= 10)
				h += ` <button class="btn btn--slim" data-bulk-pin>Pin all ${d.gaps.length}</button>`;
			h += `</div>`;
			d.gaps.forEach((g, i) => {
				// one repair entry everywhere: the rows open the same modal
				// the banner's + Add repo used to open (now retired) instead
				// of routing to Config.
				const _hide = i >= 5 ? ' is-hidden' : '';
				h += `<div class="notice-row notice-row--gap${_hide}" data-gap-row><span class="mono repo-name">${esc(g.fullName)}</span><span class="repo-meta">${esc(g.reason || 'no local checkout found')}</span><button class="btn btn--slim" data-gap-add="${esc(g.fullName)}">+ Add repo</button></div>`;
			});
			if (d.gaps.length > 5)
				h += `<div class="notice-more"><button class="btn btn--clear" data-gaps-toggle>Show all ${d.gaps.length} gaps</button></div>`;
			h += `</div>`;
		} else if (d.detailMode && d.detailAvailable) {
			const _okChecked = d.generatedAt
				? ` · checked ${diagCheckedAgo(d.generatedAt)}`
				: '';
			h += `<div class="notice notice--ok"><div class="notice-head"><span class="state-dot state-dot--ok"></span><span class="filter-label filter-label--ok">All Detail repos have a local checkout${_okChecked} ${icon('check', { size: 12 })}</span></div></div>`;
		}
		if (d.detailMode && d.ignored && d.ignored.length) {
			h += `<details class="notice notice--plain diag-fold"><summary class="notice-head notice-head--muted"><span class="filter-label">Local checkouts outside Detail scope · ${d.ignoredCount}</span><span class="repo-hint">not tracked</span><span class="diag-fold-toggle" aria-hidden="true">${icon('chevron-down', { size: 12 })}</span></summary>`;
			for (const ig of d.ignored) {
				h += `<div class="notice-row notice-row--sm"><span class="mono repo-path-ellipsis">${esc(ig.path)}</span><span class="mono repo-path">${esc(ig.fullName || ig.origin || '')}</span></div>`;
			}
			if (d.ignoredCount > d.ignored.length)
				h += `<div class="notice-more">…and ${d.ignoredCount - d.ignored.length} more</div>`;
			h += `</details>`;
		}
		if (d.truncated) {
			h += `<div class="notice notice--warn notice--pad"><span class="notice-strong">${esc(String(d.truncated.totalDiscovered))} repos discovered, showing ${esc(String(d.truncated.shown))} (auto-discover limit ${esc(String(d.truncated.maxAutoDiscovered))})</span><span class="repo-meta">— narrow scan roots or raise the limit in Config</span></div>`;
		}
		if (d.missingRoots && d.missingRoots.length) {
			h += `<div class="notice notice--err notice--pad"><span class="notice-strong-err">Scan root missing:</span><span class="mono code-chip code-chip--err">${esc(d.missingRoots.join(', '))}</span></div>`;
		}
		if (d.detailMode && !d.detailAvailable && d.detailError) {
			const _summary =
				d.detailErrorSummary || String(d.detailError).slice(0, 160);
			const _showing =
				d.detailFallback === 'cached'
					? 'showing last known repos'
					: 'showing discovered repos';
			if (d.detailErrorKind === 'api') {
				h += `<div class="notice notice--warn notice--pad"><span class="dot dot--warn"></span><span class="notice-strong">Detail temporarily unavailable — ${_showing}.</span><span class="repo-meta">${esc(_summary)} — retrying automatically</span></div>`;
			} else {
				h += `<div class="notice notice--err notice--pad"><span class="dot dot--fail"></span><span class="notice-strong-err-sm">Detail unavailable — ${esc(_summary)}</span></div>`;
			}
		}
		// scan roots footer — neutral on the 100th visit, so it folds.
		// scanRoots is optional on the payload; a missing key must not blank
		// the list below the fold.
		const _roots = d.scanRoots || [];
		h += `<details class="notice notice--muted diag-fold"><summary class="notice-head notice-head--muted"><span class="filter-label">Scan</span><span class="repo-hint">· ${d.localFindingsCount} checkouts found</span><span class="diag-fold-toggle" aria-hidden="true">${icon('chevron-down', { size: 12 })}</span></summary><div class="notice-row notice-row--sm"><span class="mono repo-path">${_roots.length ? esc(_roots.join(', ')) : 'no scan roots'}</span></div><div class="notice-row"><a href="#" id="editScanRoots" class="diag-link diag-link--push">Edit in Config →</a></div></details>`;
	}
	viewFrag
		.querySelector('[data-bind="rows"]')
		.replaceChildren(fragFromHtml(rowsHtml));
	const diagsSlot = viewFrag.querySelector('[data-bind="diags"]');
	if (h) diagsSlot.replaceChildren(fragFromHtml(h));
	else diagsSlot.remove();
	const previousOnRepos = !!$app.querySelector('[data-repo-row]');
	$app.replaceChildren(viewFrag);
	try {
		const ms = performance.now() - t0;
		if (ms > 30) console.warn(`[repos] slow render ${Math.round(ms)}ms`);
	} catch {}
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
	$app.querySelectorAll('[data-gap-add]').forEach((b) =>
		b.addEventListener('click', () => {
			openAddRepoModal(b.dataset.gapAdd || null);
		}),
	);
	$app.querySelectorAll('[data-bulk-pin]').forEach((b) =>
		b.addEventListener('click', () => {
			const names = [...$app.querySelectorAll('[data-gap-row]')]
				.map((r) => r.querySelector('[data-gap-add]')?.dataset.gapAdd)
				.filter(Boolean);
			if (!names.length) return;
			const [first, ...rest] = names;
			openAddRepoModal(first, {
				bulkQueue: rest,
				bulkTotal: names.length,
				bulkDone: 0,
			});
		}),
	);
	document.querySelectorAll('[data-gaps-toggle]').forEach((b) =>
		b.addEventListener('click', () => {
			const rows = [...$app.querySelectorAll('[data-gap-row]')];
			// only rows past the first five ever hide — the head five
			// stay put so the toggle never blanks the section.
			const extra = rows.slice(5);
			const hidden = extra.some((r) => r.classList.contains('is-hidden'));
			for (const r of extra) r.classList.toggle('is-hidden', !hidden);
			b.textContent = hidden
				? 'Show fewer gaps'
				: `Show all ${rows.length} gaps`;
		}),
	);
	document.getElementById('repoSort')?.addEventListener('change', (e) => {
		_repoSort = e.target.value;
		persistRepoRank();
		_repoOrder = null;
		renderReposList();
	});
	document
		.getElementById('repoFilterClear')
		?.addEventListener('click', () => {
			_repoFilter = '';
			persistRepoRank();
			renderReposList();
			document.getElementById('repoFilter')?.focus();
		});
	document.getElementById('repoFilter')?.addEventListener('input', (e) => {
		_repoFilter = e.target.value;
		persistRepoRank();
		renderReposList();
		// re-render swaps the input — hand focus back, caret at the end.
		const _nf = document.getElementById('repoFilter');
		if (_nf) {
			_nf.focus();
			try {
				_nf.setSelectionRange(_nf.value.length, _nf.value.length);
			} catch {}
		}
	});
	$app.querySelectorAll('[data-repo]').forEach((b) =>
		b.addEventListener('click', () => {
			S.selectedRepo = b.dataset.repo;
			S.view = 'repo';
			pushUrl();
			render();
		}),
	);
	// Focus sits next to Open on every row so both verbs are visible where
	// the decision happens (data-repo-focus never collides with the data-repo
	// navigator above — distinct attribute, own delegation)
	$app.querySelectorAll('[data-repo-focus]').forEach((b) => {
		b.addEventListener('click', (e) => {
			e.stopPropagation();
			setGlobalRepo(b.dataset.repoFocus);
		});
	});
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
		row.addEventListener('keydown', (e) => {
			if (e.target !== row) return;
			if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
				S.selectedRepo = row.dataset.repoRow;
				S.view = 'repo';
				pushUrl();
				render();
				return;
			}
			// no bulk on the repos list — Space stays native, only movement
			// mirrors the queue/pr-list contract.
			const dir =
				e.key === 'ArrowDown' || e.key === 'j'
					? 1
					: e.key === 'ArrowUp' || e.key === 'k'
						? -1
						: 0;
			if (!dir) return;
			if (e.ctrlKey || e.metaKey || e.altKey) return;
			e.preventDefault();
			const rows = [...$app.querySelectorAll('[data-repo-row]')];
			const i = rows.indexOf(row) + dir;
			if (rows[i]) rows[i].focus();
		});
	});
	bindEnabledToggles($app);
	bindReposListKeys();
	if (previousOnRepos) {
		// in-place re-render (enable toggle, filter, sort): keep the viewport
		// where the user was instead of jumping back to the top / focused row.
		if (typeof prevScrollY === 'number' && window.scrollY !== prevScrollY)
			window.scrollTo(0, prevScrollY);
	} else if (S.globalRepo) {
		// entered the list with a repo focused (header selector / shared link):
		// reveal its row once, then later re-renders leave the scroll alone.
		const _row = $app.querySelector(
			`[data-repo-row="${CSS.escape(S.globalRepo)}"]`,
		);
		const _reduced = window.matchMedia?.(
			'(prefers-reduced-motion: reduce)',
		).matches;
		_row?.scrollIntoView(
			_reduced
				? { block: 'center' }
				: { behavior: 'smooth', block: 'center' },
		);
	}
}

// repos-list keys, registered once (same guards as the queue/pr lists:
// no modifiers, not typing, no open modal). '/' lands in the repo filter,
// j/k from the body focuses the first row — row-level Enter/arrows live on
// the rows themselves above. '?' is owned by the queue's dispatch, which
// picks repos rows by S.view.

let tagKeysBound = false;
function bindTagKeys() {
	if (tagKeysBound) return;
	tagKeysBound = true;
	document.addEventListener('keydown', (e) => {
		if (S.view !== 'repo') return;
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const t = e.target;
		if (
			t &&
			(t.tagName === 'INPUT' ||
				t.tagName === 'TEXTAREA' ||
				t.tagName === 'SELECT' ||
				t.isContentEditable)
		)
			return;
		if (document.querySelector('#modal.open')) return;
		if (e.key !== 't') return;
		const btn = document.querySelector('[data-tag-open]');
		if (!btn || btn.disabled) return;
		e.preventDefault();
		btn.click();
	});
}

let reposKeysBound = false;
function bindReposListKeys() {
	if (reposKeysBound) return;
	reposKeysBound = true;
	document.addEventListener('keydown', (e) => {
		if (S.view !== 'repos') return;
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		const t = e.target;
		if (
			t &&
			(t.tagName === 'INPUT' ||
				t.tagName === 'TEXTAREA' ||
				t.tagName === 'SELECT' ||
				t.isContentEditable)
		)
			return;
		if (document.querySelector('#modal.open')) return;
		if (e.key === '/') {
			if (!document.getElementById('repoFilter')) return;
			e.preventDefault();
			document.getElementById('repoFilter')?.focus();
			return;
		}
		if (e.key !== 'j' && e.key !== 'k') return;
		if (e.target?.closest?.('[data-repo-row]')) return;
		if (e.target?.closest?.('.topbar')) return;
		const rows = $app.querySelectorAll('[data-repo-row]');
		if (!rows.length) return;
		e.preventDefault();
		rows[0].focus();
	});
}

// one enable/disable toggle path for both repo views: full-config PUT with
// the input locked mid-flight, toast (never alert) on failure.
function bindEnabledToggles(root) {
	root.querySelectorAll('[data-toggle-enabled]').forEach((cb) => {
		const label = cb.closest('label.switch');
		// stop label clicks from bubbling to the row (the input bubbles
		// through the label, so one stop covers both)
		if (label) label.addEventListener('click', (e) => e.stopPropagation());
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
			const row = cb.closest('.repo-row');
			const wasDisabled = !!row?.classList.contains('is-disabled');
			if (row) row.classList.toggle('is-disabled', !on);
			// ignore in-flight overview loads fetched before this mutation —
			// otherwise a stale response can flip the switch back on mid-flight.
			beginOverviewMutation();
			let saved = false;
			try {
				const rc = await fetch('/api/config');
				const j = await rc.json();
				const cfg = j.config || {};
				cfg.repos = cfg.repos || {};
				cfg.repos[repo] = cfg.repos[repo] || {};
				if (on) delete cfg.repos[repo].enabled;
				else cfg.repos[repo].enabled = false;
				const r = await fetch('/api/config', {
					method: 'PUT',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify(cfg),
				});
				const jr = await r.json();
				if (!r.ok)
					throw new Error((jr.errors || [jr.error]).join(', '));
				saved = true;
			} catch (e) {
				showToast('Toggle failed: ' + e.message);
				const cur2 = liveInput();
				if (cur2) cur2.checked = !on;
				if (row) row.classList.toggle('is-disabled', wasDisabled);
			} finally {
				endOverviewMutation();
				try {
					if (saved) {
						await load();
						// load() repaints the view; keep keyboard focus on the same
						// switch without letting the browser scroll it into view.
						liveInput()?.focus({ preventScroll: true });
					}
				} finally {
					const cur3 = liveInput();
					if (cur3) cur3.disabled = false;
					if (label) label.classList.remove('is-disabled');
					// also clear the stale closure's disabled in case this handler's cb is still in DOM (no render happened)
					cb.disabled = false;
				}
			}
		});
	});
}
// one "next" action for the repo detail: header button, rail button, and the
// first row's Open all resolve here so the three never drift apart again.
function goToNextBug(r) {
	const next = r.pendingBugs[0];
	if (!next) return false;
	S.selectedBugId = next.id;
	S.selectedBugRepo = next.repo || r.repo || null;
	S.view = 'bug';
	pushUrl();
	render();
	return true;
}

export function renderRepo() {
	const r = S.overview.repos.find((x) => x.repo === S.selectedRepo);
	if (!r) {
		$app.innerHTML = emptyState({
			icon: 'folder',
			title: 'Repo not found',
			sub: `“${S.selectedRepo || ''}” isn’t in the overview — it may have been removed, renamed, or never discovered.`,
			actionHtml: `<button class="btn primary" id="backBtn" aria-label="Return to queue">← <span class="btn-label">Queue</span></button>`,
		});
		document.getElementById('backBtn')?.addEventListener('click', () => {
			S.view = 'queue';
			pushUrl();
			render();
		});
		return;
	}
	// GROM-GR-68 slice 4: the shell stamps views/repo.html. Titles and
	// counts fill via textContent; rows + rail cards stay as already-escaped
	// string islands via fragFromHtml.
	const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
	if (!isViewReady('repo')) {
		$app.innerHTML = skeletonFor('repo');
		ensureView('repo')
			.then(() => {
				if (S.view === 'repo') render();
			})
			.catch((e) => {
				try {
					console.warn('[repo] view load failed', e);
				} catch {}
				$app.innerHTML = errorState({
					title: 'Failed to load repo view',
					sub: e?.message || 'unknown error',
					retryId: 'repoViewRetry',
				});
				document
					.getElementById('repoViewRetry')
					?.addEventListener('click', () => render());
			});
		return;
	}
	const viewFrag = clone('repo-view');
	const enabled = r.enabled !== false;
	const bugCount = r.pendingBugs.length;
	const openPRsOnly = (r.openPRs || [])
		.filter((pr) => String(pr.state).toUpperCase() === 'OPEN')
		.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
	const prCount = openPRsOnly.length;
	viewFrag.querySelector('[data-bind="title"]').textContent = r.repo;
	viewFrag.querySelector('[data-bind="sub"]').textContent =
		`· ${bugCount} bug${bugCount === 1 ? '' : 's'} · ${prCount} PR${prCount === 1 ? '' : 's'}`;
	{
		const slot = viewFrag.querySelector('[data-bind="createSlot"]');
		const d = document.createElement('div');
		d.id = 'createPrSlot';
		slot.replaceChildren(d);
	}
	// Pending bugs card
	viewFrag.querySelector('[data-bind="bugsHead"]').textContent =
		`Pending bugs · ${bugCount}`;
	let bugsHtml = '';
	if (!r.pendingBugs.length)
		bugsHtml += emptyState({
			icon: 'inbox',
			title: 'No pending bugs',
			compact: true,
		});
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
		bugsHtml += `<div class="queue-row${isLast ? ' is-last' : ''}" data-bug-row="${esc(b.id)}" data-bug-repo="${esc(r.repo)}"><div class="row-slide"><span class="${badgeCls}">${badgeLabel}</span><div class="queue-main"><div class="queue-title">${esc(b.title)}</div><div class="mono queue-sub">${esc(b.filePath || 'no file')} · fix/${esc(b.id.slice(0, 8))}</div></div><span class="queue-age">${fmtAge(b.createdAt)}</span><div class="row-action"><button class="btn btn--open-strong" data-bug-open="${esc(b.id)}">Open →</button></div></div></div>`;
	}
	viewFrag
		.querySelector('[data-bind="bugs"]')
		.replaceChildren(fragFromHtml(bugsHtml));
	// Open PRs card
	viewFrag.querySelector('[data-bind="prsHead"]').textContent =
		`Open PRs · ${openPRsOnly.length}`;
	let prsHtml = '';
	if (!openPRsOnly.length)
		prsHtml += emptyState({
			icon: 'git-branch',
			title: 'No open PRs',
			compact: true,
		});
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
		prsHtml += `<div class="pr-row${isConflict ? ' is-conflict' : ''}${isLast ? ' is-last' : ''}" data-pr-row="${esc(r.repo)}:${pr.number}"><div class="row-slide">${isConflict ? `<span class="conflict-dot"></span>` : ''}<span class="mono ${isConflict ? 'pr-num is-conflict' : 'pr-num'}">#${pr.number}</span><div class="pr-main"><div class="${isConflict ? 'pr-title is-conflict' : 'pr-title'} pr-title--clip">${esc(pr.title)}</div><div class="mono pr-sub">${esc(pr.headRefName || pr.branch || '')} ${pr.linkedBugId || pr.detailBugId ? '· ' + esc((pr.linkedBugId || pr.detailBugId).slice(0, 8)) : ''} · ${esc(updatedStr)}</div></div>${ciPill}<div class="pr-action-slot"><button class="btn btn--open-strong${isConflict ? ' is-conflict' : ''}" data-pr="${pr.number}" data-repo="${esc(r.repo)}">Review →</button></div></div></div>`;
	}
	viewFrag
		.querySelector('[data-bind="prs"]')
		.replaceChildren(fragFromHtml(prsHtml));
	// Right rail. `main X → X` reads like "already deployed, nothing to do",
	// and when the probe lands on main's own head it literally is the same
	// commit twice — collapse that case to "up to date" instead.
	const _mainSha = (r.mainSha || '').slice(0, 7);
	const _liveSha = (r.deployedSha || '').slice(0, 7);
	const mainIsLive = !!(
		_mainSha &&
		_liveSha &&
		(_mainSha.startsWith(_liveSha) || _liveSha.startsWith(_mainSha))
	);
	const deployLive = mainIsLive
		? 'up to date ' + icon('check', { size: 12 })
		: r.deployedSha
			? esc((r.deployedSha || '').slice(0, 7)) +
				` ${icon('check', { size: 12 })}`
			: r.lastRun?.ok
				? 'last run ' +
					new Date(r.lastRun.at).toLocaleDateString() +
					` ${icon('check', { size: 12 })}`
				: 'unknown';
	// Repo card
	viewFrag.querySelector('[data-bind="repoTitle"]').textContent = r.repo;
	viewFrag.querySelector('[data-bind="repoPath"]').textContent =
		r.path || 'no path';
	{
		const tgl = viewFrag.querySelector('[data-bind="enabledToggle"]');
		tgl.dataset.toggleEnabled = r.repo;
		tgl.checked = enabled;
		tgl.setAttribute('aria-label', `Enable ${r.repo}`);
	}
	// Deploy card (black)
	const mergeLabel = r.merge || 'squash';
	const envRows =
		Array.isArray(r.deployEnvironments) && r.deployEnvironments.length
			? r.deployEnvironments
					.map((e) => {
						const ref = deployTagHtml(r, e);
						const lr = r.lastRun?.byEnv?.[e];
						const live = ref
							? ref + ` ${icon('check', { size: 12 })}`
							: lr?.ok
								? 'ok ' +
									esc(fmtAge(lr.at)) +
									` ${icon('check', { size: 12 })}`
								: 'unknown';
						const cls = ref || lr?.ok ? ' is-live' : '';
						return `<label class="deploy-line deploy-envpick"><input type="checkbox" data-card-env="${esc(e)}" checked> <span class="mono">${esc(e)}</span><span class="mono deploy-live">${live}</span><span class="deploy-state${cls}">${ref || lr?.ok ? 'live' : 'unknown'}</span></label>`;
					})
					.join('')
			: '';
	viewFrag.querySelector('[data-bind="mergeLabel"]').textContent =
		`merge: ${mergeLabel}`;
	viewFrag.querySelector('[data-bind="mainSha"]').textContent =
		(r.mainSha || '').slice(0, 7) || '?';
	{
		const arrow = viewFrag.querySelector('[data-bind="deployArrow"]');
		if (arrow) arrow.textContent = mainIsLive ? '·' : '→';
	}
	viewFrag
		.querySelector('[data-bind="deployLive"]')
		.replaceChildren(
			fragFromHtml(
				`<span class="mono deploy-live">${deployLive}</span><span class="deploy-state${r.deployedSha || r.lastRun?.ok ? ' is-live' : ''}">${r.deployedSha || r.lastRun?.ok ? 'live' : 'unknown'}</span>`,
			),
		);
	{
		const er = viewFrag.querySelector('[data-bind="envRows"]');
		if (envRows) er.replaceChildren(fragFromHtml(envRows));
		else er.remove();
	}
	{
		const tagBtn = viewFrag.querySelector('[data-tag-open]');
		if (!r.path) {
			tagBtn.disabled = true;
			tagBtn.title = 'Tag a release (needs a local checkout)';
		}
	}
	// Next card
	{
		const nx = viewFrag.querySelector('#autoFixRepoBtn');
		if (!bugCount) {
			nx.classList.add('is-off');
			nx.disabled = true;
		}
	}
	$app.replaceChildren(viewFrag);
	try {
		const ms = performance.now() - t0;
		if (ms > 30) console.warn(`[repo] slow render ${Math.round(ms)}ms`);
	} catch {}
	document.getElementById('backBtn')?.addEventListener('click', () => {
		S.view = 'repos';
		pushUrl();
		render();
	});
	document.getElementById('repoConfigBtn')?.addEventListener('click', () => {
		S.view = 'config';
		S.configSection = 'repos';
		S.configRepo = r.repo;
		S.configTab = 'overview';
		pushUrl();
		render();
	});
	const copyPathBtn = document.getElementById('copyPathBtn');
	armCopyFeedback(copyPathBtn, { ariaLabel: 'Copy repo path' });
	copyPathBtn?.addEventListener('click', async () => {
		try {
			await navigator.clipboard.writeText(r.path || '');
			flashCopied(copyPathBtn);
		} catch {
			// clipboard denied — select the chip so keyboard copy
			// still works, instead of a focus-trapping dialog.
			const chip = document.getElementById('copyPathChip');
			try {
				const range = document.createRange();
				range.selectNodeContents(chip);
				const sel = window.getSelection();
				sel.removeAllRanges();
				sel.addRange(range);
			} catch {}
			showToast('Copy failed — path selected for manual copy');
		}
	});
	document
		.getElementById('deployBtn')
		?.addEventListener('click', () =>
			openDeployModal(r.repo, hasCardPicker ? cardEnvs() : null),
		);
	const cardEnvs = () =>
		[...document.querySelectorAll('[data-card-env]')]
			.filter((n) => n.checked)
			.map((n) => n.getAttribute('data-card-env'))
			.filter(Boolean);
	const hasCardPicker = !!document.querySelector('[data-card-env]');
	document
		.querySelector('.deploy-card-body')
		?.addEventListener('change', () => {
			const btn = document.getElementById('deployBtn');
			if (btn) btn.disabled = cardEnvs().length === 0;
		});
	attachQuickDeploy(document.getElementById('deployBtn'), r.repo, {
		enabled: !!r.deployConfigured,
		getEnvs: hasCardPicker ? cardEnvs : undefined,
	});
	document
		.querySelector('[data-tag-open]')
		?.addEventListener('click', (e) => {
			const btn = e.currentTarget;
			if (btn.disabled) return;
			const body = btn.closest('.deploy-card-body');
			if (!body) return;
			if (body.querySelector('[data-tag-form]')) {
				body.querySelector('[data-tag-name]')?.focus();
				return;
			}
			mountTagForm(body, {
				repo: r.repo,
				targetNoun: 'main',
				invoker: btn,
			});
		});
	bindTagKeys();
	if (r.path) prefetchTags(r.repo).catch(() => {});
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
			// disabled while empty, so this is belt-and-braces — toast,
			// never a focus-trapping alert.
			if (!goToNextBug(r)) showToast('No pending bugs in this repo');
		});
	}
	// enabled toggle (same path as the repos list)
	bindEnabledToggles($app);
	mountCreatePrSlot(S.selectedRepo, 'createPrSlot');
	mountMissingCard(S.selectedRepo);
}
