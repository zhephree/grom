// missing.js — Missing card on repo detail (GROM-GR-126).
// Reads the enriched branches payload (missingReason + worktreePath) and
// renders Push / PR / Hide rows. Hide persists in localStorage only.
import { esc, fmtAge } from './utils.js';
import { emptyState } from './empty-state.js';
import { skeletonFor } from './skeleton.js';
import { showToast } from './chrome.js';
import { fragFromHtml } from './template.js';
import { openDrawer, dismissModal } from './modal-drawer.js';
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
	return `<div class="queue-row" data-missing-row="${esc(b.name)}"><div class="row-slide"><div class="queue-main"><div class="queue-title missing-title"><button class="missing-branch mono" data-missing-view="${esc(b.name)}" aria-label="Branch details for ${esc(b.name)}">${esc(b.name)}</button>${pillFor(b)}${wt}</div></div><span class="queue-age">${esc(age)}</span><div class="row-action missing-actions">${action}</div></div></div>`;
}

const SHOWN_FILES = 10;

function fileCounts(f) {
	const parts = [];
	if (typeof f?.adds === 'number' && f.adds > 0)
		parts.push(`<span class="branch-file__adds">+${f.adds}</span>`);
	if (typeof f?.dels === 'number' && f.dels > 0)
		parts.push(`<span class="branch-file__dels">−${f.dels}</span>`);
	return parts.join('<span class="branch-file__sep"> / </span>');
}

