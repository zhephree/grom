// cleanup.js — Cleanup pane (grom-94): worktrees + agent sessions.
import { S } from './state.js';
import { esc, flashFresh } from './utils.js';
import { attachDragSelect } from './drag-select.js';
import { emptyState } from './empty-state.js';
import { showUndoToast } from './undo.js';
import { showToast } from './toast.js';

let _pollTimer = null;
let _abort = null;
let _loading = false;
const _selectedSessions = new Set();
const _selectedWorktrees = new Set();
// drag-select enhancers + anchors (module scope: every settle re-renders
// and creates a fresh enhancer, same pattern as the queue/PR lists)
let _wtDrag = null;
let _sesDrag = null;
let _wtAnchorKey = null;
let _sesAnchorKey = null;
// in-flight bulk op: { cancelled, ctrl, refreshId }. the card's Refresh
// button doubles as Cancel while set — see armBulk/disarmBulk.
let _bulk = null;
// persistent failure sets per card: [{ key, label, reason, retry }]. shown
// in a bar that survives re-renders and polls until retried or dismissed.
const _failures = { worktrees: [], sessions: [] };
// GROM-GR-137: worktree deletes hide optimistically and run only after the
// undo window closes. These paths stay filtered out of every refresh until
// then, and `_lastWorktrees` is the cached plan undo restores rows from.
const _pendingWorktrees = new Set();
let _lastWorktrees = [];

function toast(msg) {
	const t = document.getElementById('cleanup-toast');
	if (!t) return;
	t.textContent = msg;
	clearTimeout(t._hide);
	t._hide = setTimeout(() => {
		t.textContent = '';
	}, 4000);
}

// confirmation dialog on the shared #modal (same pattern as showDirtyModal
// in config.js) — bulk deletes must never fire on a stray click. Escape and
// backdrop taps cancel; focus starts on Cancel (the safe default) and returns
// to the opener so keyboard users don't lose their place.
function confirmCleanup({ title, body, confirmLabel }) {
	return new Promise((resolve) => {
		const modal = document.getElementById('modal');
		const box = document.getElementById('modalBox');
		if (!modal || !box) {
			resolve(window.confirm(`${title}\n\n${body}`));
			return;
		}
		const prevFocus =
			document.activeElement instanceof HTMLElement
				? document.activeElement
				: null;
		box.innerHTML = `<div class="pr__bulk-modal" role="dialog" aria-modal="true" aria-labelledby="cu-title"><h3 class="config__modal-title" id="cu-title">${esc(title)}</h3><div class="meta">${esc(body)}</div><div class="repo__modal-actions"><button class="btn" id="cu-cancel" type="button">Cancel</button><button class="btn danger" id="cu-confirm" type="button">${esc(confirmLabel || 'Delete')}</button></div></div>`;
		modal.classList.add('open');
		const done = (v) => {
			modal.classList.remove('open');
			modal.removeEventListener('keydown', onKey);
			modal.removeEventListener('click', onBackdrop);
			try {
				if (prevFocus && document.contains(prevFocus))
					prevFocus.focus({ preventScroll: true });
			} catch {}
			resolve(v);
		};
		const onKey = (e) => {
			if (e.key === 'Escape') {
				e.preventDefault();
				done(false);
			}
		};
		const onBackdrop = (e) => {
			if (e.target === modal) done(false);
		};
		modal.addEventListener('keydown', onKey);
		modal.addEventListener('click', onBackdrop);
		document.getElementById('cu-cancel').onclick = () => done(false);
		document.getElementById('cu-confirm').onclick = () => done(true);
		try {
			document
				.getElementById('cu-cancel')
				?.focus({ preventScroll: true });
		} catch {}
	});
}

async function fetchClean(live) {
	if (_abort) {
		try {
			_abort.abort();
		} catch {}
	}
	_abort = new AbortController();
	// GROM-98: manual refreshes bypass the server plan cache (?live=1);
	// the 15s poll rides the cache so it never triggers a 25s recompute.
	const r = await fetch('/api/clean' + (live ? '?live=1' : ''), {
		signal: _abort.signal,
	});
	if (!r.ok) throw new Error(`clean plan failed (HTTP ${r.status})`);
	return r.json();
}

function sessionKey(s) {
	return `${s.agent || 'opencode'}:${s.id}`;
}

function worktreeStatusParts(w) {
	switch (w.decision) {
		case 'remove':
			return ['pill pill--ok', 'Safe to delete'];
		case 'keep:dirty':
			return ['pill pill--warn', 'Uncommitted changes — kept'];
		case 'keep:pr-open':
			return ['pill pill--muted', 'PR open — kept'];
		default:
			return ['pill pill--muted', 'No linked PR — kept'];
	}
}

function worktreeStatus(w) {
	const [cls, label] = worktreeStatusParts(w);
	return `<span class="${cls}">${label}</span>`;
}

function worktreeStatusEl(w) {
	const [cls, label] = worktreeStatusParts(w);
	const span = document.createElement('span');
	span.className = cls;
	span.textContent = label;
	return span;
}

function timeAgo(ts) {
	try {
		const t = Number(ts);
		if (!t) return '';
		const diff = Date.now() - t;
		if (diff < 60000) return 'just now';
		if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
		if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
		return new Date(t).toLocaleDateString();
	} catch {
		return '';
	}
}

