// missing.js — Missing card on repo detail (GROM-GR-126).
// Reads the enriched branches payload (missingReason + worktreePath) and
// renders Push / PR / Hide rows. Hide persists in localStorage only.
import { esc, fmtAge } from './utils.js';
import { emptyState } from './empty-state.js';
import { skeletonFor } from './skeleton.js';
import { showToast } from './chrome.js';
import {
	ensureBranches,
	branchHasMergedPr,
	openCreatePrModal,
} from './branches.js';

const HIDE_KEY = 'grom:missingHidden';

function loadHidden() {
	try {
		const raw = localStorage.getItem(HIDE_KEY);
		if (!raw) return {};
		const j = JSON.parse(raw);
		return j && typeof j === 'object' ? j : {};
	} catch {
		return {};
	}
}

function saveHidden(map) {
	try {
		localStorage.setItem(HIDE_KEY, JSON.stringify(map));
	} catch {}
}

export function isMissingHidden(repo, branch) {
	const map = loadHidden();
	return Array.isArray(map[repo]) && map[repo].includes(branch);
}

export function setMissingHidden(repo, branch, hidden) {
	const map = loadHidden();
	const cur = new Set(Array.isArray(map[repo]) ? map[repo] : []);
	if (hidden) cur.add(branch);
	else cur.delete(branch);
	if (cur.size) map[repo] = [...cur].sort();
	else delete map[repo];
	saveHidden(map);
}

export function pruneMissingHidden(repo, validNames) {
	const map = loadHidden();
	if (!Array.isArray(map[repo])) return;
	const valid = new Set(validNames || []);
	const kept = map[repo].filter((n) => valid.has(n));
	if (kept.length === map[repo].length) return;
	if (kept.length) map[repo] = kept;
	else delete map[repo];
	saveHidden(map);
}

// Visible missing branches: server's missingReason plus client-side merged
// suppression (overview knows MERGED PRs; the branches endpoint is openOnly).
// Sorted newest-first, capped at 15 — no "show older" affordance by design.
export function getMissingVisible(repo, data) {
	const branches = Array.isArray(data?.branches) ? data.branches : [];
	const out = branches.filter(
		(b) =>
			b?.missingReason &&
			!branchHasMergedPr(repo, b.name, b) &&
			!isMissingHidden(repo, b.name),
	);
	out.sort((a, b) => (b.lastCommitAt || 0) - (a.lastCommitAt || 0));
	return out.slice(0, 15);
}

export function getMissingHiddenList(repo, data) {
	const branches = Array.isArray(data?.branches) ? data.branches : [];
	const map = loadHidden();
	const hiddenSet = new Set(Array.isArray(map[repo]) ? map[repo] : []);
	if (!hiddenSet.size) return [];
	const byName = new Map(branches.map((b) => [b?.name, b]));
	const out = [];
	for (const name of hiddenSet) {
		if (byName.has(name)) out.push(byName.get(name));
		else out.push({ name, lastCommitAt: 0, missingReason: 'no PR' });
	}
	out.sort((a, b) => (b.lastCommitAt || 0) - (a.lastCommitAt || 0));
	return out;
}

function pillFor(b) {
	if (b.missingReason === 'not pushed')
		return `<span class="mini-pill mini-pill--warn">not pushed</span>`;
	return `<span class="mini-pill mini-pill--muted">no PR</span>`;
}

function rowHtml(b, opts = {}) {
	const age = b.lastCommitAt ? fmtAge((b.lastCommitAt || 0) * 1000) : '—';
	const wt = b.worktreePath
		? ` <span class="mono missing-worktree" title="${esc(b.worktreePath)}">· worktree</span>`
		: '';
	const action = opts.hidden
		? `<button class="btn btn--slim" data-missing-unhide="${esc(b.name)}">Unhide</button>`
		: b.missingReason === 'not pushed'
			? `<button class="btn primary btn--slim" data-missing-push="${esc(b.name)}">Push</button><button class="btn btn--clear" data-missing-hide="${esc(b.name)}">Hide</button>`
			: `<button class="btn btn--slim" data-missing-pr="${esc(b.name)}">PR</button><button class="btn btn--clear" data-missing-hide="${esc(b.name)}">Hide</button>`;
	return `<div class="queue-row" data-missing-row="${esc(b.name)}"><div class="row-slide"><div class="queue-main"><div class="queue-title"><span class="missing-branch mono">${esc(b.name)}</span>${pillFor(b)}${wt}</div></div><span class="queue-age">${esc(age)}</span><div class="row-action missing-actions">${action}</div></div></div>`;
}

