// queue.js — queue view + bug bulk bar/modal (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { icon } from './icons.js';
import {
	esc,
	safeAttachmentUrl,
	fmtAge,
	fmtDate,
	ciDot,
	labelsHtml,
	normBugId,
	statusBadge,
	keyedBugRef,
	listHeadHtml,
	flashFresh,
	animateRowIn,
	animateRowOut,
} from './utils.js';
import {
	getFilteredQueue,
	syncFilterPanel,
	activeQueueFilters,
	filterChipHtml,
	setQueueSort,
	QUEUE_SORT_VALUES,
	QUEUE_SORT_LABELS,
} from './filters.js';
import { pushUrl, replaceUrl } from './router.js';
import { render, renderBarMorph } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import {
	load,
	pruneBugFromOverview,
	seedCreatedIssue,
} from './overview-store.js';
import { trackBackgroundTask, refreshTasks, renderTaskBar } from './tasks.js';
import { queueBatchState } from './queue-batch.js';
import { topBug, setGlobalRepo } from './repo-focus.js';
import { attachDragSelect } from './drag-select.js';
import { attachTagAssist } from './tag-suggest.js';

import {
	createIssue,
	stageAttachment,
	removeStagedAttachment,
	fetchIssueHistory,
	invalidateIssueHistory,
} from './api.js';
import {
	attachIssueAutocomplete,
	detachIssueAutocomplete,
} from './issue-autocomplete.js';
import { openDrawer, closeDrawer, modalHeaderHtml } from './modal-drawer.js';
import { skeletonFor } from './skeleton.js';
import { emptyState, errorState } from './empty-state.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import { showBugCloseUndoToast } from './undo-actions.js';

// one enhancer per rendered queue list; destroyed at the top of renderQueue()
let queueDrag = null;
// chips collapse past 4 — expanded state survives re-renders until toggled
let showAllChips = false;
// the shift-click/drag anchor must survive render() rebuilding the rows
let queueAnchorKey = null;
// vim-style row surfing — document listener bound once; rows re-render often
let queueKeysBound = false;

function isQueueEditableTarget(t) {
	return (
		t &&
		(t.tagName === 'INPUT' ||
			t.tagName === 'TEXTAREA' ||
			t.tagName === 'SELECT' ||
			t.isContentEditable)
	);
}

function focusQueueRowAt(rows, i) {
	const row = rows[i];
	if (row) row.focus();
}

let kbdOverlayPrevFocus = null;
// view-specific rows share the same overlay shell — detail views pass
// their own list, queue/pr-list keep the default below.
export function bugShortcutRows() {
	return [
		['<kbd>A</kbd>', 'Autofix this bug'],
		['<kbd>C</kbd>', 'Close this bug'],
		['<kbd>?</kbd>', 'This panel'],
		['<kbd>Esc</kbd>', 'Close menus and dialogs'],
		['<kbd>⌘K</kbd>', 'Command palette'],
	];
}
export function prShortcutRows() {
	return [
		['<kbd>M</kbd>', 'Merge this PR'],
		['<kbd>C</kbd>', 'Close this PR'],
		['<kbd>A</kbd>', 'Autofix this PR'],
		['<kbd>F</kbd>', 'Jump to a file in the diff'],
		['<kbd>?</kbd>', 'This panel'],
		['<kbd>Esc</kbd>', 'Close menus and dialogs'],
		['<kbd>⌘K</kbd>', 'Command palette'],
	];
}
// repos list + config have no detail keys — just movement, their own
// filter/save, and the shared panel. detail views (bug/pr) own '?'
// through their own handlers, so the list dispatch below defers to them.
export function reposShortcutRows() {
	return [
		[
			'<kbd>j</kbd> <kbd>k</kbd> / <kbd>↑</kbd> <kbd>↓</kbd>',
			'Move between repos',
		],
		['<kbd>Enter</kbd>', 'Open the focused repo'],
		['<kbd>/</kbd>', 'Filter repos'],
		['<kbd>?</kbd>', 'This panel'],
		['<kbd>Esc</kbd>', 'Close menus and dialogs'],
		['<kbd>⌘K</kbd>', 'Command palette'],
	];
}
export function configShortcutRows() {
	return [
		['<kbd>⌘S</kbd>', 'Save changes'],
		['<kbd>?</kbd>', 'This panel'],
		['<kbd>Esc</kbd>', 'Close menus and dialogs'],
		['<kbd>⌘K</kbd>', 'Command palette'],
	];
}
export function tasksShortcutRows() {
	return [
		['<kbd>/</kbd>', 'Search tasks'],
		['<kbd>?</kbd>', 'This panel'],
		['<kbd>Esc</kbd>', 'Close menus and dialogs'],
		['<kbd>⌘K</kbd>', 'Command palette'],
	];
}
export function fileShortcutRows() {
	return [
		['<kbd>Tab</kbd>', 'Move through file controls'],
		['<kbd>↑</kbd> <kbd>↓</kbd>', 'Move inside open menus'],
		['<kbd>?</kbd>', 'This panel'],
		['<kbd>Esc</kbd>', 'Close menus, back to the PR'],
		['<kbd>⌘K</kbd>', 'Command palette'],
	];
}
export function openShortcutOverlay(customRows) {
	const box = document.getElementById('modalBox');
	const modal = document.getElementById('modal');
	if (!box || !modal) return;
	kbdOverlayPrevFocus =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	const rows = customRows || [
		[
			'<kbd>j</kbd> <kbd>k</kbd> / <kbd>↑</kbd> <kbd>↓</kbd>',
			'Move between rows',
		],
		['<kbd>Enter</kbd>', 'Open the focused row'],
		['<kbd>Space</kbd>', 'Select the focused row'],
		['<kbd>Shift</kbd> + <kbd>↑</kbd> <kbd>↓</kbd>', 'Extend selection'],
		['<kbd>/</kbd>', 'Focus search'],
		['<kbd>Esc</kbd>', 'Close menus and dialogs'],
		['<kbd>?</kbd>', 'This panel'],
		['drag from a checkbox', 'Select a range of rows'],
		['<kbd>⌘K</kbd>', 'Command palette'],
	];
	box.innerHTML =
		'<div class="modal-pad"><h3 class="modal-title">Keyboard shortcuts</h3><div class="modal-stack">' +
		rows
			.map(
				([keys, what]) =>
					`<div class="kbd-row"><span class="kbd-keys">${keys}</span><span>${what}</span></div>`,
			)
			.join('') +
		'</div><div class="modal-row"><button class="btn" id="kbdOverlayClose">Close</button></div></div>';
	modal.classList.add('open');
	document.getElementById('kbdOverlayClose')?.focus();
	document.getElementById('kbdOverlayClose').onclick = () =>
		closeShortcutOverlay();
}
export function closeShortcutOverlay() {
	document.getElementById('modal')?.classList.remove('open');
	if (kbdOverlayPrevFocus && kbdOverlayPrevFocus.isConnected) {
		try {
			kbdOverlayPrevFocus.focus({ preventScroll: true });
		} catch {}
		kbdOverlayPrevFocus = null;
	}
}
document.addEventListener('click', (e) => {
	if (
		e.target === document.getElementById('modal') &&
		document.getElementById('kbdOverlayClose')
	)
		closeShortcutOverlay();
});
document.addEventListener('keydown', (e) => {
	if (e.key !== 'Escape') return;
	if (!document.getElementById('kbdOverlayClose')) return;
	if (!document.getElementById('modal')?.classList.contains('open')) return;
	// consumed here: app.js's Esc handler runs after this one and backs
	// out of the view when no modal is open — without this it would see
	// the just-closed overlay and kick the user to the list.
	e.preventDefault();
	closeShortcutOverlay();
});

// harden (P0): queue rows navigate only on explicit open affordances
// (title text, Open button, keyboard Enter). Clicks from controls,
// the bulk checkbox cell, or a pointer that moved (text selection,
// drag-select slips) must not leave the queue and lose scroll +
// selection state. Positions are per-element: render() rebuilds rows
// every refresh, so a WeakMap needs no cleanup. Shared with pr-list.js
// — one row contract everywhere.
const _rowPressPos = new WeakMap();
export function trackRowPress(el) {
	el.addEventListener('pointerdown', (e) => {
		_rowPressPos.set(el, { x: e.clientX, y: e.clientY });
	});
}
export function isRowOpenClick(e, el) {
	if (e.defaultPrevented) return false;
	if (e.target.closest('button, a, input, select, textarea, .bulk-check-hit'))
		return false;
	const p = _rowPressPos.get(el);
	if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) return false;
	return true;
}
function openRowBug(el) {
	S.selectedBugId = el.dataset.bugRow;
	S.selectedBugRepo = el.dataset.bugRepo || null;
	S.view = 'bug';
	pushUrl();
	render();
}

function bindQueueRowKeys() {
	if (queueKeysBound) return;
	queueKeysBound = true;
	document.addEventListener('keydown', (e) => {
		if (e.ctrlKey || e.metaKey || e.altKey) return;
		if (isQueueEditableTarget(e.target)) return;
		if (document.querySelector('#modal.open')) return;
		if (e.key === '?') {
			// detail views own '?' through their own handlers — the list
			// dispatch stays out so their rows win without a double-open.
			if (S.view === 'bug' || S.view === 'pr') return;
			e.preventDefault();
			openShortcutOverlay(
				S.view === 'repos'
					? reposShortcutRows()
					: S.view === 'config'
						? configShortcutRows()
						: S.view === 'tasks'
							? tasksShortcutRows()
							: S.view === 'file'
								? fileShortcutRows()
								: undefined,
			);
			return;
		}
		if (e.key === '/') {
			e.preventDefault();
			document.getElementById('filterSearch')?.focus();
			return;
		}
		if (e.key !== 'j' && e.key !== 'k') return;
		if (e.target?.closest?.('[data-bug-row]')) return;
		// topbar focus (palette, refresh, nav) is an explicit context —
		// don't yank it into the queue on a stray keystroke
		if (e.target?.closest?.('.topbar')) return;
		const rows = $app.querySelectorAll('[data-bug-row]');
		if (!rows.length) return;
		e.preventDefault();
		rows[0].focus();
	});
}
// registered at module load, not first queue render — the '?' dispatch
// serves every view (repos/config/tasks/file rows by S.view), so a fresh
// load landing outside the queue still gets a working panel.
bindQueueRowKeys();

function loadComboHist(key) {
	try {
		const raw = JSON.parse(localStorage.getItem(key) || '[]');
		return Array.isArray(raw)
			? raw.filter((s) => typeof s === 'string' && s.trim()).slice(0, 30)
			: [];
	} catch {
		return [];
	}
}

function saveComboHist(key, values) {
	try {
		const seen = new Set();
		const out = [];
		for (const v of values) {
			const t = String(v || '').trim();
			if (!t || seen.has(t.toLowerCase())) continue;
			seen.add(t.toLowerCase());
			out.push(t);
			if (out.length >= 30) break;
		}
		localStorage.setItem(key, JSON.stringify(out));
	} catch {}
}