function buildWorktreeTable(worktrees, allChecked) {
	const wrap = document.createElement('div');
	wrap.className = 'config__table-wrap';
	const table = document.createElement('table');
	table.className = 'config__table';

	const thead = document.createElement('thead');
	const headRow = document.createElement('tr');
	headRow.className = 'config__table-head-row';
	const th = (label) => {
		const cell = document.createElement('th');
		cell.className = 'config__table-head';
		cell.scope = 'col';
		if (label) cell.textContent = label;
		return cell;
	};
	const toggleTh = th();
	const toggle = document.createElement('input');
	toggle.type = 'checkbox';
	toggle.id = 'cleanup-worktrees-toggle';
	toggle.checked = allChecked;
	toggle.setAttribute('aria-label', 'Select all safe worktrees');
	toggleTh.append(toggle);
	headRow.append(toggleTh);
	for (const label of ['Worktree', 'Status', 'Reason']) {
		headRow.append(th(label));
	}
	const countTh = th();
	const count = document.createElement('span');
	count.className = 'meta';
	count.id = 'cleanup-worktrees-count';
	countTh.append(count);
	headRow.append(countTh);
	thead.append(headRow);
	table.append(thead);

	const tbody = document.createElement('tbody');
	for (const w of worktrees) {
		const wpath = w.wpath || '';
		const safe = w.decision === 'remove';
		const tr = document.createElement('tr');
		tr.className = 'config__table-row';

		const tdCheck = document.createElement('td');
		tdCheck.className = 'config__table-cell';
		const checkLabel = document.createElement('label');
		checkLabel.className = 'bulk-check-hit';
		const checkbox = document.createElement('input');
		checkbox.type = 'checkbox';
		checkbox.dataset.worktreeCheck = wpath;
		checkbox.checked = _selectedWorktrees.has(w.wpath);
		checkbox.disabled = !safe;
		checkbox.setAttribute('aria-label', `Select ${wpath}`);
		checkLabel.append(checkbox);
		tdCheck.append(checkLabel);

		const tdPath = document.createElement('td');
		tdPath.className = 'config__table-cell';
		tdPath.dataset.label = 'Worktree';
		const pathEl = document.createElement('span');
		pathEl.className = 'mono config__cleanup-path';
		pathEl.textContent = wpath;
		tdPath.append(pathEl);

		const tdStatus = document.createElement('td');
		tdStatus.className = 'config__table-cell';
		tdStatus.dataset.label = 'Status';
		tdStatus.append(worktreeStatusEl(w));

		const tdReason = document.createElement('td');
		tdReason.className = 'config__table-cell';
		tdReason.dataset.label = 'Reason';
		const reasonEl = document.createElement('span');
		reasonEl.className = 'config__cleanup-detail';
		reasonEl.textContent = w.reason || w.decision || '';
		tdReason.append(reasonEl);

		const tdAction = document.createElement('td');
		tdAction.className = 'config__table-cell';
		const deleteBtn = document.createElement('button');
		deleteBtn.className = 'btn btn--slim btn--danger-secondary';
		deleteBtn.type = 'button';
		deleteBtn.dataset.cleanupWpath = wpath;
		deleteBtn.dataset.cleanupBug = w.bugId || '';
		deleteBtn.disabled = !safe;
		deleteBtn.textContent = 'Delete';
		tdAction.append(deleteBtn);

		tr.append(tdCheck, tdPath, tdStatus, tdReason, tdAction);
		tbody.append(tr);
	}
	table.append(tbody);
	wrap.append(table);
	return wrap;
}

function renderWorktrees(box, worktrees) {
	if (_wtDrag) {
		_wtDrag.destroy();
		_wtDrag = null;
	}
	if (!worktrees.length) {
		box.innerHTML = emptyState({
			icon: 'trash',
			title: 'No worktrees found',
			sub: 'Autofix and PR checkouts create worktrees here — nothing to clean right now.',
			compact: true,
		});
		_selectedWorktrees.clear();
		updateWorktreesButton();
		return;
	}
	// only rows the plan marks safe are selectable — dirty or open-PR
	// worktrees stay untouchable in bulk (same guard as Clean all safe)
	const live = new Set(
		worktrees.filter((w) => w.decision === 'remove').map((w) => w.wpath),
	);
	for (const k of [..._selectedWorktrees]) {
		if (!live.has(k)) _selectedWorktrees.delete(k);
	}
	const removable = worktrees.filter((w) => w.decision === 'remove');
	const allChecked =
		removable.length > 0 &&
		removable.every((w) => _selectedWorktrees.has(w.wpath));
	box.replaceChildren(buildWorktreeTable(worktrees, allChecked));
	updateWorktreesButton();
	// press-and-drag range selection over the checkbox column (queue/PR
	// parity) — disabled rows are untouchable: boxOf/cellOf return null
	// for them so drags can't start there and ranges skip them.
	_wtDrag = attachDragSelect(box, {
		rows: () => [...box.querySelectorAll('tbody tr')],
		boxOf: (row) => {
			const b = row.querySelector('[data-worktree-check]');
			return b && !b.disabled ? b : null;
		},
		cellOf: (row) => {
			const b = row.querySelector('[data-worktree-check]');
			return b && !b.disabled
				? row.querySelector('.bulk-check-hit')
				: null;
		},
		headerBox: document.getElementById('cleanup-worktrees-toggle'),
		aboveEl: box.querySelector('thead'),
		keyOf: (row) =>
			row.querySelector('[data-worktree-check]')?.dataset.worktreeCheck ||
			'',
		getAnchor: () => _wtAnchorKey,
		setAnchor: (key) => {
			_wtAnchorKey = key;
		},
		onToggle: (key, checked) => {
			if (checked) _selectedWorktrees.add(key);
			else _selectedWorktrees.delete(key);
		},
		onSettle: updateWorktreesButton,
		onSync: updateWorktreesButton,
		noun: 'worktree',
	});
}

function updateWorktreesButton() {
	const btn = document.getElementById('cleanup-worktrees-selected');
	const n = _selectedWorktrees.size;
	if (btn) {
		btn.disabled = n === 0;
		btn.textContent =
			n === 0 ? 'Delete selected' : `Delete selected (${n})`;
	}
	const count = document.getElementById('cleanup-worktrees-count');
	if (count) count.textContent = n === 0 ? '' : `${n} selected`;
}

