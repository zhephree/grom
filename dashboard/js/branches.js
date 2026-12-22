// branches.js — create-PR nudge banner + picker modal (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { esc, ansiToHtml, fmtAge, getRepoScmHost } from './utils.js';
import { skeletonFor } from './skeleton.js';
import { emptyState } from './empty-state.js';
import { showToast, updateChrome } from './chrome.js';
import { render } from './app.js';
import { load, seedCreatedPr, patchPrInOverview } from './overview-store.js';
import { trackBackgroundTask } from './tasks.js';
import { icon } from './icons.js';
import { pushUrl } from './router.js';
import {
	attachIssueAutocomplete,
	detachIssueAutocomplete,
} from './issue-autocomplete.js';
import {
	openDrawer,
	closeDrawer,
	modalHeaderHtml,
	isCreateFormDirty,
} from './modal-drawer.js';

export async function ensureBranches(repo, opts = {}) {
	const force = !!opts.force;
	const now = Date.now();
	const cached = window._branchesCache.get(repo);
	if (!force && cached && now - cached.at < 60000) return cached.data;
	if (window._branchesInflight.has(repo))
		return window._branchesInflight.get(repo);
	const startedAt = Date.now();
	const p = (async () => {
		try {
			const r = await fetch(`/api/repos/${repo}/branches`);
			const j = await r.json().catch(() => ({}));
			if (!r.ok)
				throw new Error(
					j.error || 'branch list failed (' + r.status + ')',
				);
			const data = {
				repo,
				defaultBranch: j.defaultBranch || 'main',
				defaultBranchSource: j.defaultBranchSource || 'fallback',
				branches: j.branches || [],
				openPrBranches: j.openPrBranches || [],
				openPrMap: j.openPrMap || {},
				prsIncomplete: !!(j.prsIncomplete || j.timings?.prsRaced),
				source: j.source || 'api',
				// false only when the fetch itself failed; a raced fetch still
				// reflects the last good refs, so `pushed` stays usable
				fetchOk: j.fetchOk === true,
				warning: j.warning || null,
				timings: j.timings || null,
				scm: j.scm || getRepoScmHost(repo).scm,
			};
			// a newer optimistic write (e.g. just-created PR) may have landed while
			// this fetch was in flight — don't let stale pre-create data win.
			const cur = window._branchesCache.get(repo);
			if (cur && cur.at > startedAt) return cur.data;
			window._branchesCache.set(repo, { at: Date.now(), data });
			return data;
		} catch (e) {
			// offline / fetch fail: modal still opens with manual entry, banner stays hidden
			if (cached) return cached.data;
			return {
				repo,
				defaultBranch: 'main',
				defaultBranchSource: 'fallback',
				branches: [],
				openPrBranches: [],
				prsIncomplete: true,
				source: 'api',
				fetchOk: false,
				warning: String(e.message || e).slice(0, 300),
				timings: null,
				scm: getRepoScmHost(repo).scm,
				_error: String(e.message || e),
			};
		} finally {
			window._branchesInflight.delete(repo);
		}
	})();
	window._branchesInflight.set(repo, p);
	return p;
}
// Optimistic post-create mark: the next GET may still race listPRs (3.5s
// budget → hasOpenPr:false) or serve a stale 60s entry, either of which
// re-nudges for the branch that just got its PR. Mark it locally now; the
// next force refresh converges with the server.
export function markBranchHasOpenPr(repo, branchName) {
	if (!branchName) return;
	window._branchesInflight.delete(repo);
	const cached = window._branchesCache.get(repo);
	if (!cached?.data) {
		window._branchesCache.delete(repo);
		return;
	}
	const data = cached.data;
	const branches = (data.branches || []).map((b) =>
		b.name === branchName ? { ...b, hasOpenPr: true } : b,
	);
	const openPrBranches = Array.from(
		new Set([...(data.openPrBranches || []), branchName]),
	);
	const openPrMap = { ...(data.openPrMap || {}) };
	if (!openPrMap[branchName])
		openPrMap[branchName] = { number: null, url: null };
	window._branchesCache.set(repo, {
		at: Date.now(),
		data: {
			...data,
			branches,
			openPrBranches,
			openPrMap,
			prsIncomplete: false,
		},
	});
}
export function branchHasMergedPr(repo, branchName, branch) {
	// A branch whose PR already merged must not be nudged again — unless it
	// has new commits since the merge. Git can't tell us about squash merges
	// (tip stays intact, so isAhead still reads true) — only PR state knows.
	// But a branch that was merged and then had new commits pushed (e.g.
	// fix/pr-push-state: PR #185 merged at 13:54, new commit at 16:06, now
	// 2 ahead) should be nudged again. Check branch.lastCommitAt vs PR's
	// updatedAt/mergedAt; if branch is newer than the merge, don't suppress.
	// The branches endpoint already computes hasMergedPr with that guard from
	// a fresh PR list (100 recent, not overview's 30) — trust it first so a
	// just-merged PR doesn't re-nudge while overview catches up.
	if (branch?.hasMergedPr) return true;
	// Overview's openPRs is "all open + recent 30", so a just-merged PR is
	// in there. Absence of evidence suppresses nothing.
	try {
		const r = S.overview?.repos?.find((x) => x.repo === repo);
		const pr = (r?.openPRs || []).find(
			(p) =>
				(p.headRefName || p.branch || p.source_branch) === branchName &&
				String(p.state || 'OPEN').toUpperCase() === 'MERGED',
		);
		if (!pr) return false;
		// If branch has a newer commit than the PR's merge time, it has new
		// work since the merge — don't suppress the nudge.
		if (branch && branch.lastCommitAt) {
			const prTime = Date.parse(
				pr.updatedAt || pr.mergedAt || pr.closedAt || '',
			);
			if (
				prTime &&
				Number.isFinite(prTime) &&
				branch.lastCommitAt * 1000 > prTime + 60000
			) {
				return false;
			}
		}
		return true;
	} catch {
		return false;
	}
}
export function stackedChildPrs(repo, branchName, excludePr = null) {
	if (!repo || !branchName) return [];
	try {
		const r = S.overview?.repos?.find((x) => x.repo === repo);
		return (r?.openPRs || []).filter(
			(p) =>
				p &&
				String(p.state || 'OPEN').toUpperCase() === 'OPEN' &&
				(excludePr == null || String(p.number) !== String(excludePr)) &&
				String(p.baseRefName || p.base || p.target_branch || '') ===
					branchName,
		);
	} catch {
		return [];
	}
}
export function stackedChildPrText(branchName, children) {
	const n = children?.length || 0;
	if (!n) return '';
	const refs = children
		.slice(0, 4)
		.map(
			(c) =>
				`#${c.number ?? '?'}${c.title ? ` ${String(c.title).slice(0, 60)}` : ''}`,
		)
		.join(', ');
	const more = n > 4 ? ` +${n - 4} more` : '';
	return `Deleting ${branchName} will close ${n === 1 ? '1 open PR' : `${n} open PRs`} based on it: ${refs}${more}`;
}

