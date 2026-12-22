// shell-log.js — Shell audit log pane (GROM-55): read-only, filters + 5s poll.
import { S } from './state.js';
import { esc } from './utils.js';
import { icon } from './icons.js';
import { emptyState } from './empty-state.js';
import { armCopyFeedback, copyWithFeedback } from './copy-feedback.js';

const PAGE = 500;
let _pollTimer = null;
let _debounceTimer = null;
let _prevTopKey = null;
let _prevSig = null;
let _prevListSig = null;
let _abort = null;
let _paused = false;
let _copyFailedLines = [];
let _lastFetched = [];
let _olderEntries = [];
let _olderMode = false;
let _olderLoading = false;
let _loadedCount = 0;
let _serverTotal = 0;
let _hasMore = false;
let _footerVisible = false;
let _lastLiveMode = 'loading';
let _openRows = new Set();
let _rovingKey = null;
let _announceOnNext = true;
let _prevFailedTotal = null;

function isFailEntry(e) {
	return (e.exit != null && e.exit !== 0) || !!e.signal;
}

function rawCmdLine(e) {
	return `${e.cmd}${Array.isArray(e.args) && e.args.length ? ' ' + e.args.join(' ') : ''}`;
}

function topKey(e) {
	return `${e.ts}|${e.cmd}|${e.pid}|${Array.isArray(e.args) ? e.args.join(' ') : ''}`;
}

function failSignature(e) {
	return `${rawCmdLine(e)}|${e.exit}|${e.signal || ''}|${e.cwd || ''}|${e.repo || ''}`;
}

function meaningfulTrigger(trigger) {
	const t = String(trigger || '').trim();
	return t && t.toLowerCase() !== 'unknown' ? t : '';
}

function exitInfo(e) {
	const hasExit = e.exit != null;
	const signal = e.signal ? String(e.signal) : '';
	const isFail = (hasExit && e.exit !== 0) || !!signal;
	if (hasExit) {
		return {
			isFail,
			label: `exit=${e.exit}${signal ? '/' + signal : ''}`,
			aria: `${isFail ? 'failed' : 'succeeded'} exit ${e.exit}${signal ? '/' + signal : ''}`,
		};
	}
	if (signal) {
		return {
			isFail: true,
			label: `spawn failed · ${signal}`,
			aria: `spawn failed ${signal}`,
		};
	}
	if (e.detached) return { isFail: false, label: '', aria: 'detached' };
	return { isFail: false, label: 'no exit', aria: 'no exit' };
}

function readShellFilters() {
	return {
		folder: document.getElementById('shell-repo')?.value.trim() || '',
		cmd: document.getElementById('shell-cmd')?.value || '',
		q: document.getElementById('shell-q')?.value.trim() || '',
		failedOnly: !!document.getElementById('shell-failed-only')?.checked,
		pinFails: !!document.getElementById('shell-pin-fails')?.checked,
	};
}

function hasActiveFilters() {
	const f = readShellFilters();
	return !!(f.folder || f.cmd || f.q || f.failedOnly);
}

function updateShellFilterChrome() {
	const btn = document.getElementById('shell-clear');
	if (btn) btn.classList.toggle('is-hidden', !hasActiveFilters());
	const badge = document.getElementById('shell-filters-badge');
	if (badge) {
		const f = readShellFilters();
		const active =
			(f.folder ? 1 : 0) +
			(f.cmd ? 1 : 0) +
			(f.q ? 1 : 0) +
			(f.failedOnly ? 1 : 0);
		badge.textContent = active ? String(active) : '';
		badge.classList.toggle('is-hidden', !active);
	}
}

function resetOlder() {
	_olderEntries = [];
	_olderMode = false;
	_lastFetched = [];
	_loadedCount = 0;
	_hasMore = false;
	_rovingKey = null;
}

function ensureCmdOption(select, value) {
	if (!select || !value) return;
	if ([...select.options].some((o) => o.value === value)) return;
	const opt = document.createElement('option');
	opt.value = value;
	opt.textContent = value.split('/').pop() || value;
	opt.title = value;
	select.append(opt);
}

function syncCmdOptions(commands) {
	const sel = document.getElementById('shell-cmd');
	if (!sel) return;
	const cur = sel.value;
	const vals = new Set();
	if (Array.isArray(commands))
		for (const c of commands) if (c) vals.add(String(c));
	if (cur) vals.add(cur);
	const sorted = [...vals].sort();
	const sig = sorted.join('\u0000');
	if (sel.dataset.cmdSig !== sig) {
		sel.dataset.cmdSig = sig;
		sel.replaceChildren();
		const all = document.createElement('option');
		all.value = '';
		all.textContent = 'all commands';
		sel.append(all);
		for (const v of sorted) {
			const opt = document.createElement('option');
			opt.value = v;
			opt.textContent = v.split('/').pop() || v;
			opt.title = v;
			sel.append(opt);
		}
	}
	sel.value = cur;
}

async function clearShellFilters() {
	const folderEl = document.getElementById('shell-repo');
	const cmdEl = document.getElementById('shell-cmd');
	const qEl = document.getElementById('shell-q');
	const fEl = document.getElementById('shell-failed-only');
	if (folderEl) folderEl.value = '';
	if (cmdEl) cmdEl.value = '';
	if (qEl) qEl.value = '';
	if (fEl) fEl.checked = false;
	try {
		localStorage.removeItem('grom:shellFilters');
	} catch {}
	resetOlder();
	_announceOnNext = true;
	updateShellFilterChrome();
	await refreshShellLog();
}

