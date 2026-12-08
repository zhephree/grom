// cleanup.js — Cleanup pane (grom-94): worktrees + agent sessions.
import { S } from './state.js';
import { esc } from './utils.js';
import { attachDragSelect } from './drag-select.js';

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

export function cfgCleanupHtml() {
	return `<div class="config-section-head"><h2>Cleanup</h2><div class="meta config__cleanup-lede">Leftover worktrees and agent sessions. grom auto-cleans after close and autofix — this is the manual override when something sticks around. Same job as <span class="mono">grom clean</span> in the terminal.</div></div>
<div id="cleanup-toast" class="meta config__cleanup-toast" aria-live="polite"></div>
<div class="config-card"><div class="repo__section--spaced"><h4>Worktrees</h4><div class="meta config__cleanup-sub">Safe when the PR is merged or closed, or the run finished with nothing to promote. Delete all also clears finished job folders. Anything with uncommitted changes is never deletable here.</div></div>
<div class="repo__section--spaced"><button class="btn btn--slim" id="cleanup-refresh" type="button">Refresh worktrees</button> <button class="btn btn--slim btn--danger-secondary" id="cleanup-worktrees-selected" type="button" disabled>Delete selected</button> <button class="btn btn--slim btn--danger-secondary" id="cleanup-all" type="button">Delete all safe worktrees</button></div>
<div id="cleanup-worktrees"><div class="meta config__cleanup-loading" role="status">Checking worktrees…</div><div class="config__cleanup-skel"><div class="skel-wrap" aria-hidden="true"><div class="skel-row"><span class="skel-box skel-box--check"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--meta"></span></div><div class="skel-row"><span class="skel-box skel-box--check"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--meta"></span></div><div class="skel-row"><span class="skel-box skel-box--check"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--meta"></span></div></div></div></div><div id="cleanup-worktrees-failures"></div></div>
<div class="config-card"><div class="repo__section--spaced"><h4>Agent sessions</h4><div class="meta config__cleanup-sub">Chat transcripts grom started, across every agent. Finished runs delete their own — leftovers wait here. Select rows to delete in bulk.</div></div>
<div class="repo__section--spaced"><button class="btn btn--slim" id="cleanup-sessions-refresh" type="button">Refresh sessions</button> <button class="btn btn--slim btn--danger-secondary" id="cleanup-sessions-selected" type="button" disabled>Delete selected</button> <button class="btn btn--slim btn--danger-secondary" id="cleanup-sessions-all" type="button">Delete all grom sessions</button></div>
<div id="cleanup-sessions"><div class="meta config__cleanup-loading" role="status">Listing sessions…</div><div class="config__cleanup-skel"><div class="skel-wrap" aria-hidden="true"><div class="skel-row"><span class="skel-box skel-box--check"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta"></span></div><div class="skel-row"><span class="skel-box skel-box--check"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta"></span></div><div class="skel-row"><span class="skel-box skel-box--check"></span><span class="skel-box skel-box--pill"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--title"></span><span class="skel-box skel-box--meta"></span></div></div></div></div><div class="meta config__cleanup-note">Aider has no session list, so there's nothing from it here.</div><div id="cleanup-sessions-failures"></div></div>`;
}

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

async function fetchClean() {
	if (_abort) {
		try {
			_abort.abort();
		} catch {}
	}
	_abort = new AbortController();
	const r = await fetch('/api/clean', { signal: _abort.signal });
	if (!r.ok) throw new Error(`clean plan failed (HTTP ${r.status})`);
	return r.json();
}

function sessionKey(s) {
	return `${s.agent || 'opencode'}:${s.id}`;
}

