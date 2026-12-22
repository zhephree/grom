// shell-log.js — Shell audit log pane (GROM-55): read-only, filters + 5s poll.
import { S } from './state.js';
import { esc } from './utils.js';
import { icon } from './icons.js';
import { emptyState } from './empty-state.js';
import { armCopyFeedback, copyWithFeedback } from './copy-feedback.js';

let _pollTimer = null;
let _debounceTimer = null;
let _prevTopKey = null;
let _prevSig = null;
let _prevListSig = null;
let _abort = null;
let _paused = false;
let _copyFailedLines = [];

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

function readShellFilters() {
	return {
		repo: document.getElementById('shell-repo')?.value.trim() || '',
		cmd: document.getElementById('shell-cmd')?.value || '',
		q: document.getElementById('shell-q')?.value.trim() || '',
		failedOnly: !!document.getElementById('shell-failed-only')?.checked,
		pinFails: !!document.getElementById('shell-pin-fails')?.checked,
	};
}

function hasActiveFilters() {
	const f = readShellFilters();
	return !!(f.repo || f.cmd || f.q || f.failedOnly);
}

function updateShellClearVisibility() {
	const btn = document.getElementById('shell-clear');
	if (!btn) return;
	btn.classList.toggle('is-hidden', !hasActiveFilters());
}

function ensureCmdOption(select, value) {
	if (!select || !value) return;
	if ([...select.options].some((o) => o.value === value)) return;
	const opt = document.createElement('option');
	opt.value = value;
	opt.textContent = value;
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
			opt.textContent = v;
			sel.append(opt);
		}
	}
	sel.value = cur;
}

async function clearShellFilters() {
	const repoEl = document.getElementById('shell-repo');
	const cmdEl = document.getElementById('shell-cmd');
	const qEl = document.getElementById('shell-q');
	const fEl = document.getElementById('shell-failed-only');
	if (repoEl) repoEl.value = '';
	if (cmdEl) cmdEl.value = '';
	if (qEl) qEl.value = '';
	if (fEl) fEl.checked = false;
	try {
		localStorage.removeItem('grom:shellFilters');
	} catch {}
	updateShellClearVisibility();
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

function rowHtml(e, opts = {}) {
	const isNew = !!opts.isNew;
	const repeatCount = opts.repeatCount || 1;
	const args = Array.isArray(e.args) ? e.args.map(esc).join(' ') : '';
	const isFail = isFailEntry(e);
	const isDetached = !!e.detached;
	const isTruncated = Array.isArray(e.truncated) && e.truncated.some(Boolean);
	const exitVal =
		e.detached && e.exit == null
			? '— (detached)'
			: e.exit == null
				? '-'
				: String(e.exit);
	const sig = e.signal ? '/' + esc(e.signal) : '';
	const repoBtn = e.repo
		? `<button class="pill pill--muted shell-repo" type="button" data-filter-repo="${esc(e.repo)}" title="Filter to ${esc(e.repo)}">${esc(e.repo)}</button>`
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
			? `<span class="pill pill--muted shell-repeat" title="${repeatCount} identical failures in this view; newest shown">×${repeatCount}</span>`
			: '';
	const exitChip = isFail
		? `<span class="pill pill--err shell-exit" title="exit code">${icon('x', { size: 12 })}exit=${esc(exitVal)}${sig}</span>`
		: '';
	const trigger = e.trigger
		? `<span class="shell-trigger">${esc(e.trigger)}</span>`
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
		isFail ? 'is-fail' : '',
		isNew ? 'is-new' : '',
		isDetached ? 'is-detached' : '',
	]
		.filter(Boolean)
		.join(' ');
	const failLabel = isFail ? 'failed' : 'succeeded';
	const aria = `${raw} · ${failLabel} exit ${exitVal}${e.signal ? '/' + e.signal : ''}${e.cwd ? ` · ${e.cwd}` : ''} · pid ${e.pid ?? '?'} · ${e.ts}${repeatCount > 1 ? ` · ${repeatCount} repeats` : ''}`;
	const metaParts = [
		trigger,
		repoBtn,
		task,
		repeatChip,
		`<time class="mono shell-ts" datetime="${esc(e.ts)}" title="${esc(e.ts)}">${esc(rel)}</time>`,
		duration,
		cwd,
	]
		.filter(Boolean)
		.join('');
	return `<div class="${classes}" role="listitem" aria-label="${esc(aria)}" data-cmd="${esc(e.cmd)}" data-repo="${esc(e.repo || '')}" data-repeat="${repeatCount > 1 ? repeatCount : ''}"><div class="shell-row__top">${exitChip}${detachedChip}${truncatedChip}<div class="mono shell-cmd" title="${esc(raw)}">${esc(e.cmd)}${args ? ' ' + args : ''}</div><button class="btn btn--slim btn--tiny shell-copy" type="button" data-copy-row="${esc(raw)}" aria-label="Copy ${esc(shortLabel)}" title="Copy ${esc(raw)}">${icon('copy')}</button></div><div class="shell-meta">${metaParts}</div></div>`;
}

