// shell-log.js — Shell audit log pane (GROM-55): read-only, filters + 5s poll.
import { S } from './state.js';
import { esc } from './utils.js';

let _pollTimer = null;
let _debounceTimer = null;
let _prevTopKey = null;
let _abort = null;
let _paused = false;

function topKey(e) {
	return `${e.ts}|${e.cmd}|${e.pid}|${Array.isArray(e.args) ? e.args.join(' ') : ''}`;
}

function hasActiveFilters() {
	const repo = document.getElementById('shell-repo')?.value.trim() || '';
	const cmd = document.getElementById('shell-cmd')?.value || '';
	const q = document.getElementById('shell-q')?.value.trim() || '';
	const failedOnly =
		document.getElementById('shell-failed-only')?.checked || false;
	return !!(repo || cmd || q || failedOnly);
}

function updateShellClearVisibility() {
	const btn = document.getElementById('shell-clear');
	if (!btn) return;
	btn.classList.toggle('is-hidden', !hasActiveFilters());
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

export function cfgShellHtml() {
	return `<div class="config-section-head"><h2>Shell log</h2><div class="meta">Every shell grom spawns — redacted, newest first. Last 500 by default.</div></div>
<div class="config-card"><div class="config__grid--2col"><div><label class="config-label" for="shell-repo">repo contains</label><input id="shell-repo" class="config-input" placeholder="owner/repo" autocomplete="off"></div><div><label class="config-label" for="shell-cmd">cmd is</label><select id="shell-cmd" class="config-input"><option value="">all</option><option value="git">git</option><option value="gh">gh</option><option value="glab">glab</option><option value="bb">bb</option><option value="ssh">ssh</option><option value="bash">bash</option><option value="opencode">opencode</option><option value="node">node</option></select></div></div>
<div class="repo__section--spaced"><label class="config-label" for="shell-q" title="Searches command, trigger, arguments, and folder">search <span class="meta">(cmd, trigger, args, cwd)</span></label><input id="shell-q" class="config-input" placeholder="e.g. autofix or merge-tree or /tmp/worktree" autocomplete="off" title="Searches command, trigger, arguments, and folder"><div class="meta config__hint">Tip: matches command, trigger, and folder — just type the word (like autofix), no prefix needed</div></div>
<details class="shell-legend" role="note" aria-label="Redaction legend"><summary class="shell-legend__summary"><span class="mono">[redacted]</span> hidden · <span class="mono">&lt;…sha…&gt;</span> shortened — why?</summary><div class="shell-legend__body"><span class="mono">[redacted]</span> = secret value hidden · <span class="mono">&lt;N chars:sha256…&gt;</span> = long value shortened and hashed, not stored · <span class="pill pill--warn">detached</span> = runs in background · <span class="pill pill--muted">truncated</span> = value over 512 characters · <span class="mono">env</span> and <span class="mono">stdout</span> are never logged</div></details>
<div class="meta repo__section--spaced shell-toolbar"><div class="shell-toolbar__left"><span id="shell-count" aria-live="polite" aria-atomic="false" aria-relevant="text">loading…</span><span id="shell-live" class="shell-live" aria-live="off"><span class="shell-live__dot" aria-hidden="true"></span><span class="shell-live__text">live</span></span><button class="shell-clear is-hidden" id="shell-clear" type="button" title="Clear all filters">Clear filters</button></div><div class="shell-toolbar__right"><label class="shell-filter-check"><input type="checkbox" id="shell-failed-only"> failed only</label><button class="btn btn--slim" id="shell-refresh" type="button">Refresh</button><button class="btn btn--slim" id="shell-copy-failed" type="button">Copy failed</button></div></div>
<div id="shell-rows" role="list" aria-label="Shell audit log"><div class="meta">loading…</div></div><div class="meta shell-footer"><span class="mono">tail -500</span> newest first · last 512KB shown, auto-pruned at 5MB / 10k lines</div><div id="shell-toast" class="shell-toast" aria-live="polite" aria-atomic="true"></div></div>`;
}

function rowHtml(e, isNew) {
	const args = Array.isArray(e.args) ? e.args.map(esc).join(' ') : '';
	const isFail = (e.exit != null && e.exit !== 0) || !!e.signal;
	const isDetached = !!e.detached;
	const isTruncated = Array.isArray(e.truncated) && e.truncated.some(Boolean);
	const exitVal =
		e.detached && e.exit == null
			? '— (detached)'
			: e.exit == null
				? '-'
				: String(e.exit);
	const sig = e.signal ? '/' + esc(e.signal) : '';
	const exitClass = isFail ? 'pill--err' : 'pill--muted';
	const repoBtn = e.repo
		? `<button class="pill pill--muted shell-repo" type="button" data-filter-repo="${esc(e.repo)}" title="Filter to ${esc(e.repo)}">${esc(e.repo)}</button>`
		: '';
	const taskVal = e.taskId ? String(e.taskId).slice(0, 8) : '';
	const task = taskVal
		? `<span class="mono shell-task" title="${esc(String(e.taskId))}">task=${esc(taskVal)}</span>`
		: '';
	const rawCmdLine = `${e.cmd}${Array.isArray(e.args) && e.args.length ? ' ' + e.args.join(' ') : ''}`;
	const shortLabel =
		rawCmdLine.length > 80 ? rawCmdLine.slice(0, 80) + '…' : rawCmdLine;
	const truncatedChip = isTruncated
		? `<span class="pill pill--muted" title="This arg was hashed — >512 chars not stored">◐ truncated</span>`
		: '';
	const detachedChip = isDetached
		? `<span class="pill pill--warn" title="Runs in background — exit not yet known">detached</span>`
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
	const rel = timeAgo(e.ts);
	return `<div class="${classes}" role="listitem" aria-label="${esc(e.cmd)} ${failLabel} exit ${esc(exitVal)}" data-cmd="${esc(e.cmd)}" data-repo="${esc(e.repo || '')}"><div class="shell-row__top"><span class="pill ${exitClass} shell-exit" title="exit code">exit=${esc(exitVal)}${sig}</span>${detachedChip}${truncatedChip}<div class="mono shell-cmd" title="${esc(rawCmdLine)}">${esc(e.cmd)} ${args}</div><button class="btn btn--slim btn--tiny shell-copy" type="button" data-copy-row="${esc(rawCmdLine)}" aria-label="Copy ${esc(shortLabel)}" title="Copy ${esc(rawCmdLine)}"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false"><rect x="5.2" y="5.2" width="7.3" height="7.3" rx="1.2" stroke="currentColor" stroke-width="1.25"/><path d="M9.5 2.8H4.1A1.3 1.3 0 0 0 2.8 4.1V9.5" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg></button></div><div class="shell-meta"><span class="shell-meta__primary"><span class="pill pill--muted shell-trigger">${esc(e.trigger)}</span>${repoBtn}${task}</span><span class="shell-meta__secondary"><span class="mono shell-ts" title="${esc(e.ts)}">${esc(rel)}</span><span class="mono shell-duration" title="pid ${esc(String(e.pid))} · ${esc(e.ts)}">${e.durationMs}ms</span></span></div><div class="mono shell-cwd" title="${esc(e.cwd || '')}">${esc(e.cwd || '')}</div></div>`;
}

export async function refreshShellLog() {
	const box = document.getElementById('shell-rows');
	const count = document.getElementById('shell-count');
	const live = document.getElementById('shell-live');
	if (!box) return;
	const repo = document.getElementById('shell-repo')?.value.trim() || '';
	const cmd = document.getElementById('shell-cmd')?.value || '';
	const q = document.getElementById('shell-q')?.value.trim() || '';
	const failedOnly =
		document.getElementById('shell-failed-only')?.checked || false;
	try {
		localStorage.setItem(
			'grom:shellFilters',
			JSON.stringify({ repo, cmd, q, failedOnly }),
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
		let entries = j.entries || [];
		// client-side failed filter (keeps server fast + triages red rows)
		if (failedOnly)
			entries = entries.filter(
				(e) => (e.exit != null && e.exit !== 0) || !!e.signal,
			);
		// sort failed first within current page, stable by recency (entries already newest first)
		let hasMixedFails = false;
		if (entries.length && !failedOnly) {
			const fails = entries.filter(
				(e) => (e.exit != null && e.exit !== 0) || !!e.signal,
			);
			const rest = entries.filter(
				(e) => !((e.exit != null && e.exit !== 0) || !!e.signal),
			);
			hasMixedFails = fails.length > 0 && rest.length > 0;
			if (hasMixedFails) entries = [...fails, ...rest];
		}
		const failsCount = entries.filter(
			(e) => (e.exit != null && e.exit !== 0) || !!e.signal,
		).length;
		const totalLabel = j.total != null ? ` · ${j.total} matching` : '';
		const filteredNote =
			failedOnly && j.total != null ? ` · failed filter` : '';
		if (count) {
			const base = `${entries.length} shown${totalLabel}${filteredNote}`;
			if (hasMixedFails) {
				count.textContent = '';
				count.append(document.createTextNode(`${base} · `));
				const note = document.createElement('span');
				note.className = 'pill pill--muted shell-count__note';
				note.textContent = 'fails first';
				note.title =
					'Failures sorted first — newest failed on top, then newest passed';
				count.append(note);
				count.dataset.sort = 'fails-first';
			} else {
				count.textContent = base;
				count.title = '';
				count.removeAttribute('title');
				count.dataset.sort = failedOnly ? 'failed-only' : 'recent';
			}
		}
		if (live) {
			live.classList.remove('is-error');
			if (_paused) {
				live.classList.add('is-paused');
				live.querySelector('.shell-live__text').textContent = 'paused';
				live.title = 'polling paused — tab hidden or left shell view';
			} else {
				live.classList.remove('is-paused');
				live.querySelector('.shell-live__text').textContent = 'live';
				live.title = `updated ${new Date().toLocaleTimeString()}`;
			}
		}
		updateShellClearVisibility();
		// disable Copy failed when zero fails
		const copyFailedBtn = document.getElementById('shell-copy-failed');
		if (copyFailedBtn) {
			const hasFails = failsCount > 0;
			copyFailedBtn.disabled = !hasFails;
			copyFailedBtn.setAttribute('aria-disabled', String(!hasFails));
			copyFailedBtn.title = hasFails
				? `Copy ${failsCount} failed command${failsCount === 1 ? '' : 's'}`
				: 'No failed rows';
		}
		if (!entries.length) {
			const hasFilters = !!(failedOnly || q || repo || cmd);
			const emptyMsg = failedOnly
				? 'No failed entries match filters — try clearing failed only.'
				: q || repo || cmd
					? 'No entries match filters — try clearing search.'
					: 'No shell audit entries yet — run any grom command.';
			const clearBtn = hasFilters
				? ` <button class="shell-clear shell-clear--inline" type="button" data-clear-filters>Clear filters</button>`
				: '';
			box.innerHTML = `<div class="meta">${esc(emptyMsg)}${clearBtn}</div>`;
			_prevTopKey = null;
			return;
		}
		const newTopKey = entries[0] ? topKey(entries[0]) : null;
		const isNewTop = newTopKey && _prevTopKey && newTopKey !== _prevTopKey;
		_prevTopKey = newTopKey;
		box.innerHTML = entries
			.slice(0, 500)
			.map((e, i) => rowHtml(e, isNewTop && i === 0))
			.join('');
		// preserve scroll if same filter set didn't change top
		if (!isNewTop && prevScroll) box.scrollTop = prevScroll;
		if (focusKey) {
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
	} catch (e) {
		if (e && e.name === 'AbortError') return;
		if (count) count.textContent = 'failed to load';
		if (live) {
			live.classList.add('is-error');
			live.classList.remove('is-paused');
			live.querySelector('.shell-live__text').textContent = 'error';
			live.title = 'failed to load';
		}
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
			if (el) el.value = f.cmd;
		}
		if (f.q != null) {
			const el = document.getElementById('shell-q');
			if (el) el.value = f.q;
		}
		if (f.failedOnly != null) {
			const el = document.getElementById('shell-failed-only');
			if (el) el.checked = !!f.failedOnly;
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
		// Esc outside inputs clears filters; inside inputs also clears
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
	document
		.getElementById('shell-copy-failed')
		?.addEventListener('click', async () => {
			const box = document.getElementById('shell-rows');
			if (!box) return;
			const rows = box.querySelectorAll('.shell-row.is-fail .shell-cmd');
			const lines = [...rows]
				.map((n) => n.textContent.trim())
				.filter(Boolean);
			if (!lines.length) {
				showToast('No failed rows');
				return;
			}
			const text = lines.join('\n');
			try {
				await navigator.clipboard.writeText(text);
			} catch {}
			showToast(`Copied ${lines.length} failed`);
			const btn = document.getElementById('shell-copy-failed');
			if (btn) {
				const prev = btn.textContent;
				btn.textContent = 'Copied';
				setTimeout(() => {
					btn.textContent = prev;
				}, 1200);
			}
		});
	// live pause toggle
	document.getElementById('shell-live')?.addEventListener('click', () => {
		_paused = !_paused;
		const live = document.getElementById('shell-live');
		if (live) {
			live.classList.toggle('is-paused', _paused);
			live.querySelector('.shell-live__text').textContent = _paused
				? 'paused'
				: 'live';
			live.title = _paused
				? 'polling paused — click to resume'
				: 'polling live — click to pause';
		}
		showToast(_paused ? 'Paused polling' : 'Resumed polling');
		if (!_paused) refreshShellLog();
	});
	// delegated: filter by repo pill + copy per row + empty clear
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
				try {
					await navigator.clipboard.writeText(v);
				} catch {}
				showToast('Copied');
				if (!copyBtn.querySelector('svg')) {
					const prev = copyBtn.textContent;
					copyBtn.textContent = 'Copied';
					setTimeout(() => {
						copyBtn.textContent = prev;
					}, 1200);
				} else {
					const prevLabel = copyBtn.getAttribute('aria-label') || '';
					const prevTitle = copyBtn.getAttribute('title') || '';
					copyBtn.setAttribute('aria-label', 'Copied');
					copyBtn.setAttribute('title', 'Copied');
					setTimeout(() => {
						copyBtn.setAttribute('aria-label', prevLabel);
						copyBtn.setAttribute('title', prevTitle);
					}, 1200);
				}
			}
		});
	// debounce text inputs, immediate on change/select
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
	document.addEventListener('keydown', onShellKeydown);
	refreshShellLog();
	if (_pollTimer) {
		clearInterval(_pollTimer);
		_pollTimer = null;
	}
	_pollTimer = setInterval(() => {
		if (_paused) return;
		if (S.configSection !== 'shell') {
			const live = document.getElementById('shell-live');
			if (live) {
				live.classList.add('is-paused');
				live.querySelector('.shell-live__text').textContent = 'paused';
				live.title = 'polling paused — left shell view';
			}
			return;
		}
		if (document.visibilityState === 'hidden') {
			const live = document.getElementById('shell-live');
			if (live) {
				live.classList.add('is-paused');
				live.querySelector('.shell-live__text').textContent = 'paused';
				live.title = 'polling paused — tab hidden';
			}
			return;
		}
		const live = document.getElementById('shell-live');
		if (live) {
			live.classList.remove('is-paused', 'is-error');
			live.querySelector('.shell-live__text').textContent = 'live';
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