function worktreeStatus(w) {
	switch (w.decision) {
		case 'remove':
			return '<span class="pill pill--ok">Safe to delete</span>';
		case 'keep:dirty':
			return '<span class="pill pill--warn">Uncommitted changes — kept</span>';
		case 'keep:pr-open':
			return '<span class="pill pill--muted">PR open — kept</span>';
		default:
			return '<span class="pill pill--muted">No linked PR — kept</span>';
	}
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

function renderWorktrees(box, worktrees) {
	if (_wtDrag) {
		_wtDrag.destroy();
		_wtDrag = null;
	}
	if (!worktrees.length) {
		box.innerHTML =
			'<div class="meta">No worktrees found. Autofix and PR checkouts create worktrees here — nothing to clean right now.</div>';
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
	box.innerHTML =
		`<div class="config__table-wrap"><table class="config__table"><thead><tr class="config__table-head-row"><th class="config__table-head" scope="col"><input type="checkbox" id="cleanup-worktrees-toggle" ${allChecked ? 'checked' : ''} aria-label="Select all safe worktrees"></th><th class="config__table-head" scope="col">Worktree</th><th class="config__table-head" scope="col">Status</th><th class="config__table-head" scope="col">Reason</th><th class="config__table-head" scope="col"><span class="meta" id="cleanup-worktrees-count"></span></th></tr></thead><tbody>` +
		worktrees
			.map((w) => {
				const safe = w.decision === 'remove';
				const checked = _selectedWorktrees.has(w.wpath)
					? 'checked'
					: '';
				return `<tr class="config__table-row"><td class="config__table-cell"><label class="bulk-check-hit"><input type="checkbox" data-worktree-check="${esc(w.wpath || '')}" ${checked} ${safe ? '' : 'disabled'} aria-label="Select ${esc(w.wpath || '')}"></label></td><td class="config__table-cell" data-label="Worktree"><span class="mono config__cleanup-path">${esc(w.wpath || '')}</span></td><td class="config__table-cell" data-label="Status">${worktreeStatus(w)}</td><td class="config__table-cell" data-label="Reason"><span class="config__cleanup-detail">${esc(w.reason || w.decision || '')}</span></td><td class="config__table-cell"><button class="btn btn--slim btn--danger-secondary" type="button" data-cleanup-wpath="${esc(w.wpath || '')}" data-cleanup-bug="${esc(w.bugId || '')}" ${safe ? '' : 'disabled'}>Delete</button></td></tr>`;
			})
			.join('') +
		'</tbody></table></div>';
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
			const j = await fetchClean();
			if (my !== _gen) return;
			if (wtBox) renderWorktrees(wtBox, j.worktrees || []);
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
			if (sesBox) renderSessions(sesBox, sessions, j.notes);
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

async function cleanAll() {
	const ok = await confirmCleanup({
		title: 'Delete all safe worktrees?',
		body: 'Deletes every worktree whose PR is merged or closed, plus finished job folders. Worktrees with uncommitted changes are always skipped. This can\u2019t be undone, but anything skipped stays put.',
		confirmLabel: 'Delete all safe worktrees',
	});
	if (!ok) return;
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
	const ok = await confirmCleanup({
		title: `Delete ${paths.length} worktree${paths.length === 1 ? '' : 's'}?`,
		body: 'Only safe worktrees can be selected. Each one is re-checked before deletion — anything that gained uncommitted changes since the list loaded is skipped.',
		confirmLabel: `Delete ${paths.length} worktree${paths.length === 1 ? '' : 's'}`,
	});
	if (!ok) return;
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
	const { n, failed, cancelled } = await deleteWorktreePaths(
		paths,
		onProgress,
	);
	setFailures('worktrees', failed);
	disarmBulk(['cleanup-worktrees-selected', 'cleanup-all']);
	toast(
		cancelled
			? `Cancelled — removed ${n} worktree${n === 1 ? '' : 's'}, the rest are still selected.`
			: failed.length
				? `Removed ${n} worktree${n === 1 ? '' : 's'}, ${failed.length} failed — details below.`
				: `Removed ${n} worktree${n === 1 ? '' : 's'}`,
	);
	await refreshCleanup(true);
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
			btn.disabled = true;
			try {
				const r = await fetch('/api/clean', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						wpath: btn.dataset.cleanupWpath,
						bugId: btn.dataset.cleanupBug || null,
					}),
				});
				const j = await r.json();
				toast(
					j.removed
						? `Worktree removed${j.reason ? ` — ${j.reason}` : ''}`
						: `Kept: ${j.reason || j.error || 'unknown'}`,
				);
			} catch (err) {
				toast(`Delete failed: ${err.message}`);
			}
			await refreshCleanup(true);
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
