// bug-detail.js — bug detail view (autofix, close/reopen) (GH #115: split from dashboard/index.html).
import { S, $app } from './state.js';
import { skeletonFor } from './skeleton.js';
import { emptyState, errorState } from './empty-state.js';
import { hydrateDiscussionSlot } from './discussions.js';
import { icon } from './icons.js';
import {
	esc,
	safeAttachmentUrl,
	fmtAge,
	fmtDate,
	headerPriorityPill,
	headerSecFlag,
	mdToHtml,
	ansiToHtml,
	closeResultSummaryHtml,
	prCommentDate,
	prLinkedIssueIdsOf,
	stripAnsi,
	labelsHtml,
	linkifyFileRefs,
	statusBadge,
	isTerminalStatus,
	canonicalBugRef,
	scmRepoUrl,
	scmIssuesUrl,
	getRepoScmHost,
} from './utils.js';
import {
	fetchBugComments,
	peekBugComments,
	postBugComment,
	updateIssue,
	updateBugStatus,
	stageAttachment,
	removeStagedAttachment,
	fetchIssueHistory,
	invalidateIssueHistory,
} from './api.js';
import {
	attachIssueAutocomplete,
	detachIssueAutocomplete,
} from './issue-autocomplete.js';
import { pushUrl, replaceUrl } from './router.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import { openShortcutOverlay, bugShortcutRows } from './queue.js';
import { AUTOFIX_STOPPED } from './autofix.js';
import { ensureFreshView } from './stale-banner.js';
import {
	load,
	pruneBugFromOverview,
	patchIssueInOverview,
	markBugClosed,
	unmarkBugClosed,
} from './overview-store.js';
import { trackBackgroundTask, refreshTasks } from './tasks.js';
import { scheduleDockUpdate } from './bottom-dock.js';
import { openDrawer, closeDrawer, modalHeaderHtml } from './modal-drawer.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import { highlightCodeBlocks } from './highlight.js';
import { armCopyFeedback, flashCopied } from './copy-feedback.js';
import { attachTagAssist } from './tag-suggest.js';
import { showBugCloseUndoToast } from './undo-actions.js';

// survives the full re-render renderBug() does on every update (grom-114) —
// keyed per bug so navigating to another one doesn't inherit the open state
let _bugTimelineOpenFor = null;
// half-typed comments survive a poll-driven re-render, keyed `repo#bugId`
const _bugCommentDrafts = {};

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

export function openEditGromModal(bug, repo) {
	const raw = bug.raw || bug;
	const box = document.getElementById('modalBox');
	const labelHist = loadComboHist('grom:issueLabels');
	const assigneeHist = loadComboHist('grom:issueAssignees');
	const curLabels = (raw.labels || bug.labels || []).join(', ');
	const curPriority = raw.priority || bug.priority || '';
	const curFiles = (() => {
		const cb = raw.contextBundle || bug.contextBundle;
		if (!cb) return '';
		if (Array.isArray(cb.files))
			return cb.files
				.map((f) => (typeof f === 'string' ? f : f.path || ''))
				.filter(Boolean)
				.join(', ');
		if (typeof cb === 'string') return cb;
		return '';
	})();
	const curAttachments = Array.isArray(raw.attachments)
		? raw.attachments
		: Array.isArray(bug.attachments)
			? bug.attachments
			: [];
	box.innerHTML =
		`<div class="modal-pad create-issue-modal__form"><h3 class="modal-title">Edit ${esc(bug.id)} in ${esc(repo)}</h3>` +
		`<div class="modal-stack"><div class="issue-title-row"><label class="filter-label" for="editIssueTitle">Title (required)</label><span class="meta" id="editIssueTitleCount">${esc(String((raw.title || bug.title || '').length))} / 240</span><button class="btn btn--slim" id="editIssueGenBtn">Generate</button></div><input id="editIssueTitle" class="filter-input" value="${esc(raw.title || bug.title || '')}" maxlength="240">` +
		`<label class="filter-label" for="editIssueBody">Body (markdown, optional)</label><textarea id="editIssueBody" class="config-input pr-action-text" placeholder="What is wrong, expected vs actual">${esc(raw.body || bug.body || bug.summary || '')}</textarea><div class="attach-zone" id="editAttachZone"><div class="attach-drop" id="editAttachDrop"><span class="attach-drop__hint">Drop images here, paste (⌘V), or</span> <button type="button" class="btn btn--slim" id="editAttachPickBtn">Attach images</button><input type="file" id="editAttachFileInput" accept="image/png,image/jpeg,image/gif,image/webp" multiple hidden></div><div class="attach-previews" id="editAttachPreviews"></div><div class="attach-error meta" id="editAttachError"></div></div>` +
		`<div class="edit-existing-attachments" id="editExistingAttachments"></div>` +
		`<div class="issue-grid"><div class="field-col"><label class="field-label" for="editIssueLabels">Labels (comma-separated)</label><span class="combo-wrap"><input id="editIssueLabels" class="filter-input" value="${esc(curLabels)}" autocomplete="off" role="combobox" aria-expanded="false" aria-controls="editIssueLabelsSuggest"><span class="combo-list is-hidden" id="editIssueLabelsSuggest" role="listbox"></span></span><span class="tag-suggest is-hidden" id="editIssueTagSuggest"></span><span class="tag-dup is-hidden" id="editIssueTagDup"></span></div><label class="field-col"><span class="field-label">Priority</span><select id="editIssuePriority" class="filter-select"><option value="">auto</option><option value="P1" ${curPriority === 'P1' ? 'selected' : ''}>P1</option><option value="P2" ${curPriority === 'P2' ? 'selected' : ''}>P2</option><option value="P3" ${curPriority === 'P3' ? 'selected' : ''}>P3</option><option value="none" ${curPriority === 'none' ? 'selected' : ''}>none</option></select></label></div>` +
		`<div class="issue-grid"><label class="field-col"><span class="field-label">Assignee</span><input id="editIssueAssignee" class="filter-input" value="${esc(raw.assignee || '')}" list="editIssueAssigneeList" autocomplete="off"><datalist id="editIssueAssigneeList">${assigneeHist.map((a) => `<option value="${esc(a)}">`).join('')}</datalist></label><label class="field-col"><span class="field-label">Milestone</span><input id="editIssueMilestone" class="filter-input" value="${esc(raw.milestone || '')}" placeholder="v1.1"></label></div>` +
		`<details class="issue-prompt"><summary class="filter-label">Agent prompt (optional)</summary><textarea id="editIssuePrompt" class="config-input pr-action-text" aria-label="Agent prompt (optional)">${esc(raw.prompt || '')}</textarea></details>` +
		`<label class="field-col"><span class="field-label">Context files (comma-separated paths, optional)</span><input id="editIssueFiles" class="filter-input" value="${esc(curFiles)}" placeholder="lib/foo.mjs, dashboard/js/queue.js"></label>` +
		`</div><div class="modal-row modal-row--spaced"><button class="btn" id="editIssueCancel">Cancel</button><button class="btn primary" id="editIssueDo">Save</button></div><div id="editIssueOut" class="stream modal-output"></div></div>`;
	document.getElementById('modal').classList.add('open');
	const titleEl = document.getElementById('editIssueTitle');
	const doBtn = document.getElementById('editIssueDo');
	const count = document.getElementById('editIssueTitleCount');
	const bodyEl = document.getElementById('editIssueBody');
	const attachZone = document.getElementById('editAttachZone');
	const attachDrop = document.getElementById('editAttachDrop');
	const attachInput = document.getElementById('editAttachFileInput');
	const attachPickBtn = document.getElementById('editAttachPickBtn');
	const attachPreviews = document.getElementById('editAttachPreviews');
	const attachError = document.getElementById('editAttachError');
	const existingWrap = document.getElementById('editExistingAttachments');
	titleEl.addEventListener('input', () => {
		doBtn.disabled = !titleEl.value.trim();
		if (count) count.textContent = `${titleEl.value.length} / 240`;
	});
	doBtn.disabled = !titleEl.value.trim();
	titleEl.focus();
	document.getElementById('editIssueCancel').onclick = () => {
		detachIssueAutocomplete(document.getElementById('editIssueBody'));
		document.getElementById('modal').classList.remove('open');
		if (
			Array.isArray(window._gromEditStaged) &&
			window._gromEditStaged.length
		) {
			for (const sid of window._gromEditStaged.map((s) => s.stagedId)) {
				removeStagedAttachment(repo, sid).catch(() => {});
			}
			window._gromEditStaged = [];
		}
		if (Array.isArray(window._gromEditRemove)) window._gromEditRemove = [];
	};
	window._gromEditStaged = [];
	attachIssueAutocomplete(bodyEl, repo);
	window._gromEditRemove = [];
	function renderExisting() {
		if (!existingWrap) return;
		const cur = curAttachments.filter(
			(a) => !window._gromEditRemove.includes(a.storedAs),
		);
		if (!cur.length) {
			existingWrap.innerHTML = '';
			return;
		}
		existingWrap.innerHTML = `<div class="filter-label">Existing attachments</div><div class="attach-previews">${cur
			.map((a) => {
				const u = safeAttachmentUrl(a.url);
				const img = u
					? `<img src="${esc(u)}" alt="${esc(a.filename)}">`
					: '';
				return `<div class="attach-thumb">${img}<span class="attach-thumb__name">${esc(a.filename)}</span><button type="button" class="attach-thumb__remove" data-existing-rm="${esc(a.storedAs)}" aria-label="Remove ${esc(a.filename)}">${icon('x')}</button></div>`;
			})
			.join('')}</div>`;
		existingWrap.querySelectorAll('[data-existing-rm]').forEach((btn) => {
			btn.addEventListener('click', () => {
				window._gromEditRemove.push(btn.dataset.existingRm);
				renderExisting();
				if (bodyEl) {
					const att = curAttachments.find(
						(x) => x.storedAs === btn.dataset.existingRm,
					);
					if (att)
						bodyEl.value = bodyEl.value
							.split(att.url)
							.join('')
							.replace(/\n{3,}/g, '\n\n');
				}
			});
		});
	}
	renderExisting();
	function renderPreviews() {
		if (!attachPreviews) return;
		const staged = window._gromEditStaged || [];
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
					await removeStagedAttachment(repo, sid);
				} catch {}
				const cur = window._gromEditStaged || [];
				const found = cur.find((x) => x.stagedId === sid);
				if (found && bodyEl)
					bodyEl.value = bodyEl.value
						.split(`![${found.filename}](${found.url})`)
						.join('')
						.split(found.url)
						.join('')
						.replace(/\n{3,}/g, '\n\n');
				window._gromEditStaged = cur.filter((x) => x.stagedId !== sid);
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
				const res = await stageAttachment(repo, {
					filename: file.name,
					mime: file.type,
					data,
				});
				window._gromEditStaged.push(res);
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
	const labelsEl = document.getElementById('editIssueLabels');
	const suggestEl = document.getElementById('editIssueLabelsSuggest');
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
	// GROM-GR-108: rank tags against this repo's own bugs (local, no LLM)
	const tagAssist = attachTagAssist({
		chipsHost: document.getElementById('editIssueTagSuggest'),
		dupHost: document.getElementById('editIssueTagDup'),
		input: labelsEl,
		draftEls: [titleEl, bodyEl],
		fallbackLabels: labelHist,
		items: () => {
			const r = (S.overview?.repos || []).find((x) => x.repo === repo);
			if (!r) return [];
			return [...(r.pendingBugs || []), ...(r.recentlyClosedBugs || [])];
		},
		loadHistory: () => fetchIssueHistory(repo),
	});
	const genBtn = document.getElementById('editIssueGenBtn');
	if (genBtn)
		genBtn.onclick = async () => {
			const t = titleEl.value.trim();
			if (!t) {
				showToast('Enter a title first', 2500);
				return;
			}
			const out = document.getElementById('editIssueOut');
			genBtn.disabled = true;
			if (bodyEl) bodyEl.classList.add('is-generating');
			out.classList.add('is-visible');
			out.innerHTML =
				'<div class="busy-row"><span class="spinner spinner--sm"></span><span>Generating body…</span></div>';
			try {
				const r = await fetch('/api/issues/generate', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo, title: t }),
				});
				const j = await r.json().catch(() => ({}));
				if (!r.ok)
					throw new Error(
						j.error || 'generate failed (' + r.status + ')',
					);
				if (bodyEl && j.body) bodyEl.value = j.body;
				// Generate writes the textarea directly — no input event fires,
				// so the tag chips would still describe the pre-generate draft
				tagAssist.refresh();
				showToast('Generated ✓', 2500);
				out.classList.remove('is-visible');
				out.innerHTML = '';
			} catch (e) {
				out.innerHTML = `<span class="form-error">Generate failed: ${esc(e.message)}</span>`;
			} finally {
				if (bodyEl) bodyEl.classList.remove('is-generating');
				genBtn.disabled = false;
			}
		};
	doBtn.onclick = async () => {
		const title = titleEl.value.trim();
		if (!title) return;
		const labels = (document.getElementById('editIssueLabels')?.value || '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const files = (document.getElementById('editIssueFiles')?.value || '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		const stagedIds = (window._gromEditStaged || []).map((s) => s.stagedId);
		const removeAttachments = window._gromEditRemove || [];
		const prioSel =
			document.getElementById('editIssuePriority')?.value || '';
		const patch = {
			title,
			body: bodyEl?.value || '',
			labels,
			...(prioSel ? { priority: prioSel } : {}),
			assignee:
				document.getElementById('editIssueAssignee')?.value.trim() ||
				null,
			milestone:
				document.getElementById('editIssueMilestone')?.value.trim() ||
				null,
			prompt: document.getElementById('editIssuePrompt')?.value || null,
			contextBundle: files.length ? { files } : null,
			stagedIds,
			removeAttachments,
		};
		const out = document.getElementById('editIssueOut');
		doBtn.disabled = true;
		doBtn.innerHTML = '<span class="spinner"></span> Saving…';
		out.classList.add('is-visible');
		out.innerHTML =
			'<div class="busy-row"><span class="spinner spinner--sm"></span><span>Saving…</span></div>';
		try {
			const issue = await updateIssue(bug.id, repo, patch);
			detachIssueAutocomplete(document.getElementById('editIssueBody'));
			window._gromEditStaged = [];
			window._gromEditRemove = [];
			saveComboHist('grom:issueLabels', [...labelHist, ...labels]);
			const ass = document
				.getElementById('editIssueAssignee')
				?.value.trim();
			if (ass)
				saveComboHist('grom:issueAssignees', [
					...loadComboHist('grom:issueAssignees'),
					ass,
				]);
			document.getElementById('modal').classList.remove('open');
			showToast(`${issue.id || bug.id} updated ✓`);
			try {
				patchIssueInOverview(repo, issue);
			} catch {}
			if (window._bugCommentsCache)
				delete window._bugCommentsCache[`${repo || ''}:${bug.id}`];
			updateChrome();
			renderBug();
			load({ isAuto: true })
				.catch(() => {})
				.then(() => {
					if (S.view === 'bug' && S.selectedBugId === bug.id)
						renderBug();
				});
		} catch (e) {
			out.innerHTML = `<span class="form-error">${esc(e.message)}</span>`;
			doBtn.disabled = false;
			doBtn.textContent = 'Save';
		}
	};
}