function timeAgo(ts) {
	try {
		const d = new Date(ts);
		const diff = Date.now() - d;
		if (diff < 60000) return 'just now';
		if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
		if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
		if (diff < 604800000) return `${Math.floor(diff / 86400000)}d ago`;
		return d.toLocaleDateString();
	} catch {
		return String(ts || '');
	}
}

function detailRow(label, valueHtml) {
	return `<div class="shell-detail__line"><span class="shell-detail__label">${esc(label)}</span><span class="shell-detail__value">${valueHtml}</span></div>`;
}

function rowHtml(e, opts = {}) {
	const isNew = !!opts.isNew;
	const repeats =
		Array.isArray(opts.repeats) && opts.repeats.length ? opts.repeats : [e];
	const repeatCount = repeats.length;
	const rowKey = opts.rowKey || `entry:${topKey(e)}`;
	const args = Array.isArray(e.args) ? e.args.map(esc).join(' ') : '';
	const isDetached = !!e.detached;
	const isTruncated = Array.isArray(e.truncated) && e.truncated.some(Boolean);
	const exit = exitInfo(e);
	const trigger = meaningfulTrigger(e.trigger);
	const repo = e.repo
		? `<span class="pill pill--muted shell-repo">${esc(e.repo)}</span>`
		: '';
	const taskVal = e.taskId ? String(e.taskId).slice(0, 8) : '';
	const task = taskVal
		? `<span class="mono shell-task" title="${esc(String(e.taskId))}">task=${esc(taskVal)}</span>`
		: '';
	const raw = rawCmdLine(e);
	const shortLabel = raw.length > 80 ? raw.slice(0, 80) + '…' : raw;
	const truncatedChip = isTruncated
		? `<span class="pill pill--muted" title="This arg was hashed — over 512 chars not stored">truncated</span>`
		: '';
	const detachedChip = isDetached
		? `<span class="pill pill--warn" title="Runs in background — exit not yet known">detached</span>`
		: '';
	const repeatChip =
		repeatCount > 1
			? `<span class="pill pill--muted shell-repeat" title="${repeatCount} identical failures · newest shown">×${repeatCount}</span>`
			: '';
	const exitChip = exit.label
		? `<span class="pill ${exit.isFail ? 'pill--err' : 'pill--muted'} shell-exit" title="${esc(exit.aria)}">${exit.isFail ? icon('x', { size: 12 }) : ''}${esc(exit.label)}</span>`
		: '';
	const triggerSpan = trigger
		? `<span class="shell-trigger">${esc(trigger)}</span>`
		: '';
	const rel = timeAgo(e.ts);
	const duration =
		e.durationMs != null
			? `<span class="mono shell-duration" title="pid ${esc(String(e.pid))} · ${esc(e.ts)}">${esc(String(e.durationMs))}ms</span>`
			: '';
	const cwd = e.cwd
		? `<span class="mono shell-cwd" title="${esc(e.cwd)}">${esc(e.cwd)}</span>`
		: '';
	const classes = [
		'shell-row',
		exit.isFail ? 'is-fail' : '',
		isNew ? 'is-new' : '',
		isDetached ? 'is-detached' : '',
	]
		.filter(Boolean)
		.join(' ');
	const detailLines = [
		detailRow('command', `<span class="mono">${esc(raw)}</span>`),
		detailRow('time', `<span class="mono">${esc(String(e.ts))}</span>`),
	];
	if (e.pid != null)
		detailLines.push(
			detailRow('pid', `<span class="mono">${esc(String(e.pid))}</span>`),
		);
	if (trigger) detailLines.push(detailRow('trigger', esc(trigger)));
	if (e.cwd)
		detailLines.push(
			detailRow('folder', `<span class="mono">${esc(e.cwd)}</span>`),
		);
	if (e.repo) detailLines.push(detailRow('repo', esc(e.repo)));
	if (e.taskId)
		detailLines.push(
			detailRow(
				'task',
				`<span class="mono">${esc(String(e.taskId))}</span>`,
			),
		);
	detailLines.push(detailRow('result', esc(exit.aria)));
	if (repeatCount > 1) {
		const repeatHtml = repeats
			.map(
				(r) =>
					`<span class="shell-repeat-line"><span class="mono">${esc(String(r.ts))}</span> · pid ${esc(String(r.pid ?? '?'))} · ${esc(exitInfo(r).aria)}</span>`,
			)
			.join('');
		detailLines.push(
			`<div class="shell-detail__line"><span class="shell-detail__label">repeats</span><span class="shell-detail__value shell-repeats">${repeatHtml}</span></div>`,
		);
	}
	const openAttr = opts.open ? ' open' : '';
	return `<div class="${classes}" role="listitem" data-row-key="${esc(rowKey)}" data-cmd="${esc(e.cmd)}"><details class="shell-row__details"${openAttr}><summary class="shell-row__summary" tabindex="-1"><span class="shell-row__top"><span class="shell-row__chips">${exitChip}${detachedChip}${truncatedChip}</span><span class="mono shell-cmd" title="${esc(raw)}">${esc(e.cmd)}${args ? ' ' + args : ''}</span></span><span class="shell-meta">${triggerSpan}${repo}${task}${repeatChip}<time class="mono shell-ts" datetime="${esc(String(e.ts))}" title="${esc(String(e.ts))}">${esc(rel)}</time>${duration}${cwd}<span class="shell-cue" aria-hidden="true">${icon('chevron-down', { size: 12 })}</span></span></summary><div class="shell-row__detail">${detailLines.join('')}</div></details><button class="btn btn--slim btn--tiny shell-copy" type="button" tabindex="-1" data-copy-row="${esc(raw)}" aria-label="Copy ${esc(shortLabel)}" title="Copy ${esc(raw)}">${icon('copy')}</button></div>`;
}