function renderSessions(box, sessions, notes) {
	if (_sesDrag) {
		_sesDrag.destroy();
		_sesDrag = null;
	}
	const noteHtml =
		notes && notes.length
			? `<div class="meta config__cleanup-note" role="status">${notes.map((t) => esc(t)).join(' · ')}</div>`
			: '';
	if (!sessions.length) {
		box.innerHTML =
			noteHtml +
			'<div class="meta">No grom sessions. Finished runs clean up after themselves.</div>';
		_selectedSessions.clear();
		updateSelectedButton();
		return;
	}
	// drop selections for sessions that are gone
	const live = new Set(sessions.map(sessionKey));
	for (const k of [..._selectedSessions]) {
		if (!live.has(k)) _selectedSessions.delete(k);
	}
	const CAP = 100;
	const total = sessions.length;
	const shown = sessions.slice(0, CAP);
	const allChecked =
		shown.length > 0 &&
		shown.every((s) => _selectedSessions.has(sessionKey(s)));
	// provider notes (e.g. opencode list timed out) render as a plain line
	// above the table — the list is partial, and that must be visible, not
	// discoverable only in the shell audit log. clears itself on the next
	// successful poll.
	box.innerHTML =
		noteHtml +
		`<div class="config__table-wrap"><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__table-head" scope="col"><input type="checkbox" id="cleanup-sessions-toggle" ${allChecked ? 'checked' : ''} aria-label="Select all grom sessions"></th><th class="config__table-head" scope="col">Agent</th><th class="config__table-head" scope="col">Title</th><th class="config__table-head" scope="col">Session</th><th class="config__table-head" scope="col">Updated</th><th class="config__table-head" scope="col"><span class="meta" id="cleanup-sessions-count"></span></th></tr></thead><tbody>` +
		shown
			.map((s) => {
				const k = sessionKey(s);
				const checked = _selectedSessions.has(k) ? 'checked' : '';
				return `<tr class="config__table-row"><td class="config__table-cell"><label class="bulk-check-hit"><input type="checkbox" data-session-check="${esc(k)}" ${checked} aria-label="Select ${esc(s.title || s.id)}"></label></td><td class="config__table-cell" data-label="Agent"><span class="pill pill--muted">${esc(s.agent || '?')}</span></td><td class="config__table-cell" data-label="Title"><span class="config__cleanup-title">${esc(s.title || 'untitled')}</span></td><td class="config__table-cell" data-label="Session"><span class="mono config__cleanup-path">${esc(s.id)}</span></td><td class="config__table-cell" data-label="Updated"><span class="config__cleanup-updated" title="${esc(s.updated ? new Date(Number(s.updated)).toLocaleString() : '')}">${esc(timeAgo(s.updated))}</span></td><td class="config__table-cell"><button class="btn btn--slim btn--danger-secondary" type="button" data-cleanup-session="${esc(k)}" aria-label="Delete ${esc(s.title || s.id)}">Delete</button></td></tr>`;
			})
			.join('') +
		'</tbody></table></div>' +
		(total > shown.length
			? `<div class="meta config__cleanup-note">Showing ${shown.length} of ${total}, grouped by agent — delete in batches to clear the rest.</div>`
			: '');
	updateSelectedButton();
	updateSessionsCount();
	_sesDrag = attachDragSelect(box, {
		rows: () => [...box.querySelectorAll('tbody tr')],
		boxOf: (row) => row.querySelector('[data-session-check]'),
		cellOf: (row) => row.querySelector('.bulk-check-hit'),
		headerBox: document.getElementById('cleanup-sessions-toggle'),
		aboveEl: box.querySelector('thead'),
		keyOf: (row) =>
			row.querySelector('[data-session-check]')?.dataset.sessionCheck ||
			'',
		getAnchor: () => _sesAnchorKey,
		setAnchor: (key) => {
			_sesAnchorKey = key;
		},
		onToggle: (key, checked) => {
			if (checked) _selectedSessions.add(key);
			else _selectedSessions.delete(key);
		},
		onSettle: () => {
			updateSelectedButton();
			updateSessionsCount();
		},
		onSync: () => {
			updateSelectedButton();
			updateSessionsCount();
		},
		noun: 'session',
	});
}

// focus on a dead (disabled) control must not freeze the panel — the
// just-clicked Delete stays focused while disabled, and skipping on it
// would mean the list never updates after a delete. enabled controls
// still skip the tick (same as the queue patch guard).
function boxHasLiveFocus(box) {
	try {
		const ae = document.activeElement;
		return (
			!!ae &&
			box.contains(ae) &&
			!(ae instanceof HTMLElement && ae.disabled)
		);
	} catch {
		return false;
	}
}

// GROM-98: patch cleanup rows in place on auto-refresh (queue parity with
// patchQueueRows). Contract per table: 'patched' when the screen fully
// matches live data, 'full' on any membership/order/structure change (the
// caller falls back to the full render), 'skip' when patching now would
// be wrong (modal open, focus inside) — the tick is dropped, the next
// one retries. Never touches user checkbox state, except unchecking a
// worktree the plan just marked unselectable (same prune the full
// render does).
function patchWorktrees(box, worktrees) {
	try {
		const tbody = box.querySelector('tbody');
		if (!tbody) return 'full';
		if (document.getElementById('modal')?.classList.contains('open'))
			return 'skip';
		if (boxHasLiveFocus(box)) return 'skip';
		const rows = [...tbody.querySelectorAll('tr')];
		if (rows.length !== worktrees.length) return 'full';
		for (let i = 0; i < rows.length; i++) {
			const key =
				rows[i]
					.querySelector('[data-worktree-check]')
					?.getAttribute('data-worktree-check') ?? '';
			if (key !== (worktrees[i].wpath || '')) return 'full';
		}
		const live = new Set(
			worktrees
				.filter((w) => w.decision === 'remove')
				.map((w) => w.wpath),
		);
		for (const k of [..._selectedWorktrees]) {
			if (!live.has(k)) _selectedWorktrees.delete(k);
		}
		for (let i = 0; i < rows.length; i++) {
			const w = worktrees[i];
			const row = rows[i];
			if (!row.cells || row.cells.length < 5) return 'full';
			const safe = w.decision === 'remove';
			let changed = false;
			const check = row.querySelector('[data-worktree-check]');
			if (!check) return 'full';
			if (check.disabled === safe) {
				check.disabled = !safe;
				if (!safe) {
					if (check.checked) check.checked = false;
					_selectedWorktrees.delete(w.wpath);
				}
				changed = true;
			}
			const wantStatus = worktreeStatus(w);
			if (row.cells[2].innerHTML !== wantStatus) {
				row.cells[2].innerHTML = wantStatus;
				changed = true;
			}
			const wantReason = `<span class="config__cleanup-detail">${esc(w.reason || w.decision || '')}</span>`;
			if (row.cells[3].innerHTML !== wantReason) {
				row.cells[3].innerHTML = wantReason;
				changed = true;
			}
			const btn = row.querySelector('[data-cleanup-wpath]');
			if (!btn) return 'full';
			if (btn.disabled === safe) {
				btn.disabled = !safe;
				changed = true;
			}
			const wantBug = w.bugId || '';
			if ((btn.getAttribute('data-cleanup-bug') ?? '') !== wantBug) {
				btn.setAttribute('data-cleanup-bug', wantBug);
				changed = true;
			}
			if (changed) flashFresh(row);
		}
		const removable = worktrees.filter((w) => w.decision === 'remove');
		const toggle = document.getElementById('cleanup-worktrees-toggle');
		if (toggle)
			toggle.checked =
				removable.length > 0 &&
				removable.every((w) => _selectedWorktrees.has(w.wpath));
		updateWorktreesButton();
		return 'patched';
	} catch {
		return 'full';
	}
}