function boundaryHtml(failCount) {
	return `<div class="shell-boundary" role="separator"><span>${failCount} failure${failCount === 1 ? '' : 's'} pinned above</span><span>Passing commands · newest first</span></div>`;
}

function groupFailedRuns(fails) {
	const bySig = new Map();
	const groups = [];
	for (const e of fails) {
		const sig = failSignature(e);
		let g = bySig.get(sig);
		if (!g) {
			g = { e, count: 0 };
			bySig.set(sig, g);
			groups.push(g);
		}
		g.count++;
	}
	return groups;
}

function buildDisplay(entries, failedOnly, pinFails) {
	const fails = entries.filter(isFailEntry);
	const passes = entries.filter((e) => !isFailEntry(e));
	if (!pinFails || !fails.length) {
		return {
			items: entries.map((e) => ({ e, count: 1 })),
			boundaryAt: -1,
			failsShown: fails.length,
			mixed: false,
		};
	}
	const grouped = groupFailedRuns(fails).map((g) => ({
		e: g.e,
		count: g.count,
	}));
	const rest = passes.map((e) => ({ e, count: 1 }));
	return {
		items: [...grouped, ...rest],
		boundaryAt: rest.length ? grouped.length : -1,
		failsShown: fails.length,
		mixed: !failedOnly && passes.length > 0,
	};
}

function armRowCopyButtons(root) {
	root?.querySelectorAll('.shell-copy').forEach((b) => armCopyFeedback(b));
}

function restoreRowFocus(box, focusKey) {
	if (!box || !focusKey) return;
	try {
		let target = null;
		if (focusKey.type === 'copy') {
			for (const btn of box.querySelectorAll('[data-copy-row]')) {
				if (btn.getAttribute('data-copy-row') === focusKey.value) {
					target = btn;
					break;
				}
			}
		} else if (focusKey.type === 'repo') {
			for (const btn of box.querySelectorAll('[data-filter-repo]')) {
				if (btn.getAttribute('data-filter-repo') === focusKey.value) {
					target = btn;
					break;
				}
			}
		}
		(target || box.querySelector('.shell-copy'))?.focus({
			preventScroll: true,
		});
	} catch {}
}

