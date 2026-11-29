// branches.js — create-PR nudge banner + picker modal (GH #115: split from dashboard/index.html).
import { S } from './state.js';
import { esc, ansiToHtml, fmtAge, getRepoScmHost } from './utils.js';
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
import { openDrawer, closeDrawer, modalHeaderHtml } from './modal-drawer.js';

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
		return `<div class="create-pr-banner create-pr-banner--plain"><span class="create-pr-banner__meta mono">${esc(data.defaultBranch)} · ${esc(String((data.branches || []).length))} branches</span>${data.warning ? `<span class="create-pr-banner__warn">${esc(data.warning.slice(0, 160))}</span>` : ''}<button class="btn" data-create-pr-all="${esc(repo)}">＋ New PR</button></div>`;
	return `<div class="create-pr-banner"><span class="create-pr-banner__dot"></span><span class="create-pr-banner__text">Recent push to <strong class="mono">${esc(cand.name)}</strong> · Create PR → <strong class="mono">${esc(data.defaultBranch)}</strong></span><button class="btn primary btn--create-pr" data-create-pr="${esc(repo)}" data-preselect="${esc(cand.name)}">Create PR</button><button class="btn" data-create-pr-all="${esc(repo)}">All branches…</button></div>`;
}
export function mountCreatePrSlot(repo, slotId) {
	const slot = document.getElementById(slotId);
	if (!slot) return;
	slot.innerHTML = `<div class="create-pr-banner is-loading"><span class="spinner spinner--sm"></span><span class="meta">Checking branches…</span><button class="btn" data-create-pr-all="${esc(repo)}">＋ New PR</button></div>`;
	slot.querySelector('[data-create-pr-all]')?.addEventListener(
		'click',
		async () => {
			const data = await ensureBranches(repo);
			openCreatePrModal(repo, data, null);
		},
	);
	ensureBranches(repo).then((data) => {
		if (!document.getElementById(slotId)) return;
		if (data._error && !(data.branches || []).length) {
			slot.innerHTML = `<div class="create-pr-banner create-pr-banner--plain"><span class="create-pr-banner__warn">${esc((data.warning || 'branch list unavailable').slice(0, 160))}</span><button class="btn" data-create-pr-all="${esc(repo)}">＋ New PR</button></div>`;
		} else {
			slot.innerHTML = createPrBannerHtml(repo, data);
		}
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
	});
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
	const opt = (b, sel) =>
		`<option value="${esc(b.name)}"${sel ? ' selected' : ''}>${esc(b.displayName || b.name)}${b.lastCommitAt ? ' · ' + fmtAge((b.lastCommitAt || 0) * 1000) : ''}</option>`;
	const headOpts = `<optgroup label="Recent branches">${fresh.map((b) => opt(b, (preselectHead || '') === b.name)).join('') || '<option value="" disabled>No recent branches</option>'}</optgroup><optgroup label="With open PR (deprioritized)">${withPr.map((b) => opt(b, (preselectHead || '') === b.name)).join('') || '<option value="" disabled>none</option>'}</optgroup>`;
	// base defaults to the real default branch; allow any branch as base
	const baseOpts = `<optgroup label="Branches">${branches.map((b) => opt(b, b.name === def)).join('')}</optgroup>`;
	let repoPickerHtml = '';
	if (needsRepoPicker) {
		const repos = (S.overview?.repos || []).map((r) => r.repo).sort();
		const repoOpts = repos
			.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`)
			.join('');
		repoPickerHtml = `<label class="filter-label">Repo</label><select id="createPrRepo" class="filter-select" aria-label="Repository"><option value="">Select repo…</option>${repoOpts}</select>`;
	}
	const box = document.getElementById('modalBox');
	const headerTitle = needsRepoPicker ? 'New PR' : `New PR in ${repo}`;
	const headerSub = `provider: ${scm}`;
	box.innerHTML =
		`<div class="modal-pad create-pr-modal__form">${modalHeaderHtml(headerTitle, headerSub)}${data.warning ? `<div class="meta"><span class="create-pr-banner__warn">${esc(String(data.warning).slice(0, 160))}</span></div>` : ''}` +
		`<div class="modal-stack">${repoPickerHtml}<label class="filter-label">Head (source)</label><select id="createPrHead" class="filter-select" aria-label="Head (source)">${headOpts}</select>` +
		`<label class="filter-label">Base (target)</label><select id="createPrBase" class="filter-select" aria-label="Base (target)">${baseOpts}</select>` +
		`<div id="createPrWarn" role="alert" class="create-pr-warn is-hidden"></div>` +
		`<div class="pr-gen-row"><label class="filter-label" for="createPrTitle">Title (required)</label><button class="btn btn--slim pr-gen" id="prGenBtn">${icon('sparkles')} Generate</button></div><input id="createPrTitle" class="filter-input" placeholder="Short, imperative — e.g. fix queue sort" maxlength="240">` +
		`<label class="filter-label" for="createPrBody">Description (markdown, optional)</label><textarea id="createPrBody" class="config-input pr-action-text"></textarea>` +
		`<div class="pr-gen-note meta" id="prGenNote"></div>` +
		(isBitbucket
			? `<div class="meta">draft not supported on this host</div>`
			: `<label class="modal-check"><input type="checkbox" id="createPrDraft"> Draft</label>`) +
		`</div><div class="modal-row modal-row--spaced"><button class="btn" id="createPrCancel">Cancel</button><button class="btn primary" id="createPrDo" disabled>Create PR</button></div></div>`;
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
				if (bodyElPr) {
					detachIssueAutocomplete(bodyElPr);
					attachIssueAutocomplete(bodyElPr, '');
				}
				refreshWarningAndGen();
				return;
			}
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
				const newHeadOpts = `<optgroup label="Recent branches">${fr.map((b) => opt(b, false)).join('') || '<option value="" disabled>No recent branches</option>'}</optgroup><optgroup label="With open PR (deprioritized)">${wp.map((b) => opt(b, false)).join('') || '<option value="" disabled>none</option>'}</optgroup>`;
				const newBaseOpts = `<optgroup label="Branches">${br.map((b) => opt(b, b.name === def)).join('')}</optgroup>`;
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
				if (pill) pill.textContent = `provider: ${newScm}`;
			} catch (e) {
				if (headSel)
					headSel.innerHTML = `<option value="" disabled>Failed to load branches</option>`;
				showToast(e.message || String(e));
			}
			refreshWarningAndGen();
		});
	}
	titleEl.addEventListener('input', () => {
		const warnEl = document.getElementById('createPrWarn');
		const blocked = !!warnEl && warnEl.classList.contains('is-error');
		doBtn.disabled = blocked || !titleEl.value.trim();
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
			warnEl.className = `create-pr-warn${kind === 'ok' ? ' is-hidden' : ` is-${kind}`}`;
			warnEl.textContent = kind === 'ok' ? '' : text;
			return kind;
		};
		// same, for messages built from esc()'d HTML — only the push button
		const setHtml = (kind, html) => {
			warnEl.className = `create-pr-warn${kind === 'ok' ? ' is-hidden' : ` is-${kind}`}`;
			warnEl.innerHTML = kind === 'ok' ? '' : html;
			return kind;
		};
		if (!h || !b) return set('ok');
		if (h === b)
			return set(
				'error',
				'Head and base are the same branch — pick a different branch.',
			);
		const meta = (data.branches || []).find((x) => x.name === h);
		if (data.fetchOk && meta && meta.pushed === false)
			return setHtml(
				'error',
				`${esc(h)} exists locally but isn't on the remote — push it to open a PR. <button type="button" class="btn btn--slim" data-push-branch="${esc(h)}">Push ${esc(h)}</button>`,
			);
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
		if (data.prsIncomplete)
			return set(
				'info',
				'PR state unknown (list timed out) — cannot verify whether a PR already exists.',
			);
		return set('ok');
	};
	const refreshGenBtn = () => {
		const h = document.getElementById('createPrHead')?.value || '';
		const b = document.getElementById('createPrBase')?.value || '';
		if (genBtn) genBtn.disabled = !h || !b || h === b;
	};
	const refreshWarningAndGen = () => {
		refreshGenBtn();
		const state = updateCreatePrWarning();
		if (doBtn) {
			if (state === 'error') doBtn.disabled = true;
			else if (titleEl) doBtn.disabled = !titleEl.value.trim();
		}
		if (genBtn) {
			const h = document.getElementById('createPrHead')?.value || '';
			const b = document.getElementById('createPrBase')?.value || '';
			if (h && b && updateCreatePrWarning() === 'error')
				genBtn.disabled = true;
		}
	};
	const pushBranchFromModal = async (h) => {
		if (!h) return;
		const btn = document
			.getElementById('createPrWarn')
			?.querySelector('[data-push-branch]');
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
			return;
		} catch (e) {
			showToast(
				`Push failed: ${String(e.message || e).slice(0, 160)}`,
				4000,
			);
			if (btn) {
				btn.disabled = false;
				btn.textContent = `Push ${h}`;
			}
		}
	};
	// delegate once per rendered modal — the banner's innerHTML is rewritten
	// on every warning refresh, so binding per render would stack listeners
	const warnBox = document.getElementById('createPrWarn');
	if (warnBox && !warnBox.dataset.pushBound) {
		warnBox.dataset.pushBound = '1';
		warnBox.addEventListener('click', (e) => {
			const btn = e.target.closest?.('[data-push-branch]');
			if (btn) pushBranchFromModal(btn.getAttribute('data-push-branch'));
		});
	}
	document.getElementById('createPrHead')?.addEventListener('change', () => {
		refreshWarningAndGen();
		const h = document.getElementById('createPrHead')?.value || '';
		const b = document.getElementById('createPrBase')?.value || '';
		if (h && b && h !== b)
			fetch('/api/prs/generate', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					repo,
					head: h,
					base: b,
					prefetch: true,
				}),
			}).catch(() => {});
	});
	document.getElementById('createPrBase')?.addEventListener('change', () => {
		refreshWarningAndGen();
		const h = document.getElementById('createPrHead')?.value || '';
		const b = document.getElementById('createPrBase')?.value || '';
		if (h && b && h !== b)
			fetch('/api/prs/generate', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					repo,
					head: h,
					base: b,
					prefetch: true,
				}),
			}).catch(() => {});
	});
	refreshWarningAndGen();
	const _h0 = document.getElementById('createPrHead')?.value || '';
	const _b0 = document.getElementById('createPrBase')?.value || '';
	if (_h0 && _b0 && _h0 !== _b0) {
		fetch('/api/prs/generate', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				repo,
				head: _h0,
				base: _b0,
				prefetch: true,
			}),
		}).catch(() => {});
	}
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
				doBtn.disabled = !titleEl.value.trim();
				if (genNote)
					genNote.textContent = j.truncated
						? 'Generated ✓ — diff truncated'
						: 'Generated ✓';
				showToast('Generated ✓', 2500);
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
		refreshWarningAndGen();
	}
	// move keyboard + screen-reader focus into the modal — repo picker
	// first when it is shown, otherwise the head select. The opener gets
	// focus back via closeCreatePrModal on every close path.
	const firstFocus = (needsRepoPicker && repoSel) || headSel || titleEl;
	if (firstFocus && !firstFocus.disabled) firstFocus.focus();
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
			showToast('Head, base, and title are required', 2500);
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
			doBtn.disabled = !titleEl.value.trim();
		}
	};
}
// --- create PR: nudge banner + picker (stateless, no timer, 60s branch cache) ---
window._branchesCache = window._branchesCache || new Map();
window._branchesInflight = window._branchesInflight || new Map();