function patchSessions(box, sessions, notes) {
	try {
		const tbody = box.querySelector('tbody');
		if (!tbody) return 'full';
		if (document.getElementById('modal')?.classList.contains('open'))
			return 'skip';
		if (boxHasLiveFocus(box)) return 'skip';
		const shown = sessions.slice(0, 100);
		const rows = [...tbody.querySelectorAll('tr')];
		if (rows.length !== shown.length) return 'full';
		for (let i = 0; i < rows.length; i++) {
			const key =
				rows[i]
					.querySelector('[data-session-check]')
					?.getAttribute('data-session-check') ?? '';
			if (key !== sessionKey(shown[i])) return 'full';
		}
		const wantNote =
			notes && notes.length ? notes.map((t) => esc(t)).join(' · ') : '';
		const noteEl = box.querySelector(
			':scope > .config__cleanup-note[role="status"]',
		);
		if (wantNote) {
			if (!noteEl || noteEl.innerHTML !== wantNote) return 'full';
		} else if (noteEl) {
			return 'full';
		}
		const total = sessions.length;
		const wantOverflow =
			total > shown.length
				? `Showing ${shown.length} of ${total}, grouped by agent — delete in batches to clear the rest.`
				: '';
		const overflowEl = box.querySelector(
			':scope > .config__cleanup-note:not([role])',
		);
		if (wantOverflow) {
			if (!overflowEl || overflowEl.textContent !== wantOverflow)
				return 'full';
		} else if (overflowEl) {
			return 'full';
		}
		for (let i = 0; i < rows.length; i++) {
			const s = shown[i];
			const row = rows[i];
			if (!row.cells || row.cells.length < 6) return 'full';
			let changed = false;
			const wantAgent = `<span class="pill pill--muted">${esc(s.agent || '?')}</span>`;
			if (row.cells[1].innerHTML !== wantAgent) {
				row.cells[1].innerHTML = wantAgent;
				changed = true;
			}
			const wantTitle = `<span class="config__cleanup-title">${esc(s.title || 'untitled')}</span>`;
			if (row.cells[2].innerHTML !== wantTitle) {
				row.cells[2].innerHTML = wantTitle;
				changed = true;
			}
			// updated-ago ticks on its own — keep it truthful but silent,
			// or every row would glow once a minute (queue never flashes age).
			const upd = row.cells[4].querySelector('.config__cleanup-updated');
			if (upd) {
				const wantAgo = timeAgo(s.updated);
				const wantTitleAttr = s.updated
					? new Date(Number(s.updated)).toLocaleString()
					: '';
				try {
					if (upd.textContent !== wantAgo) upd.textContent = wantAgo;
					if (upd.getAttribute('title') !== wantTitleAttr)
						upd.setAttribute('title', wantTitleAttr);
				} catch {}
			}
			if (changed) flashFresh(row);
		}
		updateSelectedButton();
		updateSessionsCount();
		return 'patched';
	} catch {
		return 'full';
	}
}

function updateSelectedButton() {
	const btn = document.getElementById('cleanup-sessions-selected');
	if (!btn) return;
	const n = _selectedSessions.size;
	btn.disabled = n === 0;
	btn.textContent = n === 0 ? 'Delete selected' : `Delete selected (${n})`;
	updateSessionsCount();
}

function updateSessionsCount() {
	const count = document.getElementById('cleanup-sessions-count');
	if (!count) return;
	const n = _selectedSessions.size;
	count.textContent = n === 0 ? '' : `${n} selected`;
}

// deletes run in small parallel chunks so 100 stale sessions don't take
// 100 round-trips; onProgress keeps the busy button truthful mid-flight.
// the cancel flag is checked between chunks; aborted items stay selected.
async function deleteSessionIds(ids, onProgress) {
	let n = 0;
	const failed = [];
	const CHUNK = 6;
	for (let i = 0; i < ids.length; i += CHUNK) {
		if (bulkCancelled()) break;
		const ctrl = new AbortController();
		if (_bulk) _bulk.ctrl = ctrl;
		const chunk = ids.slice(i, i + CHUNK);
		const results = await Promise.all(
			chunk.map(async ({ id, agent }) => {
				try {
					const d = await fetch(
						'/api/sessions/' +
							encodeURIComponent(id) +
							'?agent=' +
							encodeURIComponent(agent),
						{ method: 'DELETE', signal: ctrl.signal },
					);
					if (d.ok) return { ok: true, id, agent };
					let reason = `HTTP ${d.status}`;
					try {
						const j = await d.json();
						if (j && j.error) reason = String(j.error);
					} catch {}
					return { ok: false, id, agent, reason };
				} catch (e) {
					if (e && e.name === 'AbortError')
						return { ok: null, id, agent };
					return {
						ok: false,
						id,
						agent,
						reason: e && e.message ? e.message : 'network error',
					};
				}
			}),
		);
		for (const r of results) {
			if (r.ok) {
				n++;
				_selectedSessions.delete(`${r.agent}:${r.id}`);
			} else if (r.ok === false)
				failed.push({
					key: `${r.agent}:${r.id}`,
					label: `${r.agent}: ${r.id}`,
					reason: r.reason,
					retry: { id: r.id, agent: r.agent },
				});
		}
		if (onProgress) {
			try {
				onProgress(Math.min(i + CHUNK, ids.length), ids.length);
			} catch {}
		}
	}
	if (_bulk) _bulk.ctrl = null;
	return { n, failed, cancelled: bulkCancelled() };
}

// overlapping refreshes (15s poll + manual + post-delete) used to race —
// a slow first response repainted over a newer one. the generation counter
// makes every superseded response return without touching the DOM.
let _gen = 0;

// remember which row control had focus so post-action re-renders give it
// back instead of dropping keyboard users at the top of the card.
function captureRowFocus() {
	const a = document.activeElement;
	if (!(a instanceof HTMLElement)) return null;
	if (
		a.id === 'cleanup-worktrees-toggle' ||
		a.id === 'cleanup-sessions-toggle' ||
		a.id === 'cleanup-refresh' ||
		a.id === 'cleanup-sessions-refresh'
	)
		return { toggle: a.id };
	const w =
		a.getAttribute?.('data-worktree-check') ??
		a.getAttribute?.('data-cleanup-wpath');
	if (w) return { worktree: w };
	const s = a.getAttribute?.('data-session-check');
	if (s) return { session: s };
	const d = a.getAttribute?.('data-cleanup-session');
	if (d) return { session: d };
	return null;
}