export function missingCardHtml(repo, data) {
	const visible = getMissingVisible(repo, data);
	const hidden = getMissingHiddenList(repo, data);
	const total = visible.length + hidden.length;
	let h = '';
	if (!visible.length) {
		h += emptyState({
			icon: 'check',
			title: 'All caught up',
			compact: true,
		});
	} else {
		h += visible.map((b) => rowHtml(b)).join('');
	}
	if (hidden.length) {
		h += `<div class="missing-hidden"><button class="btn btn--clear" data-missing-toggle>Hidden · ${hidden.length}</button><span class="missing-hidden-actions"><button class="btn btn--clear" data-missing-unhide-all>Unhide</button></span></div>`;
		h += `<div class="missing-hidden-list is-hidden" data-missing-hidden-list>${hidden.map((b) => rowHtml(b, { hidden: true })).join('')}</div>`;
	}
	return {
		html: h,
		count: total,
		visibleCount: visible.length,
		hiddenCount: hidden.length,
	};
}

export function mountMissingCard(repo) {
	const body = document.querySelector('[data-bind="missing"]');
	const head = document.querySelector('[data-bind="missingHead"]');
	if (!body) return;
	body.innerHTML = skeletonFor('inline');
	const paint = (data) => {
		if (!document.body.contains(body)) return;
		const validNames = (data?.branches || [])
			.map((b) => b?.name)
			.filter(Boolean);
		pruneMissingHidden(repo, validNames);
		const { html, count } = missingCardHtml(repo, data);
		body.replaceChildren();
		const t = document.createElement('template');
		t.innerHTML = html;
		body.replaceChildren(t.content);
		if (head) head.textContent = count ? `Missing · ${count}` : 'Missing';
		bindMissingActions(repo, body, data);
	};
	ensureBranches(repo)
		.then(paint)
		.catch(() => {
			if (!document.body.contains(body)) return;
			body.replaceChildren();
			const t = document.createElement('template');
			t.innerHTML = emptyState({
				icon: 'check',
				title: 'All caught up',
				compact: true,
			});
			body.replaceChildren(t.content);
			if (head) head.textContent = 'Missing';
		});
}

function bindMissingActions(repo, root, data) {
	root.querySelector('[data-missing-toggle]')?.addEventListener(
		'click',
		() => {
			root.querySelector('[data-missing-hidden-list]')?.classList.toggle(
				'is-hidden',
			);
		},
	);
	root.querySelector('[data-missing-unhide-all]')?.addEventListener(
		'click',
		() => {
			for (const b of getMissingHiddenList(repo, data))
				setMissingHidden(repo, b.name, false);
			mountMissingCard(repo);
		},
	);
	root.querySelectorAll('[data-missing-hide]').forEach((btn) =>
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			setMissingHidden(repo, btn.dataset.missingHide, true);
			mountMissingCard(repo);
		}),
	);
	root.querySelectorAll('[data-missing-unhide]').forEach((btn) =>
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			setMissingHidden(repo, btn.dataset.missingUnhide, false);
			mountMissingCard(repo);
		}),
	);
	root.querySelectorAll('[data-missing-pr]').forEach((btn) =>
		btn.addEventListener('click', async (e) => {
			e.stopPropagation();
			const fresh = await ensureBranches(repo);
			openCreatePrModal(repo, fresh, btn.dataset.missingPr);
		}),
	);
	root.querySelectorAll('[data-missing-push]').forEach((btn) =>
		btn.addEventListener('click', async (e) => {
			e.stopPropagation();
			const branch = btn.dataset.missingPush;
			btn.disabled = true;
			const orig = btn.textContent;
			btn.textContent = 'Pushing…';
			try {
				const r = await fetch(`/api/repos/${repo}/push`, {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ branch }),
				});
				const j = await r.json().catch(() => ({}));
				if (!r.ok)
					throw new Error(j.error || `push failed (${r.status})`);
				showToast(`${branch} pushed to origin`, 2500);
				await ensureBranches(repo, { force: true });
				mountMissingCard(repo);
			} catch (err) {
				showToast(
					`Push failed: ${String(err?.message || err).slice(0, 160)}`,
					4000,
				);
				btn.disabled = false;
				btn.textContent = orig;
			}
		}),
	);
}