// index a unified diff by file for lazy per-row render — one endpoint round
// trip, then each file renders only when expanded.
function splitDiffByFile(diff) {
	const chunks = new Map();
	let name = null;
	let buf = [];
	const flush = () => {
		if (name) chunks.set(name, (chunks.get(name) || '') + buf.join('\n'));
		buf = [];
	};
	for (const line of String(diff || '').split('\n')) {
		if (line.startsWith('diff --git ')) {
			flush();
			const rest = line.slice('diff --git '.length).trim().split(/\s+/);
			name = (rest[rest.length - 1] || '')
				.replace(/^b\//, '')
				.replace(/^"|"$/g, '');
			buf = [line];
		} else if (name) buf.push(line);
	}
	flush();
	return chunks;
}

function diffKeyForFile(name) {
	const n = String(name || '');
	const arrow = n.lastIndexOf(' => ');
	const base = arrow === -1 ? n : n.slice(arrow + 4);
	return base.replace(/^"|"$/g, '').trim();
}

function commitRowHtml(c) {
	const s = String(c || '').trim();
	const i = s.indexOf(' ');
	const sha = i > 0 ? s.slice(0, i) : '';
	const subject = i > 0 ? s.slice(i + 1) : s;
	return `<li class="branch-commit">${sha ? `<span class="branch-commit__sha">${esc(sha)}</span>` : ''}<span class="branch-commit__subject">${esc(subject)}</span></li>`;
}

function fileRowHtml(f) {
	const counts = fileCounts(f);
	return `<div class="branch-file"><button class="branch-file__head" data-branch-file="${esc(f.name)}" aria-expanded="false"><span class="branch-file__chev" aria-hidden="true">▸</span><span class="branch-file__name">${esc(f.name)}</span><span class="branch-file__counts">${counts}</span></button><div class="branch-file__body is-hidden" data-branch-file-body></div></div>`;
}

// compact hunk block for the drawer: skip the diff --git/index/---/+++ meta
// (the row above already names the file and its counts) and paint only the
// hunk header + lines, tinted like the mock instead of the PR diff chrome.
function renderHunkChunk(chunk, fileState) {
	const rows = [];
	let started = false;
	for (const raw of String(chunk || '').split('\n')) {
		if (raw.startsWith('@@')) {
			started = true;
			rows.push(
				`<div class="branch-hunk__line branch-hunk__line--hunk"><span class="branch-hunk__gutter">@@</span><span class="branch-hunk__text">${esc(raw)}</span></div>`,
			);
			continue;
		}
		if (!started) continue;
		if (raw.startsWith('+'))
			rows.push(
				`<div class="branch-hunk__line branch-hunk__line--add"><span class="branch-hunk__gutter">+</span><span class="branch-hunk__text">${esc(raw.slice(1))}</span></div>`,
			);
		else if (raw.startsWith('-'))
			rows.push(
				`<div class="branch-hunk__line branch-hunk__line--del"><span class="branch-hunk__gutter">−</span><span class="branch-hunk__text">${esc(raw.slice(1))}</span></div>`,
			);
		else if (raw.startsWith(' '))
			rows.push(
				`<div class="branch-hunk__line branch-hunk__line--ctx"><span class="branch-hunk__gutter">·</span><span class="branch-hunk__text">${esc(raw.slice(1))}</span></div>`,
			);
		else if (raw.trim() !== '')
			rows.push(
				`<div class="branch-hunk__line branch-hunk__line--ctx"><span class="branch-hunk__gutter">·</span><span class="branch-hunk__text">${esc(raw)}</span></div>`,
			);
	}
	if (!rows.length)
		return fileState
			? `<div class="branch-file__note">${esc(fileState)}</div>`
			: '<div class="branch-file__note">No text hunks</div>';
	return `<div class="branch-hunk">${rows.join('')}</div>`;
}

export async function openBranchDrawer(repo, branchName, data) {
	const base = data?.defaultBranch || 'main';
	const meta = (data?.branches || []).find((b) => b?.name === branchName);
	const pill = meta?.missingReason
		? pillFor(meta)
		: `<span class="mini-pill mini-pill--muted">no PR</span>`;
	const age = meta?.lastCommitAt
		? `<span class="branch-drawer__age">${esc(fmtAge((meta.lastCommitAt || 0) * 1000))}</span>`
		: '';
	openDrawer(
		`<div class="branch-drawer" role="dialog" aria-modal="true" aria-label="Branch ${esc(branchName)}"><div class="branch-drawer__head"><span class="mono branch-drawer__name">${esc(branchName)}</span>${pill}${age}<button class="branch-drawer__close" data-branch-close aria-label="Close branch details">×</button></div><div data-branch-body>${skeletonFor('inline')}</div><div class="branch-drawer__foot"><button class="btn primary btn--slim branch-drawer__btn" data-branch-push="${esc(branchName)}">Push</button><button class="btn btn--slim branch-drawer__btn branch-drawer__btn--ghost" data-branch-pr="${esc(branchName)}">PR</button><button class="branch-drawer__hide" data-branch-hide="${esc(branchName)}">Hide</button></div></div>`,
		{ side: true },
	);
	const body = document.querySelector('[data-branch-body]');
	const paint = (ctx) => {
		if (!body || !document.body.contains(body)) return;
		const commits = Array.isArray(ctx.commits) ? ctx.commits : [];
		const files = Array.isArray(ctx.files) ? ctx.files : [];
		if (!commits.length && !files.length) {
			body.replaceChildren(
				fragFromHtml(
					emptyState({
						title: `Nothing ahead of ${base}.`,
						compact: true,
					}),
				),
			);
			return;
		}
		const ins = Number(ctx.insertions) || 0;
		const del = Number(ctx.deletions) || 0;
		const churn =
			ins + del > 0
				? ` · <span class="branch-drawer__adds">+${ins}</span> <span class="branch-drawer__dels">−${del}</span>`
				: '';
		const chunks = splitDiffByFile(ctx.diff);
		let h = '';
		if (commits.length) {
			h += `<div class="branch-drawer__commits"><div class="branch-drawer__label">Commits · ${commits.length} · into ${esc(base)}</div><ul class="branch-commit-list">${commits.map(commitRowHtml).join('')}</ul></div>`;
		}
		if (files.length) {
			const shown = files.slice(0, SHOWN_FILES);
			h += `<div class="branch-drawer__files"><div class="branch-drawer__label">Files · ${files.length}${churn}</div>${shown.map(fileRowHtml).join('')}`;
			const tail = [];
			const rest = files.length - shown.length;
			if (rest > 0)
				tail.push(`+ ${rest} more file${rest === 1 ? '' : 's'}`);
			if (ctx.truncated) tail.push('diff truncated past 400 lines');
			if (tail.length)
				h += `<div class="branch-drawer__more">${esc(tail.join(' · '))}</div>`;
			h += '</div>';
		}
		body.replaceChildren(fragFromHtml(h));
		body.addEventListener('click', (e) => {
			const t = e.target.closest('[data-branch-file]');
			if (!t) return;
			const opening = t.getAttribute('aria-expanded') !== 'true';
			t.setAttribute('aria-expanded', String(opening));
			const row = t.closest('.branch-file');
			row?.classList.toggle('is-open', opening);
			const rowBody = row?.querySelector('[data-branch-file-body]');
			if (rowBody) rowBody.classList.toggle('is-hidden', !opening);
			if (!opening || t.dataset.rendered) return;
			t.dataset.rendered = '1';
			const name = t.dataset.branchFile;
			const chunk = chunks.get(diffKeyForFile(name));
			if (rowBody)
				rowBody.innerHTML = chunk
					? renderHunkChunk(chunk)
					: renderHunkChunk('', 'Binary or renamed — no text hunks');
		});
	};
	try {
		const r = await fetch(
			`/api/repos/${repo}/branch?head=${encodeURIComponent(branchName)}&base=${encodeURIComponent(base)}`,
		);
		const j = await r.json().catch(() => ({}));
		if (!r.ok) throw new Error(j.error || `load failed (${r.status})`);
		paint(j);
	} catch (e) {
		if (body && document.body.contains(body))
			body.replaceChildren(
				fragFromHtml(
					emptyState({
						icon: 'warning',
						title: `Couldn’t load ${branchName}`,
						sub: String(e?.message || e).slice(0, 160),
						compact: true,
					}),
				),
			);
	}
	const root = document.getElementById('modalDrawerInner');
	root?.querySelector('[data-branch-close]')?.addEventListener(
		'click',
		() => {
			dismissModal();
		},
	);
	root?.querySelector('[data-branch-pr]')?.addEventListener(
		'click',
		async () => {
			dismissModal();
			const fresh = await ensureBranches(repo);
			openCreatePrModal(repo, fresh, branchName);
		},
	);
	root?.querySelector('[data-branch-push]')?.addEventListener(
		'click',
		async (e) => {
			if (await pushMissingBranch(repo, branchName, e.currentTarget)) {
				dismissModal();
				mountMissingCard(repo);
			}
		},
	);
	root?.querySelector('[data-branch-hide]')?.addEventListener('click', () => {
		setMissingHidden(repo, branchName, true);
		dismissModal();
		mountMissingCard(repo);
	});
}

async function pushMissingBranch(repo, branch, btn) {
	if (!btn || btn.disabled) return false;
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
		if (!r.ok) throw new Error(j.error || `push failed (${r.status})`);
		showToast(`${branch} pushed to origin`, 2500);
		await ensureBranches(repo, { force: true });
		return true;
	} catch (err) {
		showToast(
			`Push failed: ${String(err?.message || err).slice(0, 160)}`,
			4000,
		);
		btn.disabled = false;
		btn.textContent = orig;
		return false;
	}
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
			if (await pushMissingBranch(repo, btn.dataset.missingPush, btn))
				mountMissingCard(repo);
		}),
	);
	root.querySelectorAll('[data-missing-view]').forEach((btn) =>
		btn.addEventListener('click', (e) => {
			e.stopPropagation();
			openBranchDrawer(repo, btn.dataset.missingView, data);
		}),
	);
	// row click opens the drawer too — buttons stop propagation above, so
	// this only fires for the row surface itself. Keyboard users get the
	// same via the branch button, so the row takes no tab stop.
	root.querySelectorAll('[data-missing-row]').forEach((row) =>
		row.addEventListener('click', (e) => {
			if (e.target.closest('button')) return;
			openBranchDrawer(repo, row.dataset.missingRow, data);
		}),
	);
}
