// discussions.js — one titled discussion thread per work record (GROM-GR-145).
// Threads link to a Grom record (bug / PR / task) by pointer only; they never
// mirror the record's status. The thread's own state is open -> resolved.
import { esc } from './utils.js';
import { icon } from './icons.js';
import { dismissModal, onModalClose } from './modal-drawer.js';
import { showToast } from './toast.js';

const CACHE_TTL_MS = 15000;
const _cache = new Map();
const _slots = new Map();
let _slotSeq = 0;
let _modalKey = null;

function recordKeyOf(record) {
	return `${record.kind}:${record.repo || ''}:${record.id}`;
}

export function discussionRecordRef(record) {
	if (record.kind === 'pr') return `pr ${record.repo}#${record.id}`;
	if (record.kind === 'bug') return `bug ${record.repo}#${record.id}`;
	return `task ${record.repo ? `${record.repo}#` : ''}${record.id}`;
}

function recordDataset(record) {
	return ` data-disc-kind="${esc(record.kind)}" data-disc-repo="${esc(record.repo || '')}" data-disc-id="${esc(record.id)}"`;
}

function relTime(ts) {
	const t = Date.parse(ts || '');
	if (!Number.isFinite(t)) return '';
	const sec = Math.max(0, Math.round((Date.now() - t) / 1000));
	if (sec < 60) return 'just now';
	const min = Math.floor(sec / 60);
	if (min < 60) return `${min}m ago`;
	const hr = Math.floor(min / 60);
	if (hr < 24) return `${hr}h ago`;
	return `${Math.floor(hr / 24)}d ago`;
}

function statePill(t) {
	const resolved = t.state === 'resolved';
	return `<span class="discussion-card__state${resolved ? ' discussion-card__state--resolved' : ' discussion-card__state--open'}">${esc(t.state)}</span>`;
}

async function fetchThreads(record, { fresh = false } = {}) {
	const key = recordKeyOf(record);
	const hit = _cache.get(key);
	if (!fresh && hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.threads;
	const qs = new URLSearchParams({
		kind: record.kind,
		repo: record.repo || '',
		id: record.id,
	});
	const r = await fetch('/api/discussions?' + qs.toString());
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || 'discussion load failed');
	const threads = Array.isArray(j.threads) ? j.threads : [];
	_cache.set(key, { at: Date.now(), threads });
	return threads;
}

async function postJson(path, body) {
	const r = await fetch(path, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(body || {}),
	});
	const j = await r.json().catch(() => ({}));
	if (!r.ok) throw new Error(j.error || 'request failed');
	return j;
}

export function discussionCardHtml(record, threads) {
	const open = (threads || []).find((t) => t.state === 'open');
	const latest = open || (threads || [])[0] || null;
	let body = '';
	if (latest) {
		const msgs = (latest.messages || []).length;
		body += `<div class="discussion-card__head"><span class="discussion-card__title-label">${icon('discussion', { size: 12 })} Discussion</span>${statePill(latest)}</div>`;
		body += `<div class="discussion-card__thread-title">${esc(latest.title)}</div>`;
		if (latest.ask)
			body += `<div class="discussion-card__ask">${esc(latest.ask)}</div>`;
		body += `<div class="discussion-card__meta">${latest.state === 'resolved' ? `resolved${latest.resolvedBy ? ` by ${esc(latest.resolvedBy)}` : ''}` : 'open'} · ${msgs} message${msgs === 1 ? '' : 's'}</div>`;
		body += `<div class="discussion-card__actions"><button type="button" class="btn btn--tiny" data-discussion-action="open"${recordDataset(record)}>${latest.state === 'open' ? 'Open thread' : 'Open discussion'}</button></div>`;
	} else {
		body += `<div class="discussion-card__head"><span class="discussion-card__title-label">${icon('discussion', { size: 12 })} Discussion</span></div>`;
		body +=
			'<div class="discussion-card__empty">No discussion thread yet.</div>';
		body += `<div class="discussion-card__actions"><button type="button" class="btn btn--tiny" data-discussion-action="open"${recordDataset(record)}>Start a thread</button></div>`;
	}
	return `<section class="discussion-card" aria-label="Discussion thread">${body}</section>`;
}

export async function hydrateDiscussionSlot(slotId, record) {
	const slot = document.getElementById(slotId);
	if (!slot) return;
	const key = recordKeyOf(record);
	const seq = ++_slotSeq;
	_slots.set(slotId, { record, key });
	slot.dataset.discSeq = String(seq);
	slot.innerHTML =
		'<section class="discussion-card discussion-card--loading" role="status">Loading discussion…</section>';
	try {
		const threads = await fetchThreads(record);
		const current = document.getElementById(slotId);
		if (!current || current.dataset.discSeq !== String(seq)) return;
		current.innerHTML = discussionCardHtml(record, threads);
	} catch {
		const current = document.getElementById(slotId);
		if (!current || current.dataset.discSeq !== String(seq)) return;
		current.innerHTML = `<section class="discussion-card discussion-card--error"><div class="discussion-card__head"><span class="discussion-card__title-label">${icon('discussion', { size: 12 })} Discussion</span></div><div class="discussion-card__empty">Could not load discussion.</div><div class="discussion-card__actions"><button type="button" class="btn btn--tiny" data-discussion-action="open"${recordDataset(record)}>Open discussion</button></div></section>`;
	}
}