function restoreRowFocus(f) {
	if (!f) return;
	try {
		let t = null;
		if (f.toggle) t = document.getElementById(f.toggle);
		else if (f.worktree)
			t =
				document.querySelector(
					`[data-cleanup-wpath="${CSS.escape(f.worktree)}"]`,
				) ||
				document.querySelector(
					`[data-worktree-check="${CSS.escape(f.worktree)}"]`,
				);
		else if (f.session)
			t = document.querySelector(
				`[data-session-check="${CSS.escape(f.session)}"]`,
			);
		(t || document.getElementById('cleanup-refresh'))?.focus?.({
			preventScroll: true,
		});
	} catch {}
}

export async function refreshCleanup(force) {
	const wtBox = document.getElementById('cleanup-worktrees');
	const sesBox = document.getElementById('cleanup-sessions');
	if (!wtBox && !sesBox) return;
	if (_loading && !force) return;
	const my = ++_gen;
	_loading = true;
	const focus = captureRowFocus();
	try {
		try {
			const j = await fetchClean(force);
			if (my !== _gen) return;
			_lastWorktrees = j.worktrees || [];
			// GROM-98: patch rows in place when the membership matches
			// (queue parity) — full render only when rows come or go.
			if (
				wtBox &&
				patchWorktrees(wtBox, visibleWorktrees(_lastWorktrees)) ===
					'full'
			)
				renderWorktrees(wtBox, visibleWorktrees(_lastWorktrees));
		} catch (e) {
			if (my !== _gen) return;
			if (wtBox && e && e.name !== 'AbortError')
				wtBox.innerHTML = `<div class="config__load-error config__load-error--with-retry" role="alert"><span title="${esc(e.message || '')}">Couldn't load worktrees. Check your connection, then retry.</span><button class="btn btn--slim" type="button" data-cleanup-retry>Retry</button></div>`;
		}
		try {
			const r = await fetch('/api/sessions');
			if (!r.ok) throw new Error(`sessions failed (HTTP ${r.status})`);
			const j = await r.json();
			if (my !== _gen) return;
			const sessions = (j.sessions || []).filter((s) => s.grom);
			if (sesBox && patchSessions(sesBox, sessions, j.notes) === 'full')
				renderSessions(sesBox, sessions, j.notes);
		} catch (e) {
			if (my !== _gen) return;
			if (sesBox && e && e.name !== 'AbortError')
				sesBox.innerHTML = `<div class="config__load-error config__load-error--with-retry" role="alert"><span title="${esc(e.message || '')}">Couldn't load sessions. Check your connection, then retry.</span><button class="btn btn--slim" type="button" data-cleanup-retry>Retry</button></div>`;
		}
	} finally {
		if (my === _gen) {
			_loading = false;
			restoreRowFocus(focus);
		}
	}
}

function setBusy(ids, busy, label) {
	for (const id of ids) {
		const el = document.getElementById(id);
		if (!el) continue;
		el.disabled = busy;
		if (busy) {
			el.dataset.label = el.textContent;
			el.textContent = label;
		} else if (el.dataset.label) {
			el.textContent = el.dataset.label;
			delete el.dataset.label;
		}
	}
}

function visibleWorktrees(worktrees) {
	return (worktrees || []).filter((w) => !_pendingWorktrees.has(w.wpath));
}

function repaintWorktreesFromCache() {
	const wtBox = document.getElementById('cleanup-worktrees');
	if (!wtBox) return;
	renderWorktrees(wtBox, visibleWorktrees(_lastWorktrees));
}

// GROM-GR-137: worktree deletes are filesystem-level, so the row hides at
// once and the server call waits for the undo window. Undo is then a true
// no-op restore; letting the window close runs `run` and refreshes.
function deferWorktreeDelete(paths, { message, run } = {}) {
	const list = [
		...new Set((paths || []).filter((p) => p && !_pendingWorktrees.has(p))),
	];
	if (!list.length) return;
	const wasSelected = list.filter((p) => _selectedWorktrees.has(p));
	for (const p of list) _pendingWorktrees.add(p);
	repaintWorktreesFromCache();
	showUndoToast({
		message,
		onUndo: () => {
			for (const p of list) _pendingWorktrees.delete(p);
			repaintWorktreesFromCache();
			showToast(
				list.length === 1
					? 'Worktree restored'
					: `${list.length} worktrees restored`,
				2500,
			);
		},
		onExpire: async () => {
			let result = null;
			let failure = null;
			try {
				result = await run();
			} catch (e) {
				failure = e;
			}
			for (const p of list) _pendingWorktrees.delete(p);
			if (result?.cancelled)
				for (const p of wasSelected) _selectedWorktrees.add(p);
			await refreshCleanup(true);
			if (failure) throw failure;
			return result;
		},
		errorPrefix: 'Delete failed',
	});
}

async function runCleanAll() {
	setBusy(
		[
			'cleanup-all',
			'cleanup-refresh',
			'cleanup-sessions-selected',
			'cleanup-sessions-all',
			'cleanup-sessions-refresh',
		],
		true,
		'Cleaning…',
	);
	setRowsBusy(true);
	try {
		const r = await fetch('/api/clean', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({}),
		});
		const j = await r.json();
		if (!r.ok) toast(`Clean failed: ${j.error || r.status}`);
		else {
			const jobs = j.removedJ || 0;
			toast(
				`Deleted ${j.removedW || 0} worktree${j.removedW === 1 ? '' : 's'} and ${jobs} finished job folder${jobs === 1 ? '' : 's'}.${j.sessionsCleaned ? ` ${j.sessionsCleaned} sessions also removed.` : ''}`,
			);
		}
	} catch (e) {
		toast(`Clean failed: ${e.message}`);
	}
	setBusy(
		[
			'cleanup-all',
			'cleanup-refresh',
			'cleanup-sessions-selected',
			'cleanup-sessions-all',
			'cleanup-sessions-refresh',
		],
		false,
	);
}

async function cleanAll() {
	const safePaths = visibleWorktrees(_lastWorktrees)
		.filter((w) => w.decision === 'remove')
		.map((w) => w.wpath);
	const ok = await confirmCleanup({
		title: 'Delete all safe worktrees?',
		body: 'Deletes every worktree whose PR is merged or closed, plus finished job folders. Worktrees with uncommitted changes are always skipped. Undo is available for a few seconds after deleting.',
		confirmLabel: 'Delete all safe worktrees',
	});
	if (!ok) return;
	if (safePaths.length) {
		deferWorktreeDelete(safePaths, {
			message: `Deleted ${safePaths.length} worktree${safePaths.length === 1 ? '' : 's'}`,
			run: runCleanAll,
		});
		return;
	}
	await runCleanAll();
	await refreshCleanup(true);
}