export function pickBannerCandidate(data) {
	if (!data || !Array.isArray(data.branches) || !data.branches.length)
		return null;
	// PR state unknown (listPRs raced/failed) — never nudge rather than risk
	// suggesting a branch that already has a PR.
	if (data.prsIncomplete) return null;
	const nowSec = Date.now() / 1000;
	const dayAgo = nowSec - 24 * 3600;
	const cands = (data.branches || []).filter(
		(b) =>
			b.name !== data.defaultBranch &&
			!b.hasOpenPr &&
			!branchHasMergedPr(data.repo, b.name, b) &&
			// scan/autofix branches (fix/scan-*) are machine-managed by the
			// scan loop, which opens their PRs itself — nudging a human to
			// PR one duplicates that flow
			!String(b.name || '').includes('scan-') &&
			// an unpushed branch can't be PR'd at all — nudging for one just
			// leads to the modal's push warning. Only trust the flag when the
			// fetch behind it succeeded.
			!(data.fetchOk && b.pushed === false) &&
			(b.lastCommitAt || 0) > dayAgo &&
			b.aheadOfBase === true,
	);
	if (!cands.length) return null;
	cands.sort((a, b) => (b.lastCommitAt || 0) - (a.lastCommitAt || 0));
	return cands[0];
}
export function createPrBannerHtml(repo, data) {
	const cand = pickBannerCandidate(data);
	if (!cand)
		return `<div class="create-pr-banner create-pr-banner--plain"><span class="create-pr-banner__meta mono">${esc(data.defaultBranch)} · ${esc(String((data.branches || []).length))} branches</span>${data.warning ? `<span class="create-pr-banner__warn">${esc(data.warning.slice(0, 160))}</span>` : ''}<button class="btn" data-create-pr-all="${esc(repo)}">${icon('plus', { size: 12 })} New PR</button></div>`;
	return `<div class="create-pr-banner"><span class="create-pr-banner__dot"></span><span class="create-pr-banner__text">Recent push to <strong class="mono">${esc(cand.name)}</strong> · Create PR → <strong class="mono">${esc(data.defaultBranch)}</strong></span><button class="btn primary btn--create-pr" data-create-pr="${esc(repo)}" data-preselect="${esc(cand.name)}">Create PR</button><button class="btn" data-create-pr-all="${esc(repo)}">All branches…</button></div>`;
}
function createPrSlotHtml(repo, data) {
	if (data._error && !(data.branches || []).length)
		return `<div class="create-pr-banner create-pr-banner--plain"><span class="create-pr-banner__warn">${esc((data.warning || 'branch list unavailable').slice(0, 160))}</span><button class="btn" data-create-pr-all="${esc(repo)}">${icon('plus', { size: 12 })} New PR</button></div>`;
	return createPrBannerHtml(repo, data);
}

function bindCreatePrButtons(slot, repo) {
	slot.querySelector('[data-create-pr]')?.addEventListener(
		'click',
		async (e) => {
			const pre = e.currentTarget.dataset.preselect || null;
			const fresh = await ensureBranches(repo);
			openCreatePrModal(repo, fresh, pre);
		},
	);
	slot.querySelector('[data-create-pr-all]')?.addEventListener(
		'click',
		async () => {
			const fresh = await ensureBranches(repo);
			openCreatePrModal(repo, fresh, null);
		},
	);
}

function paintCreatePrSlot(slot, repo, data) {
	slot.innerHTML = createPrSlotHtml(repo, data);
	bindCreatePrButtons(slot, repo);
}

export function mountCreatePrSlot(repo, slotId) {
	const slot = document.getElementById(slotId);
	if (!slot) return;
	slot.innerHTML = `<div class="create-pr-banner is-loading"><span class="spinner spinner--sm"></span><span class="meta">Checking branches…</span><button class="btn" data-create-pr-all="${esc(repo)}">${icon('plus', { size: 12 })} New PR</button></div>`;
	bindCreatePrButtons(slot, repo);
	ensureBranches(repo).then((data) => {
		if (document.getElementById(slotId) !== slot) return;
		paintCreatePrSlot(slot, repo, data);
	});
}