function boundaryHtml(failCount, groupCount) {
	return `<div class="shell-boundary" role="separator"><span>${failCount} failure${failCount === 1 ? '' : 's'} · ${groupCount} command${groupCount === 1 ? '' : 's'} pinned above</span><span>Passing commands · newest first</span></div>`;
}

function buildDisplay(entries, failedOnly, pinFails) {
	const fails = entries.filter(isFailEntry);
	const passes = entries.filter((e) => !isFailEntry(e));
	const keyCounts = new Map();
	const entryItem = (e) => {
		const base = `entry:${topKey(e)}`;
		const seen = keyCounts.get(base) || 0;
		keyCounts.set(base, seen + 1);
		return {
			e,
			repeats: [e],
			grouped: false,
			rowKey: seen ? `${base}#${seen}` : base,
		};
	};
	if (!pinFails || !fails.length) {
		return {
			items: entries.map(entryItem),
			boundaryAt: -1,
			failsShown: fails.length,
			groupsShown: fails.length,
			mixed: false,
		};
	}
	const bySig = new Map();
	const groups = [];
	for (const e of fails) {
		const sig = failSignature(e);
		let g = bySig.get(sig);
		if (!g) {
			g = { e, repeats: [], grouped: false, rowKey: `fail:${sig}` };
			bySig.set(sig, g);
			groups.push(g);
		}
		g.repeats.push(e);
	}
	for (const g of groups) g.grouped = g.repeats.length > 1;
	const rest = passes.map(entryItem);
	return {
		items: [...groups, ...rest],
		boundaryAt: rest.length ? groups.length : -1,
		failsShown: fails.length,
		groupsShown: groups.length,
		mixed: !failedOnly && passes.length > 0,
	};
}

function armRowCopyButtons(root) {
	root?.querySelectorAll('.shell-copy').forEach((b) => armCopyFeedback(b));
}

function applyRoving(box, preferredKey = _rovingKey) {
	const rows = [...box.querySelectorAll('.shell-row')];
	if (!rows.length) return;
	let activeRow = preferredKey
		? rows.find((r) => r.dataset.rowKey === preferredKey)
		: null;
	if (!activeRow) activeRow = rows[0];
	for (const row of rows) {
		const summary = row.querySelector('.shell-row__summary');
		const copy = row.querySelector('.shell-copy');
		if (summary) summary.tabIndex = row === activeRow ? 0 : -1;
		if (copy) copy.tabIndex = -1;
	}
}

function captureRenderState(box) {
	const boxRect = box.getBoundingClientRect();
	const rows = [...box.querySelectorAll('.shell-row')];
	let anchorEl = null;
	for (const row of rows) {
		if (row.getBoundingClientRect().bottom > boxRect.top + 1) {
			anchorEl = row;
			break;
		}
	}
	const active =
		document.activeElement instanceof HTMLElement &&
		box.contains(document.activeElement)
			? document.activeElement
			: null;
	let focusInfo = null;
	if (active) {
		const row = active.closest('.shell-row');
		if (row) {
			const kind = active.classList.contains('shell-copy')
				? 'copy'
				: active.closest('.shell-row__summary')
					? 'summary'
					: 'first';
			focusInfo = {
				rowKey: row.dataset.rowKey,
				kind,
				rowIndex: rows.indexOf(row),
			};
		}
	}
	return {
		prevScroll: box.scrollTop,
		prevHeight: box.scrollHeight,
		anchorKey: anchorEl?.dataset.rowKey || null,
		anchorOffset: anchorEl
			? anchorEl.getBoundingClientRect().top - boxRect.top
			: null,
		focusInfo,
	};
}