export function openCreateIssueModal(repo, trackerLabel) {
	const needsRepoPicker = !repo;
	let currentRepo = repo || '';
	let tagAssist = null;
	// GROM-GR-108: suggestions rank against this repo's own bugs
	const corpusFor = (repoName) => {
		const r = (S.overview?.repos || []).find((x) => x.repo === repoName);
		if (!r) return [];
		return [...(r.pendingBugs || []), ...(r.recentlyClosedBugs || [])];
	};
	const getRepo = () =>
		needsRepoPicker
			? document.getElementById('createIssueRepo')?.value || ''
			: repo;
	const box = document.getElementById('modalBox');
	let tracker = trackerLabel || 'tracker';
	if (needsRepoPicker) tracker = 'tracker';
	const labelHist = loadComboHist('grom:issueLabels');
	const assigneeHist = loadComboHist('grom:issueAssignees');
	let repoPickerHtml = '';
	if (needsRepoPicker) {
		const repos = (S.overview?.repos || []).map((r) => r.repo).sort();
		const repoOpts = repos
			.map((r) => `<option value="${esc(r)}">${esc(r)}</option>`)
			.join('');
		repoPickerHtml = `<label class="filter-label">Repo</label><select id="createIssueRepo" class="filter-select" aria-label="Repository"><option value="">Select repo…</option>${repoOpts}</select>`;
	}
	const headerTitle = needsRepoPicker
		? 'New issue'
		: `New issue in ${esc(repo)}`;
	box.innerHTML =
		`<div class="modal-pad create-issue-modal__form">${modalHeaderHtml(headerTitle, `provider: grom`)}` +
		`<div class="modal-stack">${repoPickerHtml}<div class="issue-title-row"><label class="filter-label">Title (required)</label><span class="meta" id="issueTitleCount">0 / 240</span><button class="btn btn--slim" id="issueGenBtn">${icon('sparkles')} Generate</button></div><input id="createIssueTitle" class="filter-input" placeholder="Short, specific — e.g. queue flickers on close" maxlength="240">` +
		`<label class="filter-label">Body (markdown, optional)</label><textarea id="createIssueBody" class="config-input pr-action-text" placeholder="What is wrong, expected vs actual — drop or paste images"></textarea><div class="attach-zone" id="attachZone"><div class="attach-drop" id="attachDrop"><span class="attach-drop__hint">Drop images here, paste (⌘V), or</span> <button type="button" class="btn btn--slim" id="attachPickBtn">Attach images</button><input type="file" id="attachFileInput" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden></div><div class="attach-previews" id="attachPreviews"></div><div class="attach-error meta" id="attachError"></div></div>` +
		`<div class="issue-grid"><div class="field-col"><label class="field-label" for="createIssueLabels">Labels (comma-separated)</label><span class="combo-wrap"><input id="createIssueLabels" class="filter-input" placeholder="bug, P1" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="createIssueLabelsSuggest"><span class="combo-list is-hidden" id="createIssueLabelsSuggest" role="listbox"></span></span><span class="tag-suggest is-hidden" id="createIssueTagSuggest"></span><span class="tag-dup is-hidden" id="createIssueTagDup"></span></div><label class="field-col"><span class="field-label">Priority</span><select id="createIssuePriority" class="filter-select"><option value="">auto</option><option>P1</option><option>P2</option><option>P3</option><option>none</option></select></label></div>` +
		`<div class="issue-grid"><label class="field-col"><span class="field-label">Assignee</span><input id="createIssueAssignee" class="filter-input" placeholder="name" list="createIssueAssigneeList" autocomplete="off"><datalist id="createIssueAssigneeList">${assigneeHist.map((a) => `<option value="${esc(a)}">`).join('')}</datalist></label><label class="field-col"><span class="field-label">Milestone</span><input id="createIssueMilestone" class="filter-input" placeholder="v1.1"></label></div>` +
		`<details class="issue-prompt"><summary class="filter-label">Agent prompt (optional)</summary><textarea id="createIssuePrompt" class="config-input pr-action-text" aria-label="Agent prompt (optional)" placeholder="Extra instructions for Autofix"></textarea></details>` +
		`<label class="field-col"><span class="field-label">Context files (comma-separated paths, optional)</span><input id="createIssueFiles" class="filter-input" placeholder="lib/foo.mjs, dashboard/js/queue.js"></label>` +
		(tracker !== 'detail'
			? `<label class="modal-check"><input type="checkbox" id="createIssueAlso"> Also create on ${esc(tracker)}</label>`
			: '') +
		`</div><div class="modal-row modal-row--spaced"><button class="btn" id="createIssueCancel">Cancel</button><button class="btn primary" id="createIssueDo" disabled>Create issue</button></div></div>`;
	const _modalIssue = document.getElementById('modal');
	_modalIssue.classList.add('is-drawer');
	_modalIssue.classList.add('open');
	const titleEl = document.getElementById('createIssueTitle');
	const doBtn = document.getElementById('createIssueDo');
	const count = document.getElementById('issueTitleCount');
	const repoSelIssue = document.getElementById('createIssueRepo');
	const refreshIssueCreateBtn = () => {
		const needRepo = needsRepoPicker && !getRepo();
		doBtn.disabled = needRepo || !titleEl.value.trim();
	};
	titleEl.addEventListener('input', () => {
		refreshIssueCreateBtn();
		if (count) count.textContent = `${titleEl.value.length} / 240`;
	});
	if (needsRepoPicker && repoSelIssue) {
		repoSelIssue.addEventListener('change', async () => {
			const newRepo = getRepo();
			currentRepo = newRepo;
			if (bodyEl) {
				detachIssueAutocomplete(bodyEl);
				attachIssueAutocomplete(bodyEl, newRepo || '');
			}
			// cleanup staged for previous repo
			if (
				Array.isArray(window._gromStaged) &&
				window._gromStaged.length
			) {
				for (const sid of window._gromStaged.map((s) => s.stagedId)) {
					try {
						await removeStagedAttachment(newRepo || repo, sid);
					} catch {}
				}
				window._gromStaged = [];
				const previews = document.getElementById('attachPreviews');
				if (previews) previews.innerHTML = '';
			}
			// update alsoCreate label if present
			let newTracker = 'tracker';
			try {
				const r = await fetch('/api/config');
				const j = await r.json();
				newTracker =
					j.config?.repos?.[newRepo]?.bugs ||
					j.config?.defaults?.bugs ||
					'tracker';
			} catch {}
			tracker = newTracker;
			const alsoEl = document.getElementById('createIssueAlso');
			if (alsoEl) {
				const label = alsoEl.closest('label');
				if (label)
					label.innerHTML = `<input type="checkbox" id="createIssueAlso"> Also create on ${newTracker}`;
			}
			refreshIssueCreateBtn();
			tagAssist?.refresh();
		});
	}
	titleEl.focus();
	document.getElementById('createIssueCancel').onclick = () => {
		detachIssueAutocomplete(document.getElementById('createIssueBody'));
		closeDrawer({ clear: true });
		const _mI = document.getElementById('modal');
		_mI.classList.remove('is-drawer');
		_mI.classList.remove('open');
		// best-effort cleanup staged orphans
		if (Array.isArray(window._gromStaged) && window._gromStaged.length) {
			for (const sid of window._gromStaged.map((s) => s.stagedId)) {
				removeStagedAttachment(getRepo() || repo, sid).catch(() => {});
			}
			window._gromStaged = [];
		}
	};
	window._gromStaged = [];
	const bodyEl = document.getElementById('createIssueBody');
	attachIssueAutocomplete(bodyEl, getRepo() || repo || '');
	tagAssist = attachTagAssist({
		chipsHost: document.getElementById('createIssueTagSuggest'),
		dupHost: document.getElementById('createIssueTagDup'),
		input: document.getElementById('createIssueLabels'),
		draftEls: [titleEl, bodyEl],
		items: () => corpusFor(getRepo() || repo || ''),
		fallbackLabels: labelHist,
		loadHistory: () => fetchIssueHistory(getRepo() || repo || ''),
	});
	const attachZone = document.getElementById('attachZone');
	const attachDrop = document.getElementById('attachDrop');
	const attachInput = document.getElementById('attachFileInput');
	const attachPickBtn = document.getElementById('attachPickBtn');
	const attachPreviews = document.getElementById('attachPreviews');
	const attachError = document.getElementById('attachError');

	function renderPreviews() {
		if (!attachPreviews) return;
		const staged = window._gromStaged || [];
		if (!staged.length) {
			attachPreviews.innerHTML = '';
			return;
		}
		attachPreviews.innerHTML = staged
			.map((s) => {
				const u = safeAttachmentUrl(s.url);
				const img = u
					? `<img src="${esc(u)}" alt="${esc(s.filename)}">`
					: '';
				return `<div class="attach-thumb">${img}<span class="attach-thumb__name">${esc(s.filename)}</span><button type="button" class="attach-thumb__remove" data-staged-rm="${esc(s.stagedId)}" aria-label="Remove ${esc(s.filename)}">${icon('x')}</button></div>`;
			})
			.join('');
		attachPreviews.querySelectorAll('[data-staged-rm]').forEach((btn) => {
			btn.addEventListener('click', async () => {
				const sid = btn.dataset.stagedRm;
				try {
					await removeStagedAttachment(getRepo() || repo, sid);
				} catch {}
				const cur = window._gromStaged || [];
				const found = cur.find((x) => x.stagedId === sid);
				if (found && bodyEl) {
					// remove inline markdown for this image if present
					bodyEl.value = bodyEl.value
						.split(`![${found.filename}](${found.url})`)
						.join('')
						.split(found.url)
						.join('')
						.replace(/\n{3,}/g, '\n\n');
				}
				window._gromStaged = cur.filter((x) => x.stagedId !== sid);
				renderPreviews();
				if (attachError) attachError.textContent = '';
			});
		});
	}
	function insertAtCursor(text) {
		if (!bodyEl) return;
		const start = bodyEl.selectionStart ?? bodyEl.value.length;
		const end = bodyEl.selectionEnd ?? bodyEl.value.length;
		bodyEl.value =
			bodyEl.value.slice(0, start) + text + bodyEl.value.slice(end);
		bodyEl.focus();
		bodyEl.setSelectionRange(start + text.length, start + text.length);
	}
	async function fileToBase64(file) {
		const buf = await file.arrayBuffer();
		let binary = '';
		const bytes = new Uint8Array(buf);
		for (let i = 0; i < bytes.byteLength; i++)
			binary += String.fromCharCode(bytes[i]);
		return btoa(binary);
	}
	async function handleFiles(files) {
		const list = Array.from(files || []).filter((f) =>
			f.type.startsWith('image/'),
		);
		if (!list.length) return;
		if (attachError) attachError.textContent = '';
		for (const file of list) {
			if (file.size > 5 * 1024 * 1024) {
				if (attachError)
					attachError.textContent = `${file.name} too large (max 5MB)`;
				continue;
			}
			try {
				if (attachDrop) attachDrop.classList.add('is-busy');
				const data = await fileToBase64(file);
				const res = await stageAttachment(getRepo() || repo, {
					filename: file.name,
					mime: file.type,
					data,
				});
				window._gromStaged.push(res);
				const md = `\n![${res.filename}](${res.url})\n`;
				insertAtCursor(md);
				renderPreviews();
			} catch (e) {
				if (attachError)
					attachError.textContent = e.message || String(e);
			} finally {
				if (attachDrop) attachDrop.classList.remove('is-busy');
			}
		}
	}
	attachPickBtn?.addEventListener('click', () => attachInput?.click());
	attachInput?.addEventListener('change', () => {
		handleFiles(attachInput.files);
		attachInput.value = '';
	});
	bodyEl?.addEventListener('paste', (e) => {
		const items = e.clipboardData?.items;
		if (!items) return;
		const imgs = [];
		for (const it of items)
			if (it.type.startsWith('image/')) {
				const f = it.getAsFile();
				if (f) imgs.push(f);
			}
		if (imgs.length) {
			e.preventDefault();
			handleFiles(imgs);
		}
	});
	['dragenter', 'dragover'].forEach((ev) => {
		bodyEl?.addEventListener(ev, (e) => {
			e.preventDefault();
			attachDrop?.classList.add('is-dragging');
			attachZone?.classList.add('is-dragging');
		});
		attachDrop?.addEventListener(ev, (e) => {
			e.preventDefault();
			attachDrop.classList.add('is-dragging');
			attachZone?.classList.add('is-dragging');
		});
	});
	['dragleave', 'drop'].forEach((ev) => {
		bodyEl?.addEventListener(ev, (e) => {
			if (ev === 'drop') {
				e.preventDefault();
				attachDrop?.classList.remove('is-dragging');
				attachZone?.classList.remove('is-dragging');
				const dt = e.dataTransfer;
				if (dt?.files?.length) handleFiles(dt.files);
			} else {
				attachDrop?.classList.remove('is-dragging');
				attachZone?.classList.remove('is-dragging');
			}
		});
		attachDrop?.addEventListener(ev, (e) => {
			if (ev === 'drop') {
				e.preventDefault();
				attachDrop.classList.remove('is-dragging');
				attachZone?.classList.remove('is-dragging');
				const dt = e.dataTransfer;
				if (dt?.files?.length) handleFiles(dt.files);
			} else {
				attachDrop?.classList.remove('is-dragging');
				attachZone?.classList.remove('is-dragging');
			}
		});
	});
	// labels combobox: token-aware suggest from history (current comma-token)
	const labelsEl = document.getElementById('createIssueLabels');
	const suggestEl = document.getElementById('createIssueLabelsSuggest');
	if (labelsEl && suggestEl) {
		const curToken = () => {
			const parts = labelsEl.value.split(',');
			return (parts[parts.length - 1] || '').trim().toLowerCase();
		};
		const usedSet = new Set(
			labelsEl.value
				.split(',')
				.map((s) => s.trim().toLowerCase())
				.filter(Boolean),
		);
		const refresh = () => {
			const tok = curToken();
			const matches = labelHist
				.filter(
					(l) =>
						!usedSet.has(l.toLowerCase()) &&
						(!tok || l.toLowerCase().startsWith(tok)),
				)
				.slice(0, 6);
			if (!matches.length) {
				suggestEl.classList.add('is-hidden');
				suggestEl.innerHTML = '';
				labelsEl.setAttribute('aria-expanded', 'false');
				return;
			}
			suggestEl.innerHTML = matches
				.map(
					(m) =>
						`<button type="button" class="combo-item" data-label-pick="${esc(m)}" role="option">${esc(m)}</button>`,
				)
				.join('');
			suggestEl.classList.remove('is-hidden');
			labelsEl.setAttribute('aria-expanded', 'true');
		};
		labelsEl.addEventListener('input', () => {
			usedSet.clear();
			for (const s of labelsEl.value
				.split(',')
				.map((x) => x.trim().toLowerCase())
				.filter(Boolean))
				usedSet.add(s);
			refresh();
		});
		labelsEl.addEventListener('focus', refresh);
		labelsEl.addEventListener('blur', () => {
			// let mousedown on an item land first
			setTimeout(() => {
				if (suggestEl.contains(document.activeElement)) return;
				suggestEl.classList.add('is-hidden');
				labelsEl.setAttribute('aria-expanded', 'false');
			}, 150);
		});
		const pickLabel = (btn) => {
			const parts = labelsEl.value.split(',');
			parts[parts.length - 1] = ` ${btn.dataset.labelPick}, `;
			labelsEl.value = parts
				.join(',')
				.replace(/^,\s*/, '')
				.replace(/,\s*,/g, ',');
			usedSet.add(btn.dataset.labelPick.toLowerCase());
			labelsEl.focus();
			refresh();
		};
		suggestEl.addEventListener('mousedown', (e) => {
			const btn = e.target.closest('[data-label-pick]');
			if (!btn) return;
			e.preventDefault();
			pickLabel(btn);
		});
		suggestEl.addEventListener('click', (e) => {
			const btn = e.target.closest('[data-label-pick]');
			if (!btn || !btn.isConnected) return;
			pickLabel(btn);
		});
	}
	const genBtn = document.getElementById('issueGenBtn');
	if (genBtn)
		genBtn.onclick = async () => {
			const t = titleEl.value.trim();
			if (!t) {
				showToast('Enter a title first', 2500);
				return;
			}
			const bodyEl = document.getElementById('createIssueBody');
			genBtn.disabled = true;
			if (bodyEl) bodyEl.classList.add('is-generating');
			openDrawer(
				'<div class="busy-row"><span class="spinner spinner--sm"></span><span>Generating body…</span></div>',
			);
			try {
				const r = await fetch('/api/issues/generate', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo: getRepo() || repo, title: t }),
				});
				const j = await r.json().catch(() => ({}));
				if (!r.ok)
					throw new Error(
						j.error || 'generate failed (' + r.status + ')',
					);
				if (bodyEl && j.body) bodyEl.value = j.body;
				// Generate writes the textarea directly — no input event fires,
				// so the tag chips would still describe the pre-generate draft
				tagAssist?.refresh();
				showToast('Generated ✓ — edit before Create', 2500);
				closeDrawer({ clear: true });
			} catch (e) {
				openDrawer(
					`<span class="form-error">Generate failed: ${esc(e.message)}</span>`,
					{ log: true },
				);
			} finally {
				if (bodyEl) bodyEl.classList.remove('is-generating');
				genBtn.disabled = false;
			}
		};
	doBtn.onclick = async () => {
		const effRepo = getRepo() || repo;
		if (needsRepoPicker && !effRepo) {
			showToast('Select a repo');
			return;
		}
		const title = titleEl.value.trim();
		if (!title) return;
		const labels = (
			document.getElementById('createIssueLabels')?.value || ''
		)
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const files = (document.getElementById('createIssueFiles')?.value || '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const stagedIds = (window._gromStaged || []).map((s) => s.stagedId);
		const data = {
			title,
			body: document.getElementById('createIssueBody')?.value || '',
			labels,
			priority:
				document.getElementById('createIssuePriority')?.value ||
				undefined,
			assignee:
				document.getElementById('createIssueAssignee')?.value.trim() ||
				undefined,
			milestone:
				document.getElementById('createIssueMilestone')?.value.trim() ||
				undefined,
			prompt:
				document.getElementById('createIssuePrompt')?.value ||
				undefined,
			contextBundle: files.length ? { files } : undefined,
			stagedIds,
			alsoCreateOnTracker:
				!!document.getElementById('createIssueAlso')?.checked,
		};
		doBtn.disabled = true;
		doBtn.innerHTML = '<span class="spinner"></span> Creating…';
		openDrawer(
			'<div class="busy-row"><span class="spinner spinner--sm"></span><span>Creating issue…</span></div>',
		);
		try {
			const j = await createIssue(effRepo, data);
			detachIssueAutocomplete(document.getElementById('createIssueBody'));
			// the new issue is now part of the tag corpus
			invalidateIssueHistory(effRepo);
			window._gromStaged = [];
			saveComboHist('grom:issueLabels', [...labelHist, ...labels]);
			if (data.assignee)
				saveComboHist('grom:issueAssignees', [
					...loadComboHist('grom:issueAssignees'),
					data.assignee,
				]);
			closeDrawer({ clear: true });
			const _mIssueOk = document.getElementById('modal');
			_mIssueOk.classList.remove('is-drawer');
			_mIssueOk.classList.remove('open');
			showToast(
				`${j.issue?.id || 'issue'} created ✓${j.warning ? ' · ' + j.warning : ''}`,
			);
			let seeded = false;
			try {
				seeded = !!seedCreatedIssue(effRepo, j.issue);
			} catch {}
			if (seeded) {
				render();
				updateChrome();
				load({ isAuto: true })
					.then(() => {
						render();
						updateChrome();
					})
					.catch(() => {});
			} else {
				await load({ isAuto: true });
				render();
				updateChrome();
			}
		} catch (e) {
			openDrawer(`<span class="form-error">${esc(e.message)}</span>`, {
				log: true,
			});
			doBtn.disabled = false;
			doBtn.textContent = 'Create issue';
		}
	};
}