// The 60s branch cache plus a patch-only auto tick meant a push made while Grom
// was unfocused never reached the nudge. Force one fetch and repaint only the
// slot — a full render would drop scroll position and the row drag anchor.
export async function refreshCreatePrBanner(repo, slotId = 'createPrSlot') {
	const slot = document.getElementById(slotId);
	if (!slot || !repo) return;
	const before = slot.innerHTML;
	const data = await ensureBranches(repo, { force: true });
	if (document.getElementById(slotId) !== slot) return;
	if (createPrSlotHtml(repo, data) === before) return;
	paintCreatePrSlot(slot, repo, data);
}
// The Create PR modal is opened by toggling classes on the shared #modal
// shell, so keyboard / screen-reader focus stays behind on the trigger
// button unless we move it. Stash the opener here (window-scoped like
// _branchesCache so the generic backdrop/Escape closers in app.js can
// reach it without a static import cycle) and give it back on close.
function closeCreatePrModal() {
	const m = document.getElementById('modal');
	if (m) {
		m.classList.remove('is-drawer');
		m.classList.remove('open');
	}
	if (window._createPrTrap) {
		document.removeEventListener('keydown', window._createPrTrap, true);
		window._createPrTrap = null;
	}
	const prev = window._createPrPrevFocus || null;
	window._createPrPrevFocus = null;
	if (prev && document.contains(prev)) {
		try {
			prev.focus();
		} catch {}
	}
}
export function openCreatePrModal(repo, data, preselectHead) {
	const needsRepoPicker = !repo;
	let currentRepoHolder = repo || '';
	// keep original repo param mutable for test compatibility - we will reassign repo on picker change
	if (needsRepoPicker && !data) {
		data = {
			branches: [],
			defaultBranch: 'main',
			openPrBranches: [],
			openPrMap: {},
			prsIncomplete: false,
			source: 'api',
			fetchOk: false,
			warning: null,
			timings: null,
			scm: 'github',
		};
	}
	data = data || {
		branches: [],
		defaultBranch: 'main',
		openPrBranches: [],
		openPrMap: {},
	};
	const branches = (data.branches || [])
		.slice()
		.sort((a, b) => (b.lastCommitAt || 0) - (a.lastCommitAt || 0));
	const fresh = branches.filter((b) => !b.hasOpenPr);
	const withPr = branches.filter((b) => b.hasOpenPr);
	let scm = (data.scm || getRepoScmHost(repo).scm || 'github').toLowerCase();
	const isBitbucket = scm === 'bitbucket';
	let def = data.defaultBranch || 'main';
	const opt = (b, sel, dis) =>
		`<option value="${esc(b.name)}"${sel ? ' selected' : ''}${dis ? ' disabled' : ''}>${esc(b.displayName || b.name)}${b.lastCommitAt ? ' · ' + fmtAge((b.lastCommitAt || 0) * 1000) : ''}</option>`;
	// recent-first, capped so the group scans; overflow stays reachable
	// alphabetically instead of burying the picker in 20+ recency rows.
	// already-PR heads stay visible but unpickable — selecting one is a
	// guaranteed duplicate, so don't offer it as a choice.
	const buildHeadOpts = (fr, wp, sel) => {
		const recent = fr.slice(0, 8);
		const rest = fr.slice(8).sort((a, b) => a.name.localeCompare(b.name));
		return (
			`<optgroup label="Recent branches">${recent.map((b) => opt(b, (sel || '') === b.name)).join('') || '<option value="" disabled>No recent branches</option>'}</optgroup>` +
			(rest.length
				? `<optgroup label="More branches (A–Z)">${rest.map((b) => opt(b, (sel || '') === b.name)).join('')}</optgroup>`
				: '') +
			`<optgroup label="Already has a PR">${wp.map((b) => opt(b, (sel || '') === b.name, true)).join('') || '<option value="" disabled>none</option>'}</optgroup>`
		);
	};
	const headOpts = buildHeadOpts(fresh, withPr, preselectHead);
	// base defaults to the real default branch; capped like head so a
	// 50-branch repo stays a picker, not a scroll
	const buildBaseOpts = (all, sel) => {
		const recent = all.slice(0, 8);
		const rest = all.slice(8).sort((a, b) => a.name.localeCompare(b.name));
		return (
			`<optgroup label="Recent branches">${recent.map((b) => opt(b, (sel || '') === b.name)).join('')}</optgroup>` +
			(rest.length
				? `<optgroup label="More branches (A–Z)">${rest.map((b) => opt(b, (sel || '') === b.name)).join('')}</optgroup>`
				: '')
		);
	};
	const baseOpts = buildBaseOpts(branches, def);
	let repoPickerHtml = '';
	if (needsRepoPicker) {
		const repos = (S.overview?.repos || []).map((r) => r.repo).sort();
		const repoOpts = repos
			.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`)
			.join('');
		repoPickerHtml = `<label class="filter-label" for="createPrRepo">Repo</label><select id="createPrRepo" class="filter-select" aria-label="Repository"><option value="">Select repo…</option>${repoOpts}</select>${!repo ? '<div class="meta">Pick a repo to list its branches</div>' : ''}`;
	}
	const box = document.getElementById('modalBox');
	const headerTitle = needsRepoPicker ? 'New PR' : `New PR in ${repo}`;
	const headerSub = `Provider: ${scm}`;
	box.innerHTML =
		`<div class="modal-pad create-pr-modal__form" role="dialog" aria-modal="true" aria-label="${esc(headerTitle)}">${modalHeaderHtml(headerTitle, headerSub)}${data.warning ? `<div class="meta"><span class="create-pr-banner__warn">${esc(String(data.warning).slice(0, 160))}</span></div>` : ''}` +
		`<div class="modal-stack">${repoPickerHtml}<div id="createPrRepoGated" class="create-pr-gated${needsRepoPicker && !repo ? ' is-hidden' : ''}"><label class="filter-label" for="createPrHead">Compare from (head)</label><select id="createPrHead" class="filter-select" aria-label="Compare from (head)">${headOpts}</select>` +
		`<label class="filter-label" for="createPrBase">Compare into (base)</label><select id="createPrBase" class="filter-select" aria-label="Compare into (base)">${baseOpts}</select>` +
		`<details class="create-pr-preview is-hidden" id="createPrPreview"><summary class="meta" aria-expanded="false"><span class="create-pr-preview__chev" aria-hidden="true">${icon('chevron-down', { size: 12 })}</span><span>What will this contain?</span><span class="mono" id="createPrPreviewCount" aria-live="polite"></span></summary><div class="meta create-pr-preview__body" id="createPrPreviewBody" aria-live="polite"></div></details>` +
		`<div id="createPrWarn" role="alert" class="create-pr-warn is-hidden"></div>` +
		`<div class="pr-gen-row"><label class="filter-label" for="createPrTitle">Title (required)</label><button class="btn btn--slim pr-gen" id="prGenBtn" aria-describedby="prGenHint">${icon('sparkles')} Generate</button></div><div class="field-hint" id="prGenHint">Drafts from the head-to-base diff; up to ~2 min on cold start; editable after.</div><input id="createPrTitle" class="filter-input" placeholder="Short, imperative — e.g. fix queue sort" maxlength="240" aria-describedby="createPrTitleHint"><div class="field-hint" id="createPrTitleHint">Imperative, under 72 chars — becomes the squash-merge subject. <span class="mono" id="createPrTitleCount" aria-live="polite"></span></div>` +
		`<label class="filter-label" for="createPrBody">Description (markdown, optional)</label><textarea id="createPrBody" class="config-input pr-action-text"></textarea>` +
		`<div class="pr-gen-note meta is-hidden" id="prGenNote"></div>` +
		(isBitbucket
			? `<div class="meta">draft not supported on this host</div>`
			: `<label class="modal-check"><input type="checkbox" id="createPrDraft"> Draft</label><div class="field-hint">Reviewers cannot merge until you mark the PR ready.</div>`) +
		`</div></div><div class="modal-row modal-row--spaced"><button class="btn is-parked" id="createPrPush">Push branch</button><button class="btn" id="createPrCancel">Cancel</button><button class="btn primary" id="createPrDo" disabled>Create PR</button></div></div>`;
	const _modalPr = document.getElementById('modal');
	try {
		window._createPrPrevFocus = document.activeElement || null;
	} catch {
		window._createPrPrevFocus = null;
	}
	_modalPr.classList.add('is-drawer');
	_modalPr.classList.add('open');
	const headSel = document.getElementById('createPrHead');
	const baseSel = document.getElementById('createPrBase');
	const repoSel = document.getElementById('createPrRepo');
	if (needsRepoPicker) {
		if (headSel) headSel.disabled = true;
		if (baseSel) baseSel.disabled = true;
	}
	// default head to the newest branch that isn't the base — otherwise the
	// modal opens with head == base and both Generate + prefetch stay dead.
	if (headSel && baseSel && !preselectHead && !needsRepoPicker) {
		const baseVal = baseSel.value || def;
		const better = fresh.map((b) => b.name).find((n) => n && n !== baseVal);
		if (better && headSel.value === baseVal) headSel.value = better;
	}
	const titleEl = document.getElementById('createPrTitle');
	const doBtn = document.getElementById('createPrDo');
	const bodyElPr = document.getElementById('createPrBody');
	if (bodyElPr) attachIssueAutocomplete(bodyElPr, repo || '');
	if (needsRepoPicker && repoSel) {
		repoSel.addEventListener('change', async () => {
			const newRepo = repoSel.value || '';
			repo = newRepo;
			currentRepoHolder = newRepo;
			if (!newRepo) {
				if (headSel) {
					headSel.innerHTML =
						'<option value="" disabled>Select repo first</option>';
					headSel.disabled = true;
				}
				if (baseSel) {
					baseSel.innerHTML =
						'<option value="" disabled>Select repo first</option>';
					baseSel.disabled = true;
				}
				document
					.getElementById('createPrRepoGated')
					?.classList.add('is-hidden');
				if (bodyElPr) {
					detachIssueAutocomplete(bodyElPr);
					attachIssueAutocomplete(bodyElPr, '');
				}
				refreshWarningAndGen();
				return;
			}
			document
				.getElementById('createPrRepoGated')
				?.classList.remove('is-hidden');
			if (headSel) headSel.disabled = true;
			if (baseSel) baseSel.disabled = true;
			if (headSel)
				headSel.innerHTML = '<option>Loading branches…</option>';
			if (baseSel) baseSel.innerHTML = '<option>Loading…</option>';
			try {
				const freshData = await ensureBranches(newRepo);
				data = freshData;
				const br = (freshData.branches || [])
					.slice()
					.sort(
						(a, b) => (b.lastCommitAt || 0) - (a.lastCommitAt || 0),
					);
				const fr = br.filter((b) => !b.hasOpenPr);
				const wp = br.filter((b) => b.hasOpenPr);
				const newScm = (
					freshData.scm ||
					getRepoScmHost(newRepo).scm ||
					'github'
				).toLowerCase();
				// update outer vars used by warning/gen/create
				scm = newScm;
				def = freshData.defaultBranch || 'main';
				const newHeadOpts = buildHeadOpts(fr, wp, '');
				const newBaseOpts = buildBaseOpts(br, def);
				if (headSel) {
					headSel.innerHTML = newHeadOpts;
					headSel.disabled = false;
				}
				if (baseSel) {
					baseSel.innerHTML = newBaseOpts;
					baseSel.disabled = false;
				}
				const baseVal2 = baseSel.value || def;
				const better2 = fr
					.map((b) => b.name)
					.find((n) => n && n !== baseVal2);
				if (better2 && headSel) headSel.value = better2;
				if (bodyElPr) {
					detachIssueAutocomplete(bodyElPr);
					attachIssueAutocomplete(bodyElPr, newRepo);
				}
				const pill = box.querySelector('.modal-provider-pill');
				if (pill) pill.textContent = `Provider: ${newScm}`;
			} catch (e) {
				if (headSel)
					headSel.innerHTML = `<option value="" disabled>Failed to load branches</option>`;
				showToast(e.message || String(e));
			}
			refreshWarningAndGen();
			schedulePreview();
		});
	}
	titleEl.addEventListener('input', () => {
		refreshWarningAndGen();
	});
	// ✨ Generate — one-shot agent draft, fields stay editable before Create
	const genBtn = document.getElementById('prGenBtn');
	const genNote = document.getElementById('prGenNote');
	// inline base/head warning — same-branch, open PR, merged PR, or no diff.
	// Error blocks Create; warning/info is advisory (server 400/409 is source of truth).
	const updateCreatePrWarning = () => {
		const warnEl = document.getElementById('createPrWarn');
		if (!warnEl) return 'ok';
		if (needsRepoPicker && !repo) {
			warnEl.className = `create-pr-warn is-error`;
			warnEl.textContent = 'Select a repo';
			return 'error';
		}
		const h = document.getElementById('createPrHead')?.value || '';
		const b = document.getElementById('createPrBase')?.value || '';
		const set = (kind, text) => {
			// live-region discipline: assertive only for blocking errors;
			// advisory/ready states use the polite channel so title
			// keystrokes don't shout, and identical refreshes keep the
			// DOM (and focus, e.g. sitting on Retry) intact
			const key = kind + '\u0000' + text;
			if (warnEl.dataset.warnKey === key) return kind;
			warnEl.dataset.warnKey = key;
			warnEl.setAttribute('role', kind === 'error' ? 'alert' : 'status');
			warnEl.className = `create-pr-warn${kind === 'ok' ? ' is-hidden' : ` is-${kind}`}`;
			warnEl.textContent = kind === 'ok' ? '' : text;
			return kind;
		};
		if (!h || !b) return set('ready', 'Pick a head and base to compare.');
		if (h === b)
			return set(
				'error',
				'Head and base are the same branch — pick a different branch.',
			);
		const meta = (data.branches || []).find((x) => x.name === h);
		// unpushed blocks creation: the error text stays in the live region
		// while the push control lives in the action row (stable node, no
		// live-region rewrites, focus survives refreshes)
		if (data.fetchOk && meta && meta.pushed === false) {
			pushBranchName = h;
			return set(
				'error',
				`${h} exists locally but isn't on the remote — push it to open a PR.`,
			);
		}
		const openInfo = (data.openPrMap || {})[h];
		if (openInfo || (data.openPrBranches || []).includes(h)) {
			const ref = openInfo?.number ? `PR #${openInfo.number}` : 'a PR';
			return set(
				'error',
				`A PR already exists for ${h} (${ref}) — creating again will be a duplicate.`,
			);
		}
		if (branchHasMergedPr(repo, h, meta))
			return set(
				'warn',
				`${h} already has a merged PR — creating again will likely come up empty.`,
			);
		if (meta && meta.aheadOfBase === false)
			return set(
				'error',
				`${h} has no commits ahead of ${b} — nothing to compare (already merged or no changes).`,
			);
		if (data.prsIncomplete) {
			const kind = set(
				'info',
				'PR state unknown (list timed out) — cannot verify whether a PR already exists.',
			);
			const warnEl2 = document.getElementById('createPrWarn');
			if (warnEl2 && !warnEl2.querySelector('[data-retry-branches]')) {
				const retry = document.createElement('button');
				retry.type = 'button';
				retry.className = 'btn btn--slim';
				retry.dataset.retryBranches = '1';
				retry.textContent = 'Retry branch check';
				retry.addEventListener('click', async () => {
					retry.disabled = true;
					try {
						data = await ensureBranches(repo, { force: true });
					} catch {}
					retry.disabled = false;
					refreshWarningAndGen();
					schedulePreview();
				});
				warnEl2.appendChild(retry);
			}
			return kind;
		}
		if (!titleEl || !titleEl.value.trim())
			return set('ready', 'Add a title to create.');
		return set('ok');
	};
	const refreshGenBtn = () => {
		const h = document.getElementById('createPrHead')?.value || '';
		const b = document.getElementById('createPrBase')?.value || '';
		if (genBtn) genBtn.disabled = !h || !b || h === b;
	};
	// blocking unpushed head, if any — read by the action-row push button
	let pushBranchName = '';
	let pushInFlight = false;
	const refreshWarningAndGen = () => {
		pushBranchName = '';
		const h = document.getElementById('createPrHead')?.value || '';
		const b = document.getElementById('createPrBase')?.value || '';
		refreshGenBtn();
		const state = updateCreatePrWarning();
		if (doBtn) {
			// enabled-with-explanation: only hard errors — and the
			// no-selection state, which cannot succeed — disable Create.
			// A missing title keeps it enabled with an explainer on click.
			if (state === 'error' || !h || !b) doBtn.disabled = true;
			else doBtn.disabled = false;
		}
		// live n/72 counter — the hint teaches the convention, the count
		// enforces what we teach (maxlength stays 240, GitHub-side)
		const countEl = document.getElementById('createPrTitleCount');
		if (countEl) {
			const len = titleEl ? titleEl.value.length : 0;
			const over = len - 72;
			// the overage in words, not just amber: color-blind and
			// screen-reader users get the same signal the color gives
			countEl.textContent =
				over > 0 ? `${len}/72 — ${over} over` : `${len}/72`;
			countEl.classList.toggle('is-over', over > 0);
		}
		if (genBtn && h && b && state === 'error') genBtn.disabled = true;
		// push slot stays reserved in the action row: visibility (never
		// display) toggling, so Cancel/Create never shift when Push mounts
		// or leaves. visibility:hidden still drops it from tab order + AT.
		// mid-push refreshes leave it alone (still disabled, still pushing).
		const pushBtn = document.getElementById('createPrPush');
		if (pushBtn && !pushInFlight) {
			const show = state === 'error' && !!pushBranchName;
			pushBtn.classList.toggle('is-parked', !show);
			pushBtn.disabled = false;
			if (show) {
				const label = `Push ${pushBranchName}`;
				pushBtn.textContent =
					label.length > 40 ? label.slice(0, 39) + '…' : label;
				pushBtn.setAttribute('aria-label', label);
				pushBtn.setAttribute('aria-describedby', 'createPrWarn');
			} else pushBtn.removeAttribute('aria-describedby');
		}
	};
	// minimal pre-create preview: commit count + first 5 subjects + stat
	// summary, collapsed by default. Reuses the generate prefetch call so
	// rapid select scrubbing costs one debounced request, not N.
	let previewTimer = 0;
	let previewSeq = 0;
	const setPreviewCount = (text) => {
		const count = document.getElementById('createPrPreviewCount');
		if (count) count.textContent = text || '';
	};
	// loading skeleton: hold the box open with a status row so the form
	// never strobes, and keep the count on the collapsed summary so the
	// decision moment informs even before opening
	const renderPreviewLoading = () => {
		const box = document.getElementById('createPrPreview');
		const body = document.getElementById('createPrPreviewBody');
		if (!box || !body) return;
		box.classList.remove('is-hidden');
		body.innerHTML = skeletonFor('inline');
		setPreviewCount(' — checking…');
	};
	const renderPreview = (preview) => {
		const box = document.getElementById('createPrPreview');
		const body = document.getElementById('createPrPreviewBody');
		if (!box || !body) return;
		const subjects = preview?.subjects || [];
		const statLines = preview?.statLines || [];
		if (!subjects.length && !statLines.length && !preview?.statSummary) {
			if (preview && typeof preview.count === 'number') {
				// successful fetch, nothing ahead — say so instead of hiding,
				// so empty-diff and fetch-fail never look identical
				box.classList.remove('is-hidden');
				body.innerHTML = emptyState({
					title: 'No commits ahead of base.',
					compact: true,
				});
				setPreviewCount(
					typeof preview.count === 'number'
						? ` — ${preview.count} commit${preview.count === 1 ? '' : 's'}`
						: '',
				);
				return;
			}
			box.classList.add('is-hidden');
			body.textContent = '';
			setPreviewCount('');
			return;
		}
		box.classList.remove('is-hidden');
		body.textContent = '';
		const sub = subjects.slice(0, 5);
		// honest counts: the collapsed summary counts every file, even the
		// ones below the display cap — a 20-file diff never reports "5 files"
		const files = statLines.slice(0, Math.max(0, 8 - sub.length));
		setPreviewCount(
			` — ${preview.count} commit${preview.count === 1 ? '' : 's'}` +
				(statLines.length
					? `, ${statLines.length} file${statLines.length === 1 ? '' : 's'}`
					: ''),
		);
		// one heading + one list per taxonomy: headings navigate as
		// headings, items count as items, and no cascade fight decides
		// the indent — the sublist carries it, headers stay flush
		const addGroup = (label, items, stat) => {
			if (!items.length) return;
			const head = document.createElement('div');
			head.className = 'create-pr-preview__group';
			head.setAttribute('role', 'heading');
			head.setAttribute('aria-level', '4');
			head.textContent = label;
			body.appendChild(head);
			const list = document.createElement('ul');
			for (const s of items) {
				const line = document.createElement('li');
				if (stat) appendStatText(line, s, false);
				else {
					line.className = 'mono';
					line.textContent = s;
				}
				list.appendChild(line);
			}
			body.appendChild(list);
		};
		addGroup('Commits', sub, false);
		addGroup('Files', files, true);
		if (preview.statSummary) {
			const stat = document.createElement('div');
			appendStatText(stat, preview.statSummary, false);
			body.appendChild(stat);
		}
	};
	// stat text with terminal-style runs: only the trailing graph block
	// ("... | 12 +++---") and parenthesized count marks ("insertions(+)")
	// take the marker palette. A '-' inside a filename is prose, not a
	// deletion — coloring it red lies about the diff.
	const STAT_RUN = /(\([+-]+\))|([+-]+(?=\s*$))/g;
	const appendStatText = (parent, text, mono) => {
		STAT_RUN.lastIndex = 0;
		let at = 0;
		let m;
		const pushText = (s) => {
			if (!s) return;
			const node = document.createElement('span');
			node.textContent = s;
			if (mono) node.classList.add('mono');
			parent.appendChild(node);
		};
		const pushRun = (run) => {
			for (const ch of run) {
				const span = document.createElement('span');
				span.className =
					ch === '+'
						? 'create-pr-preview__add'
						: 'create-pr-preview__del';
				if (mono) span.classList.add('mono');
				span.textContent = ch;
				parent.appendChild(span);
			}
		};
		const src = String(text || '');
		while ((m = STAT_RUN.exec(src))) {
			pushText(src.slice(at, m.index));
			const run = m[1] ? m[1].slice(1, -1) : m[2];
			if (m[1]) pushText('(');
			pushRun(run);
			if (m[1]) pushText(')');
			at = m.index + m[0].length;
		}
		pushText(src.slice(at));
	};
	const schedulePreview = () => {
		if (previewTimer) clearTimeout(previewTimer);
		previewTimer = setTimeout(async () => {
			const seq = ++previewSeq;
			const h = document.getElementById('createPrHead')?.value || '';
			const b = document.getElementById('createPrBase')?.value || '';
			if (!repo || !h || !b || h === b) {
				renderPreview(null);
				return;
			}
			// known-error states 400 on the server — skip the fetch and
			// clear any stale preview from the previous branch now
			const meta = (data.branches || []).find((x) => x.name === h);
			const dup =
				(data.openPrMap || {})[h] ||
				(data.openPrBranches || []).includes(h);
			if (
				(data.fetchOk && meta && meta.pushed === false) ||
				dup ||
				(meta && meta.aheadOfBase === false)
			) {
				renderPreview(null);
				return;
			}
			renderPreviewLoading();
			try {
				const r = await fetch('/api/prs/generate', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({
						repo,
						head: h,
						base: b,
						prefetch: true,
					}),
				});
				const j = await r.json().catch(() => ({}));
				// superseded run: a newer head/base selection started since —
				// rendering here would preview the wrong branch under this one
				if (seq !== previewSeq) return;
				renderPreview(j?.preview || null);
			} catch {
				if (seq !== previewSeq) return;
				renderPreview(null);
			}
		}, 300);
	};
	const pushBranchFromModal = async (h) => {
		if (!h || pushInFlight) return;
		pushInFlight = true;
		const btn = document.getElementById('createPrPush');
		if (btn) {
			btn.disabled = true;
			btn.textContent = 'Pushing…';
		}
		try {
			const r = await fetch(`/api/repos/${repo}/push`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ branch: h }),
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok)
				throw new Error(j.error || 'push failed (' + r.status + ')');
			// it landed — optimistically mark pushed so the warning clears
			// immediately, then force a fresh branch list to converge
			// aheadOfBase/pushed (the old aheadOfBase was stale and diverged
			// branches were incorrectly flagged as "no commits ahead").
			const mark = (d) => {
				const b = (d?.branches || []).find((x) => x.name === h);
				if (b) {
					b.pushed = true;
					// don't trust the stale aheadOfBase — force a refetch to
					// recompute it against fresh origin/<base>
					b.aheadOfBase = undefined;
				}
			};
			mark(data);
			mark(window._branchesCache?.get(repo)?.data);
			showToast(`${h} pushed to origin`, 2500);
			refreshWarningAndGen();
			try {
				const fresh = await ensureBranches(repo, { force: true });
				// converge the modal's closure copy with the server's fresh
				// truth (pushed true + recomputed aheadOfBase)
				const freshBranch = (fresh.branches || []).find(
					(x) => x.name === h,
				);
				const localBranch = (data.branches || []).find(
					(x) => x.name === h,
				);
				if (freshBranch && localBranch) {
					localBranch.pushed = freshBranch.pushed;
					localBranch.aheadOfBase = freshBranch.aheadOfBase;
					localBranch.hasOpenPr = freshBranch.hasOpenPr;
				}
				// keep the closure's top-level fields in sync too
				data.fetchOk = fresh.fetchOk;
				data.prsIncomplete = fresh.prsIncomplete;
				data.openPrBranches = fresh.openPrBranches;
				data.openPrMap = fresh.openPrMap;
				refreshWarningAndGen();
			} catch {}
			pushInFlight = false;
			refreshWarningAndGen();
			return;
		} catch (e) {
			pushInFlight = false;
			const msg = String(e.message || e).slice(0, 300);
			openDrawer(ansiToHtml('Push failed: ' + msg), { log: true });
			showToast(`Push failed: ${msg.slice(0, 160)}`, 4000);
			const btn = document.getElementById('createPrPush');
			if (btn) {
				btn.disabled = false;
				btn.textContent = `Push ${h}`;
			}
		}
	};
	document.getElementById('createPrPush')?.addEventListener('click', () => {
		pushBranchFromModal(pushBranchName);
	});
	document.getElementById('createPrHead')?.addEventListener('change', () => {
		refreshWarningAndGen();
		schedulePreview();
	});
	document.getElementById('createPrBase')?.addEventListener('change', () => {
		refreshWarningAndGen();
		schedulePreview();
	});
	refreshWarningAndGen();
	schedulePreview();
	if (genBtn)
		genBtn.onclick = async () => {
			const h = document.getElementById('createPrHead')?.value || '';
			const b = document.getElementById('createPrBase')?.value || '';
			if (!h || !b || h === b) {
				showToast('Pick distinct head and base first', 2500);
				return;
			}
			genBtn.disabled = true;
			const bodyEl = document.getElementById('createPrBody');
			titleEl.classList.add('is-generating');
			if (bodyEl) bodyEl.classList.add('is-generating');
			openDrawer(
				`<div class="busy-row"><span class="spinner spinner--sm"></span><span data-pr-gen-status>Generating title + body…</span></div>`,
			);
			// one-shot request, server kills the agent at 120s — update the
			// label so a slow cold-start doesn't look hung, no action needed.
			const statusEl = () =>
				document
					.getElementById('modalDrawerInner')
					?.querySelector('[data-pr-gen-status]');
			const statusTimer = setInterval(() => {
				const el = statusEl();
				if (el)
					el.textContent =
						'Still generating… model cold-start can take over a minute';
			}, 30000);
			try {
				const r = await fetch('/api/prs/generate', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo, head: h, base: b }),
				});
				const j = await r.json().catch(() => ({}));
				if (!r.ok)
					throw new Error(
						j.error || 'generate failed (' + r.status + ')',
					);
				titleEl.value = j.title || '';
				document.getElementById('createPrBody').value = j.body || '';
				refreshWarningAndGen();
				if (genNote) {
					const note = j.truncated
						? 'Generated — diff truncated'
						: 'Generated';
					genNote.textContent = note;
					genNote.classList.remove('is-hidden');
				}
				showToast('Generated', 2500);
				closeDrawer({ clear: true });
			} catch (e) {
				openDrawer(
					ansiToHtml('Generate failed: ' + (e.message || String(e))),
					{ log: true },
				);
				showToast(
					'Generate failed: ' +
						(e.message || String(e)).slice(0, 120),
					3000,
				);
			} finally {
				clearInterval(statusTimer);
				titleEl.classList.remove('is-generating');
				if (bodyEl) bodyEl.classList.remove('is-generating');
				refreshWarningAndGen();
			}
		};
	// preselect head if the banner gave us one
	if (preselectHead) {
		const headEl = document.getElementById('createPrHead');
		if (headEl) headEl.value = preselectHead;
		// a preselected head that already has a PR is now unpickable —
		// fall back to the newest PR-less branch instead of an error
		const picked = headEl?.selectedOptions?.[0];
		if (picked?.disabled) {
			const better = fresh.map((b) => b.name).find((n) => n && n !== def);
			if (better) headEl.value = better;
		}
		refreshWarningAndGen();
		schedulePreview();
	}
	// move keyboard + screen-reader focus into the modal — repo picker
	// first when it is shown, otherwise the head select. The opener gets
	// focus back via closeCreatePrModal on every close path.
	const firstFocus = (needsRepoPicker && repoSel) || headSel || titleEl;
	if (firstFocus && !firstFocus.disabled)
		firstFocus.focus({ preventScroll: true });
	// minimal focus trap: Tab cycles inside the open modal while it lives.
	// removed in closeCreatePrModal on every close path.
	if (window._createPrTrap)
		document.removeEventListener('keydown', window._createPrTrap, true);
	window._createPrTrap = (e) => {
		// local Escape: same guard as the generic app.js closer — a dirty
		// draft stays open with a toast, only an empty form discards.
		// stopPropagation keeps the app.js handler from double-toasting.
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			if (isCreateFormDirty()) {
				showToast('Draft kept — use Cancel to discard it', 2500);
				return;
			}
			document.getElementById('createPrCancel')?.click();
			return;
		}
		if (e.key !== 'Tab') return;
		const modalBox = document.getElementById('modalBox');
		if (!modalBox) return;
		const focusables = Array.from(
			modalBox.querySelectorAll(
				'button:not([disabled]), select:not([disabled]), input:not([disabled]), textarea:not([disabled]), summary, a[href]',
			),
		).filter((el) => el.getAttribute('aria-hidden') !== 'true');
		if (!focusables.length) return;
		const first = focusables[0];
		const last = focusables[focusables.length - 1];
		if (e.shiftKey && document.activeElement === first) {
			e.preventDefault();
			last.focus();
		} else if (!e.shiftKey && document.activeElement === last) {
			e.preventDefault();
			first.focus();
		}
	};
	document.addEventListener('keydown', window._createPrTrap, true);
	// keep the preview disclosure's announced state honest
	document
		.getElementById('createPrPreview')
		?.addEventListener('toggle', (e) => {
			const details = e.currentTarget;
			details
				.querySelector('summary')
				?.setAttribute(
					'aria-expanded',
					details.open ? 'true' : 'false',
				);
		});
	document.getElementById('createPrCancel').onclick = () => {
		detachIssueAutocomplete(document.getElementById('createPrBody'));
		closeDrawer({ clear: true });
		closeCreatePrModal();
	};
	doBtn.onclick = async () => {
		const head = document.getElementById('createPrHead')?.value || '';
		const base = document.getElementById('createPrBase')?.value || '';
		const title = (titleEl.value || '').trim();
		const bodyV = document.getElementById('createPrBody')?.value || '';
		const draft = !!document.getElementById('createPrDraft')?.checked;
		if (!head || !base || !title) {
			showToast(
				!title && head && base && head !== base
					? 'Add a title to create — the title becomes the squash-merge subject'
					: 'Head, base, and title are required',
				2500,
			);
			if (!title && titleEl) titleEl.focus({ preventScroll: true });
			return;
		}
		if (head === base) {
			showToast('Head and base must differ', 2500);
			return;
		}
		openDrawer(
			`<div class="busy-row"><span class="spinner spinner--sm"></span><span>Creating PR ${esc(head)} → ${esc(base)}…</span></div>`,
		);
		doBtn.disabled = true;
		try {
			const r = await fetch('/api/prs/create', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					repo,
					head,
					base,
					title,
					body: bodyV,
					draft: isBitbucket ? false : draft,
				}),
			});
			const j = await r.json().catch(() => ({}));
			if (r.status === 409 && j.code === 'ALREADY_EXISTS') {
				markBranchHasOpenPr(repo, head);
				// existingUrl is server-supplied: esc() alone still allows a
				// javascript: href, so only link http(s) and fall back to text.
				const rawExistingUrl = String(j.existingUrl || '').trim();
				const safeExistingUrl = /^https?:\/\//i.test(rawExistingUrl)
					? rawExistingUrl
					: null;
				openDrawer(
					`<div>A PR already exists for this branch — ${safeExistingUrl ? `<a href="${esc(safeExistingUrl)}" target="_blank" rel="noopener">View PR${j.existingNumber ? ' #' + esc(String(j.existingNumber)) : ''}</a>` : esc(j.error || 'duplicate')}</div>`,
					{ log: true },
				);
				doBtn.disabled = false;
				doBtn.textContent = 'Close';
				doBtn.onclick = () => {
					closeDrawer({ clear: true });
					closeCreatePrModal();
				};
				return;
			}
			if (!r.ok)
				throw new Error(j.error || 'create failed (' + r.status + ')');
			detachIssueAutocomplete(document.getElementById('createPrBody'));
			showToast(`PR #${j.pr?.number ?? '?'} created`, 2500);
			markBranchHasOpenPr(repo, j.pr?.headRefName || head);
			closeDrawer({ clear: true });
			closeCreatePrModal();
			if (j.pr?.number != null) {
				// Paint the detail view instantly from the create response —
				// don't wait on the full overview reload to navigate.
				seedCreatedPr(repo, j.pr, { title, body: bodyV, head, base });
				S.selectedRepo = repo;
				S.selectedPR = String(j.pr.number);
				S.view = 'pr';
				pushUrl();
				render();
				// Enrich the seed with the full PR view (checks, mergeable)
				// without waiting for the slow full-overview reload.
				fetch(`/api/prs/${repo}/${j.pr.number}`)
					.then((rr) => (rr.ok ? rr.json().catch(() => null) : null))
					.then((fresh) => {
						if (!fresh || typeof fresh !== 'object') return;
						if (!patchPrInOverview(repo, j.pr.number, fresh))
							return;
						if (
							S.view === 'pr' &&
							S.selectedRepo === repo &&
							String(S.selectedPR) === String(j.pr.number)
						)
							render();
					})
					.catch(() => {});
				load({ isAuto: true }).catch(() => {});
			} else {
				await load({ isAuto: true });
				render();
			}
		} catch (e) {
			openDrawer(ansiToHtml('Failed: ' + (e.message || String(e))), {
				log: true,
			});
			refreshWarningAndGen();
		}
	};
}
// --- create PR: nudge banner + picker (stateless, no timer, 60s branch cache) ---
window._branchesCache = window._branchesCache || new Map();
window._branchesInflight = window._branchesInflight || new Map();