function restoreRenderState(box, state, opts = {}) {
	if (!state) return;
	if (opts.filterChanged) {
		box.scrollTop = 0;
	} else if (state.anchorKey && state.anchorOffset != null) {
		const rows = [...box.querySelectorAll('.shell-row')];
		const target = rows.find((r) => r.dataset.rowKey === state.anchorKey);
		if (target) {
			const boxTop = box.getBoundingClientRect().top;
			box.scrollTop +=
				target.getBoundingClientRect().top -
				boxTop -
				state.anchorOffset;
		} else if (state.prevScroll > 0) {
			box.scrollTop = state.prevScroll;
		}
	} else if (!opts.filterChanged && state.prevScroll > 0) {
		box.scrollTop = state.prevScroll;
	}
	if (state.focusInfo) {
		const rows = [...box.querySelectorAll('.shell-row')];
		let row = rows.find((r) => r.dataset.rowKey === state.focusInfo.rowKey);
		if (!row)
			row =
				rows[
					Math.min(
						Math.max(0, state.focusInfo.rowIndex),
						rows.length - 1,
					)
				] || null;
		if (row) {
			const target =
				state.focusInfo.kind === 'copy'
					? row.querySelector('.shell-copy')
					: row.querySelector('.shell-row__summary');
			if (target) {
				try {
					const boxRect = box.getBoundingClientRect();
					const targetRect = target.getBoundingClientRect();
					if (
						targetRect.top < boxRect.top ||
						targetRect.bottom > boxRect.bottom
					) {
						const delta =
							targetRect.top < boxRect.top
								? targetRect.top - boxRect.top
								: targetRect.bottom - boxRect.bottom;
						box.scrollTop += delta;
					}
					target.focus({ preventScroll: true });
				} catch {}
			}
			_rovingKey = row.dataset.rowKey || null;
		}
	}
	applyRoving(box, _rovingKey);
}

function setAnnounce(text) {
	const el = document.getElementById('shell-announce');
	if (!el || !text) return;
	el.textContent = '';
	void el.offsetWidth;
	el.textContent = text;
}

function setCopyFailedUnavailable(reason) {
	_copyFailedLines = [];
	const btn = document.getElementById('shell-copy-failed');
	if (!btn) return;
	btn.disabled = true;
	btn.setAttribute('aria-disabled', 'true');
	btn.title = reason;
}

function updateCopyFailed(failedCount, uniqueCount) {
	const btn = document.getElementById('shell-copy-failed');
	if (!btn) return;
	const hasFails = failedCount > 0;
	btn.disabled = !hasFails;
	btn.setAttribute('aria-disabled', String(!hasFails));
	if (!hasFails) {
		btn.title = 'No failed rows';
		return;
	}
	const extra =
		uniqueCount < failedCount
			? ` (${uniqueCount} command${uniqueCount === 1 ? '' : 's'}, repeats included)`
			: '';
	btn.title = `Copy ${failedCount} failure${failedCount === 1 ? '' : 's'}${extra}`;
}

function updateCount({
	rows,
	entriesCount,
	total,
	failedTotal,
	failedOnly,
	hasServerFilters,
	mixed,
}) {
	const count = document.getElementById('shell-count');
	if (!count) return '';
	const grouped = rows !== entriesCount;
	const totalVal = Number.isFinite(total) ? total : entriesCount;
	const failedVal = Number.isFinite(failedTotal) ? failedTotal : entriesCount;
	let base;
	if (failedOnly) {
		base = grouped
			? `${rows} rows · ${entriesCount} failures of ${failedVal} failed`
			: `${entriesCount} shown of ${failedVal} failed`;
	} else if (hasServerFilters) {
		base = grouped
			? `${rows} rows · ${entriesCount} shown · ${totalVal} matching`
			: `${entriesCount} shown · ${totalVal} matching`;
	} else {
		base = grouped
			? `${rows} rows · ${entriesCount} entries · ${totalVal} in log`
			: `${entriesCount} shown · ${totalVal} in log`;
	}
	const noteText = mixed ? 'failures pinned' : '';
	const sig = `${base}|${noteText}`;
	if (count.dataset.sig !== sig) {
		count.dataset.sig = sig;
		if (noteText) {
			const note = document.createElement('span');
			note.className = 'pill pill--muted shell-count__note';
			note.textContent = noteText;
			note.title =
				'Failures pinned above — newest failures first, then newest passing commands';
			count.replaceChildren(document.createTextNode(base + ' '), note);
			count.title = note.title;
			count.dataset.sort = 'pinned';
		} else {
			count.textContent = base;
			count.removeAttribute('title');
			count.dataset.sort = failedOnly ? 'failed-only' : 'recent';
		}
	}
	return `${base}${noteText ? ` · ${noteText}` : ''}`;
}

function updateFooter() {
	const footer = document.getElementById('shell-footer');
	const note = document.getElementById('shell-footer-note');
	const olderBtn = document.getElementById('shell-load-older');
	if (!footer) return;
	footer.classList.toggle('is-hidden', !_footerVisible);
	if (!_footerVisible) return;
	const hasMore = _hasMore;
	if (note) {
		note.textContent =
			_loadedCount < _serverTotal
				? `showing ${_loadedCount} of ${_serverTotal} entries · newest first`
				: `showing all ${_serverTotal} ${_serverTotal === 1 ? 'entry' : 'entries'} · newest first`;
	}
	if (olderBtn) {
		olderBtn.classList.toggle('is-hidden', !hasMore);
		olderBtn.disabled = _olderLoading;
		olderBtn.textContent = _olderLoading
			? 'Loading older…'
			: `Load ${PAGE} older`;
	}
}