function refreshSlots(key) {
	for (const [slotId, entry] of [..._slots.entries()]) {
		if (entry.key !== key) continue;
		if (!document.getElementById(slotId)) {
			_slots.delete(slotId);
			continue;
		}
		hydrateDiscussionSlot(slotId, entry.record);
	}
}

function messageHtml(m) {
	return `<li class="discussion-modal__message"><div class="discussion-modal__message-head"><span class="discussion-modal__author">${esc(m.author || 'human')}${m.agent ? ' · agent' : ''}</span><span class="discussion-modal__time" title="${esc(m.createdAt || '')}">${esc(relTime(m.createdAt))}</span></div><div class="discussion-modal__message-body">${esc(m.body)}</div></li>`;
}

function threadHtml(t) {
	const msgs = t.messages || [];
	let h = `<div class="discussion-modal__thread"><div class="discussion-modal__thread-head"><h4 class="discussion-modal__thread-title">${esc(t.title)}</h4>${statePill(t)}</div>`;
	if (t.ask) h += `<p class="discussion-modal__ask">${esc(t.ask)}</p>`;
	if (t.state === 'resolved') {
		h += `<div class="discussion-modal__resolution">Resolved${t.resolvedBy ? ` by ${esc(t.resolvedBy)}` : ''}${t.resolution ? `: ${esc(t.resolution)}` : ''}</div>`;
	}
	h += msgs.length
		? `<ol class="discussion-modal__messages">${msgs.map(messageHtml).join('')}</ol>`
		: '<div class="discussion-modal__empty">No messages yet.</div>';
	h += '</div>';
	return h;
}