// worktree deletes run in small parallel chunks (same pattern as sessions)
// with live progress; the cancel flag is checked between chunks and the
// current chunk aborts. aborted items keep their selection for a later run.
async function deleteWorktreePaths(paths, onProgress) {
	let n = 0;
	const failed = [];
	const CHUNK = 6;
	for (let i = 0; i < paths.length; i += CHUNK) {
		if (bulkCancelled()) break;
		const ctrl = new AbortController();
		if (_bulk) _bulk.ctrl = ctrl;
		const chunk = paths.slice(i, i + CHUNK);
		const results = await Promise.all(
			chunk.map(async (wpath) => {
				try {
					const r = await fetch('/api/clean', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ wpath, bugId: null }),
						signal: ctrl.signal,
					});
					const j = await r.json();
					if (j.removed) return { ok: true, wpath };
					return {
						ok: false,
						wpath,
						reason: j.reason || j.error || 'kept',
					};
				} catch (e) {
					if (e && e.name === 'AbortError')
						return { ok: null, wpath };
					return {
						ok: false,
						wpath,
						reason: e && e.message ? e.message : 'network error',
					};
				}
			}),
		);
		for (const r of results) {
			if (r.ok) {
				n++;
				_selectedWorktrees.delete(r.wpath);
			} else if (r.ok === false)
				failed.push({
					key: r.wpath,
					label: r.wpath,
					reason: r.reason,
					retry: { wpath: r.wpath },
				});
		}
		if (onProgress) {
			try {
				onProgress(Math.min(i + CHUNK, paths.length), paths.length);
			} catch {}
		}
	}
	if (_bulk) _bulk.ctrl = null;
	return { n, failed, cancelled: bulkCancelled() };
}

// row controls stay live while a bulk op runs — a mid-flight toggle would
// mutate the set the op already snapshotted. the post-op re-render rebuilds
// them, so disabling here needs no matching re-enable.
function setRowsBusy(busy) {
	for (const id of ['cleanup-worktrees', 'cleanup-sessions']) {
		const box = document.getElementById(id);
		if (!box) continue;
		box.setAttribute('aria-busy', String(busy));
		if (busy)
			box.querySelectorAll('input, button').forEach(
				(el) => (el.disabled = true),
			);
	}
}

function shortReason(r) {
	const s = String(r || '').trim();
	return s.length > 120 ? s.slice(0, 120) + '…' : s;
}

// bulk-op cancel: the card's Refresh button doubles as Cancel while a loop
// runs. the flag is checked between chunks and the current chunk's requests
// are aborted; aborted items stay selected (never counted as failed — an
// aborted request may still have executed server-side, so a later retry
// re-verifies instead of assuming).
function armBulk(actionIds, refreshId, busyLabel) {
	_bulk = { cancelled: false, ctrl: null, refreshId };
	setBusy(actionIds, true, busyLabel);
	const r = document.getElementById(refreshId);
	if (r) {
		r.dataset.label = r.textContent;
		r.textContent = 'Cancel';
		r.disabled = false;
	}
}

function disarmBulk(actionIds) {
	const was = _bulk;
	_bulk = null;
	setBusy(actionIds, false);
	if (was) {
		const r = document.getElementById(was.refreshId);
		if (r) {
			if (r.dataset.label) {
				r.textContent = r.dataset.label;
				delete r.dataset.label;
			}
			r.disabled = false;
		}
	}
	updateWorktreesButton();
	updateSelectedButton();
	return was ? was.cancelled : false;
}

function cancelBulk() {
	if (!_bulk || _bulk.cancelled) return;
	_bulk.cancelled = true;
	try {
		_bulk.ctrl?.abort();
	} catch {}
	const r = document.getElementById(_bulk.refreshId);
	if (r) {
		r.textContent = 'Cancelling…';
		r.disabled = true;
	}
}

function bulkCancelled() {
	return !!(_bulk && _bulk.cancelled);
}

function failureSlot(kind) {
	return document.getElementById(
		kind === 'worktrees'
			? 'cleanup-worktrees-failures'
			: 'cleanup-sessions-failures',
	);
}

// persistent failure bar: survives re-renders and polls (the slot sits
// outside the re-rendered table box) until retried or dismissed. the toast
// keeps the one-line summary; this keeps the evidence.
function paintFailures(kind) {
	const slot = failureSlot(kind);
	if (!slot) return;
	const items = _failures[kind] || [];
	if (!items.length) {
		slot.innerHTML = '';
		return;
	}
	const noun = kind === 'worktrees' ? 'worktree' : 'session';
	const rows = items
		.slice(0, 5)
		.map(
			(f) =>
				`<div class="meta"><span class="mono">${esc(f.label)}</span> — ${esc(shortReason(f.reason))}</div>`,
		)
		.join('');
	const more =
		items.length > 5
			? `<div class="meta">…and ${items.length - 5} more</div>`
			: '';
	slot.innerHTML = `<div class="config__load-error config__load-error--with-retry" role="alert"><span>${items.length} ${noun}${items.length === 1 ? '' : 's'} failed — nothing listed here was removed.</span>${rows}${more}<button class="btn btn--slim" type="button" data-retry-failed="${kind}">Retry failed (${items.length})</button><button class="btn btn--slim" type="button" data-dismiss-failures="${kind}">Dismiss</button></div>`;
}

function setFailures(kind, items) {
	_failures[kind] = items;
	paintFailures(kind);
}

async function cleanWorktreesSelected() {
	const paths = [..._selectedWorktrees];
	if (!paths.length || _bulk) return;
	const noun = `worktree${paths.length === 1 ? '' : 's'}`;
	const ok = await confirmCleanup({
		title: `Delete ${paths.length} ${noun}?`,
		body: 'Only safe worktrees can be selected. Each one is re-checked before deletion — anything that gained uncommitted changes since the list loaded is skipped.',
		confirmLabel: `Delete ${paths.length} ${noun}`,
	});
	if (!ok) return;
	deferWorktreeDelete(paths, {
		message: `Deleted ${paths.length} ${noun}`,
		run: async () => {
			armBulk(
				['cleanup-worktrees-selected', 'cleanup-all'],
				'cleanup-refresh',
				'Deleting…',
			);
			setRowsBusy(true);
			const onProgress = (done, total) => {
				const b = document.getElementById('cleanup-worktrees-selected');
				if (b) b.textContent = `Deleting… ${done}/${total}`;
			};
			const result = await deleteWorktreePaths(paths, onProgress);
			const { n, failed, cancelled } = result;
			setFailures('worktrees', failed);
			disarmBulk(['cleanup-worktrees-selected', 'cleanup-all']);
			toast(
				cancelled
					? `Cancelled — removed ${n} worktree${n === 1 ? '' : 's'}, the rest are still selected.`
					: failed.length
						? `Removed ${n} worktree${n === 1 ? '' : 's'}, ${failed.length} failed — details below.`
						: `Removed ${n} worktree${n === 1 ? '' : 's'}`,
			);
			return result;
		},
	});
}