function paintLive(mode) {
	_lastLiveMode = mode;
	const live = document.getElementById('shell-live');
	if (!live) return;
	const glyph = live.querySelector('.shell-live__glyph');
	const word = live.querySelector('.shell-live__word');
	const hint = live.querySelector('.shell-live__hint');
	live.dataset.mode = mode;
	live.disabled = mode === 'loading';
	live.classList.toggle('is-loading', mode === 'loading');
	live.classList.toggle('is-error', mode === 'error');
	live.classList.toggle(
		'is-paused',
		mode === 'paused' || mode.startsWith('paused-'),
	);
	live.setAttribute('aria-pressed', String(mode === 'paused'));
	let label = 'live';
	let hintText = ' · pause';
	let title = 'Polling live — click to pause';
	let glyphName = 'pause';
	if (mode === 'loading') {
		label = 'loading';
		hintText = '';
		title = 'Loading shell log…';
		glyphName = null;
	} else if (mode === 'error') {
		label = 'error';
		hintText = ' · retry';
		title = 'Failed to load — click to retry';
		glyphName = 'refresh';
	} else if (mode === 'paused') {
		label = 'paused';
		hintText = ' · resume';
		title = 'Polling paused — click to resume';
		glyphName = 'play';
	} else if (mode === 'paused-left') {
		label = 'paused';
		hintText = '';
		title = 'Polling paused — left shell view';
		glyphName = 'play';
	} else if (mode === 'paused-hidden') {
		label = 'paused';
		hintText = '';
		title = 'Polling paused — tab hidden';
		glyphName = 'play';
	}
	if (word && word.textContent !== label) word.textContent = label;
	if (hint && hint.textContent !== hintText) hint.textContent = hintText;
	live.title = title;
	live.setAttribute('aria-label', title);
	if (glyph) {
		if (!glyphName) {
			if (glyph.dataset.icon !== '') {
				glyph.dataset.icon = '';
				glyph.innerHTML = '';
			}
		} else if (glyph.dataset.icon !== glyphName) {
			glyph.dataset.icon = glyphName;
			glyph.innerHTML = icon(glyphName, { size: 12 });
		}
	}
}

function showToast(msg, duration = 2400) {
	const t = document.getElementById('shell-toast');
	if (!t) return;
	t.classList.remove('is-visible');
	t.textContent = '';
	void t.offsetWidth;
	t.textContent = msg;
	t.classList.add('is-visible');
	clearTimeout(t._hide);
	t._hide = setTimeout(() => {
		t.classList.remove('is-visible');
	}, duration);
}

function renderEmpty(box, hasFilters) {
	let title = 'No shell audit entries yet';
	let sub = 'Run any grom command.';
	if (hasFilters) {
		title = 'No entries match filters';
		sub = 'Try a different search or clear filters.';
	}
	const clearBtn = hasFilters
		? `<button class="shell-clear shell-clear--inline" type="button" data-clear-filters>Clear filters</button>`
		: '';
	box.innerHTML = emptyState({
		icon: 'terminal',
		title,
		sub,
		actionHtml: clearBtn,
		compact: true,
	});
}

function renderItems(box, display, newIndex = -1) {
	let html = '';
	let boundaryDone = display.boundaryAt < 0;
	display.items.forEach((item, idx) => {
		if (!boundaryDone && idx === display.boundaryAt) {
			html += boundaryHtml(display.failsShown, display.groupsShown);
			boundaryDone = true;
		}
		html += rowHtml(item.e, {
			isNew: idx === newIndex,
			repeats: item.repeats,
			rowKey: item.rowKey,
			open: _openRows.has(item.rowKey),
		});
	});
	if (!boundaryDone)
		html += boundaryHtml(display.failsShown, display.groupsShown);
	box.innerHTML = html;
	armRowCopyButtons(box);
}