function paintDiscussionModal(record, threads, opts = {}) {
	const box = document.getElementById('modalBox');
	if (!box) return;
	if (opts.loading) {
		box.innerHTML = `<div class="modal-pad discussion-modal" role="dialog" aria-modal="true" aria-labelledby="discussionModalTitle"><h3 class="modal-title modal-title--tight" id="discussionModalTitle" tabindex="-1">Discussion</h3><div class="mono modal-sub">${esc(discussionRecordRef(record))}</div><div class="discussion-modal__empty" role="status">Loading discussion…</div><div class="modal-row"><button type="button" class="btn" id="discussionCloseBtn">Close</button></div></div>`;
		bindClose();
		return;
	}
	if (opts.error) {
		box.innerHTML = `<div class="modal-pad discussion-modal" role="dialog" aria-modal="true" aria-labelledby="discussionModalTitle"><h3 class="modal-title modal-title--tight" id="discussionModalTitle" tabindex="-1">Discussion</h3><div class="mono modal-sub">${esc(discussionRecordRef(record))}</div><div class="discussion-modal__empty is-error" role="alert">Could not load discussion: ${esc(opts.error)}</div><div class="modal-row"><button type="button" class="btn" id="discussionCloseBtn">Close</button><button type="button" class="btn primary" id="discussionRetryBtn">Retry</button></div></div>`;
		bindClose();
		document
			.getElementById('discussionRetryBtn')
			?.addEventListener('click', () => {
				openDiscussionModal(record);
			});
		return;
	}
	const list = Array.isArray(threads) ? threads : [];
	const openThread = list.find((t) => t.state === 'open');
	const resolved = list.filter((t) => t.state === 'resolved');
	let h = `<div class="modal-pad discussion-modal" role="dialog" aria-modal="true" aria-labelledby="discussionModalTitle"><h3 class="modal-title modal-title--tight" id="discussionModalTitle" tabindex="-1">Discussion</h3><div class="mono modal-sub">${esc(discussionRecordRef(record))}</div>`;
	if (openThread) {
		h += threadHtml(openThread);
		h += `<div class="discussion-modal__compose"><label class="discussion-modal__label" for="discussionMessageBody">Add a comment</label><textarea class="filter-input discussion-modal__input" id="discussionMessageBody" rows="3" placeholder="Comment on the decision…"></textarea><div class="modal-row"><button type="button" class="btn primary" id="discussionCommentBtn">Comment</button></div></div>`;
		h += `<div class="discussion-modal__resolve"><label class="discussion-modal__label" for="discussionResolutionBody">Resolve this discussion</label><input class="filter-input discussion-modal__input" id="discussionResolutionBody" type="text" maxlength="1000" placeholder="Resolution note (optional)"><div class="modal-row"><button type="button" class="btn" id="discussionResolveBtn">Resolve discussion</button></div></div>`;
	} else {
		h += `<div class="discussion-modal__new"><label class="discussion-modal__label" for="discussionTitle">Thread title</label><input class="filter-input discussion-modal__input" id="discussionTitle" type="text" maxlength="160" placeholder="What decision or ask is this thread for?"><label class="discussion-modal__label" for="discussionAsk">Ask (optional)</label><textarea class="filter-input discussion-modal__input" id="discussionAsk" rows="2" placeholder="What needs deciding?"></textarea><div class="modal-row"><button type="button" class="btn primary" id="discussionCreateBtn">Open thread</button></div></div>`;
	}
	if (resolved.length) {
		h += `<details class="discussion-modal__history"><summary>Resolved threads (${resolved.length})</summary>${resolved.map(threadHtml).join('')}</details>`;
	}
	h += `<div class="modal-row"><button type="button" class="btn" id="discussionCloseBtn">Close</button></div></div>`;
	box.innerHTML = h;
	bindClose();
	const key = recordKeyOf(record);
	const rerender = (nextThreads, focus) => {
		const current = document.getElementById('modalBox');
		if (!current || _modalKey !== key) return;
		paintDiscussionModal(record, nextThreads, { focus });
	};
	const reload = async (focus) => {
		const next = await fetchThreads(record, { fresh: true });
		if (_modalKey !== key) return;
		refreshSlots(key);
		rerender(next, focus);
	};
	if (openThread) {
		const commentBtn = document.getElementById('discussionCommentBtn');
		commentBtn?.addEventListener('click', async () => {
			const clean = (
				document.getElementById('discussionMessageBody')?.value || ''
			).trim();
			if (!clean) {
				showToast('Write a comment first');
				return;
			}
			commentBtn.disabled = true;
			try {
				await postJson(
					`/api/discussions/${encodeURIComponent(openThread.id)}/messages`,
					{ body: clean },
				);
				await reload('message');
			} catch (e) {
				commentBtn.disabled = false;
				showToast('Comment failed: ' + e.message);
			}
		});
		const resolveBtn = document.getElementById('discussionResolveBtn');
		resolveBtn?.addEventListener('click', async () => {
			const resolution = (
				document.getElementById('discussionResolutionBody')?.value || ''
			).trim();
			resolveBtn.disabled = true;
			try {
				await postJson(
					`/api/discussions/${encodeURIComponent(openThread.id)}/resolve`,
					{ resolution },
				);
				showToast('Discussion resolved');
				await reload('title');
			} catch (e) {
				resolveBtn.disabled = false;
				showToast('Resolve failed: ' + e.message);
			}
		});
	} else {
		const createBtn = document.getElementById('discussionCreateBtn');
		createBtn?.addEventListener('click', async () => {
			const title = (
				document.getElementById('discussionTitle')?.value || ''
			).trim();
			if (!title) {
				showToast('Give the thread a title');
				return;
			}
			const ask = (
				document.getElementById('discussionAsk')?.value || ''
			).trim();
			createBtn.disabled = true;
			try {
				await postJson('/api/discussions', {
					record,
					title,
					ask: ask || null,
				});
				showToast('Discussion thread opened');
				await reload('message');
			} catch (e) {
				createBtn.disabled = false;
				showToast('Open thread failed: ' + e.message);
			}
		});
	}
	if (opts.focus === 'message') {
		try {
			document.getElementById('discussionMessageBody')?.focus();
		} catch {}
	} else if (opts.focus === 'title') {
		try {
			document.getElementById('discussionModalTitle')?.focus();
		} catch {}
	}
}

function bindClose() {
	document
		.getElementById('discussionCloseBtn')
		?.addEventListener('click', () => {
			dismissModal();
		});
}

export async function openDiscussionModal(record) {
	const modal = document.getElementById('modal');
	const box = document.getElementById('modalBox');
	if (!modal || !box) return;
	const key = recordKeyOf(record);
	if (!modal.classList.contains('open')) {
		window._createPrPrevFocus =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
	}
	_modalKey = key;
	modal.classList.remove('is-drawer');
	modal.classList.add('open');
	paintDiscussionModal(record, null, { loading: true });
	try {
		const threads = await fetchThreads(record, { fresh: true });
		if (_modalKey !== key) return;
		paintDiscussionModal(record, threads, { focus: 'title' });
	} catch (e) {
		if (_modalKey !== key) return;
		paintDiscussionModal(record, null, { error: e.message || String(e) });
	}
}

onModalClose(() => {
	_modalKey = null;
});

document.addEventListener('click', (e) => {
	const el =
		e.target && e.target.closest
			? e.target.closest('[data-discussion-action]')
			: null;
	if (!el) return;
	if (el.dataset.discussionAction === 'open') {
		openDiscussionModal({
			kind: el.dataset.discKind,
			repo: el.dataset.discRepo || '',
			id: el.dataset.discId,
		});
	}
});