export function bugBulkBarHtml() {
	if (S.view !== 'queue' || !S.overview) return '';
	const all = getFilteredQueue();
	const selectedCount = S.bulkSelectedBugs.size;
	const filteredSelectedCount = all.filter((b) =>
		S.bulkSelectedBugs.has(b.id),
	).length;
	const allFilteredSelected =
		all.length > 0 && all.every((b) => S.bulkSelectedBugs.has(b.id));
	// bulk accept rides the same staged definition as the row action —
	// the button shows whenever the selection holds staged findings.
	const stagedSelected = bulkSelectedBugs().filter(isStagedScan);
	let h =
		'<div class="bulk-bar bulk-bar--queue' +
		(selectedCount ? ' is-active' : '') +
		'">';
	if (S.globalRepo)
		h += `<button class="btn primary btn--new-issue" id="newIssueBtn">+ New issue</button>`;
	h += `<label class="bulk-select"><input type="checkbox" id="bugBulkSelectAll" ${allFilteredSelected ? 'checked' : ''}> <span class="strong">Select all</span> <span class="bulk-meta">· ${all.length} filtered · ${filteredSelectedCount} / ${selectedCount} selected</span></label>`;
	h += '<div class="bulk-side" title="Bugs close directly — no deploy gate">';
	h += '<div class="bulk-actions">';
	h += `<span class="bulk-count">${selectedCount} selected</span>`;
	h += '<button class="btn btn--bulk-clear" id="bugBulkClear">Clear</button>';
	if (stagedSelected.length)
		h += `<button class="btn primary" id="bugBulkAccept" title="Accept files the staged findings as tracker issues (skips the rest)">Accept ${stagedSelected.length} staged</button>`;
	h += `<button class="btn" id="bugBulkAutofix" title="Start autofix for the selected bugs (queue order, 2 per repo at a time)" ${S.bulkAutofixing || !selectedCount ? 'disabled' : ''}>${S.bulkAutofixing ? '<span class="spinner spinner--sm"></span> Fixing…' : 'Autofix selected'}</button>`;
	h += `<button class="btn primary" id="bugBulkClose" ${S.bulkBugging ? 'disabled' : ''}>${S.bulkBugging ? '<span class="spinner"></span> Closing…' : 'Close selected →'}</button>`;
	h += '<button class="btn" id="bugBulkReopen">Reopen selected</button>';
	h += '</div>';
	h += '</div>';
	h += '</div>';
	return h;
}