export async function refreshShellLog() {
	const box = document.getElementById('shell-rows');
	if (!box) return;
	const filters = readShellFilters();
	const { folder, cmd, q, failedOnly, pinFails } = filters;
	try {
		localStorage.setItem(
			'grom:shellFilters',
			JSON.stringify({ folder, cmd, q, failedOnly, pinFails }),
		);
	} catch {}
	const p = new URLSearchParams({ limit: String(PAGE) });
	if (folder) p.set('folder', folder);
	if (cmd) p.set('cmd', cmd);
	if (q) p.set('q', q);
	if (_abort)
		try {
			_abort.abort();
		} catch {}
	_abort = new AbortController();
	try {
		const r = await fetch('/api/shell-log?' + p.toString(), {
			signal: _abort.signal,
		});
		let j = null;
		try {
			j = await r.json();
		} catch {
			throw new Error('Server returned an unreadable response');
		}
		if (!r.ok)
			throw new Error(
				String(j?.error || 'Shell log request failed').slice(0, 160),
			);
		const fetched = Array.isArray(j.entries) ? j.entries : [];
		const commands =
			Array.isArray(j.commands) && j.commands.length
				? j.commands
				: fetched.map((e) => e.cmd);
		syncCmdOptions(commands);
		if (_olderMode && _lastFetched.length) {
			const fetchedKeys = new Set(fetched.map(topKey));
			const olderKeys = new Set(_olderEntries.map(topKey));
			const dropped = [];
			for (const e of _lastFetched) {
				const k = topKey(e);
				if (!fetchedKeys.has(k) && !olderKeys.has(k)) dropped.push(e);
			}
			if (dropped.length) _olderEntries = [...dropped, ..._olderEntries];
		}
		_lastFetched = fetched;
		const combined = fetched.slice();
		const seen = new Set(fetched.map(topKey));
		for (const e of _olderEntries) {
			const k = topKey(e);
			if (seen.has(k)) continue;
			seen.add(k);
			combined.push(e);
		}
		_loadedCount = combined.length;
		_serverTotal = Number.isFinite(j.total) ? j.total : combined.length;
		const supportsPaging =
			Object.prototype.hasOwnProperty.call(j, 'hasMore') ||
			Object.prototype.hasOwnProperty.call(j, 'offset');
		_hasMore = supportsPaging && combined.length < _serverTotal;
		const entries = failedOnly ? combined.filter(isFailEntry) : combined;
		const failedOnPage = entries.filter(isFailEntry);
		const uniqueFails = new Set(failedOnPage.map(failSignature)).size;
		_copyFailedLines = failedOnPage.map(rawCmdLine);
		updateCopyFailed(failedOnPage.length, uniqueFails);
		const hasServerFilters = !!(folder || cmd || q);
		const display = buildDisplay(entries, failedOnly, pinFails);
		const countSummary = updateCount({
			rows: display.items.length,
			entriesCount: entries.length,
			total: j.total,
			failedTotal: j.failedTotal,
			failedOnly,
			hasServerFilters,
			mixed: display.mixed,
		});
		const failedTotalNow = Number.isFinite(j.failedTotal)
			? j.failedTotal
			: failedOnPage.length;
		if (_announceOnNext) {
			_announceOnNext = false;
			setAnnounce(countSummary);
		} else if (
			_prevFailedTotal != null &&
			failedTotalNow > _prevFailedTotal
		) {
			const diff = failedTotalNow - _prevFailedTotal;
			setAnnounce(
				`${diff} new failure${diff === 1 ? '' : 's'} in shell log`,
			);
		}
		_prevFailedTotal = failedTotalNow;
		paintLive(_paused ? 'paused' : 'live');
		updateShellFilterChrome();
		if (!entries.length) {
			_footerVisible = false;
			updateFooter();
			renderEmpty(box, hasServerFilters || failedOnly);
			_prevTopKey = null;
			_prevSig = null;
			_prevListSig = null;
			return;
		}
		_footerVisible = true;
		updateFooter();
		const rawTop = topKey(entries[0]);
		const filterSig = JSON.stringify([
			failedOnly,
			q,
			folder,
			cmd,
			pinFails,
		]);
		const listSig = JSON.stringify([
			filterSig,
			rawTop,
			entries.length,
			failedOnPage.length,
			display.items.length,
		]);
		const filterChanged = filterSig !== _prevSig;
		const hasRows = !!box.querySelector(':scope > .shell-row');
		const fullRebuild = (resetScroll) => {
			const state = captureRenderState(box);
			renderItems(box, display, -1);
			restoreRenderState(box, state, { filterChanged: resetScroll });
		};
		if (pinFails) {
			if (filterChanged || listSig !== _prevListSig || !hasRows) {
				fullRebuild(filterChanged);
			}
		} else if (filterChanged || !_prevTopKey || !hasRows) {
			fullRebuild(filterChanged);
		} else if (rawTop !== _prevTopKey) {
			const idx = entries.findIndex((e) => topKey(e) === _prevTopKey);
			if (idx < 0) {
				fullRebuild(false);
			} else {
				const fresh = entries.slice(0, idx);
				if (fresh.length) {
					try {
						const state = captureRenderState(box);
						box.insertAdjacentHTML(
							'afterbegin',
							fresh
								.map((e, i) => rowHtml(e, { isNew: i === 0 }))
								.join(''),
						);
						armRowCopyButtons(box);
						while (box.children.length > entries.length)
							box.lastElementChild?.remove();
						restoreRenderState(box, state);
					} catch {}
				}
			}
		} else if (
			entries.length !== box.children.length ||
			display.items.length !== entries.length
		) {
			fullRebuild(false);
		}
		_prevTopKey = rawTop;
		_prevSig = filterSig;
		_prevListSig = listSig;
		updateFooter();
	} catch (e) {
		if (e && e.name === 'AbortError') return;
		const count = document.getElementById('shell-count');
		if (count) {
			count.textContent = 'failed to load';
			count.removeAttribute('title');
			delete count.dataset.sig;
		}
		paintLive('error');
		setCopyFailedUnavailable('Failed to load log');
		setAnnounce('Failed to load shell log');
		_footerVisible = false;
		updateFooter();
		_prevTopKey = null;
		_prevSig = null;
		_prevListSig = null;
		_prevFailedTotal = null;
		box.innerHTML = emptyState({
			icon: 'warning',
			title: 'Failed to load shell log',
			sub: 'Check grom serve and try again.',
			actionHtml:
				'<button class="btn btn--slim" id="shell-retry" type="button">Retry</button>',
			compact: true,
		});
	}
}