// retry runs only the failed items — no second confirm (same already-
// confirmed scope) with the same cancel machinery as the original run.
async function retryFailed(kind) {
	const items = _failures[kind] || [];
	if (!items.length || _bulk) return;
	if (kind === 'worktrees') {
		armBulk(
			['cleanup-worktrees-selected', 'cleanup-all'],
			'cleanup-refresh',
			'Retrying…',
		);
		setRowsBusy(true);
		const onProgress = (done, total) => {
			const b = document.getElementById('cleanup-worktrees-selected');
			if (b) b.textContent = `Retrying… ${done}/${total}`;
		};
		const { n, failed, cancelled } = await deleteWorktreePaths(
			items.map((f) => f.retry.wpath),
			onProgress,
		);
		setFailures('worktrees', failed);
		disarmBulk(['cleanup-worktrees-selected', 'cleanup-all']);
		toast(
			cancelled
				? `Cancelled — retried ${n} worktree${n === 1 ? '' : 's'}.`
				: failed.length
					? `Retried: ${n} removed, ${failed.length} still failing — details below.`
					: `Retried: all ${n} worktree${n === 1 ? '' : 's'} removed.`,
		);
	} else {
		armBulk(
			['cleanup-sessions-selected', 'cleanup-sessions-all'],
			'cleanup-sessions-refresh',
			'Retrying…',
		);
		setRowsBusy(true);
		const onProgress = (done, total) => {
			const b = document.getElementById('cleanup-sessions-selected');
			if (b) b.textContent = `Retrying… ${done}/${total}`;
		};
		const { n, failed, cancelled } = await deleteSessionIds(
			items.map((f) => f.retry),
			onProgress,
		);
		setFailures('sessions', failed);
		disarmBulk(['cleanup-sessions-selected', 'cleanup-sessions-all']);
		toast(
			cancelled
				? `Cancelled — retried ${n} session${n === 1 ? '' : 's'}.`
				: failed.length
					? `Retried: ${n} deleted, ${failed.length} still failing — details below.`
					: `Retried: all ${n} session${n === 1 ? '' : 's'} deleted.`,
		);
	}
	await refreshCleanup(true);
}

async function cleanSessionsSelected() {
	const ids = [..._selectedSessions].map((k) => {
		const sep = k.indexOf(':');
		return { agent: k.slice(0, sep), id: k.slice(sep + 1) };
	});
	if (!ids.length || _bulk) return;
	const ok = await confirmCleanup({
		title: `Delete ${ids.length} session${ids.length === 1 ? '' : 's'}?`,
		body: 'Removes the selected transcripts from their agents. Your code and worktrees are untouched. This can’t be undone.',
		confirmLabel: `Delete ${ids.length} session${ids.length === 1 ? '' : 's'}`,
	});
	if (!ok) return;
	armBulk(
		['cleanup-sessions-selected', 'cleanup-sessions-all'],
		'cleanup-sessions-refresh',
		'Deleting…',
	);
	setRowsBusy(true);
	const onProgress = (done, total) => {
		const b = document.getElementById('cleanup-sessions-selected');
		if (b) b.textContent = `Deleting… ${done}/${total}`;
	};
	const { n, failed, cancelled } = await deleteSessionIds(ids, onProgress);
	setFailures('sessions', failed);
	disarmBulk(['cleanup-sessions-selected', 'cleanup-sessions-all']);
	toast(
		cancelled
			? `Cancelled — deleted ${n} session${n === 1 ? '' : 's'}, the rest are still selected.`
			: failed.length
				? `Deleted ${n} session${n === 1 ? '' : 's'}, ${failed.length} failed — details below.`
				: `Deleted ${n} session${n === 1 ? '' : 's'}`,
	);
	await refreshCleanup(true);
}

async function cleanSessionsAll() {
	let ids = [];
	try {
		const r = await fetch('/api/sessions');
		const j = await r.json();
		ids = (j.sessions || [])
			.filter((s) => s.grom)
			.map((s) => ({ id: s.id, agent: s.agent || 'opencode' }));
	} catch (e) {
		toast(`Session cleanup failed: ${e.message}`);
		return;
	}
	if (!ids.length) {
		toast('No grom sessions to delete');
		return;
	}
	const ok = await confirmCleanup({
		title: `Delete all ${ids.length} grom sessions?`,
		body: 'Every grom-created transcript across all agents will be deleted. Your code and worktrees are untouched. This can’t be undone.',
		confirmLabel: `Delete all ${ids.length} sessions`,
	});
	if (!ok || _bulk) return;
	armBulk(
		['cleanup-sessions-selected', 'cleanup-sessions-all'],
		'cleanup-sessions-refresh',
		'Deleting…',
	);
	setRowsBusy(true);
	const onProgress = (done, total) => {
		const b = document.getElementById('cleanup-sessions-all');
		if (b) b.textContent = `Deleting… ${done}/${total}`;
	};
	const { n, failed, cancelled } = await deleteSessionIds(ids, onProgress);
	setFailures('sessions', failed);
	disarmBulk(['cleanup-sessions-selected', 'cleanup-sessions-all']);
	toast(
		cancelled
			? `Cancelled — deleted ${n} session${n === 1 ? '' : 's'}, the rest are untouched.`
			: failed.length
				? `Deleted ${n} session${n === 1 ? '' : 's'}, ${failed.length} failed — details below.`
				: `Deleted ${n} session${n === 1 ? '' : 's'}`,
	);
	await refreshCleanup(true);
}