export function openBugCloseModal(bugId, repo, defaultState) {
	ensureFreshView();
	const ctx = window._bugCloseCtx || {};
	const src =
		ctx.source ||
		(String(bugId).startsWith('scan-')
			? 'scan'
			: String(bugId).startsWith('gh-')
				? 'github'
				: String(bugId).startsWith('gl-')
					? 'gitlab'
					: String(bugId).startsWith('forgejo-')
						? 'forgejo'
						: String(bugId).startsWith('monday-')
							? 'monday'
							: 'detail');
	const labels =
		src === 'scan'
			? { resolved: 'Fixed', dismissed: 'Dismissed' }
			: src === 'detail'
				? {
						resolved: 'Resolved (fixed)',
						dismissed: `Dismissed (won't fix)`,
					}
				: src === 'monday'
					? { resolved: 'Resolved', dismissed: 'Dismissed' }
					: { resolved: 'Closed', dismissed: 'Closed' };
	const meta = src === 'detail' ? 'Also closes linked GitHub issues.' : null;
	const canBranch = !!(ctx.linkedOpen && ctx.branch);
	// no linked branch (e.g. an SCM-imported issue with no PR) — omit the
	// row entirely instead of showing a disabled checkbox with an empty name
	const branchRow = canBranch
		? `<label class="modal-check"><input type="checkbox" id="bugCloseDeleteBranch"> Delete branch ${esc(ctx.branch)} after close</label>`
		: '';
	// github/forgejo issues only have open/closed — resolved vs dismissed is
	// meaningless there, so show a single state instead of two identical radios
	const multiState = src === 'scan' || src === 'detail' || src === 'monday';
	const stateRadios = multiState
		? `<label class="modal-check"><input type="radio" name="bugCloseState" value="resolved" ${defaultState !== 'dismissed' ? 'checked' : ''}> <span class="strong">${esc(labels.resolved)}</span></label><label class="modal-check"><input type="radio" name="bugCloseState" value="dismissed" ${defaultState === 'dismissed' ? 'checked' : ''}> <span class="strong">${esc(labels.dismissed)}</span></label>`
		: `<label class="modal-check"><input type="radio" name="bugCloseState" value="resolved" checked> <span class="strong">${esc(labels.resolved)}</span></label>`;
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="modal-pad pr-action-modal">${modalHeaderHtml(`Close ${esc(bugId)}?`, `provider: ${src}`)}${meta ? `<div class="meta">${esc(meta)}</div>` : ''}<div class="pr-action-stack">${stateRadios}<label class="field-col"><span class="field-label">Reason (optional — posted as a comment before close)</span><textarea id="bugCloseReason" class="config-input pr-action-text"></textarea></label>${branchRow}<label class="modal-check"><input type="checkbox" id="bugCloseBg"> Run in background</label></div><div class="modal-row modal-row--spaced"><button class="btn" id="bugCloseCancel">Cancel</button><button class="btn danger" id="bugCloseDo">Close</button></div></div>`;
	const _modalBugClose = document.getElementById('modal');
	_modalBugClose.classList.add('is-drawer');
	_modalBugClose.classList.add('open');
	(
		document.querySelector('input[name="bugCloseState"]:checked') ||
		document.getElementById('bugCloseCancel')
	)?.focus();
	document.getElementById('bugCloseCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	document.getElementById('bugCloseDo').onclick = async () => {
		const closeState =
			document.querySelector('input[name="bugCloseState"]:checked')
				?.value || 'resolved';
		try {
			localStorage.setItem('grom:bugCloseState', closeState);
		} catch {}
		const comment =
			(document.getElementById('bugCloseReason')?.value || '').trim() ||
			null;
		const deleteBranch = !!document.getElementById('bugCloseDeleteBranch')
			?.checked;
		const bg = !!document.getElementById('bugCloseBg')?.checked;
		const btn = document.getElementById('bugCloseDo');
		const cancelBtn = document.getElementById('bugCloseCancel');
		openDrawer(ansiToHtml('Closing…'));
		btn.disabled = true;
		if (cancelBtn) cancelBtn.disabled = true;
		try {
			const r = await fetch('/api/close', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					bugId,
					closeState,
					repo,
					comment,
					deleteBranch:
						deleteBranch && canBranch ? ctx.branch : false,
					background: bg,
				}),
			});
			const j = await r.json();
			if (!r.ok && !j.background)
				throw new Error(j.error || 'close failed');
			if (j.background && j.taskId) {
				closeDrawer({ clear: true });
				const _mBg = document.getElementById('modal');
				_mBg.classList.remove('is-drawer');
				_mBg.classList.remove('open');
				try {
					pruneBugFromOverview(bugId);
					markBugClosed(bugId);
					// a close changes the tag corpus
					invalidateIssueHistory(repo);
					updateChrome();
				} catch {}
				trackBackgroundTask(j.taskId, 'bug-close', 'Closing ' + bugId);
				return;
			}
			const already =
				j.detailResult?.alreadyClosed ||
				j.githubResult?.alreadyClosed ||
				j.gitlabResult?.alreadyClosed ||
				j.forgejoResult?.alreadyClosed;
			try {
				pruneBugFromOverview(bugId);
				markBugClosed(bugId);
				// a close changes the tag corpus
				invalidateIssueHistory(repo);
				updateChrome();
			} catch {}
			if (window._bugCommentsCache)
				delete window._bugCommentsCache[`${repo || ''}:${bugId}`];
			if (already) {
				showToast(j.warning || 'Already closed — refreshed', 3500);
			} else {
				showBugCloseUndoToast({
					items: [{ bugId, repo }],
					note: j.warning || null,
				});
			}
			openDrawer(
				ansiToHtml(
					already ? 'Already closed — refreshed.' : `Closed ✓`,
				) +
					(j.warning
						? `<div class="meta">branch: ${esc(j.warning)}</div>`
						: '') +
					closeResultSummaryHtml(j),
				{ log: true },
			);
			btn.innerHTML = icon('check') + ' Done';
			setTimeout(async () => {
				closeDrawer({ clear: true });
				const _mDone = document.getElementById('modal');
				_mDone.classList.remove('is-drawer');
				_mDone.classList.remove('open');
				S.view = 'queue';
				pushUrl();
				render();
				await load();
			}, 450);
		} catch (e) {
			openDrawer(ansiToHtml('Failed: ' + e.message), { log: true });
			btn.disabled = false;
			btn.textContent = 'Close';
			if (cancelBtn) cancelBtn.disabled = false;
		}
	};
}

export function openBugReopenModal(bugId, repo) {
	const _srcReopen = (() => {
		try {
			const ctx = window._bugCloseCtx || {};
			if (ctx.source) return ctx.source;
			const id = String(bugId);
			if (id.startsWith('scan-')) return 'scan';
			if (id.startsWith('gh-')) return 'github';
			if (id.startsWith('gl-')) return 'gitlab';
			if (id.startsWith('forgejo-')) return 'forgejo';
			if (id.startsWith('monday-')) return 'monday';
			return 'detail';
		} catch {
			return 'detail';
		}
	})();
	const box = document.getElementById('modalBox');
	box.innerHTML = `<div class="modal-pad pr-action-modal">${modalHeaderHtml(`Reopen ${esc(bugId)}?`, `provider: ${_srcReopen}`)}<div class="pr-action-stack"><label class="field-col"><span class="field-label">Reason (optional — posted as a comment before reopen)</span><textarea id="bugReopenReason" class="config-input pr-action-text"></textarea></label><label class="modal-check"><input type="checkbox" id="bugReopenBg"> Run in background</label></div><div class="modal-row modal-row--spaced"><button class="btn" id="bugReopenCancel">Cancel</button><button class="btn primary" id="bugReopenDo">Reopen</button></div></div>`;
	const _modalReopen = document.getElementById('modal');
	_modalReopen.classList.add('is-drawer');
	_modalReopen.classList.add('open');
	(
		document.getElementById('bugReopenReason') ||
		document.getElementById('bugReopenCancel')
	)?.focus();
	document.getElementById('bugReopenCancel').onclick = () => {
		closeDrawer({ clear: true });
		const _m = document.getElementById('modal');
		_m.classList.remove('is-drawer');
		_m.classList.remove('open');
	};
	document.getElementById('bugReopenDo').onclick = async () => {
		const comment =
			(document.getElementById('bugReopenReason')?.value || '').trim() ||
			null;
		const bg = !!document.getElementById('bugReopenBg')?.checked;
		const btn = document.getElementById('bugReopenDo');
		const cancelBtn = document.getElementById('bugReopenCancel');
		openDrawer(ansiToHtml('Reopening…'));
		btn.disabled = true;
		if (cancelBtn) cancelBtn.disabled = true;
		try {
			const r = await fetch(
				`/api/bugs/${encodeURIComponent(bugId)}/reopen`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo, comment, background: bg }),
				},
			);
			const j = await r.json();
			if (!r.ok && !j.background)
				throw new Error(j.error || 'reopen failed');
			if (j.background && j.taskId) {
				closeDrawer({ clear: true });
				const _mBg2 = document.getElementById('modal');
				_mBg2.classList.remove('is-drawer');
				_mBg2.classList.remove('open');
				try {
					unmarkBugClosed(bugId);
				} catch {}
				trackBackgroundTask(
					j.taskId,
					'bug-reopen',
					'Reopening ' + bugId,
				);
				return;
			}
			if (window._bugCommentsCache)
				delete window._bugCommentsCache[`${repo || ''}:${bugId}`];
			try {
				unmarkBugClosed(bugId);
			} catch {}
			showToast(
				j.alreadyOpen ? 'Already open — refreshed' : 'Reopened ✓',
				2500,
			);
			openDrawer(
				ansiToHtml(
					j.alreadyOpen ? 'Already open — refreshed.' : 'Reopened ✓',
				),
				{ log: true },
			);
			btn.innerHTML = icon('check') + ' Done';
			setTimeout(async () => {
				closeDrawer({ clear: true });
				const _mDone2 = document.getElementById('modal');
				_mDone2.classList.remove('is-drawer');
				_mDone2.classList.remove('open');
				await load();
				renderBug();
			}, 450);
		} catch (e) {
			openDrawer(ansiToHtml('Failed: ' + e.message), { log: true });
			btn.disabled = false;
			btn.textContent = 'Reopen';
			if (cancelBtn) cancelBtn.disabled = false;
		}
	};
}

export async function renderBug() {
	const bugId = S.selectedBugId;
	const myGen = ++S.bugPollGen;
	$app.innerHTML = `<div class="bug-detail__topbar"><button class="btn" id="backBtn" aria-label="Back to queue">← <span class="btn-label">Queue</span></button></div>${skeletonFor('bug')}`;
	document.getElementById('backBtn').addEventListener('click', () => {
		S.view = 'queue';
		pushUrl();
		render();
	});
	let bug = null;
	if (S.overview) {
		for (const r of S.overview.repos) {
			if (S.selectedBugRepo && r.repo !== S.selectedBugRepo) continue;
			const f = (r.pendingBugs || []).find((b) => b.id === bugId);
			if (f) {
				bug = { ...f, repo: r.repo };
				break;
			}
		}
	}
	if (!bug) {
		try {
			// GROM-21: pass ?repo= when known — closed grom issues are in no
			// overview, and the server probes that repo's grom store first.
			const hint =
				S.globalRepo || S.selectedRepo || S.pendingGlobalRepo || '';
			const qs =
				hint && hint.includes('/')
					? `?repo=${encodeURIComponent(hint)}`
					: '';
			const ctrl = new AbortController();
			const timer = setTimeout(() => ctrl.abort(), 8000);
			try {
				const r = await fetch(
					`/api/bugs/${encodeURIComponent(bugId)}${qs}`,
					{ signal: ctrl.signal },
				);
				if (r.ok) bug = await r.json();
			} finally {
				clearTimeout(timer);
			}
		} catch {}
	}
	// user navigated away (or into another bug) while the fetch was in flight — don't clobber the new S.view
	if (myGen !== S.bugPollGen || S.view !== 'bug' || S.selectedBugId !== bugId)
		return;
	if (!bug) {
		$app.innerHTML = `<div class="bug-detail__topbar"><button class="btn" id="backBtn" aria-label="Back to queue">← <span class="btn-label">Queue</span></button></div><div class="bug-detail__not-found-wrap"><div class="bug-detail__not-found">Bug ${esc(bugId)} not found — it may have been closed or pruned.</div><div class="bug-detail__not-found-retry"><button class="btn" id="bugRetryBtn">Retry</button></div></div>`;
		document.getElementById('backBtn').addEventListener('click', () => {
			S.view = 'queue';
			pushUrl();
			render();
		});
		document.getElementById('bugRetryBtn').addEventListener('click', () => {
			renderBug();
		});
		return;
	}
	let repoName = bug.repo;
	if (!repoName || String(repoName).startsWith('repo_')) {
		const fromOverview = S.overview?.repos.find(
			(r) =>
				(!S.selectedBugRepo || r.repo === S.selectedBugRepo) &&
				(r.pendingBugs || []).some((b) => b.id === bugId),
		)?.repo;
		if (fromOverview) repoName = fromOverview;
		else if (bug.repo && !String(bug.repo).startsWith('repo_'))
			repoName = bug.repo;
		else if (bug.repoId && !String(bug.repoId).startsWith('repo_'))
			repoName = String(bug.repoId);
		else repoName = '…';
	}
	if (repoName && repoName !== '…') {
		S.selectedBugRepo = repoName;
		replaceUrl();
	}
	const linked = bug.linkedIssues || [];
	// GH #117: an SCM-imported issue has no linkedIssues — link to itself so
	// the row points at the real tracker issue instead of "No linked issue".
	// Display-only: bug.linkedIssues stays empty so close flows never treat
	// the self-link as a second issue to close.
	const selfNum =
		bug.number ??
		String(bug.id || '').match(
			/^(?:gh|gl|forgejo|monday)-([0-9A-Za-z_-]+)/i,
		)?.[1] ??
		'';
	const linkedShown =
		linked.length ||
		!bug.url ||
		!/^(gh|gl|forgejo|monday)-/i.test(String(bug.id || ''))
			? linked
			: [{ issueId: `#${selfNum}`, url: bug.url }];
	const linkedPR =
		S.overview?.repos
			.flatMap((r) =>
				(r.openPRs || []).map((pr) => ({ ...pr, repo: r.repo })),
			)
			.find(
				(pr) =>
					(pr.linkedBugId || pr.detailBugId) === bug.id ||
					prLinkedIssueIdsOf(pr).includes(
						String(bug.id).replace(/^gh-/, ''),
					) ||
					pr.headRefName === `fix/${bug.id}` ||
					pr.headRefName === bug.id ||
					pr.branch === `fix/${bug.id}`,
			) || null;
	const age = bug.createdAt
		? new Date(bug.createdAt).toISOString().slice(0, 10)
		: '—';
	const badgeHtml = headerPriorityPill(bug);
	const secFlagHtml = headerSecFlag(bug);
	const introducedHtml = bug.introducedIn
		? `<span class="mono">${esc(bug.introducedIn.sha || '').slice(0, 7)}</span> by ${esc(bug.introducedIn.author || '')}`
		: '';
	// GROM-GR-68 slice 3: the shell stamps views/bug-detail.html. Plain-text
	// fields use textContent (no esc needed); conditional cards and markdown
	// stay as already-escaped string islands via fragFromHtml.
	const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
	if (!isViewReady('bug-detail')) {
		ensureView('bug-detail')
			.then(() => {
				if (
					S.view === 'bug' &&
					S.selectedBugId === bugId &&
					myGen === S.bugPollGen
				) {
					renderBug();
					updateChrome();
				}
			})
			.catch((e) => {
				try {
					console.warn('[bug-detail] view load failed', e);
				} catch {}
				if (S.view === 'bug' && S.selectedBugId === bugId)
					showToast(
						`Bug view failed to load (${e?.message || 'unknown error'})`,
						3500,
					);
			});
		return;
	}
	const viewFrag = clone('bug-detail-view');
	{
		const badgeSlot = viewFrag.querySelector('[data-bind="badge"]');
		if (badgeHtml) badgeSlot.replaceWith(fragFromHtml(badgeHtml));
		else badgeSlot.remove();
		viewFrag
			.querySelector('[data-bind="status"]')
			.replaceWith(
				fragFromHtml(
					statusBadge(
						bug.status || bug.state || 'open',
						bug,
						'bug-detail__pill-status',
					),
				),
			);
		const secSlot = viewFrag.querySelector('[data-bind="secFlag"]');
		if (secFlagHtml) secSlot.replaceWith(fragFromHtml(secFlagHtml));
		else secSlot.remove();
	}
	viewFrag
		.querySelector('#bugRepoBtn')
		.setAttribute('aria-label', `Open repo ${repoName}`);
	viewFrag.querySelector('[data-bind="repoName"]').textContent = repoName;
	viewFrag.querySelector('[data-bind="fileMeta"]').textContent =
		`${bug.filePath && bug.filePath !== 'no file' ? bug.filePath : 'no file'} · ${age} · ${fmtAge(bug.createdAt)}`;
	viewFrag.querySelector('[data-bind="title"]').textContent =
		bug.title || 'Bug';
	const hdrCanon = canonicalBugRef(bug.id, repoName);
	const hdrCanonEl = viewFrag.querySelector('[data-bind="canonRef"]');
	hdrCanonEl.textContent = hdrCanon;
	hdrCanonEl.setAttribute('title', bug.id);
	{
		const introSlot = viewFrag.querySelector('[data-bind="introduced"]');
		if (introducedHtml)
			introSlot.replaceChildren(
				fragFromHtml(
					`<span class="bug-detail__id-sep">·</span><span class="bug-detail__introduced">introduced ${introducedHtml}</span>`,
				),
			);
		else introSlot.remove();
	}
	const isScanBug =
		bug.source === 'scan' || String(bug.id).startsWith('scan-');
	const _isAutofixing = S.autofixRunning.has(bug.id);
	const _bugStatus = String(bug.status || bug.state || 'open').toLowerCase();
	// Scan findings keep their own lifecycle (staged/promoted/pr-open are
	// the active states) — only fixed/dismissed (and aliases) are closed.
	// Only real issue sources use the GROM-42 terminal set.
	const _isClosedBug =
		bug.status != null &&
		(isScanBug
			? ['fixed', 'dismissed', 'closed', 'resolved'].includes(_bugStatus)
			: isTerminalStatus(_bugStatus));
	const { scm: _bugScm, host: _bugHost } = getRepoScmHost(repoName);
	const _autoFixBtnHtml = _isAutofixing
		? `<button class="btn primary af-btn is-busy" id="autoFixBtn" disabled title="Autofix is running"><span class="spinner"></span> Autofixing…</button>`
		: `<button class="btn primary af-btn" id="autoFixBtn" title="Creates worktree if needed, then runs your configured agent to fix & open a PR (shortcut: a)">Autofix</button>`;
	// terminal close lives in the toolbar with a fixed verb; workflow
	// statuses live with the Status property in the rail (separate
	// questions, separate controls — never one menu).
	const _splitHtml = _isClosedBug
		? ''
		: `<div class="btn-group btn-group--split" id="bugCloseGroup"><button class="btn" id="bugClosePrimary" ${_isAutofixing ? 'disabled title="Autofix is running — wait for it to finish"' : 'title="Close this bug (shortcut: c)"'}>Close</button><button class="btn btn--split-arrow" id="bugCloseArrow" aria-haspopup="menu" aria-expanded="false" aria-label="Close options" ${_isAutofixing ? 'disabled' : ''}></button><div class="dropdown is-hidden" id="bugCloseMenu" role="menu"><button role="menuitem" data-state="resolved">${icon('check')} Resolved — fixed</button><button role="menuitem" data-state="dismissed">${icon('circle-x')} Dismissed — won't fix</button></div></div>`;
	const _scanStatus = String(
		bug.raw?.status || bug.status || '',
	).toLowerCase();
	const _isStagedScanBug =
		isScanBug &&
		(_scanStatus === 'staged' ||
			_scanStatus === 'open' ||
			_scanStatus === '');
	const _scanCta = !_isStagedScanBug
		? ''
		: _isAutofixing
			? `<button class="btn is-off" id="scanPromoteBtn" aria-label="Accept finding" disabled>Accept<span class="btn-long"> finding</span></button>`
			: S.acceptRunning.has(bug.id)
				? `<button class="btn is-busy" id="scanPromoteBtn" aria-label="Accept finding" aria-busy="true" disabled title="Accept is running"><span class="spinner"></span> Accepting…</button>`
				: `<button class="btn" id="scanPromoteBtn" aria-label="Accept finding">Accept<span class="btn-long"> finding</span></button>`;
	const _gromRaw = bug.raw || {};
	const _gromPromoted = _gromRaw.promotedTo || bug.promotedTo;
	const _isGromToolbar =
		bug.source === 'grom' || String(bug.id).startsWith('grom-');
	const _gromPromoteHtml =
		!_isGromToolbar || _gromPromoted
			? ''
			: _isAutofixing
				? `<button role="menuitem" id="gromPromoteBtn" disabled>File to tracker</button><span class="meta" id="gromPromoteOut"></span>`
				: `<button role="menuitem" id="gromPromoteBtn">File to tracker</button><span class="meta" id="gromPromoteOut"></span>`;
	const _gromEditHtml = !_isGromToolbar
		? ''
		: _isAutofixing
			? `<button role="menuitem" id="gromEditBtn" disabled>Edit</button>`
			: `<button role="menuitem" id="gromEditBtn">Edit</button>`;
	const _moreItems = `${_gromEditHtml}${_gromPromoteHtml}`;
	const _moreHtml = _moreItems
		? `<div class="more-wrap" id="bugMoreGroup"><button class="btn btn--caret" id="bugMoreBtn" aria-haspopup="menu" aria-expanded="false" aria-label="More actions">More</button><div class="dropdown is-hidden" id="bugMoreMenu" role="menu">${_moreItems}</div></div>`
		: '';
	{
		const issueSlot = viewFrag.querySelector('[data-bind="viewIssue"]');
		if (linkedShown[0]?.url)
			issueSlot.replaceChildren(
				fragFromHtml(
					`<a class="btn bug-detail__toolbar-link" href="${esc(linkedShown[0].url)}" target="_blank">View issue ${esc(linkedShown[0].issueId || '')} ${icon('external', { size: 12 })}</a>`,
				),
			);
		else issueSlot.remove();
	}
	viewFrag
		.querySelector('[data-bind="toolbarActions"]')
		.replaceChildren(
			fragFromHtml(
				`${_scanCta}${_moreHtml}${_splitHtml}${_autoFixBtnHtml}`,
			),
		);
	const renderedMd = linkifyFileRefs(mdToHtml(bug.summary || ''), repoName);
	const isScanDetail =
		bug.source === 'scan' || String(bug.id).startsWith('scan-');
	const evidenceHtml =
		isScanDetail && bug.raw?.evidence
			? `<div class="bug-detail__evidence"><div class="bug-detail__evidence-head"><span class="filter-label">Evidence</span><span class="bug-detail__evidence-confidence">confidence ${esc(bug.raw.confidence || bug.confidence || '')}</span></div><div class="bug-detail__evidence-body">${linkifyFileRefs(esc(bug.raw.evidence), repoName)}</div><div class="bug-detail__evidence-source">${linkifyFileRefs(esc(`${bug.raw.file || bug.filePath || ''}:${bug.raw.line || ''}`), repoName)} · fingerprint ${esc(String(bug.raw.fingerprint || bug.fingerprint || '').slice(7, 13))}</div></div>`
			: isScanDetail && bug.fingerprint
				? `<div class="bug-detail__evidence"><div class="bug-detail__mono-muted">Evidence: ${esc(bug.fingerprint)} · ${esc(bug.filePath || '')} ${esc(String(bug.confidence || ''))}</div></div>`
				: '';
	const skippedHtml =
		isScanDetail && bug.raw?.skippedDueToManualPR
			? `<div class="bug-detail__staged-banner"><span class="bug-detail__staged-label">Staged (skipped — #${esc(String(bug.raw.skippedDueToManualPR))} touches same file)</span><span class="bug-detail__mono-muted">${esc(bug.raw.file || bug.filePath || '')}</span><button class="btn primary bug-detail__staged-force" id="forcePrBtn">Force PR</button></div>`
			: '';
	const triageHtml =
		isScanDetail && (bug.why || bug.fixHint || bug.testHint)
			? `<div class="bug-detail__triage"><span class="filter-label">Triage</span>${bug.why ? `<div class="bug-detail__triage-row"><span class="bug-detail__triage-label">Why this matters</span><span class="bug-detail__triage-text">${esc(bug.why)}</span></div>` : ''}${bug.fixHint ? `<div class="bug-detail__triage-row"><span class="bug-detail__triage-label">Suggested fix</span><span class="bug-detail__triage-text">${esc(bug.fixHint)}</span></div>` : ''}${bug.testHint ? `<div class="bug-detail__triage-row"><span class="bug-detail__triage-label">Verify</span><span class="bug-detail__triage-text">${esc(bug.testHint)}</span></div>` : ''}</div>`
			: '';
	const raw = _gromRaw;
	const prompt = raw.prompt || bug.prompt;
	const ctxb = raw.contextBundle || bug.contextBundle;
	const promoted = _gromPromoted;
	const isGrom = _isGromToolbar;
	let gromHtml = '';
	if (isGrom && prompt)
		gromHtml += `<div class="grom-card"><div class="grom-card__head"><span class="filter-label">Prompt</span></div><div class="markdown grom-card__body">${linkifyFileRefs(mdToHtml(String(prompt)), repoName)}</div></div>`;
	if (isGrom && ctxb) {
		const files = Array.isArray(ctxb.files)
			? ctxb.files
			: typeof ctxb === 'string'
				? [ctxb]
				: [];
		gromHtml += `<div class="grom-card"><div class="grom-card__head"><span class="filter-label">Context bundle</span><span class="meta">${esc(String(files.length))} files</span></div><div class="grom-card__body mono">${files.map((f) => esc(String(f))).join('<br>') || esc(String(ctxb).slice(0, 500))}</div></div>`;
	}
	if (isGrom && promoted) {
		gromHtml += `<div class="grom-card is-promoted"><div class="grom-card__head"><span class="filter-label">Filed</span><a href="${esc(promoted.url || '#')}" target="_blank">${esc(promoted.id || '')} ${icon('external', { size: 12 })}</a></div></div>`;
	}
	const attachments = raw.attachments || bug.attachments || [];
	const attachmentsHtml = attachments.length
		? `<div class="grom-card"><div class="grom-card__head"><span class="filter-label">Attachments</span><span class="meta">${attachments.length} image${attachments.length === 1 ? '' : 's'}</span></div><div class="attach-gallery">${attachments
				.map((a) => {
					const u = safeAttachmentUrl(a.url);
					if (!u)
						return `<span class="attach-gallery__item"><span class="attach-gallery__name">${esc(a.filename)}</span></span>`;
					return `<a class="attach-gallery__item" href="${esc(u)}" target="_blank" rel="noopener"><img src="${esc(u)}" alt="${esc(a.filename)}" loading="lazy"><span class="attach-gallery__name">${esc(a.filename)}</span></a>`;
				})
				.join('')}</div></div>`
		: '';
	if (attachmentsHtml) gromHtml += attachmentsHtml;
	const gromBeforeTimeline = `<div class="grom-stack"><div id="bugDiscussionSlot" class="bug-detail__discussion"></div>${gromHtml}</div>`;
	const lifecycleHtml = _isClosedBug
		? `<div class="rail-step lifecycle-card is-closed"><div class="rail-step-main"><div class="rail-step-title">Lifecycle · Closed</div></div><div class="rail-btn-row"><button class="btn primary" id="bugReopenBtn">Reopen</button></div></div>`
		: '';
	const labelsHtmlOut = labelsHtml(bug.labels);
	const labelsRowHtml = labelsHtmlOut
		? `<div class="bug-detail__property"><span class="filter-label">Labels</span><span class="prop-labels">${labelsHtmlOut}</span></div>`
		: '';
	// grom-54: canonical reference (KEY-SRC-N or owner/repo#id) — what the
	// copy button writes, so pasted refs are unambiguous
	const canonRef = canonicalBugRef(bug.id, repoName);
	{
		const cardLink = viewFrag.querySelector('[data-bind="cardLink"]');
		if (linkedShown[0]?.url)
			cardLink.replaceChildren(
				fragFromHtml(
					`<a class="bug-detail__card-link" href="${esc(linkedShown[0].url)}" target="_blank">View issue ${icon('external', { size: 12 })}</a>`,
				),
			);
		else cardLink.remove();
	}
	viewFrag
		.querySelector('[data-bind="description"]')
		.replaceChildren(
			fragFromHtml(
				renderedMd ||
					'<span class="bug-detail__empty-description">No description yet</span>',
			),
		);
	for (const [slot, html] of [
		['[data-bind="evidence"]', evidenceHtml],
		['[data-bind="skipped"]', skippedHtml],
		['[data-bind="triage"]', triageHtml],
		['[data-bind="gromStack"]', gromBeforeTimeline],
	]) {
		const el = viewFrag.querySelector(slot);
		if (html) el.replaceChildren(fragFromHtml(html));
		else el.remove();
	}
	viewFrag.querySelector('[data-bind="canonRefShort"]').textContent =
		canonRef.length > 28 ? '…' + canonRef.slice(-27) : canonRef;
	viewFrag
		.querySelector('[data-bind="canonRefShort"]')
		.setAttribute('title', canonRef);
	viewFrag
		.querySelector('[data-bind="propStatus"]')
		.replaceChildren(
			fragFromHtml(statusBadge(bug.status || bug.state || 'open', bug)),
		);
	{
		const wf = viewFrag.querySelector('[data-bind="propWorkflow"]');
		if (isScanBug || _isClosedBug) wf.remove();
		else
			wf.replaceChildren(
				fragFromHtml(
					`<div class="bug-detail__property"><span class="filter-label">Workflow</span><div class="seg-control" role="group" aria-label="Workflow status">${[
						['in_progress', 'In Progress'],
						['blocked', 'Blocked'],
						['in_review', 'In Review'],
						['open', 'Open'],
					]
						.map(
							([v, label]) =>
								`<button type="button" class="btn btn--mini" data-rail-status="${v}" aria-pressed="${_bugStatus === v}">${label}</button>`,
						)
						.join('')}</div></div>`,
				),
			);
	}
	viewFrag
		.querySelector('[data-bind="propProv"]')
		.replaceChildren(
			fragFromHtml(
				`${bug.filePath && bug.filePath !== 'no file' ? `<div class="bug-detail__prov-row">${String(repoName).includes('/') ? `<a class="pr__mono-text" href="/repos/${String(repoName).split('/').map(encodeURIComponent).join('/')}/file?path=${encodeURIComponent(bug.filePath)}" data-nav-file data-repo="${esc(repoName)}" data-path="${esc(bug.filePath)}">${esc(bug.filePath)}</a>` : `<span class="pr__mono-text">${esc(bug.filePath)}</span>`}</div>` : ''}${introducedHtml ? `<div class="bug-detail__prov-row"><span class="bug-detail__mono-muted">introduced ${introducedHtml}</span></div>` : ''}<div class="bug-detail__prov-row">${linkedShown.length ? linkedShown.map((li) => `<a class="pr__link" href="${esc(li.url || '#')}" target="_blank">${esc(li.issueId || li.url)} ${icon('external', { size: 12 })}</a>`).join('') : '<span class="bug-detail__empty-value">No linked issue</span>'}</div>`,
			),
		);
	viewFrag
		.querySelector('[data-bind="propRepo"]')
		.replaceChildren(
			fragFromHtml(
				`<a class="pr__link" href="${esc(scmRepoUrl(repoName, _bugScm, _bugHost))}" target="_blank">${esc(repoName)} ${icon('external', { size: 12 })}</a>`,
			),
		);
	{
		const lb = viewFrag.querySelector('[data-bind="propLabels"]');
		if (labelsRowHtml) lb.replaceChildren(fragFromHtml(labelsRowHtml));
		else lb.remove();
	}
	viewFrag
		.querySelector('[data-bind="nextSteps"]')
		.replaceChildren(
			fragFromHtml(
				`${linkedPR ? `<div class="repo__status-row"><span class="bug-detail__pr-open-pill">PR #${linkedPR.number} opened</span><button class="btn bug-detail__pr-view-btn" data-next-pr="${linkedPR.number}" data-next-repo="${esc(linkedPR.repo)}">View PR →</button></div><div class="bug-detail__mono-muted">${esc(linkedPR.repo)}#${linkedPR.number} · ${esc(linkedPR.title || '').slice(0, 48)}</div>` : _isClosedBug ? '' : `<div class="bug-detail__no-pr-note" title="Autofix will create fix/${esc(bug.id.slice(0, 8))} and open a PR">No PR yet — Autofix will open one.</div>`}${lifecycleHtml}`,
			),
		);
	{
		const afBar = viewFrag.querySelector('[data-bind="autofixBar"]');
		if (_isClosedBug) afBar.classList.add('is-terminal');
		const afMeta = afBar.querySelector('.bug-detail__toolbar-meta');
		if (afMeta)
			afMeta.setAttribute(
				'title',
				`Worktree ${repoName.split('/')[1] || repoName}/${bug.id} — created on demand`,
			);
		afBar.querySelector('[data-bind="worktreeHint"]').textContent =
			`…/${repoName.split('/')[1] || repoName}/${bug.id.slice(0, 8)}`;
	}
	// GROM-107: highlight fenced code blocks in the description, grom
	// cards, and comments. Runs on the frag BEFORE mount: replaceChildren
	// empties the frag, so collecting after would find nothing. The async
	// continuation mutates the same nodes once mounted; never blocks render.
	highlightCodeBlocks(viewFrag);
	$app.replaceChildren(viewFrag);
	hydrateDiscussionSlot('bugDiscussionSlot', {
		kind: 'bug',
		repo: repoName,
		id: bug.id,
	});
	try {
		const ms = performance.now() - t0;
		if (ms > 30)
			console.warn(`[bug-detail] slow render ${Math.round(ms)}ms`);
	} catch {}
	scheduleDockUpdate();
	const bugCopyBtn = document.getElementById('bugCopyBtn');
	armCopyFeedback(bugCopyBtn);
	bugCopyBtn?.addEventListener('click', async () => {
		try {
			await navigator.clipboard.writeText(canonRef || '');
			flashCopied(bugCopyBtn);
			showToast('Copied ✓', 1500);
		} catch {
			// clipboard denied — drawer with selectable text, same
			// modal-as-drawer as scan dismiss, never a native popup.
			const box = document.getElementById('modalBox');
			const _m = document.getElementById('modal');
			box.innerHTML = `<div class="modal-pad"><h3 class="modal-title">Copy bug reference</h3><div class="mono modal-sub">Clipboard was denied — select and copy manually.</div><div class="mono modal-sub" id="bugCopyRef">${esc(canonRef || '')}</div><div class="modal-row modal-row--spaced"><button class="btn" id="bugCopyCancel">Close</button><button class="btn primary" id="bugCopyRetry">Try again</button></div></div>`;
			_m.classList.add('is-drawer');
			_m.classList.add('open');
			const done = (ok) => {
				closeDrawer({ clear: true });
				_m.classList.remove('is-drawer');
				_m.classList.remove('open');
				const copyBtn = document.getElementById('bugCopyBtn');
				try {
					copyBtn?.focus({ preventScroll: true });
				} catch {}
				if (ok) {
					flashCopied(copyBtn);
					showToast('Copied ✓', 1500);
				}
			};
			document.getElementById('bugCopyCancel').onclick = () =>
				done(false);
			document.getElementById('bugCopyRetry').onclick = async () => {
				try {
					await navigator.clipboard.writeText(canonRef || '');
					done(true);
				} catch {
					showToast('Copy failed — select the reference above');
				}
			};
		}
	});
	// fill in which agent Autofix will run (per-repo > defaults > opencode)
	// cached per repo for 60s — renderBug runs on every poll tick and the
	// config rarely changes mid-triage (same pattern as branches).
	if (
		!window._agentCmdCache ||
		window._agentCmdCache.repo !== repoName ||
		Date.now() - window._agentCmdCache.ts > 60000
	) {
		try {
			const r = await fetch('/api/config');
			const j = await r.json();
			const cfg = j.config || {};
			const raw =
				cfg.repos?.[repoName]?.agent ??
				cfg.defaults?.agent ??
				'opencode';
			window._agentCmdCache = {
				repo: repoName,
				cmd:
					typeof raw === 'string'
						? raw
						: (raw && raw.command) || 'opencode',
				ts: Date.now(),
			};
		} catch {
			if (!window._agentCmdCache)
				window._agentCmdCache = {
					repo: repoName,
					cmd: 'opencode',
					ts: 0,
				};
		}
	}
	{
		const el = document.querySelector('[data-agent-cmd]');
		if (el) el.textContent = window._agentCmdCache?.cmd || 'opencode';
	}
	document.getElementById('backBtn').addEventListener('click', () => {
		S.view = 'queue';
		pushUrl();
		render();
	});
	document.getElementById('bugRepoBtn').addEventListener('click', () => {
		const f = S.overview?.repos.find((r) => r.repo === repoName);
		if (f) {
			S.selectedRepo = repoName;
			S.view = 'repo';
			pushUrl();
			render();
		} else {
			S.view = 'queue';
			pushUrl();
			render();
		}
	});
	document.querySelector('[data-next-pr]')?.addEventListener('click', (e) => {
		const btn = e.currentTarget;
		S.selectedRepo = btn.dataset.nextRepo;
		S.selectedPR = btn.dataset.nextPr;
		S.view = 'pr';
		pushUrl();
		render();
	});
	document
		.getElementById('scanPromoteBtn')
		?.addEventListener('click', async () => {
			const btn = document.getElementById('scanPromoteBtn');
			if (S.acceptRunning.has(bug.id)) return;
			S.acceptRunning.add(bug.id);
			btn.disabled = true;
			btn.setAttribute('aria-busy', 'true');
			btn.classList.add('is-busy');
			btn.replaceChildren(fragFromHtml('<span class="spinner"></span>'));
			btn.append('Accepting…');
			try {
				const r = await fetch('/api/scan/promote', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ repo: bug.repo, findingId: bug.id }),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				S.acceptRunning.delete(bug.id);
				showToast('Accepted → ' + (j.id || j.url || 'issue'));
				await load();
				if (j.id) {
					S.selectedBugId = j.id;
					S.selectedBugRepo = bug.repo || null;
					S.view = 'bug';
					pushUrl();
					render();
					return;
				}
				renderBug();
			} catch (e) {
				S.acceptRunning.delete(bug.id);
				showToast('Accept failed: ' + e.message);
				if (btn.isConnected) {
					btn.removeAttribute('aria-busy');
					btn.classList.remove('is-busy');
					btn.textContent = 'Retry accept';
					btn.disabled = false;
				} else {
					renderBug();
				}
			}
		});
	document
		.getElementById('gromPromoteBtn')
		?.addEventListener('click', async () => {
			const btn = document.getElementById('gromPromoteBtn');
			const out = document.getElementById('gromPromoteOut');
			btn.textContent = 'Filing…';
			btn.disabled = true;
			try {
				const { promoteIssue } = await import('./api.js');
				const j = await promoteIssue(bug.id, bug.repo || repoName, {});
				showToast(`Filed → ${j.promoted?.id || 'tracker'} ✓`);
				await load();
				renderBug();
			} catch (e) {
				if (e.code === 'ALREADY_PROMOTED' && e.existing) {
					if (out)
						out.textContent = `Already filed — View ${e.existing.id}`;
					showToast(`Already filed — ${e.existing.id}`, 3000);
					btn.textContent = 'File to tracker';
					btn.disabled = false;
					return;
				}
				if (out) out.textContent = `File failed: ${e.message}`;
				btn.textContent = 'File to tracker';
				btn.disabled = false;
			}
		});
	document
		.getElementById('gromEditBtn')
		?.addEventListener('click', () => openEditGromModal(bug, repoName));
	// split close: primary uses last-used state, arrow opens the menu
	window._bugCloseCtx = {
		bugId: bug.id,
		repo: repoName,
		branch: linkedPR ? linkedPR.branch || linkedPR.headRefName || '' : '',
		linkedOpen: linkedPR
			? String(linkedPR.state || 'OPEN').toUpperCase() === 'OPEN'
			: false,
		source: isScanBug ? 'scan' : null,
	};
	if (window._bugMenuOutsideHandler)
		document.removeEventListener('click', window._bugMenuOutsideHandler);
	window._bugMenuOutsideHandler = function (e) {
		if (!document.getElementById('bugCloseMenu')) return;
		if (!e.target.closest || !e.target.closest('#bugCloseGroup'))
			_toggleBugMenuRef(false);
	};
	const _toggleBugMenuRef = (force) => {
		const menu = document.getElementById('bugCloseMenu');
		const arrow = document.getElementById('bugCloseArrow');
		if (!menu || !arrow) return;
		const show =
			force !== undefined ? force : menu.classList.contains('is-hidden');
		menu.classList.toggle('is-hidden', !show);
		menu.classList.toggle('is-open', show);
		arrow.setAttribute('aria-expanded', show ? 'true' : 'false');
		// flip against the viewport when right-aligned would stick out
		// past its left edge (phone widths, wrap-row start) — the same
		// cut the sort menus had inside .list-card. vertical second:
		// a menu opened near the fold pins above the anchor instead.
		// class only, no inline styles; the max-width cap bounds the
		// right edge so the horizontal flip always has room to land.
		if (show) {
			menu.classList.toggle('is-above', false);
			let r = menu.getBoundingClientRect();
			menu.classList.toggle('is-flip', r.left < 4);
			r = menu.getBoundingClientRect();
			menu.classList.toggle(
				'is-above',
				r.bottom > window.innerHeight - 4 && r.top > r.height + 8,
			);
		}
	};
	document.addEventListener('click', window._bugMenuOutsideHandler);
	const _closeArrow = document.getElementById('bugCloseArrow');
	const _closeMenu = document.getElementById('bugCloseMenu');
	const _closePrimary = document.getElementById('bugClosePrimary');
	_closePrimary?.addEventListener('click', () => {
		let s = 'resolved';
		try {
			s = localStorage.getItem('grom:bugCloseState') || 'resolved';
		} catch {}
		openBugCloseModal(bug.id, repoName, s);
	});
	_closeArrow?.addEventListener('click', (e) => {
		e.stopPropagation();
		_toggleBugMenuRef();
	});
	_closeMenu?.querySelectorAll('[data-state]').forEach((item) => {
		item.addEventListener('click', () => {
			_toggleBugMenuRef(false);
			openBugCloseModal(bug.id, repoName, item.dataset.state);
		});
	});
	// single workflow-status path for the rail segmented control (the
	// close menu no longer carries statuses — terminal vs workflow are
	// separate decisions).
	async function applyWorkflowStatus(status, btn) {
		if (btn) btn.disabled = true;
		try {
			const j = await updateBugStatus(repoName, bug.id, status);
			if (j.warning) showToast(j.warning, 3500);
			else showToast(`Status → ${status.replace(/_/g, ' ')}`, 2200);
			try {
				patchIssueInOverview(repoName, {
					id: bug.id,
					status: status,
				});
				bug.status = status;
				if (bug.raw) bug.raw.status = status;
				updateChrome();
				renderBug();
			} catch {}
		} catch (e) {
			showToast(e.message || 'status update failed', 3500);
		} finally {
			if (btn) btn.disabled = false;
		}
	}
	$app.querySelectorAll('[data-rail-status]').forEach((item) => {
		item.addEventListener('click', () =>
			applyWorkflowStatus(item.dataset.railStatus, item),
		);
	});
	document
		.getElementById('bugCloseGroup')
		?.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') _toggleBugMenuRef(false);
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				_toggleBugMenuRef(true);
				document
					.getElementById('bugCloseMenu')
					?.querySelector('[data-state]')
					?.focus();
			}
		});
	if (window._bugMoreOutsideHandler)
		document.removeEventListener('click', window._bugMoreOutsideHandler);
	window._bugMoreOutsideHandler = function (e) {
		if (!document.getElementById('bugMoreMenu')) return;
		if (!e.target.closest || !e.target.closest('#bugMoreGroup'))
			_toggleMoreRef(false);
	};
	const _toggleMoreRef = (force) => {
		const menu = document.getElementById('bugMoreMenu');
		const btn = document.getElementById('bugMoreBtn');
		if (!menu || !btn) return;
		const show =
			force !== undefined ? force : menu.classList.contains('is-hidden');
		menu.classList.toggle('is-hidden', !show);
		menu.classList.toggle('is-open', show);
		btn.setAttribute('aria-expanded', show ? 'true' : 'false');
		// both axes, same class-only contract as the close menu: the one-row
		// narrow toolbar can park this trigger mid-viewport, so left-edge
		// stick-out is possible here too.
		if (show) {
			menu.classList.toggle('is-above', false);
			let r = menu.getBoundingClientRect();
			menu.classList.toggle('is-flip', r.left < 4);
			r = menu.getBoundingClientRect();
			menu.classList.toggle(
				'is-above',
				r.bottom > window.innerHeight - 4 && r.top > r.height + 8,
			);
		}
	};
	document.addEventListener('click', window._bugMoreOutsideHandler);
	document.getElementById('bugMoreBtn')?.addEventListener('click', (e) => {
		e.stopPropagation();
		_toggleMoreRef();
	});
	document.getElementById('bugMoreMenu')?.addEventListener('click', () => {
		_toggleMoreRef(false);
	});
	document
		.getElementById('bugMoreGroup')
		?.addEventListener('keydown', (e) => {
			if (e.key === 'Escape') _toggleMoreRef(false);
			if (e.key === 'ArrowDown') {
				e.preventDefault();
				_toggleMoreRef(true);
				document
					.getElementById('bugMoreMenu')
					?.querySelector('[role="menuitem"]:not([disabled])')
					?.focus();
			}
		});
	document
		.getElementById('bugReopenBtn')
		?.addEventListener('click', () => openBugReopenModal(bug.id, repoName));
	// single-key dispatch (a = Autofix, c = Close) with typing/modal guards.
	// registered once — the handler reads live DOM, so re-renders never
	// stale it, and element existence is the view guard (these ids only
	// exist on the bug detail view).
	if (!window._bugKeysInit) {
		window._bugKeysInit = true;
		window.addEventListener('keydown', (e) => {
			if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented)
				return;
			const k = e.key.toLowerCase();
			if (k !== 'a' && k !== 'c' && k !== '?') return;
			const t = e.target;
			if (
				t &&
				(t.tagName === 'INPUT' ||
					t.tagName === 'TEXTAREA' ||
					t.tagName === 'SELECT' ||
					t.isContentEditable)
			)
				return;
			const m = document.getElementById('modal');
			if (m && m.classList.contains('open')) return;
			if (k === '?') {
				e.preventDefault();
				openShortcutOverlay(bugShortcutRows());
				return;
			}
			const btn = document.getElementById(
				k === 'a' ? 'autoFixBtn' : 'bugClosePrimary',
			);
			if (!btn || btn.disabled) return;
			e.preventDefault();
			btn.click();
		});
	}
	// conversation timeline — lazy, read-only, capped at 100 (mirrors PR timeline)
	const _tl = document.getElementById('bugTimeline');
	if (_tl) {
		const bodyEl = document.getElementById('bugTimelineBody');
		const countEl = document.getElementById('bugTimelineCount');
		const tlKey = `${repoName}#${bug.id}`;
		const paintBugTimeline = (out) => {
			const n = (out.comments || []).length;
			if (countEl)
				countEl.textContent = n
					? `${n} comment${n === 1 ? '' : 's'}${out.more ? ` · +${out.more} more` : ''}`
					: 'no comments yet';
			if (!bodyEl) return;
			if (!n) {
				bodyEl.innerHTML = emptyState({
					title: out.note || 'No conversation yet',
					compact: true,
				});
				return;
			}
			bodyEl.innerHTML =
				(out.comments || [])
					.map(
						(c) =>
							`<div class="pr-comment"><div class="pr-comment-head"><span class="pr-comment-author">${esc(c.author || 'unknown')}${c.agent ? ` (${esc(c.agent)})` : ''}</span><span class="pr-comment-date">${esc(prCommentDate(c.createdAt))}</span>${c.url ? `<a class="pr__more-link" href="${esc(c.url)}" target="_blank">view ${icon('external', { size: 12 })}</a>` : ''}</div><div class="pr-comment-body markdown">${linkifyFileRefs(mdToHtml(c.body || ''), repoName)}</div></div>`,
					)
					.join('') +
				(out.more
					? `<div class="empty-note">…and ${out.more} more — <a class="pr__more-link" href="${esc(scmIssuesUrl(repoName, _bugScm, _bugHost))}" target="_blank">view all ${icon('external', { size: 12 })}</a></div>`
					: '');
		};
		_tl.addEventListener('toggle', async () => {
			_tl.classList.toggle('is-open', _tl.open);
			_bugTimelineOpenFor = _tl.open ? tlKey : null;
			if (!_tl.open || _tl.dataset.loaded) return;
			try {
				const out = await fetchBugComments(bug.id, repoName);
				_tl.dataset.loaded = '1';
				paintBugTimeline(out);
			} catch (e) {
				_bugTimelineOpenFor = null;
				if (countEl) countEl.textContent = 'failed to load';
				if (bodyEl)
					bodyEl.innerHTML = errorState({
						title: 'Failed to load conversation',
						sub: e.message,
						compact: true,
					});
			}
		});
		const known = peekBugComments(bug.id, repoName);
		if (known) {
			_tl.dataset.loaded = '1';
			paintBugTimeline(known);
			if (_bugTimelineOpenFor === tlKey) {
				_tl.open = true;
				_tl.classList.add('is-open');
			}
		}
		// compose — hidden for scan findings (no conversation to join)
		const ta = document.getElementById('bugCommentBody');
		const sendBtn = document.getElementById('bugCommentSubmit');
		const errEl = document.getElementById('bugCommentError');
		const composeEl = _tl.querySelector('.timeline-compose');
		if (String(bug.id).startsWith('scan-'))
			composeEl?.classList.add('is-hidden');
		if (ta && sendBtn && errEl) {
			ta.value = _bugCommentDrafts[tlKey] || '';
			sendBtn.disabled = !ta.value.trim();
			const syncDraft = () => {
				_bugCommentDrafts[tlKey] = ta.value;
				sendBtn.disabled =
					!ta.value.trim() || sendBtn.dataset.busy === '1';
			};
			const sendComment = async () => {
				const text = ta.value.trim();
				if (!text || sendBtn.dataset.busy === '1') return;
				sendBtn.dataset.busy = '1';
				sendBtn.disabled = true;
				sendBtn.innerHTML =
					'<span class="spinner pr__spinner--sm"></span> Sending…';
				errEl.classList.add('is-hidden');
				try {
					await postBugComment(bug.id, repoName, text);
					_bugCommentDrafts[tlKey] = '';
					ta.value = '';
					const out = await fetchBugComments(bug.id, repoName, {
						force: true,
					});
					_tl.dataset.loaded = '1';
					paintBugTimeline(out);
					showToast('Comment posted', 2000);
				} catch (e) {
					errEl.textContent = e.message;
					errEl.classList.remove('is-hidden');
				} finally {
					sendBtn.dataset.busy = '';
					sendBtn.textContent = 'Comment';
					sendBtn.disabled = !ta.value.trim();
				}
			};
			ta.addEventListener('input', syncDraft);
			ta.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
					e.preventDefault();
					sendComment();
				}
			});
			sendBtn.addEventListener('click', sendComment);
		}
	}
	document
		.getElementById('forcePrBtn')
		?.addEventListener('click', async () => {
			const btn = document.getElementById('forcePrBtn');
			btn.textContent = 'Opening PR…';
			btn.disabled = true;
			try {
				const r = await fetch('/api/autofix', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ bugId: bug.id }),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				showToast('Force PR started — watching log');
				await load();
				renderBug();
			} catch (e) {
				showToast('Force PR failed: ' + e.message);
				btn.textContent = 'Retry Force PR';
				btn.disabled = false;
			}
		});
	// Autofix with animation
	let autoFixPoll = null;
	window._autofixFinalMode = null;
	window._bugAutoFixPoll = null;
	window._bugAutoFixPollBugId = null;
	// one painter for the rail status word — poll paths used to write their
	// own lowercase copies ('done' vs 'Done'), splitting the surface voice.
	// Canonical: Running / Idle / Done / Failed / Stopped.
	function paintRailStatus(text) {
		const canon = {
			running: 'Running',
			idle: 'Idle',
			done: 'Done',
			failed: 'Failed',
			killed: 'Stopped',
			stopped: 'Stopped',
		};
		const label = canon[String(text).toLowerCase()] || text;
		const el = document.getElementById('autoFix-status');
		if (el) el.textContent = label;
	}
	function setBugActionButtons(mode, opts = {}) {
		// once we reach a terminal state (pr_opened / already_fixed) ignore stray 'running' updates until next autofix start
		if (window._autofixFinalMode && mode === 'running') return;
		if (
			mode === 'pr_opened' ||
			mode === 'already_fixed' ||
			mode === 'no_pr' ||
			mode === 'failed'
		)
			window._autofixFinalMode = mode;
		else if (mode === 'running') window._autofixFinalMode = null;
		else if (mode === 'idle') window._autofixFinalMode = null;
		const btn = document.getElementById('autoFixBtn');
		const closePrimary = document.getElementById('bugClosePrimary');
		const closeArrow = document.getElementById('bugCloseArrow');
		const reopenRail = document.getElementById('bugReopenBtn');
		const promote = document.getElementById('scanPromoteBtn');
		const gromPromote = document.getElementById('gromPromoteBtn');
		const gromEdit = document.getElementById('gromEditBtn');
		const worktree = document.getElementById('bugWorktreeBtn');
		const hdrSpinner = document.getElementById('autoFix-spinner');
		const hdrStep = document.getElementById('autoFix-step');
		// helper to set disabled+opacity
		function setEl(el, disabled) {
			if (!el) return;
			el.disabled = disabled;
			el.classList.toggle('is-off', !!disabled);
		}
		const setClose = (disabled) => {
			setEl(closePrimary, disabled);
			setEl(closeArrow, disabled);
			setEl(reopenRail, disabled);
		};
		if (mode === 'running') {
			if (btn) {
				btn.disabled = true;
				btn.innerHTML = '<span class="spinner"></span> Autofixing…';
				btn.classList.remove('is-ok', 'is-muted');
				btn.classList.add('is-busy');
				btn.title = 'Autofix is running';
			}
			const killHdr = document.getElementById('autoFixKill');
			if (killHdr) killHdr.classList.add('is-visible');
			setClose(true);
			if (closePrimary)
				closePrimary.title =
					'Autofix is running — wait for it to finish';
			setEl(promote, true);
			setEl(gromPromote, true);
			setEl(gromEdit, true);
			setEl(worktree, true);
			if (hdrSpinner) hdrSpinner.classList.add('is-visible');
			paintRailStatus('Running');
		} else if (mode === 'pr_opened') {
			const k2 = document.getElementById('autoFixKill');
			if (k2) k2.classList.remove('is-visible');
			const n = opts.prNumber || '';
			if (btn) {
				btn.disabled = true;
				btn.innerHTML = icon('check') + `PR #${n} opened`;
				btn.classList.remove('is-busy', 'is-muted');
				btn.classList.add('is-ok');
				btn.title = 'PR opened — review it in the Next steps card';
			}
			setClose(false);
			setEl(promote, true); // promote not needed once PR exists
			setEl(gromPromote, true);
			setEl(gromEdit, false);
			if (worktree) setEl(worktree, false);
			if (hdrSpinner) {
				hdrSpinner.classList.add('is-visible');
				hdrSpinner.innerHTML =
					'<span class="bug-detail__check-mark">' +
					icon('check') +
					'</span>';
			}
			paintRailStatus('Done');
			if (hdrStep) {
				hdrStep.textContent = `PR #${n} opened`;
				hdrStep.classList.add('is-visible');
			}
		} else if (mode === 'already_fixed') {
			const k2 = document.getElementById('autoFixKill');
			if (k2) k2.classList.remove('is-visible');
			if (btn) {
				btn.disabled = true;
				btn.innerHTML = icon('check') + 'Already fixed';
				btn.classList.remove('is-busy', 'is-ok');
				btn.classList.add('is-muted');
				btn.title = 'Nothing to change — already fixed on main';
			}
			setClose(false);
			setEl(promote, false);
			setEl(gromPromote, false);
			setEl(gromEdit, false);
			if (worktree) setEl(worktree, false);
			if (hdrSpinner) hdrSpinner.classList.remove('is-visible');
			paintRailStatus('Done');
			if (hdrStep) {
				hdrStep.textContent = 'Already fixed — no PR needed';
				hdrStep.classList.add('is-visible');
			}
		} else if (mode === 'no_pr' || mode === 'failed' || mode === 'killed') {
			if (btn) {
				btn.disabled = false;
				btn.innerHTML = mode === 'failed' ? 'Retry Autofix' : 'Autofix';
				btn.classList.remove('is-busy', 'is-ok', 'is-muted');
				btn.title =
					mode === 'failed'
						? 'Previous run failed — try again'
						: 'Creates worktree if needed, then runs your configured agent to fix & open a PR';
			}
			setClose(false);
			setEl(promote, false);
			setEl(gromPromote, false);
			setEl(gromEdit, false);
			if (worktree) setEl(worktree, false);
			const k4 = document.getElementById('autoFixKill');
			if (k4) k4.classList.remove('is-visible');
			if (hdrSpinner) hdrSpinner.classList.remove('is-visible');
			paintRailStatus(
				mode === 'failed'
					? 'Failed'
					: mode === 'killed'
						? 'Stopped'
						: 'Done',
			);
			if (hdrStep) {
				hdrStep.textContent =
					mode === 'failed'
						? 'PR check failed'
						: mode === 'killed'
							? 'Stopped'
							: 'Done — no PR opened';
				hdrStep.classList.add('is-visible');
			}
		} else {
			// idle
			const killHdr2 = document.getElementById('autoFixKill');
			if (killHdr2) killHdr2.classList.remove('is-visible');
			if (btn) {
				btn.disabled = false;
				btn.innerHTML = 'Autofix';
				btn.classList.remove('is-busy', 'is-ok', 'is-muted');
				btn.title =
					'Creates worktree if needed, then runs your configured agent to fix & open a PR';
			}
			setClose(false);
			setEl(promote, false);
			setEl(gromPromote, false);
			setEl(gromEdit, false);
			if (worktree) setEl(worktree, false);
			if (hdrSpinner) hdrSpinner.classList.remove('is-visible');
			paintRailStatus('Idle');
			if (hdrStep) hdrStep.classList.remove('is-visible');
		}
	}
	function setAutoFixRunning(running) {
		const spinner = document.getElementById('autoFix-spinner');
		const step = document.getElementById('autoFix-step');
		const idle = document.getElementById('autoFix-idle');
		const out = document.getElementById('autoFix-out');
		if (spinner) spinner.classList.toggle('is-visible', !!running);
		if (step) step.classList.toggle('is-visible', !!running);
		if (idle)
			idle.classList.toggle(
				'is-hidden',
				!!running ||
					!!(
						out &&
						out.classList.contains('is-visible') &&
						out.textContent.trim()
					),
			);
		paintRailStatus(running ? 'Running' : 'Idle');
		if (running) setBugActionButtons('running');
		else setBugActionButtons('idle');
	}
	async function pollAutoFix() {
		const expectedBugId = bug.id;
		const isStaleBug = () =>
			S.view !== 'bug' || S.selectedBugId !== expectedBugId;
		if (isStaleBug()) return;
		try {
			const r = await fetch(`/api/autofix/${encodeURIComponent(bug.id)}`);
			if (!r.ok) {
				// grace period: job file may not be visible for a few seconds after POST, don't flicker to idle
				const startedAt =
					window._autoFixStartedBugId === expectedBugId
						? window._autoFixStartedAt || 0
						: 0;
				if (startedAt && Date.now() - startedAt < 30000) {
					// keep showing warming up / running, retry shortly
					setAutoFixRunning(true);
					const stepEl = document.getElementById('autoFix-step');
					if (stepEl && !stepEl.textContent)
						stepEl.textContent = 'Agent is warming up…';
					if (!isStaleBug()) {
						autoFixPoll = window._bugAutoFixPoll = setTimeout(
							pollAutoFix,
							1000,
						);
						window._bugAutoFixPollBugId = expectedBugId;
					}
					return;
				}
				setAutoFixRunning(false);
				return;
			}
			const j = await r.json();
			if (isStaleBug()) return;
			const out = document.getElementById('autoFix-out');
			const banner = document.getElementById('autoFix-banner');
			if (!out) return;
			if (isStaleBug()) return;
			const idle2 = document.getElementById('autoFix-idle');
			if (idle2) idle2.classList.add('is-hidden');
			out.classList.add('is-visible');
			// live update Next Steps if PR was just created — guard stale S.view
			try {
				if (isStaleBug()) return;
				const prNow = S.overview?.repos
					.flatMap((r) =>
						(r.openPRs || []).map((pr) => ({
							...pr,
							repo: r.repo,
						})),
					)
					.find(
						(pr) =>
							(pr.linkedBugId || pr.detailBugId) === bug.id ||
							prLinkedIssueIdsOf(pr).includes(
								String(bug.id).replace(/^gh-/, ''),
							) ||
							pr.headRefName === `fix/${bug.id}`,
					);
				const nsCard = document.getElementById('nextStepsCard');
				if (isStaleBug()) return;
				if (
					prNow &&
					nsCard &&
					!nsCard.querySelector('[data-next-pr]')
				) {
					nsCard.innerHTML = `<span class="bug-detail__section-label">Next steps</span><div class="repo__status-row"><span class="bug-detail__pr-open-pill">PR #${prNow.number} opened</span><button class="btn bug-detail__pr-view-btn" data-next-pr="${prNow.number}" data-next-repo="${esc(prNow.repo)}">View PR →</button></div><div class="bug-detail__mono-muted">${esc(prNow.repo)}#${prNow.number} · ${esc(prNow.title || '').slice(0, 48)}</div>`;
					nsCard
						.querySelector('[data-next-pr]')
						?.addEventListener('click', (e) => {
							const b = e.currentTarget;
							S.selectedRepo = b.dataset.nextRepo;
							S.selectedPR = b.dataset.nextPr;
							S.view = 'pr';
							pushUrl();
							render();
						});
				}
			} catch {}
			const head = `[${j.status}] pid ${j.pid || '?'} · ${j.startedAt || ''} · ${j.running ? 'running' : 'done'}\nWorktree: ${j.worktreePath || ''}\n---\n`;
			if (isStaleBug()) return;
			out.innerHTML = ansiToHtml(head + (j.log || ''));
			out.scrollTop = out.scrollHeight;
			if (j.running) {
				if (isStaleBug()) return;
				window._autoFixDoneAt = null;
				setAutoFixRunning(true);
				// update banner with live step from log tail so it doesn't sit on "warming up"
				const stepEl = document.getElementById('autoFix-step');
				const spinnerEl = document.getElementById('autoFix-spinner');
				if (spinnerEl) spinnerEl.classList.add('is-visible');
				if (stepEl) {
					const rawLog = j.log || '';
					// header contains the prompt ("Print the PR link…", "detail bugs show…") which would
					// false-trigger Opening PR / Reading bug immediately — only search agent output past the header.
					// when tail is truncated the header is already gone, so only strip if header is present
					const hasHeader =
						rawLog.includes('[autofix started') ||
						rawLog.includes('[conflict-autofix started');
					const headerEnd = rawLog.indexOf('\n\n');
					const searchableRaw = stripAnsi(
						hasHeader && headerEnd !== -1
							? rawLog.slice(headerEnd + 2)
							: rawLog,
					);
					const searchableLower = searchableRaw.toLowerCase();
					const lines = searchableRaw
						.split('\n')
						.filter((l) => l.trim());
					const lastIdx = (...terms) =>
						Math.max(
							...terms.map((t) => searchableLower.lastIndexOf(t)),
						);
					const idxOpening = lastIdx(
						'gh pr create',
						'creating pr',
						'pr link',
					);
					const idxCommit = lastIdx('git commit', 'committing');
					const idxTest2 = Math.max(
						searchableLower.lastIndexOf('npm test'),
						searchableLower.lastIndexOf('running tests'),
						searchableLower.lastIndexOf('vitest'),
						searchableLower.lastIndexOf('pytest'),
						searchableLower.lastIndexOf('jest'),
					);
					const idxFix = lastIdx(
						'editing',
						'applying fix',
						'writing',
						'patching',
						'fixing',
					);
					const idxRead = lastIdx(
						'reading bug',
						'detail bugs show',
						'loading bug',
					);
					let step = 'Agent working…';
					// pick the phase with the latest occurrence (greatest index), but only if it appears after the others
					const maxIdx = Math.max(
						idxOpening,
						idxCommit,
						idxTest2,
						idxFix,
						idxRead,
					);
					if (maxIdx === idxOpening && idxOpening !== -1)
						step = 'Opening PR…';
					else if (maxIdx === idxCommit && idxCommit !== -1)
						step = 'Committing…';
					else if (maxIdx === idxTest2 && idxTest2 !== -1)
						step = 'Running tests…';
					else if (maxIdx === idxFix && idxFix !== -1)
						step = 'Applying fix…';
					else if (maxIdx === idxRead && idxRead !== -1)
						step = 'Reading bug report…';
					else if (lines.length)
						step = stripAnsi(lines.slice(-1)[0]).slice(0, 90);
					stepEl.textContent = stripAnsi(step);
					stepEl.classList.add('is-visible');
				}
				if (!isStaleBug()) {
					autoFixPoll = window._bugAutoFixPoll = setTimeout(
						pollAutoFix,
						2000,
					);
					window._bugAutoFixPollBugId = expectedBugId;
				}
			} else {
				if (isStaleBug()) return;
				const hasJob = j.pid || (j.log && j.log.length);
				if (!hasJob) {
					const startedAt =
						window._autoFixStartedBugId === expectedBugId
							? window._autoFixStartedAt || 0
							: 0;
					if (startedAt && Date.now() - startedAt < 30000) {
						setBugActionButtons('running');
						if (!isStaleBug()) {
							autoFixPoll = window._bugAutoFixPoll = setTimeout(
								pollAutoFix,
								1000,
							);
							window._bugAutoFixPollBugId = expectedBugId;
						}
						return;
					}
					setBugActionButtons('idle');
					if (autoFixPoll) clearTimeout(autoFixPoll);
					autoFixPoll = null;
					window._bugAutoFixPoll = null;
					window._autoFixDoneAt = null;
					return;
				}
				if (!window._autoFixDoneAt) window._autoFixDoneAt = Date.now();
				const stepEl2 = document.getElementById('autoFix-step');
				const spinnerEl2 = document.getElementById('autoFix-spinner');
				const monitor = j.monitor || null;
				const logLower = stripAnsi(j.log || '').toLowerCase();
				const isAlreadyFixed =
					logLower.includes('already fixed on') ||
					logLower.includes('nothing to change') ||
					logLower.includes('nothing to commit') ||
					logLower.includes('no changes to commit') ||
					logLower.includes('nothing to commit, working tree clean');
				const renderNoPr = (reason, detail) => {
					const ns = document.getElementById('nextStepsCard');
					if (!ns) return;
					const safeReason = esc(reason);
					const safeDetail = esc(detail || '');
					ns.innerHTML = `<span class="bug-detail__section-label">Next steps</span><div class="repo__status-row"><span class="bug-detail__no-pr-pill">No PR opened</span></div><div class="bug-detail__no-pr-note">${safeReason}${safeDetail ? '<br><span class="bug-detail__fail-detail">' + safeDetail + '</span>' : ''}</div><div class="bug-detail__fail-note">${isAlreadyFixed ? 'already fixed on main — nothing to commit. Closing the finding may be the right next step.' : ''} <button type="button" class="btn bug-detail__view-log-btn" id="bugLogBtn">View log ${icon('arrow-down')}</button></div>`;
					ns.querySelector('#bugLogBtn')?.addEventListener(
						'click',
						() =>
							document
								.getElementById('autoFix-out')
								?.scrollIntoView({ behavior: 'smooth' }),
					);
				};
				const renderLookupFailed = (err) => {
					const ns = document.getElementById('nextStepsCard');
					if (!ns) return;
					ns.innerHTML = `<span class="bug-detail__section-label">Next steps</span><div class="repo__status-row"><span class="bug-detail__pr-fail-pill">PR check failed</span></div><div class="bug-detail__autofix-status">${esc(err || 'could not check for PR')}</div>`;
				};
				let prNow2 = null;
				try {
					if (isStaleBug()) return;
					// data-only refresh mid-poll: a full load() would re-render
					// (flash "Loading bug…" + restart this poll via bugPollGen)
					await load({ isAuto: true });
					if (isStaleBug()) return;
					prNow2 = S.overview?.repos
						.flatMap((r) =>
							(r.openPRs || []).map((pr) => ({
								...pr,
								repo: r.repo,
							})),
						)
						.find(
							(pr) =>
								(pr.linkedBugId || pr.detailBugId) === bug.id ||
								prLinkedIssueIdsOf(pr).includes(
									String(bug.id).replace(/^gh-/, ''),
								) ||
								pr.headRefName === `fix/${bug.id}`,
						);
				} catch {}
				if (prNow2) {
					if (isStaleBug()) return;
					paintRailStatus('done');
					if (stepEl2) {
						stepEl2.textContent =
							'PR #' + prNow2.number + ' opened';
						stepEl2.classList.add('is-visible');
					}
					if (spinnerEl2) {
						spinnerEl2.innerHTML =
							'<span class="bug-detail__check-mark">' +
							icon('check') +
							'</span>';
						spinnerEl2.classList.add('is-visible');
					}
					const ns2 = document.getElementById('nextStepsCard');
					if (ns2 && !ns2.querySelector('[data-next-pr]')) {
						ns2.innerHTML = `<span class="bug-detail__section-label">Next steps</span><div class="repo__status-row"><span class="bug-detail__pr-open-pill">PR #${prNow2.number} opened</span><button class="btn bug-detail__pr-view-btn" data-next-pr="${prNow2.number}" data-next-repo="${esc(prNow2.repo)}">View PR →</button></div><div class="bug-detail__mono-muted">${esc(prNow2.repo)}#${prNow2.number} · ${esc(prNow2.title || '').slice(0, 48)}</div>`;
						ns2.querySelector('[data-next-pr]')?.addEventListener(
							'click',
							(e) => {
								const b = e.currentTarget;
								S.selectedRepo = b.dataset.nextRepo;
								S.selectedPR = b.dataset.nextPr;
								S.view = 'pr';
								pushUrl();
								render();
							},
						);
					}
					setBugActionButtons('pr_opened', {
						prNumber: prNow2.number,
						repo: prNow2.repo,
					});
					if (autoFixPoll) clearTimeout(autoFixPoll);
					autoFixPoll = null;
					window._bugAutoFixPoll = null;
				} else if (
					monitor &&
					monitor.status === 'handed-off' &&
					monitor.prFound
				) {
					paintRailStatus('done');
					if (stepEl2) {
						stepEl2.textContent =
							'PR #' + monitor.prFound + ' opened';
						stepEl2.classList.add('is-visible');
					}
					if (spinnerEl2) {
						spinnerEl2.innerHTML =
							'<span class="bug-detail__check-mark">' +
							icon('check') +
							'</span>';
						spinnerEl2.classList.add('is-visible');
					}
					const ns2 = document.getElementById('nextStepsCard');
					if (ns2)
						ns2.innerHTML = `<span class="bug-detail__section-label">Next steps</span><div class="repo__status-row"><span class="bug-detail__pr-open-pill">PR #${esc(monitor.prFound)} opened</span></div><div class="bug-detail__mono-muted">monitor handed off — refresh to see in PRs</div>`;
					setBugActionButtons('pr_opened', {
						prNumber: monitor.prFound,
					});
					if (autoFixPoll) clearTimeout(autoFixPoll);
					if (!isStaleBug()) {
						autoFixPoll = window._bugAutoFixPoll = setTimeout(
							pollAutoFix,
							4000,
						);
						window._bugAutoFixPollBugId = expectedBugId;
					}
				} else if (
					j.status === 'killed' ||
					(monitor && monitor.status === 'killed')
				) {
					paintRailStatus('Stopped');
					if (stepEl2) {
						stepEl2.textContent = 'Stopped by user';
						stepEl2.classList.add('is-visible');
					}
					if (spinnerEl2) spinnerEl2.classList.remove('is-visible');
					renderNoPr(
						'Stopped by user',
						'Autofix stopped — worktree kept at ' +
							esc(j.worktreePath || ''),
					);
					setBugActionButtons('killed');
					if (autoFixPoll) clearTimeout(autoFixPoll);
					autoFixPoll = null;
					window._bugAutoFixPoll = null;
					window._autoFixDoneAt = null;
					return;
				} else if (monitor && monitor.status === 'no-pr') {
					paintRailStatus('done');
					if (stepEl2) {
						stepEl2.textContent = isAlreadyFixed
							? 'Already fixed — no PR needed'
							: 'Done — no PR opened';
						stepEl2.classList.add('is-visible');
					}
					if (spinnerEl2) spinnerEl2.classList.remove('is-visible');
					renderNoPr(
						isAlreadyFixed
							? 'Already fixed on origin/main — nothing to change.'
							: 'No PR was opened.',
						'monitor: no PR found for fix/' + bug.id.slice(0, 8),
					);
					setBugActionButtons(
						isAlreadyFixed ? 'already_fixed' : 'no_pr',
					);
					if (autoFixPoll) clearTimeout(autoFixPoll);
					autoFixPoll = null;
					window._bugAutoFixPoll = null;
					window._autoFixDoneAt = null;
					return;
				} else if (monitor && monitor.status === 'lookup-failed') {
					paintRailStatus('done');
					if (stepEl2) {
						stepEl2.textContent = 'PR check failed';
						stepEl2.classList.add('is-visible');
					}
					if (spinnerEl2) spinnerEl2.classList.remove('is-visible');
					renderLookupFailed(
						monitor.error || 'monitor lookup failed',
					);
					setBugActionButtons('failed');
					if (autoFixPoll) clearTimeout(autoFixPoll);
					autoFixPoll = null;
					window._bugAutoFixPoll = null;
					window._autoFixDoneAt = null;
					return;
				} else {
					const elapsed =
						Date.now() - (window._autoFixDoneAt || Date.now());
					const isTimedOut = elapsed > 90000;
					if (isTimedOut) {
						paintRailStatus('done');
						if (stepEl2) {
							stepEl2.textContent = isAlreadyFixed
								? 'Already fixed — no PR needed'
								: 'Done — no PR opened';
							stepEl2.classList.add('is-visible');
						}
						if (spinnerEl2)
							spinnerEl2.classList.remove('is-visible');
						renderNoPr(
							isAlreadyFixed
								? 'Already fixed on origin/main — nothing to change.'
								: `No PR appeared after ${Math.round(elapsed / 1000)}s.`,
							'check log for errors or “nothing to commit”',
						);
						setBugActionButtons(
							isAlreadyFixed ? 'already_fixed' : 'no_pr',
						);
						if (autoFixPoll) clearTimeout(autoFixPoll);
						autoFixPoll = null;
						window._bugAutoFixPoll = null;
						window._autoFixDoneAt = null;
						return;
					}
					paintRailStatus('done');
					if (stepEl2) {
						stepEl2.textContent = 'Checking for PR…';
						stepEl2.classList.add('is-visible');
					}
					const nsCardCheck =
						document.getElementById('nextStepsCard');
					if (
						nsCardCheck &&
						!nsCardCheck.querySelector('[data-next-pr]')
					) {
						const elapsedSec = Math.round(elapsed / 1000);
						nsCardCheck.innerHTML = `<span class="bug-detail__section-label">Next steps</span><div class="repo__status-row"><span class="spinner pr__spinner"></span><span class="bug-detail__autofix-status">Checking for PR…${elapsedSec > 5 ? ' (' + elapsedSec + 's)' : ''}</span></div>`;
					}
					if (spinnerEl2) {
						spinnerEl2.innerHTML =
							'<span class="bug-detail__check-mark">' +
							icon('check') +
							'</span>';
						spinnerEl2.classList.add('is-visible');
					}
					if (autoFixPoll) clearTimeout(autoFixPoll);
					if (!isStaleBug()) {
						autoFixPoll = window._bugAutoFixPoll = setTimeout(
							pollAutoFix,
							3000,
						);
						window._bugAutoFixPollBugId = expectedBugId;
					}
					// still pending — keep buttons in running state until confirmed
					setBugActionButtons('running');
					return;
				}
			}
		} catch {
			setAutoFixRunning(false);
		}
	}
	// show existing job if any — but don't probe the server for bugs with
	// no known run: GET /api/autofix/:id 404s for jobless bugs (server log
	// spam, grom-71). The global 5s reconcile keeps S.autofixRunning fresh
	// and the start flow calls pollAutoFix directly, so in-flight runs are
	// always polled; before the first reconcile the set is unknown, poll once.
	if (
		!S._autofixPrimed ||
		S.autofixRunning.has(bug.id) ||
		S._optimisticAutofix.has(bug.id) ||
		window._autoFixStartedBugId === bug.id
	)
		pollAutoFix();
	// collapse toggle — header click collapses to just the header (banner), persisted
	(() => {
		const header = document.getElementById('autoFix-header');
		const body = document.getElementById('autoFix-body');
		const toggle = document.getElementById('autoFix-toggle');
		const apply = () => {
			if (!body || !toggle || !header) return;
			const isCollapsed = S.autoFixCollapsed;
			body.classList.toggle('is-hidden', isCollapsed);
			toggle.innerHTML = icon(
				isCollapsed ? 'chevron-down' : 'chevron-up',
			);
			toggle.setAttribute(
				'aria-label',
				isCollapsed ? 'Expand Autofix log' : 'Collapse Autofix log',
			);
			header.classList.toggle('is-flat', isCollapsed);
		};
		apply();
		if (header)
			header.addEventListener('click', (e) => {
				if (e.target.closest('a') || e.target.closest('button')) return;
				S.autoFixCollapsed = !S.autoFixCollapsed;
				try {
					localStorage.setItem(
						'grom:autoFixCollapsed',
						String(S.autoFixCollapsed),
					);
				} catch {}
				apply();
			});
		if (toggle)
			toggle.addEventListener('click', (e) => {
				e.stopPropagation();
				S.autoFixCollapsed = !S.autoFixCollapsed;
				try {
					localStorage.setItem(
						'grom:autoFixCollapsed',
						String(S.autoFixCollapsed),
					);
				} catch {}
				apply();
			});
		window._autoFixSetCollapsed = (v) => {
			S.autoFixCollapsed = v;
			try {
				localStorage.setItem('grom:autoFixCollapsed', String(v));
			} catch {}
			apply();
		};
	})();
	// kill handlers (top and header) — drawer confirm (same modal-as-drawer
	// as scan dismiss), never a native popup; focus returns to Kill on cancel.
	async function handleKillAutoFix(e) {
		if (e) e.stopPropagation();
		const box = document.getElementById('modalBox');
		const _m = document.getElementById('modal');
		const returnFocus = () => {
			try {
				document
					.getElementById('autoFixKill')
					?.focus({ preventScroll: true });
			} catch {}
		};
		box.innerHTML = `<div class="modal-pad"><h3 class="modal-title">Stop autofix?</h3><div class="mono modal-sub">Stop the run for ${esc(bug.id)} — partial work stays in the worktree.</div><div class="modal-row modal-row--spaced"><button class="btn" id="autoFixKillCancel">Cancel</button><button class="btn danger" id="autoFixKillDo">Stop</button></div></div>`;
		_m.classList.add('is-drawer');
		_m.classList.add('open');
		document.getElementById('autoFixKillCancel').onclick = () => {
			closeDrawer({ clear: true });
			_m.classList.remove('is-drawer');
			_m.classList.remove('open');
			returnFocus();
		};
		document.getElementById('autoFixKillDo').onclick = async () => {
			document.getElementById('autoFixKillDo').disabled = true;
			document.getElementById('autoFixKillDo').textContent = 'Stopping…';
			const killBtn = document.getElementById('autoFixKill');
			if (killBtn) {
				killBtn.textContent = '…';
				killBtn.disabled = true;
			}
			try {
				const r = await fetch(
					`/api/autofix/${encodeURIComponent(bug.id)}/kill`,
					{ method: 'POST' },
				);
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				closeDrawer({ clear: true });
				_m.classList.remove('is-drawer');
				_m.classList.remove('open');
				showToast(AUTOFIX_STOPPED);
				setBugActionButtons('killed');
				setAutoFixRunning(false);
				if (autoFixPoll) clearTimeout(autoFixPoll);
				autoFixPoll = null;
				window._bugAutoFixPoll = null;
				await load();
				renderBug();
			} catch (e) {
				closeDrawer({ clear: true });
				_m.classList.remove('is-drawer');
				_m.classList.remove('open');
				showToast('Stop failed: ' + e.message);
				returnFocus();
				if (killBtn) {
					killBtn.innerHTML = icon('stop') + ' Stop';
					killBtn.disabled = false;
				}
			}
		};
	}
	document
		.getElementById('autoFixKill')
		?.addEventListener('click', handleKillAutoFix);
	document
		.getElementById('autoFixBtn')
		.addEventListener('click', async () => {
			window._autoFixDoneAt = null;
			// the retry IS the next start: clear the terminal-state latch or
			// setBugActionButtons('running') below early-returns and the button
			// stays enabled with no spinner — a second tap then dispatches a
			// duplicate run (GROM-g-90).
			window._autofixFinalMode = null;
			window._autoFixStartedAt = Date.now();
			window._autoFixStartedBugId = bug.id;
			const btn = document.getElementById('autoFixBtn');
			const out = document.getElementById('autoFix-out');
			setAutoFixRunning(true);
			// Optimistic: show in queue immediately so navigating back doesn't allow double-click
			try {
				S.autofixRunning.add(bug.id);
			} catch {}
			try {
				if (!S.autofixJobs.some((j) => j.bugId === bug.id))
					S.autofixJobs.push({
						bugId: bug.id,
						repo: bug.repo || repoName,
						status: 'running',
					});
				S._optimisticAutofix.set(bug.id, {
					ts: Date.now(),
					job: {
						bugId: bug.id,
						repo: bug.repo || repoName,
						status: 'running',
					},
				});
				render(); // immediately re-render queue if in background
			} catch {}
			if (window._autoFixSetCollapsed) window._autoFixSetCollapsed(false);
			const stepEl3 = document.getElementById('autoFix-step');
			const spinnerEl3 = document.getElementById('autoFix-spinner');
			if (stepEl3) {
				stepEl3.textContent = 'Autofix starting… — warming up';
				stepEl3.classList.add('is-visible');
			}
			if (spinnerEl3) spinnerEl3.classList.add('is-visible');
			// scroll to autofix card (sticky will keep it visible 24px from bottom)
			document
				.getElementById('autoFix-idle')
				?.parentElement?.scrollIntoView({
					behavior: 'smooth',
					block: 'end',
				});
			out.classList.add('is-visible');
			out.innerHTML = ansiToHtml(
				'Creating worktree (if needed) and starting agent…\n',
			);
			try {
				const r = await fetch('/api/autofix', {
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ bugId: bug.id }),
				});
				const j = await r.json();
				if (!r.ok) throw new Error(j.error || 'failed');
				if (j.alreadyRunning) {
					out.innerHTML = ansiToHtml(
						`Already running (pid ${j.pid})\n` + (j.log || ''),
					);
				} else {
					out.innerHTML = ansiToHtml(
						`Started (pid ${j.pid})\nWorktree: ${j.worktreePath}\nPolling log…\n`,
					);
				}
				pollAutoFix();
				if (autoFixPoll) clearTimeout(autoFixPoll);
				if (!isStaleBug()) {
					autoFixPoll = window._bugAutoFixPoll = setTimeout(
						pollAutoFix,
						1000,
					);
					window._bugAutoFixPollBugId = expectedBugId;
				}
			} catch (e) {
				out.innerHTML = ansiToHtml('Failed: ' + e.message);
				setAutoFixRunning(false);
			}
		});
}