async function loadOlder() {
	if (_olderLoading || !_hasMore) return;
	_olderLoading = true;
	updateFooter();
	const filters = readShellFilters();
	const params = new URLSearchParams({
		limit: String(PAGE),
		offset: String(_loadedCount),
	});
	if (filters.folder) params.set('folder', filters.folder);
	if (filters.cmd) params.set('cmd', filters.cmd);
	if (filters.q) params.set('q', filters.q);
	try {
		const r = await fetch('/api/shell-log?' + params.toString());
		let j = null;
		try {
			j = await r.json();
		} catch {
			throw new Error('Server returned an unreadable response');
		}
		if (!r.ok)
			throw new Error(
				String(j?.error || 'Shell log request failed').slice(0, 160),
			);
		const got = Array.isArray(j.entries) ? j.entries : [];
		const seen = new Set([..._lastFetched, ..._olderEntries].map(topKey));
		const add = [];
		for (const e of got) {
			const k = topKey(e);
			if (seen.has(k)) continue;
			seen.add(k);
			add.push(e);
		}
		if (add.length) {
			_olderEntries = [..._olderEntries, ...add];
			_olderMode = true;
			_announceOnNext = false;
			await refreshShellLog();
			setAnnounce(
				`Loaded ${add.length} older ${add.length === 1 ? 'entry' : 'entries'}`,
			);
		} else {
			_hasMore = false;
			setAnnounce('No older entries');
		}
	} catch {
		showToast('Could not load older entries');
		setAnnounce('Could not load older entries');
	} finally {
		_olderLoading = false;
		updateFooter();
	}
}

function restoreFilters() {
	try {
		const raw = localStorage.getItem('grom:shellFilters');
		if (!raw) return;
		const f = JSON.parse(raw);
		const folder = f.folder ?? f.repo ?? '';
		if (folder != null) {
			const el = document.getElementById('shell-repo');
			if (el) el.value = folder;
		}
		if (f.cmd != null) {
			const el = document.getElementById('shell-cmd');
			if (el) {
				ensureCmdOption(el, f.cmd);
				el.value = f.cmd;
			}
		}
		if (f.q != null) {
			const el = document.getElementById('shell-q');
			if (el) el.value = f.q;
		}
		if (f.failedOnly != null) {
			const el = document.getElementById('shell-failed-only');
			if (el) el.checked = !!f.failedOnly;
		}
		if (f.pinFails != null) {
			const el = document.getElementById('shell-pin-fails');
			if (el) el.checked = !!f.pinFails;
		}
	} catch {}
	updateShellFilterChrome();
}

function onShellKeydown(e) {
	if (S.configSection !== 'shell') return;
	const legend = document.getElementById('shell-legend');
	const tag = (e.target.tagName || '').toLowerCase();
	const isInput = tag === 'input' || tag === 'select' || tag === 'textarea';
	if (e.key === 'Escape' && legend?.open) {
		e.preventDefault();
		legend.open = false;
		legend.querySelector('summary')?.focus();
		return;
	}
	if (e.key === '/' && !isInput) {
		e.preventDefault();
		document.getElementById('shell-q')?.focus();
		return;
	}
	if (e.key === 'Escape' && hasActiveFilters()) {
		e.preventDefault();
		clearShellFilters();
		return;
	}
	if ((e.key === 'j' || e.key === 'k') && !isInput) {
		const rows = [...document.querySelectorAll('#shell-rows .shell-row')];
		if (!rows.length) return;
		const active = document.activeElement;
		let idx = rows.findIndex((r) => r.contains(active));
		if (e.key === 'j') idx = Math.min(rows.length - 1, idx + 1);
		else idx = Math.max(0, idx <= 0 ? 0 : idx - 1);
		const target = rows[idx]?.querySelector('.shell-copy');
		if (target) {
			e.preventDefault();
			target.focus();
			rows[idx].scrollIntoView({ block: 'nearest' });
		}
	}
}

function onShellPointerDown(e) {
	const legend = document.getElementById('shell-legend');
	if (legend?.open && !legend.contains(e.target)) legend.open = false;
}

function onLegendToggle(e) {
	const details = e.target;
	if (!details?.matches?.('.shell-row__details')) return;
	const row = details.closest('.shell-row');
	const key = row?.dataset.rowKey;
	if (!key) return;
	if (details.open) _openRows.add(key);
	else _openRows.delete(key);
}