export function wireCleanup() {
	// while a bulk loop runs, the card's own Refresh is its Cancel —
	// the other card's Refresh keeps working (races are gen-guarded).
	document
		.getElementById('cleanup-refresh')
		?.addEventListener('click', () => {
			if (_bulk && _bulk.refreshId === 'cleanup-refresh') cancelBulk();
			else refreshCleanup(true);
		});
	document.getElementById('cleanup-all')?.addEventListener('click', cleanAll);
	document
		.getElementById('cleanup-worktrees-selected')
		?.addEventListener('click', cleanWorktreesSelected);
	document
		.getElementById('cleanup-sessions-refresh')
		?.addEventListener('click', () => {
			if (_bulk && _bulk.refreshId === 'cleanup-sessions-refresh')
				cancelBulk();
			else refreshCleanup(true);
		});
	document
		.getElementById('cleanup-sessions-selected')
		?.addEventListener('click', cleanSessionsSelected);
	document
		.getElementById('cleanup-sessions-all')
		?.addEventListener('click', cleanSessionsAll);
	document
		.getElementById('cleanup-worktrees')
		?.addEventListener('click', async (e) => {
			if (e.target.closest('[data-cleanup-retry]')) {
				refreshCleanup(true);
				return;
			}
			const btn = e.target.closest('[data-cleanup-wpath]');
			if (!btn || btn.disabled) return;
			const wpath = btn.dataset.cleanupWpath;
			const bugId = btn.dataset.cleanupBug || null;
			deferWorktreeDelete([wpath], {
				message: 'Deleted worktree',
				run: async () => {
					const r = await fetch('/api/clean', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ wpath, bugId }),
					});
					const j = await r.json();
					if (!r.ok || !j.removed)
						showToast(
							`Kept: ${j.reason || j.error || 'unknown'}`,
							4000,
						);
				},
			});
		});
	const wtBox = document.getElementById('cleanup-worktrees');
	// select-all updates in place — a full re-render here would drop focus
	// from the toggle and flash the table on every bulk select.
	wtBox?.addEventListener('change', (e) => {
		const toggle = e.target.closest('#cleanup-worktrees-toggle');
		if (toggle) {
			const boxes = [
				...wtBox.querySelectorAll('[data-worktree-check]'),
			].filter((b) => !b.disabled);
			if (toggle.checked) {
				for (const b of boxes) {
					b.checked = true;
					_selectedWorktrees.add(b.dataset.worktreeCheck);
				}
			} else {
				for (const b of boxes) b.checked = false;
				_selectedWorktrees.clear();
			}
			updateWorktreesButton();
			toggle.checked = boxes.length > 0 && boxes.every((b) => b.checked);
			return;
		}
		const box = e.target.closest('[data-worktree-check]');
		if (!box || box.disabled) return;
		const k = box.dataset.worktreeCheck;
		if (box.checked) _selectedWorktrees.add(k);
		else _selectedWorktrees.delete(k);
		updateWorktreesButton();
		const all = wtBox.querySelector('#cleanup-worktrees-toggle');
		if (all) {
			const boxes = [
				...wtBox.querySelectorAll('[data-worktree-check]'),
			].filter((b) => !b.disabled);
			all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
		}
	});
	const sesBox = document.getElementById('cleanup-sessions');
	sesBox?.addEventListener('click', async (e) => {
		if (e.target.closest('[data-cleanup-retry]')) {
			refreshCleanup(true);
			return;
		}
		// single-session delete — same immediate pattern as the worktree
		// row Delete (no confirm for one already-identified row; the bulk
		// confirms stay for multi-select scope).
		const btn = e.target.closest('[data-cleanup-session]');
		if (!btn || btn.disabled) return;
		btn.disabled = true;
		const key = btn.dataset.cleanupSession || '';
		const sep = key.indexOf(':');
		const agent = key.slice(0, sep);
		const id = key.slice(sep + 1);
		try {
			const d = await fetch(
				'/api/sessions/' +
					encodeURIComponent(id) +
					'?agent=' +
					encodeURIComponent(agent),
				{ method: 'DELETE' },
			);
			if (d.ok) {
				_selectedSessions.delete(key);
				toast('Session deleted');
			} else {
				let reason = `HTTP ${d.status}`;
				try {
					const j = await d.json();
					if (j && j.error) reason = String(j.error);
				} catch {}
				toast(`Delete failed: ${reason}`);
			}
		} catch (err) {
			toast(`Delete failed: ${err.message}`);
		}
		await refreshCleanup(true);
	});
	// select-all updates in place — same no-refocus reason as worktrees.
	sesBox?.addEventListener('change', (e) => {
		const toggle = e.target.closest('#cleanup-sessions-toggle');
		if (toggle) {
			const boxes = [...sesBox.querySelectorAll('[data-session-check]')];
			if (toggle.checked) {
				for (const b of boxes) {
					b.checked = true;
					_selectedSessions.add(b.dataset.sessionCheck);
				}
			} else {
				for (const b of boxes) b.checked = false;
				_selectedSessions.clear();
			}
			updateSelectedButton();
			toggle.checked = boxes.length > 0 && boxes.every((b) => b.checked);
			return;
		}
		const box = e.target.closest('[data-session-check]');
		if (!box) return;
		const k = box.dataset.sessionCheck;
		if (box.checked) _selectedSessions.add(k);
		else _selectedSessions.delete(k);
		updateSelectedButton();
		const all = sesBox.querySelector('#cleanup-sessions-toggle');
		if (all) {
			const boxes = [...sesBox.querySelectorAll('[data-session-check]')];
			all.checked = boxes.length > 0 && boxes.every((b) => b.checked);
		}
	});
	const onFailureBar = (e) => {
		const retry = e.target.closest('[data-retry-failed]');
		if (retry) {
			retryFailed(retry.dataset.retryFailed);
			return;
		}
		const dismiss = e.target.closest('[data-dismiss-failures]');
		if (dismiss) setFailures(dismiss.dataset.dismissFailures, []);
	};
	document
		.getElementById('cleanup-worktrees-failures')
		?.addEventListener('click', onFailureBar);
	document
		.getElementById('cleanup-sessions-failures')
		?.addEventListener('click', onFailureBar);
	// slots sit outside the re-rendered tables, but a full config re-render
	// recreates them empty — repaint any standing failures.
	paintFailures('worktrees');
	paintFailures('sessions');
	refreshCleanup();
	if (_pollTimer) clearInterval(_pollTimer);
	_pollTimer = setInterval(() => {
		if (S.configSection !== 'cleanup') return;
		if (document.visibilityState === 'hidden') return;
		refreshCleanup();
	}, 15000);
}

export function stopCleanupPoll() {
	if (_pollTimer) {
		clearInterval(_pollTimer);
		_pollTimer = null;
	}
	if (_abort) {
		try {
			_abort.abort();
		} catch {}
		_abort = null;
	}
	// drop drag-select bindings too (they own window/document listeners)
	if (_wtDrag) {
		_wtDrag.destroy();
		_wtDrag = null;
	}
	if (_sesDrag) {
		_sesDrag.destroy();
		_sesDrag = null;
	}
	// invalidate any in-flight refresh so a late response can't repaint
	// after navigation; the owner finally-block skips its _loading reset.
	_gen++;
	_loading = false;
}