// staged scan findings anywhere in the bulk selection (filtered or not —
// same merge as openBulkBugModal, so filter-then-select still counts).
export function bulkSelectedBugs() {
	if (!S.overview) return [];
	const all = S.overview.queue || [];
	const filtered = getFilteredQueue().filter((b) =>
		S.bulkSelectedBugs.has(b.id),
	);
	for (const k of S.bulkSelectedBugs) {
		if (!filtered.some((b) => b.id === k)) {
			const found = all.find((b) => b.id === k);
			if (found) filtered.push(found);
		}
	}
	return filtered;
}

export function isStagedScan(b) {
	if (!b) return false;
	const isScan = b.source === 'scan' || String(b.id).startsWith('scan-');
	return (
		isScan &&
		(b.status === 'staged' || b.raw?.status === 'staged' || !b.status)
	);
}

export function bindBugBulkBar() {
	const newBtn = document.getElementById('newIssueBtn');
	if (newBtn)
		newBtn.addEventListener('click', async () => {
			let tracker = 'tracker';
			try {
				const r = await fetch('/api/config');
				const j = await r.json();
				tracker =
					j.config?.repos?.[S.globalRepo]?.bugs ||
					j.config?.defaults?.bugs ||
					'github';
			} catch {}
			openCreateIssueModal(S.globalRepo, tracker);
		});
	// header "Select all" is handled by attachDragSelect's change listener (it
	// also keeps checked/indeterminate in sync with the boxes)
	document.getElementById('bugBulkClear')?.addEventListener('click', () => {
		S.bulkSelectedBugs.clear();
		renderBarMorph();
	});
	document
		.getElementById('bugBulkClose')
		?.addEventListener('click', () => openBulkBugModal('close'));
	document
		.getElementById('bugBulkReopen')
		?.addEventListener('click', () => openBulkBugModal('reopen'));
	document
		.getElementById('bugBulkAutofix')
		?.addEventListener('click', async (e) => {
			if (S.bulkAutofixing) return;
			const ids = [...S.bulkSelectedBugs];
			if (!ids.length) {
				showToast('No bugs selected');
				return;
			}
			const btn = e.currentTarget;
			S.bulkAutofixing = true;
			btn.disabled = true;
			try {
				const r = await fetch('/api/autofix/batch', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ bugIds: ids, background: true }),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				if (j.background && j.taskId) {
					// the drain lives on the server now, so the selection can
					// stay put even while the tab is closed or reloaded.
					if (j.alreadyRunning)
						showToast('Autofix batch already running');
					else
						trackBackgroundTask(
							j.taskId,
							'batch-autofix',
							`Autofix ${j.total || ids.length} selected`,
							{
								total: j.total || ids.length,
								payload: j.task?.payload,
							},
						);
				} else {
					const started = (j.started || []).filter((s) => s.ok);
					const failed = (j.started || []).filter((s) => !s.ok);
					const skipped = j.skipped || [];
					showToast(
						`Autofix: ${started.length} started${failed.length ? `, ${failed.length} failed` : ''}${skipped.length ? `, ${skipped.length} skipped` : ''}`,
					);
				}
			} catch (err) {
				showToast('Autofix failed: ' + err.message);
			} finally {
				S.bulkAutofixing = false;
				render();
			}
		});
	document
		.getElementById('bugBulkAccept')
		?.addEventListener('click', async (e) => {
			const btn = e.currentTarget;
			const staged = bulkSelectedBugs().filter(isStagedScan);
			if (!staged.length || btn.disabled) return;
			const skipped = S.bulkSelectedBugs.size - staged.length;
			for (const b of staged) S.acceptRunning.add(b.id);
			btn.disabled = true;
			btn.setAttribute('aria-busy', 'true');
			btn.classList.add('is-busy');
			let done = 0;
			let failed = 0;
			let lastErr = '';
			try {
				for (const b of staged) {
					btn.replaceChildren(
						fragFromHtml(
							'<span class="spinner spinner--sm"></span>',
						),
					);
					btn.append(`Accepting ${done + 1}/${staged.length}…`);
					try {
						const r = await fetch('/api/scan/promote', {
							method: 'POST',
							headers: { 'Content-Type': 'application/json' },
							body: JSON.stringify({
								repo: b.repo,
								findingId: b.id,
							}),
						});
						const j = await r.json();
						if (!r.ok) throw new Error(j.error || 'failed');
						done++;
					} catch (err) {
						failed++;
						lastErr = err.message;
					} finally {
						S.acceptRunning.delete(b.id);
					}
				}
				showToast(
					failed === 0
						? `Accepted ${done} staged finding${done === 1 ? '' : 's'}${skipped ? ` (skipped ${skipped} non-staged)` : ''}`
						: `Accepted ${done}, ${failed} failed${lastErr ? `: ${lastErr}` : ''}${skipped ? ` (${skipped} non-staged skipped)` : ''}`,
				);
				await load();
				render();
			} finally {
				for (const b of staged) S.acceptRunning.delete(b.id);
			}
		});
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
		showToast('No bugs selected');
		return;
	}
	const box = document.getElementById('modalBox');
	const isClose = action === 'close';
	let lastState = 'resolved';
	try {
		lastState = localStorage.getItem('grom:bugCloseState') || 'resolved';
	} catch {}
	if (lastState !== 'resolved' && lastState !== 'dismissed')
		lastState = 'resolved';
	let h = `<div class="modal-pad"><h3 class="modal-title">${isClose ? `Close ${selected.length} bugs?` : `Reopen ${selected.length} bugs?`}</h3><div class="mono modal-sub">${selected.length} selected</div>`;
	h += `<div class="modal-stack">`;
	const inferSrc = (id) => {
		const v = String(id || '');
		if (v.startsWith('gh-')) return 'github';
		if (v.startsWith('gl-')) return 'gitlab';
		if (v.startsWith('forgejo-')) return 'forgejo';
		if (v.startsWith('monday-')) return 'monday';
		if (v.startsWith('grom-')) return 'grom';
		if (v.startsWith('scan-')) return 'scan';
		if (v.startsWith('bug_')) return 'detail';
		return 'unknown';
	};
	const bySrc = {};
	for (const b of selected) {
		const src = inferSrc(b.id);
		(bySrc[src] = bySrc[src] || []).push(b);
	}
	const srcKeys = Object.keys(bySrc);
	const isMixed = srcKeys.length > 1;
	if (isMixed) {
		h += `<div class="notice notice--warn notice--pad"><span class="state-dot state-dot--amber"></span><span class="filter-label filter-label--warn">Mixed sources — ${esc(srcKeys.join(', '))} — bulk ${isClose ? 'close' : 'reopen'} needs one source. Go back and filter the queue by source first.</span></div>`;
	}
	let shown = 0;
	for (const [src, bugs] of Object.entries(bySrc)) {
		h += `<div class="mono bulk-group-head">${esc(src)} · ${bugs.length}</div>`;
		for (const b of bugs) {
			if (shown >= 12) break;
			h += `<div class="pr-inline-head"><span class="mono bulk-num">${esc(b.id.slice(0, 8))}</span><span class="bulk-title">${esc((b.title || '').slice(0, 60))}</span><span class="mono bulk-repo">${esc(b.repo || '')}</span></div>`;
			shown++;
		}
	}
	if (selected.length > 12)
		h += `<div class="mono modal-sub">…and ${selected.length - 12} more</div>`;
	if (isClose) {
		h += `<div class="field-col"><span class="field-label">Close as</span><label class="modal-check"><input type="radio" name="bulkBugState" value="resolved" ${lastState === 'resolved' ? 'checked' : ''}> <span class="strong">Resolved</span> <span class="muted">— fixed</span></label><label class="modal-check"><input type="radio" name="bulkBugState" value="dismissed" ${lastState === 'dismissed' ? 'checked' : ''}> <span class="strong">Dismissed</span> <span class="muted">— won't fix</span></label></div>`;
	}
	h += `<label class="field-col"><span class="field-label">Reason (optional — posted as a comment before the action)</span><input id="bulkBugReason" class="config-input"></label>`;
	if (isClose)
		h += `<label class="modal-check"><input type="checkbox" id="bulkBugDeleteBranch"> Delete linked branch after close (only where a linked PR branch exists)</label>`;
	h += `<label class="modal-check"><input type="checkbox" id="bulkBugBg" ${selected.length > 5 ? 'checked' : ''}> Run in background</label>`;
	h += `</div><div class="modal-row modal-row--spaced"><button class="btn" id="bulkBugCancel">Cancel</button><button class="btn ${isClose ? 'btn--destructive' : 'primary'}" id="bulkBugDo"${isMixed ? ' disabled title="Mixed sources — filter the queue to one source to continue"' : ''}>${isClose ? `Close ${selected.length} bugs` : `Reopen ${selected.length} bugs`}</button></div></div>`;
	box.innerHTML = h;
	const _modalBulkBug = document.getElementById('modal');
	_modalBulkBug.classList.add('is-drawer');
	_modalBulkBug.classList.add('open');
	document.getElementById('bulkBugCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	let bulkBugMinKey = null;
	document.getElementById('bulkBugDo').onclick = async () => {
		const closeState = isClose
			? document.querySelector('input[name="bulkBugState"]:checked')
					?.value || 'resolved'
			: undefined;
		if (isClose) {
			try {
				localStorage.setItem('grom:bugCloseState', closeState);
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
		S.bulkBugging = true;
		btn.disabled = true;
		btn.innerHTML = `<span class="spinner"></span> ${isClose ? 'Closing' : 'Reopening'}…`;
		openDrawer(
			`<div class="busy-row"><span class="spinner spinner--lg"></span><span>${isClose ? 'Closing' : 'Reopening'} ${selected.length} bugs…</span></div>`,
		);
		const moveTimer = setTimeout(() => {
			const o = document.getElementById('modalDrawerInner');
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
					closeDrawer({ clear: true });
					const _mBB = document.getElementById('modal');
					_mBB.classList.remove('is-drawer');
					_mBB.classList.remove('open');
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
				closeDrawer({ clear: true });
				const _mBgB = document.getElementById('modal');
				_mBgB.classList.remove('is-drawer');
				_mBgB.classList.remove('open');
				trackBackgroundTask(
					j.taskId,
					isClose ? 'bulk-bug-close' : 'bulk-bug-reopen',
					`Bulk ${isClose ? 'close' : 'reopen'} of ${selected.length} bugs`,
					{
						total: selected.length,
						payload: j.task?.payload,
					},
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
			const closedItems = results
				.filter((x) => x.ok && !x.alreadyClosed)
				.map((x) => ({ bugId: x.bugId, repo: x.repo }));
			let html = `<div class="pr__bulk-results">`;
			for (const rr of results) {
				const lbl = `${esc(rr.bugId || '')}`;
				if (rr.ok)
					html += `<div class="pr__bulk-result--ok"><span>${icon('check')}</span><span class="mono pr__small-text">${lbl}</span><span class="pr__small-text">${rr.alreadyClosed ? 'already closed' : rr.alreadyOpen ? 'already open' : isClose ? 'closed' : 'reopened'}${rr.warning ? ' · ' + esc(rr.warning) : ''}</span></div>`;
				else
					html += `<div class="pr__bulk-result--err"><span>${icon('x')}</span><span class="mono pr__small-text">${lbl}</span><span class="pr__small-text">${esc(rr.error || rr.code || 'failed')}</span></div>`;
			}
			html += `</div><div class="pr__bulk-summary">${j.summary ? `${j.summary.succeeded} succeeded · ${j.summary.failed} failed of ${j.summary.total}` : ''}</div>`;
			openDrawer(html, { log: true });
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
					closeDrawer({ clear: true });
					const _mDoneB = document.getElementById('modal');
					_mDoneB.classList.remove('is-drawer');
					_mDoneB.classList.remove('open');
					render();
					updateChrome();
					if (isClose) {
						if (!showBugCloseUndoToast({ items: closedItems }))
							showToast(`Closed ${j.summary.succeeded} bugs ✓`);
					} else showToast(`Reopened ${j.summary.succeeded} bugs ✓`);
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
				if (j.summary && isClose) {
					if (
						!showBugCloseUndoToast({
							items: closedItems,
							failed: j.summary.failed,
						})
					)
						showToast(
							`${j.summary.succeeded} closed, ${j.summary.failed} failed — retry will only retry the ${j.summary.failed} failed`,
						);
				} else if (j.summary)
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
			openDrawer(
				`<span class="pr__error-text">Failed: ${esc(e.message)}</span>`,
				{
					log: true,
				},
			);
			btn.disabled = false;
			btn.textContent = `Retry`;
			S.bulkBugging = false;
		}
	};
}

function bugPrioClassName(prio) {
	const p = prio || 'none';
	return p === 'P1'
		? 'is-p1'
		: p === 'P2'
			? 'is-p2'
			: p === 'P3'
				? 'is-p3'
				: 'is-none';
}
// one status cell definition shared by renderQueue and the auto-refresh
// patch. A promoted finding's status is its filed issue: the compact green
// → #N link replaces the "Accepted" badge so the row doesn't say it twice.
function queueStatusHtml(b) {
	const batch = queueBatchState(b.id, S.tasksCache);
	if (batch?.state === 'queued') {
		return `<span class="badge st-queued" title="Queued for the running bulk task"><span class="ci-dot ci-dot--pending"></span>Queued</span>`;
	}
	if (batch?.state === 'current' && batch.type !== 'batch-autofix') {
		const closing = batch.type === 'bulk-bug-close';
		const label = closing ? 'Closing…' : 'Reopening…';
		const tip = closing ? 'Closing now' : 'Reopening now';
		return `<span class="badge st-in_progress" title="${tip}"><span class="spinner spinner--sm"></span>${label}</span>`;
	}
	const promoted = b.status === 'promoted' || b.raw?.status === 'promoted';
	const raw = String(b.raw?.promotedUrl || '').trim();
	const url = raw.replace(/^[\s\u0000-\u001F]+/, '');
	if (promoted && /^https?:\/\//i.test(url)) {
		const num =
			url.match(/\/(?:issues|pull|merge_requests)\/(\d+)/i)?.[1] ||
			url.split('/').pop();
		const label = `Accepted → #${num}`;
		return `<a class="badge st-promoted is-link" href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(`${label} · filed as a tracker issue`)}" aria-label="${esc(`${label} · open the filed issue`)}">→ #${esc(num)}</a>`;
	}
	return statusBadge(b.status || b.state || 'open', b);
}

// cell-only patch: status/priority/title text on rows that already exist.
// Never touches selection, action cells, labels, or age.
function patchQueueCells(q, rows) {
	const prios = ['is-p1', 'is-p2', 'is-p3', 'is-none'];
	for (let i = 0; i < q.length; i++) {
		const b = q[i];
		const row = rows[i];
		const cell =
			row.querySelector('[data-bind="status"]') ||
			row.querySelector('.row-status');
		if (!cell) return false;
		if (cell.contains(document.activeElement)) return false;
		let changed = false;
		const want = queueStatusHtml(b);
		if (cell.innerHTML !== want) {
			cell.innerHTML = want;
			changed = true;
		}
		const prio = b.priority || 'none';
		const wantPrio = bugPrioClassName(prio);
		for (const c of prios)
			if (row.classList.contains(c) !== (c === wantPrio)) {
				row.classList.toggle(c, c === wantPrio);
				changed = true;
			}
		const keyRef = keyedBugRef(b.id, b.repo) || normBugId(b.id);
		const aria = `${prio} ${keyRef}: ${b.title} — activate to open`;
		if (row.getAttribute('aria-label') !== aria) {
			row.setAttribute('aria-label', aria);
			changed = true;
		}
		const title = `${prio} · ${keyRef} · ${b.title}`;
		if (row.getAttribute('title') !== title) {
			row.setAttribute('title', title);
			changed = true;
		}
		if (changed) flashFresh(row);
	}
	return true;
}

// GROM-g-91 / GROM-GR-111: patch the queue in place on auto-refresh. `diff`
// (from diffOverview) additionally lets one row arrive or leave without
// repainting the list — arrivals slide in, departures fold away. Returns true
// only when the DOM now matches live data; anything the patch cannot express
// (reorder, a batch of arrivals, an open overlay) keeps the banner path.
export function patchQueueRows(diff) {
	try {
		if (!S.overview) return false;
		if (document.getElementById('modal')?.classList.contains('open'))
			return false;
		if (document.querySelector('.status-pop.is-open')) return false;
		if (document.querySelector('.ds-band[data-shown]')) return false;
		const q = getFilteredQueue();
		// rows already folding away are gone as far as the live list is concerned
		const rows = [...$app.querySelectorAll('[data-bug-row]')].filter(
			(r) => !r.hasAttribute('data-exiting'),
		);
		if (!q.length || !rows.length) return false;
		if (diff?.moved) return false;
		const liveIds = q.map((b) => b.id);
		const domIds = rows.map((r) => r.getAttribute('data-bug-row'));
		const domSet = new Set(domIds);
		const liveSet = new Set(liveIds);
		const missing = liveIds.filter((id) => !domSet.has(id));
		const stale = rows.filter(
			(r) => !liveSet.has(r.getAttribute('data-bug-row')),
		);
		// one arrival and/or one departure per tick — a batch (bulk close,
		// filter switch) is a repaint, not a patch
		if (missing.length > 1 || stale.length > 1) return false;
		if (!missing.length && !stale.length) {
			for (let i = 0; i < rows.length; i++)
				if (domIds[i] !== liveIds[i]) return false;
			return patchQueueCells(q, rows);
		}
		const list = $app.querySelector('[data-list="bugs"]');
		if (!list) return false;
		// build everything before touching the DOM so a bailout changes nothing
		const prByBug = new Map();
		for (const r of S.overview.repos || [])
			for (const pr of r.openPRs || [])
				if (pr.linkedBugId || pr.detailBugId)
					prByBug.set(pr.linkedBugId || pr.detailBugId, {
						pr,
						repo: r.repo,
					});
		const arrivals = new Map();
		for (const id of missing) {
			const bug = q.find((b) => b.id === id);
			if (!bug) return false;
			const frag = bugRowFrag(bug, prByBug.get(id));
			const node = frag.querySelector('[data-bug-row]');
			if (!node) return false;
			arrivals.set(id, node);
		}
		for (let i = 0; i < liveIds.length; i++) {
			const node = arrivals.get(liveIds[i]);
			if (!node) continue;
			// nearest surviving row below it is the insertion anchor
			let anchor = null;
			for (let k = i + 1; k < liveIds.length; k++) {
				anchor = rows.find(
					(r) => r.getAttribute('data-bug-row') === liveIds[k],
				);
				if (anchor) break;
			}
			list.insertBefore(node, anchor);
			bindBugRow(node);
			animateRowIn(node);
		}
		for (const row of stale) {
			const id = row.getAttribute('data-bug-row');
			S.bulkSelectedBugs.delete(id);
			if (queueAnchorKey === id) queueAnchorKey = null;
			animateRowOut(row);
		}
		// verify the order the patch produced matches live, then refresh cells
		const after = [...list.querySelectorAll('[data-bug-row]')].filter(
			(r) => !r.hasAttribute('data-exiting'),
		);
		if (after.length !== liveIds.length) return false;
		for (let i = 0; i < after.length; i++)
			if (after[i].getAttribute('data-bug-row') !== liveIds[i])
				return false;
		return patchQueueCells(q, after);
	} catch {
		return false;
	}
}

// one row definition shared by renderQueue and the auto-refresh insert
// patch, so a patched-in row can never drift from a freshly painted one.
function buildRowActions(rowActionEl, b, hit, hasPR, scanSlot) {
	const batch = queueBatchState(b.id, S.tasksCache);
	const batchAutofix =
		batch?.state === 'current' && batch.type === 'batch-autofix';
	const autofixRunning = S.autofixRunning.has(b.id);
	const isAutofix = autofixRunning || batchAutofix;
	const isScan = b.source === 'scan' || String(b.id).startsWith('scan-');
	const isPromoted =
		isScan && (b.status === 'promoted' || b.raw?.status === 'promoted');
	const isStaged = isStagedScan(b);
	// only staged findings get Accept/Dismiss — once promoted, the filed
	// issue owns the lifecycle and the status column carries its link.
	if (isScan && !hasPR && isStaged) {
		const p = document.createElement('button');
		p.className = 'btn btn--promote';
		p.dataset.scanPromote = b.id;
		p.dataset.scanRepo = b.repo;
		p.title = 'Accept files this as a tracker issue';
		p.setAttribute('aria-label', 'Accept as tracker issue');
		if (S.acceptRunning.has(b.id)) {
			p.disabled = true;
			p.setAttribute('aria-busy', 'true');
			p.classList.add('is-busy');
			p.appendChild(
				fragFromHtml('<span class="spinner spinner--sm"></span>'),
			);
			p.append('Accepting…');
		} else {
			p.textContent = 'Accept';
		}
		rowActionEl.appendChild(p);
		const d = document.createElement('button');
		d.className = 'btn btn--mini';
		d.dataset.scanDismiss = b.id;
		d.dataset.scanRepo = b.repo;
		d.textContent = 'Dismiss';
		rowActionEl.appendChild(d);
	}
	if (isAutofix) {
		const v = document.createElement('button');
		v.className = 'btn-review is-busy';
		v.dataset.task = 'log';
		v.dataset.id = autofixRunning ? b.id : batch?.taskId || b.id;
		v.title =
			'Autofix running — view the task log' +
			(!hasPR && scanSlot
				? ' · click the row title to open the bug'
				: '');
		v.textContent = 'View log →';
		rowActionEl.appendChild(v);
		if (hasPR || !scanSlot) {
			const o = document.createElement('button');
			o.className = 'btn btn--mini';
			o.dataset.bugOpen = b.id;
			o.title = 'Open the bug';
			o.textContent = 'Open';
			rowActionEl.appendChild(o);
		}
	} else {
		if (!isScan || isPromoted) buildFixButton(b, rowActionEl);
		const o = document.createElement('button');
		o.className = 'btn-review';
		o.dataset.bugOpen = b.id;
		o.textContent = 'Open →';
		rowActionEl.appendChild(o);
	}
}

// Row Fix control: one button that opens a portaled menu for the per-issue
// autonomy profile. The menu lives on <body> with fixed geometry because bug
// rows clip overflow (`.bug-row { overflow: clip }`) — an in-row dropdown
// gets cut off the moment it opens.
let autofixMenuEl = null;
function closeAutofixMenu() {
	const menu = autofixMenuEl;
	if (!menu) return;
	menu.classList.add('is-hidden');
	const trigger = menu._trigger;
	if (trigger) {
		trigger.setAttribute('aria-expanded', 'false');
		menu._trigger = null;
	}
}
function ensureAutofixMenu() {
	if (autofixMenuEl?.isConnected) return autofixMenuEl;
	const menu = document.createElement('div');
	menu.className = 'dropdown is-hidden autofix-menu';
	menu.setAttribute('role', 'menu');
	const items = [
		[null, 'Fix — repo profile', 'Use the repo/issue autonomy profile'],
		['observe', 'Fix only', 'Open a PR and stop — no auto-merge'],
		[
			'assist',
			'Fix & ship',
			'Open a PR, auto-merge when green, close + clean',
		],
		[
			'autopilot',
			'Fix & deploy',
			'Also batch-deploy opt-in envs when the repo is quiet',
		],
	];
	for (const [autonomy, label, title] of items) {
		const item = document.createElement('button');
		item.type = 'button';
		item.setAttribute('role', 'menuitem');
		item.title = title;
		item.textContent = label;
		if (autonomy) item.dataset.autonomy = autonomy;
		item.addEventListener('click', (e) => {
			e.stopPropagation();
			const bugId = menu.dataset.bugId;
			const repo = menu.dataset.bugRepo;
			closeAutofixMenu();
			if (bugId) startRowAutofix(bugId, repo, autonomy);
		});
		menu.appendChild(item);
	}
	document.body.appendChild(menu);
	document.addEventListener('click', (e) => {
		if (menu.classList.contains('is-hidden')) return;
		if (e.target.closest?.('.autofix-menu, [data-autofix-toggle]')) return;
		closeAutofixMenu();
	});
	document.addEventListener('keydown', (e) => {
		if (e.key === 'Escape') closeAutofixMenu();
	});
	window.addEventListener('scroll', closeAutofixMenu, true);
	window.addEventListener('resize', closeAutofixMenu);
	autofixMenuEl = menu;
	return menu;
}
function openAutofixMenu(trigger, bugId, repo) {
	const menu = ensureAutofixMenu();
	menu.dataset.bugId = bugId;
	menu.dataset.bugRepo = repo || '';
	menu._trigger = trigger;
	trigger.setAttribute('aria-expanded', 'true');
	menu.classList.remove('is-hidden');
	// geometry is measured, not styled per row: pin under the trigger, flip
	// above when the menu would run off the bottom, and clamp the right edge.
	const r = trigger.getBoundingClientRect();
	const mh = menu.offsetHeight;
	const gap = 4;
	const top =
		r.bottom + gap + mh > window.innerHeight - 8
			? Math.max(8, r.top - mh - gap)
			: r.bottom + gap;
	const right = Math.max(8, window.innerWidth - r.right);
	menu.style.setProperty('--autofix-menu-top', `${Math.round(top)}px`);
	menu.style.setProperty('--autofix-menu-right', `${Math.round(right)}px`);
	menu.querySelector('[role="menuitem"]')?.focus();
}

function buildFixButton(b, rowActionEl) {
	const btn = document.createElement('button');
	btn.type = 'button';
	btn.className = 'btn btn--mini fix-menu-btn';
	btn.dataset.autofixToggle = b.id;
	btn.dataset.autofixRepo = b.repo;
	btn.setAttribute('aria-haspopup', 'menu');
	btn.setAttribute('aria-expanded', 'false');
	btn.title = 'Autofix — pick how far it should go';
	btn.append('Fix');
	btn.appendChild(fragFromHtml(icon('chevron-down', { size: 12 })));
	rowActionEl.appendChild(btn);
}

// Optimistic start: the menu closes before POST /api/autofix resolves (a
// second or two while the server sets up the worktree), so paint the row's
// running state now and let reconcile's 30s grace keep it from flickering
// until the server job shows up. A failed start rolls the mark back.
function markAutofixStarting(bugId, repo) {
	const job = { bugId, repo: repo || null, status: 'running' };
	S.autofixRunning.add(bugId);
	if (!S.autofixJobs.some((j) => j.bugId === bugId)) S.autofixJobs.push(job);
	S._optimisticAutofix.set(bugId, { ts: Date.now(), job });
}
function rollbackAutofixStarting(bugId) {
	S.autofixRunning.delete(bugId);
	S._optimisticAutofix.delete(bugId);
	const i = S.autofixJobs.findIndex((j) => j.bugId === bugId);
	if (i !== -1) S.autofixJobs.splice(i, 1);
}
// Per-issue override + plain fix all go through one API call.
async function startRowAutofix(bugId, repo, autonomy) {
	if (!bugId || S.autofixRunning.has(bugId)) return;
	markAutofixStarting(bugId, repo);
	try {
		render();
	} catch {}
	try {
		const r = await fetch('/api/autofix', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({
				bugId,
				...(autonomy ? { autonomy } : {}),
			}),
		});
		const j = await r.json();
		if (!r.ok) throw new Error(j.error || 'failed');
		showToast(
			j.alreadyRunning
				? `Autofix already running for ${bugId}`
				: `Autofix started for ${bugId}${autonomy ? ` · ${autonomy}` : ''}`,
		);
		render();
	} catch (e) {
		rollbackAutofixStarting(bugId);
		try {
			render();
		} catch {}
		showToast('Autofix failed: ' + e.message);
	}
}

function bugRowFrag(b, hit) {
	const repoShort = b.repo.split('/')[1];
	const batch = queueBatchState(b.id, S.tasksCache);
	const isAutofix =
		S.autofixRunning.has(b.id) ||
		(batch?.state === 'current' && batch.type === 'batch-autofix');
	const isScan = b.source === 'scan' || String(b.id).startsWith('scan-');
	const bugId = normBugId(b.id);
	// grom-54: canonical keyed reference when the repo has a key
	const keyRef = keyedBugRef(b.id, b.repo) || bugId;
	const scanMeta = isScan ? `: Scan ${b.category || 'finding'}` : '';
	const hasPR = !!hit;
	const isSel = S.bulkSelectedBugs.has(b.id);
	const prio = b.priority || 'none';
	const labelPills = labelsHtml(b.labels, 3);
	const rowFrag = clone('bug-row');
	const row = rowFrag.querySelector('[data-bug-row]');
	row.dataset.bugRow = b.id;
	row.dataset.bugRepo = b.repo;
	row.setAttribute(
		'aria-label',
		`${prio} ${keyRef}: ${b.title} — activate to open`,
	);
	row.setAttribute('title', `${prio} · ${keyRef} · ${b.title}`);
	if (b.isSecurityVulnerability) row.classList.add('sec');
	if (isAutofix) row.classList.add('is-autofix');
	if (isScan) row.classList.add('is-scan');
	row.classList.add(
		prio === 'P1'
			? 'is-p1'
			: prio === 'P2'
				? 'is-p2'
				: prio === 'P3'
					? 'is-p3'
					: 'is-none',
	);
	if (isSel) row.classList.add('is-selected');
	const check = row.querySelector('[data-bug-bulk]');
	check.dataset.bugBulk = b.id;
	if (isSel) check.checked = true;
	check.setAttribute('aria-label', `Select ${prio} ${bugId}`);
	row.querySelector('[data-bind="repoShort"]').textContent = repoShort;
	const repoMeta = row.querySelector('[data-bind="repoMeta"]');
	if (b.isSecurityVulnerability) {
		const sec = document.createElement('span');
		sec.className = 'badge sec';
		sec.textContent = 'SEC';
		repoMeta.appendChild(sec);
	}
	if (isAutofix) {
		const mini = document.createElement('div');
		mini.className = 'autofix-mini';
		mini.appendChild(
			fragFromHtml('<span class="spinner spinner--sm"></span>'),
		);
		const lbl = document.createElement('span');
		lbl.className = 'autofix-mini-label';
		lbl.textContent = 'Autofix';
		mini.appendChild(lbl);
		repoMeta.appendChild(mini);
	}
	row.querySelector('.row-id').setAttribute('title', b.id);
	row.querySelector('[data-bind="keyRef"]').textContent = keyRef;
	const prSlot = row.querySelector('[data-bind="prLink"]');
	if (hasPR) {
		const link = document.createElement('button');
		link.type = 'button';
		link.className = 'row-pr-link';
		link.dataset.pr = String(hit.pr.number);
		link.dataset.repo = hit.repo;
		link.title = `Open PR #${hit.pr.number} in ${hit.repo}`;
		link.textContent = `PR #${hit.pr.number}`;
		prSlot.replaceChildren(link);
	} else prSlot.remove();
	row.querySelector('[data-bind="title"]').textContent = b.title;
	const fileMeta = row.querySelector('[data-bind="fileMeta"]');
	if (b.filePath || scanMeta)
		fileMeta.textContent = (b.filePath || '') + scanMeta;
	else fileMeta.remove();
	const labelsSlot = row.querySelector('[data-bind="labels"]');
	if (labelPills) labelsSlot.replaceChildren(fragFromHtml(labelPills));
	else labelsSlot.remove();
	row.querySelector('[data-bind="status"]').replaceChildren(
		fragFromHtml(queueStatusHtml(b)),
	);
	row.querySelector('[data-bind="age"]').textContent = fmtAge(b.createdAt);
	row.querySelector('[data-bind="date"]').textContent = fmtDate(b.createdAt);
	const actionEl = row.querySelector('[data-bind="actions"]');
	const hasScanSlot =
		isScan &&
		!hasPR &&
		(b.status === 'promoted' ||
			b.raw?.status === 'promoted' ||
			b.status === 'staged' ||
			b.raw?.status === 'staged' ||
			!b.status);
	buildRowActions(actionEl, b, hit, hasPR, hasScanSlot);
	return rowFrag;
}

export function renderQueue() {
	// drop the previous drag-select bindings (window/document listeners included)
	queueDrag?.destroy();
	queueDrag = null;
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
	// typing re-renders on every keystroke — hand focus (and caret) back to
	// the search box on every exit path, not just the full-list path below.
	const restoreSearchFocus = () => {
		if (!wasSearchFocused) return;
		const el = document.getElementById('filterSearch');
		if (!el) return;
		el.focus();
		if (wasSearchSelection)
			try {
				el.setSelectionRange(
					wasSearchSelection[0],
					wasSearchSelection[1],
				);
			} catch {}
	};
	const prevScrollY = window.scrollY;
	const bulkBarHtml = bugBulkBarHtml();
	// filter panel is a live node with module-load bindings — sync it while
	// attached, detach around each innerHTML rebuild, then re-place per path.
	const filterPanel = document.getElementById('filterPanel');
	const q = getFilteredQueue();
	if (!S.overview.queue.length) {
		syncFilterPanel();
		filterPanel?.remove();
		$app.innerHTML = emptyState({
			icon: 'inbox',
			title: 'All clear',
			sub: 'No pending bugs.',
		});
		if (filterPanel) $app.before(filterPanel);
		restoreSearchFocus();
		return;
	}
	if (!q.length) {
		syncFilterPanel();
		filterPanel?.remove();
		if (S.globalRepo != null) {
			const repoHasBugs = S.overview.queue.some(
				(b) => b.repo === S.globalRepo,
			);
			if (repoHasBugs) {
				$app.innerHTML = emptyState({
					icon: 'search',
					title: 'No bugs match filters',
					actionHtml: `<button class="btn" onclick="document.getElementById('filterClear').click()">Clear filters</button>`,
				});
			} else {
				$app.innerHTML = emptyState({
					icon: 'folder',
					title: `No pending bugs in ${S.globalRepo}`,
					actionHtml: `<button class="btn btn--clear" id="clearFocusQueueBtn">Clear focus</button>`,
				});
				document
					.getElementById('clearFocusQueueBtn')
					?.addEventListener('click', () => setGlobalRepo(null));
			}
			if (filterPanel) $app.before(filterPanel);
			restoreSearchFocus();
			return;
		}
		$app.innerHTML = emptyState({
			icon: 'search',
			title: 'No bugs match filters',
			actionHtml: `<button class="btn" onclick="document.getElementById('filterClear').click()">Clear filters</button>`,
		});
		if (filterPanel) $app.before(filterPanel);
		restoreSearchFocus();
		return;
	}
	// GROM-GR-68 pilot: rows stamp views/shared/bug-row.html, the shell
	// stamps views/queue.html. Text slots use textContent (no esc needed);
	// html islands (list head, bulk bar, chips, status, labels) stay as
	// already-escaped fragments via fragFromHtml.
	const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
	if (!isViewReady('queue')) {
		$app.innerHTML = skeletonFor('queue');
		if (filterPanel) $app.before(filterPanel);
		ensureView('queue')
			.then(() => {
				if (S.view === 'queue') {
					render();
					updateChrome();
				}
			})
			.catch((e) => {
				try {
					console.warn('[queue] view load failed', e);
				} catch {}
				const why = esc(e?.message || 'unknown error');
				$app.innerHTML = errorState({
					title: 'Failed to load queue view',
					sub: why,
					retryId: 'queueViewRetry',
				});
				document
					.getElementById('queueViewRetry')
					?.addEventListener('click', () => render());
			});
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
	const viewFrag = clone('queue-view');
	const listEl = viewFrag.querySelector('[data-list="bugs"]');
	for (const b of q) listEl.appendChild(bugRowFrag(b, prByBug.get(b.id)));
	filterPanel?.remove();
	const activeChips = activeQueueFilters();
	if (activeChips.length <= 8) showAllChips = false;
	const shownChips =
		!showAllChips && activeChips.length > 8
			? activeChips.slice(0, 8)
			: activeChips;
	const sortMenuItems = [...QUEUE_SORT_VALUES]
		.map(
			(v) =>
				`<button type="button" role="menuitemradio" aria-checked="${v === S.filterState.sort}" data-queue-sort="${v}">${esc(QUEUE_SORT_LABELS[v] || v)}</button>`,
		)
		.join('');
	const sortControl = `<div class="sort-menu-wrap"><button type="button" class="ctrl-pill ctrl-pill--btn" id="queueSortPill" title="Sort bugs" aria-haspopup="menu" aria-expanded="false">P1 → P3 · oldest</button><div class="dropdown is-hidden" id="queueSortMenu" role="menu" aria-label="Sort bugs">${sortMenuItems}</div></div>`;
	const kbdBtn = `<button type="button" class="btn btn--mini kbd-head-btn" id="kbdOverlayBtn" aria-label="Show all keyboard shortcuts" title="Keyboard shortcuts: j/k move · Enter open · Space select · / search">?</button>`;
	const chipsToggle =
		activeChips.length > 8
			? `<button type="button" class="filter-chip filter-chip--more" id="chipsExpand" aria-expanded="${showAllChips}">${showAllChips ? 'Show less' : `+${activeChips.length - 8} more`}</button>`
			: '';
	viewFrag.querySelector('[data-bind="listHead"]').replaceChildren(
		fragFromHtml(
			listHeadHtml({
				title: 'Queue',
				sortLabel: 'Sort:',
				sortControl,
				filterId: 'filterBtn',
				filterLabel: 'Filter',
				filterActive: activeChips.length,
				actions: kbdBtn,
			}),
		),
	);
	const filtersSlot = viewFrag.querySelector('[data-bind="activeFilters"]');
	if (activeChips.length)
		filtersSlot.replaceChildren(
			fragFromHtml(
				'<div class="active-filters" id="activeFilters" role="group" aria-label="Active filters">' +
					shownChips.map(filterChipHtml).join('') +
					chipsToggle +
					'</div>',
			),
		);
	else filtersSlot.remove();
	viewFrag
		.querySelector('[data-bind="bulkBar"]')
		.replaceChildren(fragFromHtml(bulkBarHtml));
	$app.replaceChildren(viewFrag);
	try {
		const ms = performance.now() - t0;
		if (ms > 30)
			console.warn(
				`[queue] slow render ${Math.round(ms)}ms for ${q.length} rows`,
			);
	} catch {}
	const headEl = document.getElementById('tableHead');
	const bulkEl = $app.querySelector('.list-card > .bulk-bar--queue');
	if (filterPanel) (bulkEl ?? headEl ?? $app).before(filterPanel);
	bindBugBulkBar();
	bindQueueEvents();
	bindBugBulkEvents();
	document
		.getElementById('kbdOverlayBtn')
		?.addEventListener('click', openShortcutOverlay);
	queueDrag = attachDragSelect($app.querySelector('.queue-wrap .list-card'), {
		rows: () => [...$app.querySelectorAll('[data-bug-row]')],
		boxOf: (row) => row.querySelector('[data-bug-bulk]'),
		cellOf: (row) => row.querySelector('.bulk-check-hit'),
		headerBox: document.getElementById('bugBulkSelectAll'),
		aboveEl: document.getElementById('tableHead'),
		keyOf: (row) => row.dataset.bugRow,
		getAnchor: () => queueAnchorKey,
		setAnchor: (key) => {
			queueAnchorKey = key;
		},
		onToggle: (key, checked) => {
			if (checked) S.bulkSelectedBugs.add(key);
			else S.bulkSelectedBugs.delete(key);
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
			const meta = document.querySelector('.bulk-bar--queue .bulk-meta');
			if (meta)
				meta.textContent = `· ${total} filtered · ${selected} / ${S.bulkSelectedBugs.size} selected`;
		},
		noun: 'bug',
	});
	syncFilterPanel();
	// auto-refresh safe — preserve search focus + scroll like the PR list
	restoreSearchFocus();
	if (typeof prevScrollY === 'number' && window.scrollY !== prevScrollY) {
		window.scrollTo(0, prevScrollY);
	}
}

export function bindBugBulkEvents() {
	$app.querySelectorAll('.bulk-check-hit').forEach((hit) => {
		hit.addEventListener('click', (e) => e.stopPropagation());
	});
}

// per-row wiring, shared by a full render and the auto-refresh insert patch
// (a patched-in row must behave exactly like a painted one).
export function bindBugRow(row) {
	row.querySelectorAll('[data-autofix-toggle]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			if (el.getAttribute('aria-expanded') === 'true') {
				closeAutofixMenu();
				return;
			}
			openAutofixMenu(
				el,
				el.dataset.autofixToggle,
				el.dataset.autofixRepo || row.dataset.bugRepo,
			);
		}),
	);
	row.querySelectorAll('[data-bug]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			S.selectedBugId = el.dataset.bug;
			S.selectedBugRepo = row.dataset.bugRepo || null;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	row.querySelectorAll('[data-bug-open]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			S.selectedBugId = el.dataset.bugOpen;
			S.selectedBugRepo = row.dataset.bugRepo || null;
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	row.querySelectorAll('[data-pr][data-repo]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			S.selectedRepo = el.dataset.repo;
			S.selectedPR = el.dataset.pr;
			S.view = 'pr';
			pushUrl();
			render();
		}),
	);
	row.querySelectorAll('[data-scan-promote]').forEach((el) =>
		el.addEventListener('click', async (e) => {
			e.stopPropagation();
			const id = el.dataset.scanPromote,
				repo = el.dataset.scanRepo;
			if (S.acceptRunning.has(id)) return;
			S.acceptRunning.add(id);
			el.disabled = true;
			el.setAttribute('aria-busy', 'true');
			el.classList.add('is-busy');
			el.replaceChildren(
				fragFromHtml('<span class="spinner spinner--sm"></span>'),
			);
			el.append('Accepting…');
			try {
				const r = await fetch('/api/scan/promote', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo, findingId: id }),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				S.acceptRunning.delete(id);
				showToast('Accepted ' + id + ' → ' + (j.url || 'issue'));
				await load();
				render();
			} catch (err) {
				S.acceptRunning.delete(id);
				showToast('Accept failed: ' + err.message);
				if (el.isConnected) {
					el.removeAttribute('aria-busy');
					el.classList.remove('is-busy');
					el.textContent = 'Retry accept';
					el.disabled = false;
				} else {
					render();
				}
			}
		}),
	);
	row.querySelectorAll('[data-scan-dismiss]').forEach((el) =>
		el.addEventListener('click', async (e) => {
			e.stopPropagation();
			const id = el.dataset.scanDismiss,
				repo = el.dataset.scanRepo;
			// drawer confirm (same modal-as-drawer as bulk close) —
			// no native dialog, focus returns to the row on cancel.
			const box = document.getElementById('modalBox');
			const _m = document.getElementById('modal');
			const returnFocus = () => {
				try {
					el.focus({ preventScroll: true });
				} catch {}
			};
			box.innerHTML = `<div class="modal-pad"><h3 class="modal-title">Dismiss ${esc(id)}?</h3><div class="mono modal-sub">The finding stays in scan history — it just leaves the queue.</div><div class="modal-row modal-row--spaced"><button class="btn" id="scanDismissCancel">Cancel</button><button class="btn btn--destructive" id="scanDismissDo">Dismiss</button></div></div>`;
			_m.classList.add('is-drawer');
			_m.classList.add('open');
			document.getElementById('scanDismissCancel').onclick = () => {
				closeDrawer({ clear: true });
				_m.classList.remove('is-drawer');
				_m.classList.remove('open');
				returnFocus();
			};
			document.getElementById('scanDismissDo').onclick = async () => {
				document.getElementById('scanDismissDo').disabled = true;
				document.getElementById('scanDismissDo').textContent =
					'Dismissing…';
				try {
					const r = await fetch('/api/scan/dismiss', {
						method: 'POST',
						headers: { 'Content-Type': 'application/json' },
						body: JSON.stringify({ repo, findingId: id }),
					});
					const j = await r.json();
					if (!r.ok) throw new Error(j.error || 'failed');
					closeDrawer({ clear: true });
					_m.classList.remove('is-drawer');
					_m.classList.remove('open');
					if (pruneBugFromOverview(id)) {
						render();
						updateChrome();
					}
					showToast('Dismissed ' + id);
					load().then(() => {
						render();
					});
				} catch (err) {
					closeDrawer({ clear: true });
					_m.classList.remove('is-drawer');
					_m.classList.remove('open');
					showToast('Dismiss failed: ' + err.message);
					returnFocus();
				}
			};
		}),
	);
	row.querySelectorAll('.bulk-check-hit').forEach((hit) =>
		hit.addEventListener('click', (e) => e.stopPropagation()),
	);
	trackRowPress(row);
	row.addEventListener('click', (e) => {
		if (!isRowOpenClick(e, row)) return;
		openRowBug(row);
	});
	row.addEventListener('keydown', (e) => {
		if (e.target !== row) return;
		if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
			S.selectedBugId = row.dataset.bugRow;
			S.selectedBugRepo = row.dataset.bugRepo || null;
			S.view = 'bug';
			pushUrl();
			render();
			return;
		}
		// Space toggles bulk on the focused row — the mouse-free
		// equivalent of clicking its checkbox.
		if (
			(e.key === ' ' || e.key === 'Spacebar') &&
			!e.ctrlKey &&
			!e.metaKey &&
			!e.altKey
		) {
			e.preventDefault();
			const id = row.dataset.bugRow;
			if (S.bulkSelectedBugs.has(id)) S.bulkSelectedBugs.delete(id);
			else {
				S.bulkSelectedBugs.add(id);
				queueAnchorKey = id;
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
		// the keyboard equivalent of drag-select.
		if (dir && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
			e.preventDefault();
			const rows = [...$app.querySelectorAll('[data-bug-row]')];
			const curIdx = rows.indexOf(row);
			const nextIdx = curIdx + dir;
			if (nextIdx < 0 || nextIdx >= rows.length) return;
			const anchorId = queueAnchorKey ?? row.dataset.bugRow;
			const anchorIdx = rows.findIndex(
				(r) => r.dataset.bugRow === anchorId,
			);
			const lo = Math.min(anchorIdx < 0 ? curIdx : anchorIdx, nextIdx);
			const hi = Math.max(anchorIdx < 0 ? curIdx : anchorIdx, nextIdx);
			for (let i = lo; i <= hi; i++)
				S.bulkSelectedBugs.add(rows[i].dataset.bugRow);
			queueAnchorKey = anchorId;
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
		const rows = [...$app.querySelectorAll('[data-bug-row]')];
		focusQueueRowAt(rows, rows.indexOf(row) + dir);
	});
}

export function bindQueueEvents() {
	$app.querySelectorAll('[data-bug-row]').forEach(bindBugRow);
	bindQueueRowKeys();
	// sort menu (pill as anchor): same open/close/keyboard contract
	// as the other menus — focus moves in only on keyboard open
	{
		const btn = document.getElementById('queueSortPill');
		const menu = document.getElementById('queueSortMenu');
		if (btn && menu) {
			const close = (returnFocus) => {
				menu.classList.add('is-hidden');
				btn.setAttribute('aria-expanded', 'false');
				if (returnFocus) btn.focus();
			};
			const open = (moveFocus) => {
				menu.classList.remove('is-hidden');
				btn.setAttribute('aria-expanded', 'true');
				// flip to left-aligned when right-aligned would stick out
				// past the card — .list-card clips overflow, so measure
				// against it on every open (class only, no inline styles).
				const card = btn.closest('.list-card');
				if (card) {
					const mr = menu.getBoundingClientRect();
					const cr = card.getBoundingClientRect();
					menu.classList.toggle('is-flip', mr.left < cr.left + 4);
				}
				// vertical flip against the viewport — tall grouped menu
				// near the fold pins above the pill instead. composes
				// with .is-flip; class only, no inline styles.
				menu.classList.toggle('is-above', false);
				{
					const r = menu.getBoundingClientRect();
					menu.classList.toggle(
						'is-above',
						r.bottom > window.innerHeight - 4 &&
							r.top > r.height + 8,
					);
				}
				if (!moveFocus) return;
				const cur =
					menu.querySelector('[aria-checked="true"]') ||
					menu.querySelector('[role="menuitemradio"]');
				cur?.focus();
			};
			btn.addEventListener('click', (e) => {
				if (menu.classList.contains('is-hidden')) open(e.detail === 0);
				else close(true);
			});
			menu.addEventListener('click', (e) => {
				const item = e.target.closest('[data-queue-sort]');
				if (!item) return;
				e.stopPropagation();
				setQueueSort(item.dataset.queueSort);
				document.getElementById('queueSortPill')?.focus();
			});
			document.addEventListener('click', (e) => {
				if (menu.classList.contains('is-hidden')) return;
				if (btn.contains(e.target) || menu.contains(e.target)) return;
				close(false);
			});
			document.addEventListener('keydown', (e) => {
				if (menu.classList.contains('is-hidden')) return;
				if (e.key === 'Escape') {
					e.preventDefault();
					close(true);
					return;
				}
				if (!menu.contains(document.activeElement)) return;
				const items = [
					...menu.querySelectorAll('[role="menuitemradio"]'),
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
	}
	document.getElementById('chipsExpand')?.addEventListener('click', () => {
		showAllChips = !showAllChips;
		render();
	});
}
export function bindRepoBugEvents() {
	const rowRepo = (el) =>
		el.closest?.('[data-bug-row]')?.dataset.bugRepo || null;
	$app.querySelectorAll('[data-bug]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.preventDefault();
			e.stopPropagation();
			S.selectedBugId = el.dataset.bug;
			S.selectedBugRepo = rowRepo(el);
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-bug-open]').forEach((el) =>
		el.addEventListener('click', (e) => {
			e.stopPropagation();
			S.selectedBugId = el.dataset.bugOpen;
			S.selectedBugRepo = rowRepo(el);
			S.view = 'bug';
			pushUrl();
			render();
		}),
	);
	$app.querySelectorAll('[data-bug-row]').forEach((el) => {
		trackRowPress(el);
		el.addEventListener('click', (e) => {
			if (!isRowOpenClick(e, el)) return;
			openRowBug(el);
		});
	});
	$app.querySelectorAll('[data-bug-row]').forEach((el) =>
		el.addEventListener('keydown', (e) => {
			if (e.target !== el) return;
			if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
				S.selectedBugId = el.dataset.bugRow;
				S.selectedBugRepo = el.dataset.bugRepo || null;
				S.view = 'bug';
				pushUrl();
				render();
				return;
			}
			// Space toggles bulk on the focused row — the mouse-free
			// equivalent of clicking its checkbox.
			if (
				(e.key === ' ' || e.key === 'Spacebar') &&
				!e.ctrlKey &&
				!e.metaKey &&
				!e.altKey
			) {
				e.preventDefault();
				const id = el.dataset.bugRow;
				if (S.bulkSelectedBugs.has(id)) S.bulkSelectedBugs.delete(id);
				else {
					S.bulkSelectedBugs.add(id);
					queueAnchorKey = id;
				}
				const label = el.getAttribute('aria-label');
				renderBarMorph();
				updateChrome();
				if (label) {
					try {
						document
							.querySelector(
								`[aria-label="${CSS.escape(label)}"]`,
							)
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
			// the keyboard equivalent of drag-select.
			if (dir && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
				e.preventDefault();
				const rows = [...$app.querySelectorAll('[data-bug-row]')];
				const curIdx = rows.indexOf(el);
				const nextIdx = curIdx + dir;
				if (nextIdx < 0 || nextIdx >= rows.length) return;
				const anchorId = queueAnchorKey ?? el.dataset.bugRow;
				const anchorIdx = rows.findIndex(
					(r) => r.dataset.bugRow === anchorId,
				);
				const lo = Math.min(
					anchorIdx < 0 ? curIdx : anchorIdx,
					nextIdx,
				);
				const hi = Math.max(
					anchorIdx < 0 ? curIdx : anchorIdx,
					nextIdx,
				);
				for (let i = lo; i <= hi; i++)
					S.bulkSelectedBugs.add(rows[i].dataset.bugRow);
				queueAnchorKey = anchorId;
				const label = rows[nextIdx].getAttribute('aria-label');
				renderBarMorph();
				updateChrome();
				if (label) {
					try {
						document
							.querySelector(
								`[aria-label="${CSS.escape(label)}"]`,
							)
							?.focus({ preventScroll: true });
					} catch {}
				}
				return;
			}
			if (!dir || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey)
				return;
			e.preventDefault();
			const rows = [...$app.querySelectorAll('[data-bug-row]')];
			focusQueueRowAt(rows, rows.indexOf(el) + dir);
		}),
	);
	bindQueueRowKeys();
}