export function wireShellLog() {
	restoreFilters();
	document
		.getElementById('shell-clear')
		?.addEventListener('click', clearShellFilters);
	const refreshBtn = document.getElementById('shell-refresh');
	refreshBtn?.addEventListener('click', async () => {
		if (refreshBtn.dataset.busy === 'true') return;
		refreshBtn.dataset.busy = 'true';
		refreshBtn.disabled = true;
		refreshBtn.setAttribute('aria-busy', 'true');
		refreshBtn.textContent = 'Refreshing…';
		_announceOnNext = true;
		try {
			await refreshShellLog();
		} finally {
			refreshBtn.disabled = false;
			refreshBtn.textContent = 'Refresh';
			refreshBtn.removeAttribute('aria-busy');
			delete refreshBtn.dataset.busy;
		}
	});
	document
		.getElementById('shell-load-older')
		?.addEventListener('click', loadOlder);
	const controls = document.querySelector('.shell-controls');
	const filtersToggle = document.getElementById('shell-filters-toggle');
	filtersToggle?.addEventListener('click', () => {
		const open = !controls?.classList.contains('is-filters-open');
		controls?.classList.toggle('is-filters-open', open);
		filtersToggle.setAttribute('aria-expanded', String(open));
	});
	document.getElementById('shell-top')?.addEventListener('click', () => {
		const reduce = !!window.matchMedia?.('(prefers-reduced-motion: reduce)')
			?.matches;
		const box = document.getElementById('shell-rows');
		if (box) box.scrollTop = 0;
		try {
			window.scrollTo({
				top: 0,
				behavior: reduce ? 'auto' : 'smooth',
			});
		} catch {}
	});
	const copyFailedBtn = document.getElementById('shell-copy-failed');
	armCopyFeedback(copyFailedBtn);
	copyFailedBtn?.addEventListener('click', async () => {
		if (copyFailedBtn.disabled) return;
		const lines = _copyFailedLines.slice();
		if (!lines.length) {
			showToast('No failed rows');
			return;
		}
		const ok = await copyWithFeedback(copyFailedBtn, lines.join('\n'));
		showToast(
			ok
				? `Copied ${lines.length} failure${lines.length === 1 ? '' : 's'}`
				: 'Clipboard blocked — copy a row instead',
		);
	});
	const liveBtn = document.getElementById('shell-live');
	paintLive(_paused ? 'paused' : 'loading');
	liveBtn?.addEventListener('click', () => {
		if (_lastLiveMode === 'loading') return;
		if (_lastLiveMode === 'error') {
			_paused = false;
			_announceOnNext = true;
			paintLive('loading');
			showToast('Retrying…', 1600);
			refreshShellLog();
			return;
		}
		_paused = !_paused;
		paintLive(_paused ? 'paused' : 'live');
		showToast(_paused ? 'Paused polling' : 'Resumed polling');
		if (!_paused) {
			_announceOnNext = true;
			refreshShellLog();
		}
	});
	const rowsBox = document.getElementById('shell-rows');
	rowsBox?.addEventListener('toggle', onLegendToggle, true);
	rowsBox?.addEventListener('click', async (e) => {
		if (e.target.closest('[data-clear-filters]')) {
			clearShellFilters();
			return;
		}
		if (e.target.closest('#shell-retry')) {
			_announceOnNext = true;
			paintLive('loading');
			refreshShellLog();
			return;
		}
		const copyBtn = e.target.closest('[data-copy-row]');
		if (copyBtn) {
			const v = copyBtn.getAttribute('data-copy-row') || '';
			const ok = await copyWithFeedback(copyBtn, v);
			showToast(ok ? 'Copied' : 'Clipboard blocked — copy manually');
			return;
		}
	});
	const onRowFocus = (e) => {
		const row = e.target.closest?.('.shell-row');
		if (!row) return;
		if (_rovingKey === row.dataset.rowKey) return;
		applyRoving(rowsBox, row.dataset.rowKey);
	};
	rowsBox?.addEventListener('focusin', onRowFocus);
	rowsBox?.addEventListener('keydown', (e) => {
		const summary = e.target.closest?.('.shell-row__summary');
		if (!summary) return;
		if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
		const rows = [...rowsBox.querySelectorAll('.shell-row')];
		let idx = rows.findIndex((r) => r.contains(summary));
		if (idx < 0) return;
		if (e.key === 'ArrowDown') idx = Math.min(rows.length - 1, idx + 1);
		else if (e.key === 'ArrowUp') idx = Math.max(0, idx - 1);
		else if (e.key === 'Home') idx = 0;
		else idx = rows.length - 1;
		e.preventDefault();
		rows[idx]?.querySelector('.shell-row__summary')?.focus();
	});
	const filterInputChanged = () => {
		resetOlder();
		_announceOnNext = true;
		updateShellFilterChrome();
	};
	for (const id of ['shell-repo', 'shell-q']) {
		const el = document.getElementById(id);
		if (!el) continue;
		el.addEventListener('input', () => {
			filterInputChanged();
			clearTimeout(_debounceTimer);
			_debounceTimer = setTimeout(refreshShellLog, 300);
		});
		el.addEventListener('change', () => {
			clearTimeout(_debounceTimer);
			_debounceTimer = null;
			filterInputChanged();
			refreshShellLog();
		});
	}
	document.getElementById('shell-cmd')?.addEventListener('change', () => {
		filterInputChanged();
		refreshShellLog();
	});
	document
		.getElementById('shell-failed-only')
		?.addEventListener('change', () => {
			filterInputChanged();
			refreshShellLog();
		});
	document
		.getElementById('shell-pin-fails')
		?.addEventListener('change', () => {
			_announceOnNext = true;
			refreshShellLog();
		});
	document.removeEventListener('keydown', onShellKeydown);
	document.addEventListener('keydown', onShellKeydown);
	document.removeEventListener('pointerdown', onShellPointerDown);
	document.addEventListener('pointerdown', onShellPointerDown);
	_announceOnNext = true;
	paintLive('loading');
	refreshShellLog();
	if (_pollTimer) {
		clearInterval(_pollTimer);
		_pollTimer = null;
	}
	_pollTimer = setInterval(() => {
		if (_paused) return;
		if (S.configSection !== 'shell') {
			paintLive('paused-left');
			return;
		}
		if (document.visibilityState === 'hidden') {
			paintLive('paused-hidden');
			return;
		}
		refreshShellLog();
	}, 5000);
}

export function stopShellPoll() {
	if (_pollTimer) {
		clearInterval(_pollTimer);
		_pollTimer = null;
	}
	if (_debounceTimer) {
		clearTimeout(_debounceTimer);
		_debounceTimer = null;
	}
	if (_abort)
		try {
			_abort.abort();
		} catch {}
	document.removeEventListener('keydown', onShellKeydown);
	document.removeEventListener('pointerdown', onShellPointerDown);
}
