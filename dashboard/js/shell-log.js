// shell-log.js — Shell audit log pane (GROM-55): read-only, filters + 5s poll.
import { S } from './state.js';
import { esc } from './utils.js';

let _pollTimer = null;

export function cfgShellHtml() {
	return `<div class="config-section-head"><h2>Shell log</h2><div class="meta">Every shell grom spawns — redacted, newest first. Last 500 by default.</div></div>
<div class="config-card"><div class="config__grid--2col"><div><label class="config-label">repo contains</label><input id="shell-repo" class="config-input" placeholder="owner/repo"></div><div><label class="config-label">cmd is</label><select id="shell-cmd" class="config-input"><option value="">all</option><option value="git">git</option><option value="gh">gh</option><option value="glab">glab</option><option value="bb">bb</option><option value="ssh">ssh</option><option value="bash">bash</option><option value="opencode">opencode</option></select></div></div>
<div class="repo__section--spaced"><label class="config-label">search args/cwd</label><input id="shell-q" class="config-input" placeholder="e.g. merge-tree or /tmp/worktree"></div>
<div class="meta repo__section--spaced"><span id="shell-count">loading…</span> <button class="btn btn--slim" id="shell-refresh" type="button">Refresh</button></div>
<div id="shell-rows"><div class="meta">loading…</div></div></div>`;
}

function rowHtml(e) {
	const args = Array.isArray(e.args) ? e.args.map(esc).join(' ') : '';
	const repo = e.repo ? `<span class="mono">${esc(e.repo)}</span> ` : '';
	const task = e.taskId
		? ` <span class="meta">task=${esc(String(e.taskId)).slice(0, 8)}</span>`
		: '';
	const exit = e.exit == null ? '-' : String(e.exit);
	const sig = e.signal ? '/' + esc(e.signal) : '';
	return `<div class="shell-row"><div class="mono shell-cmd">${esc(e.cmd)} ${args}</div><div class="meta shell-meta">${esc(e.ts)} · ${esc(e.trigger)}${repo ? ' · ' + repo : ''}${task} · ${e.durationMs}ms · exit=${esc(exit)}${sig} · pid=${e.pid}</div><div class="meta shell-cwd">${esc(e.cwd || '')}</div></div>`;
}

export async function refreshShellLog() {
	const box = document.getElementById('shell-rows');
	const count = document.getElementById('shell-count');
	if (!box) return;
	const repo = document.getElementById('shell-repo')?.value.trim() || '';
	const cmd = document.getElementById('shell-cmd')?.value || '';
	const q = document.getElementById('shell-q')?.value.trim() || '';
	const p = new URLSearchParams({ limit: '500' });
	if (repo) p.set('repo', repo);
	if (cmd) p.set('cmd', cmd);
	if (q) p.set('q', q);
	try {
		const r = await fetch('/api/shell-log?' + p.toString());
		const j = await r.json();
		const entries = j.entries || [];
		if (count)
			count.textContent = `${entries.length} shown${j.total != null ? ` · ${j.total} matching` : ''}`;
		if (!entries.length) {
			box.innerHTML =
				'<div class="meta">No shell audit entries yet — run any grom command.</div>';
			return;
		}
		box.innerHTML = entries.slice(0, 500).map(rowHtml).join('');
	} catch (e) {
		if (count) count.textContent = 'failed to load';
		box.innerHTML = `<div class="meta">Failed to load: ${esc(e.message)}</div>`;
	}
}

export function wireShellLog() {
	document
		.getElementById('shell-refresh')
		?.addEventListener('click', refreshShellLog);
	for (const id of ['shell-repo', 'shell-cmd', 'shell-q']) {
		document.getElementById(id)?.addEventListener('input', () => {
			refreshShellLog();
		});
		document.getElementById(id)?.addEventListener('change', () => {
			refreshShellLog();
		});
	}
	refreshShellLog();
	if (_pollTimer) {
		clearInterval(_pollTimer);
		_pollTimer = null;
	}
	_pollTimer = setInterval(() => {
		if (S.configSection !== 'shell') return;
		if (document.visibilityState === 'hidden') return;
		refreshShellLog();
	}, 5000);
}

export function stopShellPoll() {
	if (_pollTimer) {
		clearInterval(_pollTimer);
		_pollTimer = null;
	}
}