function updateCount({
	shown,
	total,
	failedTotal,
	failedOnly,
	hasServerFilters,
	mixed,
}) {
	const count = document.getElementById('shell-count');
	if (!count) return;
	let base;
	if (failedOnly) {
		const failedVal = Number.isFinite(failedTotal) ? failedTotal : shown;
		base = `${shown} shown of ${failedVal} failed`;
	} else if (hasServerFilters) {
		const totalVal = Number.isFinite(total) ? total : shown;
		base = `${shown} shown · ${totalVal} matching`;
	} else {
		const totalVal = Number.isFinite(total) ? total : shown;
		base = `${shown} shown · ${totalVal} in log`;
	}
	const noteText = mixed ? 'failures pinned' : '';
	const sig = `${base}|${noteText}`;
	if (count.dataset.sig === sig) return;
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

function updateCopyFailed(failedCount) {
	const btn = document.getElementById('shell-copy-failed');
	if (!btn) return;
	const hasFails = failedCount > 0;
	btn.disabled = !hasFails;
	btn.setAttribute('aria-disabled', String(!hasFails));
	btn.title = hasFails
		? `Copy ${failedCount} failed command${failedCount === 1 ? '' : 's'}`
		: 'No failed rows';
}

function setCopyFailedUnavailable(reason) {
	_copyFailedLines = [];
	const btn = document.getElementById('shell-copy-failed');
	if (!btn) return;
	btn.disabled = true;
	btn.setAttribute('aria-disabled', 'true');
	btn.title = reason;
}

function paintLive(mode) {
	const live = document.getElementById('shell-live');
	if (!live) return;
	const glyph = live.querySelector('.shell-live__glyph');
	const word = live.querySelector('.shell-live__word');
	const hint = live.querySelector('.shell-live__hint');
	live.classList.toggle('is-error', mode === 'error');
	live.classList.toggle(
		'is-paused',
		mode === 'paused' || mode.startsWith('paused-'),
	);
	live.setAttribute('aria-pressed', String(_paused));
	let label = 'live';
	let hintText = ' · pause';
	let title = 'Polling live — click to pause';
	let glyphName = 'pause';
	if (mode === 'error') {
		label = 'error';
		hintText = '';
		title = 'Failed to load — click to pause polling';
		glyphName = 'pause';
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
	if (glyph && glyph.dataset.icon !== glyphName) {
		glyph.dataset.icon = glyphName;
		glyph.innerHTML = icon(glyphName, { size: 12 });
	}
}

export async function refreshShellLog() {
	const box = document.getElementById('shell-rows');
	if (!box) return;
	const filters = readShellFilters();
	const { repo, cmd, q, failedOnly, pinFails } = filters;
	try {
		localStorage.setItem(
			'grom:shellFilters',
			JSON.stringify({ repo, cmd, q, failedOnly, pinFails }),
		);
	} catch {}
	const p = new URLSearchParams({ limit: '500' });
	if (repo) p.set('repo', repo);
	if (cmd) p.set('cmd', cmd);
	if (q) p.set('q', q);
	if (_abort)
		try {
			_abort.abort();
		} catch {}
	_abort = new AbortController();
	const prevScroll = box.scrollTop;
	const prevHeight = box.scrollHeight;
	const activeEl =
		document.activeElement instanceof HTMLElement
			? document.activeElement
			: null;
	let focusKey = null;
	if (activeEl && box.contains(activeEl)) {
		const copyVal = activeEl.getAttribute?.('data-copy-row');
		const repoVal = activeEl.getAttribute?.('data-filter-repo');
		if (copyVal != null) focusKey = { type: 'copy', value: copyVal };
		else if (repoVal != null) focusKey = { type: 'repo', value: repoVal };
		else focusKey = { type: 'first' };
	}
	try {
		const r = await fetch('/api/shell-log?' + p.toString(), {
			signal: _abort.signal,
		});
		const j = await r.json();
		if (!r.ok) throw new Error(j.error || 'log failed');
		let entries = Array.isArray(j.entries) ? j.entries : [];
		const commands =
			Array.isArray(j.commands) && j.commands.length
				? j.commands
				: entries.map((e) => e.cmd);
		syncCmdOptions(commands);
		if (failedOnly) entries = entries.filter(isFailEntry);
		const failedOnPage = entries.filter(isFailEntry);
		_copyFailedLines = failedOnPage.map(rawCmdLine);
		updateCopyFailed(failedOnPage.length);
		const hasServerFilters = !!(repo || cmd || q);
		const display = buildDisplay(entries, failedOnly, pinFails);
		updateCount({
			shown: entries.length,
			total: j.total,
			failedTotal: j.failedTotal,
			failedOnly,
			hasServerFilters,
			mixed: display.mixed,
		});
		paintLive(_paused ? 'paused' : 'live');
		updateShellClearVisibility();
		if (!entries.length) {
			const hasFilters = !!(failedOnly || q || repo || cmd);
			let title = 'No shell audit entries yet';
			let sub = 'Run any grom command.';
			if (failedOnly) {
				title = 'No failed entries match';
				sub = 'Try clearing Failed only or other filters.';
			} else if (repo || cmd || q) {
				title = 'No entries match filters';
				sub = q
					? 'Try a different search or clear filters.'
					: 'Try clearing a filter or two.';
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
			_prevTopKey = null;
			_prevSig = null;
			_prevListSig = null;
			return;
		}
		const rawTop = topKey(entries[0]);
		const listSig = JSON.stringify([
			failedOnly,
			q,
			repo,
			cmd,
			pinFails,
			rawTop,
			entries.length,
			failedOnPage.length,
		]);
		const filterSig = JSON.stringify([failedOnly, q, repo, cmd, pinFails]);
		const filterChanged = filterSig !== _prevSig;
		const hasRows = !!box.querySelector(':scope > .shell-row');
		const renderItems = (items, newIndex = -1) => {
			let h = '';
			let boundaryDone = display.boundaryAt < 0;
			items.forEach((it, idx) => {
				if (!boundaryDone && idx === display.boundaryAt) {
					h += boundaryHtml(display.failsShown);
					boundaryDone = true;
				}
				h += rowHtml(it.e, {
					isNew: idx === newIndex,
					repeatCount: it.count,
				});
			});
			if (!boundaryDone) h += boundaryHtml(display.failsShown);
			return h;
		};
		const fullRebuild = (newItems, resetTop) => {
			box.innerHTML = renderItems(newItems, -1);
			armRowCopyButtons(box);
			if (filterChanged) box.scrollTop = 0;
			else if (prevScroll > 0) {
				try {
					box.scrollTop =
						prevScroll + Math.max(0, box.scrollHeight - prevHeight);
				} catch {}
			}
			if (resetTop) _prevTopKey = rawTop;
			restoreRowFocus(box, focusKey);
		};
		if (pinFails) {
			if (filterChanged || listSig !== _prevListSig || !hasRows) {
				fullRebuild(display.items, true);
			}
		} else if (filterChanged || !_prevTopKey || !hasRows) {
			fullRebuild(display.items, true);
		} else if (rawTop !== _prevTopKey) {
			const idx = entries.findIndex((e) => topKey(e) === _prevTopKey);
			if (idx < 0) {
				fullRebuild(display.items, true);
			} else {
				const fresh = entries.slice(0, idx);
				_prevTopKey = rawTop;
				if (fresh.length) {
					try {
						const anchorEl = box.firstElementChild;
						const anchorTop = anchorEl
							? anchorEl.getBoundingClientRect().top
							: null;
						box.insertAdjacentHTML(
							'afterbegin',
							fresh
								.map((e, i) => rowHtml(e, { isNew: i === 0 }))
								.join(''),
						);
						armRowCopyButtons(box);
						while (box.children.length > 500)
							box.lastElementChild?.remove();
						if (
							anchorEl &&
							anchorTop != null &&
							anchorEl.isConnected
						) {
							box.scrollTop +=
								anchorEl.getBoundingClientRect().top -
								anchorTop;
						} else if (prevScroll > 0) {
							box.scrollTop =
								prevScroll + (box.scrollHeight - prevHeight);
						}
					} catch {}
				}
			}
		} else if (entries.length !== box.children.length) {
			fullRebuild(display.items, true);
		}
		_prevSig = filterSig;
		_prevListSig = listSig;
		restoreRowFocus(box, focusKey);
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
		_prevTopKey = null;
		_prevSig = null;
		_prevListSig = null;
		box.innerHTML = `<div class="meta">Failed to load: ${esc(e.message)} <button class="btn btn--slim" id="shell-retry" type="button">Retry</button></div>`;
		document
			.getElementById('shell-retry')
			?.addEventListener('click', refreshShellLog);
	}
}

function restoreFilters() {
	try {
		const raw = localStorage.getItem('grom:shellFilters');
		if (!raw) return;
		const f = JSON.parse(raw);
		if (f.repo != null) {
			const el = document.getElementById('shell-repo');
			if (el) el.value = f.repo;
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
	updateShellClearVisibility();
}

function showToast(msg) {
	const t = document.getElementById('shell-toast');
	if (!t) return;
	t.textContent = msg;
	t.classList.add('is-visible');
	clearTimeout(t._hide);
	t._hide = setTimeout(() => {
		t.classList.remove('is-visible');
	}, 1600);
}

function onShellKeydown(e) {
	if (S.configSection !== 'shell') return;
	const tag = (e.target.tagName || '').toLowerCase();
	const isInput = tag === 'input' || tag === 'select' || tag === 'textarea';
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

export function wireShellLog() {
	restoreFilters();
	document
		.getElementById('shell-clear')
		?.addEventListener('click', clearShellFilters);
	document
		.getElementById('shell-refresh')
		?.addEventListener('click', refreshShellLog);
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
		const lines = _copyFailedLines.slice();
		if (!lines.length) {
			showToast('No failed rows');
			return;
		}
		const ok = await copyWithFeedback(copyFailedBtn, lines.join('\n'));
		showToast(ok ? `Copied ${lines.length} failed` : 'Copy failed');
	});
	const liveBtn = document.getElementById('shell-live');
	paintLive(_paused ? 'paused' : 'live');
	liveBtn?.addEventListener('click', () => {
		_paused = !_paused;
		paintLive(_paused ? 'paused' : 'live');
		showToast(_paused ? 'Paused polling' : 'Resumed polling');
		if (!_paused) refreshShellLog();
	});
	document
		.getElementById('shell-rows')
		?.addEventListener('click', async (e) => {
			if (e.target.closest('[data-clear-filters]')) {
				clearShellFilters();
				return;
			}
			const repoBtn = e.target.closest('[data-filter-repo]');
			if (repoBtn) {
				const v = repoBtn.getAttribute('data-filter-repo') || '';
				const inp = document.getElementById('shell-repo');
				if (inp) {
					inp.value = v;
					refreshShellLog();
				}
				return;
			}
			const copyBtn = e.target.closest('[data-copy-row]');
			if (copyBtn) {
				const v = copyBtn.getAttribute('data-copy-row') || '';
				const ok = await copyWithFeedback(copyBtn, v);
				showToast(ok ? 'Copied' : 'Copy failed');
				return;
			}
		});
	for (const id of ['shell-repo', 'shell-q']) {
		const el = document.getElementById(id);
		if (!el) continue;
		el.addEventListener('input', () => {
			updateShellClearVisibility();
			clearTimeout(_debounceTimer);
			_debounceTimer = setTimeout(refreshShellLog, 300);
		});
		el.addEventListener('change', () => {
			updateShellClearVisibility();
			refreshShellLog();
		});
	}
	document.getElementById('shell-cmd')?.addEventListener('change', () => {
		updateShellClearVisibility();
		refreshShellLog();
	});
	document.getElementById('shell-cmd')?.addEventListener('input', () => {
		updateShellClearVisibility();
		refreshShellLog();
	});
	document
		.getElementById('shell-failed-only')
		?.addEventListener('change', () => {
			updateShellClearVisibility();
			refreshShellLog();
		});
	document
		.getElementById('shell-pin-fails')
		?.addEventListener('change', () => refreshShellLog());
	document.removeEventListener('keydown', onShellKeydown);
	document.addEventListener('keydown', onShellKeydown);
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
}
