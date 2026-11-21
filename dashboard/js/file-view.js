// file-view.js — full-page source view for `path:line` links (evidence,
// bug/PR bodies). Syntax highlight via vendored twinkleplop (dynamic import
// per extension, queue pays nothing); editor launch via POST /api/open-in-editor.
import { S, $app } from './state.js';
import { esc, getRepoScmHost, scmRepoUrl } from './utils.js';
import { pushUrl } from './router.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import { scheduleDockUpdate } from './bottom-dock.js';

let fileGen = 0;
let fileTargetLine = null;
// Active render key (repo/path/line). Overview loads re-render the current
// view on every boot cascade and 60s tick — without this the file fetch
// restarts and scroll resets each time. Same key = already showing/loading,
// skip. Retry clears it explicitly.
let fileActiveKey = null;

function scrollToFileLine(target) {
	const line = target ?? fileTargetLine;
	if (!line) return;
	const rows = document.querySelectorAll('#fileContent .l');
	if (rows[line - 1])
		rows[line - 1].scrollIntoView({ block: 'center', inline: 'nearest' });
}

const EDITORS = [
	{ id: 'vscode', label: 'VS Code', cli: 'code -g' },
	{ id: 'cursor', label: 'Cursor', hint: 'cursor -g' },
	{ id: 'zed', label: 'Zed', hint: 'zed' },
	{ id: 'sublime', label: 'Sublime', hint: 'subl' },
	{ id: 'webstorm', label: 'WebStorm', hint: 'webstorm' },
];
const EDITOR_KEY = 'grom:editor';
const WRAP_KEY = 'grom:fileWrap';

// @twinkleplop/php does not exist on npm — php sources render with the html
// highlighter as a best-effort fallback.
const LANG_BY_EXT = {
	js: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	ts: 'typescript',
	tsx: 'typescript',
	html: 'html',
	htm: 'html',
	php: 'html',
	phtml: 'html',
	inc: 'html',
	css: 'css',
	scss: 'css',
	less: 'css',
	json: 'json',
	md: 'markdown',
	markdown: 'markdown',
	py: 'python',
};

function langSpecFor(file) {
	const ext = String(file || '')
		.split('.')
		.pop()
		.toLowerCase();
	const lang = LANG_BY_EXT[ext];
	return lang ? `@twinkleplop/${lang}` : null;
}

function plainRows(content, line) {
	return esc(content)
		.split('\n')
		.map((l, i) => {
			const n = i + 1;
			return `<span class="l${n === line ? ' is-highlight' : ''}"><span class="ln">${n}</span><span class="file-code">${l === '' ? ' ' : l}</span></span>`;
		})
		.join('');
}

// twinkleplop emits flat rows: .ln + bare tokens/text. Group everything
// after .ln into .file-code so rows are true flex rows like .diff-line
// (locked gutter + code box); otherwise the browser may break right after
// the atomic .ln and orphan the number on its own row.
function wrapCodeRows(container) {
	for (const row of container.querySelectorAll('.l')) {
		if (row.querySelector(':scope > .file-code')) continue;
		const ln = row.querySelector(':scope > .ln');
		if (!ln) continue;
		const wrap = document.createElement('span');
		wrap.className = 'file-code';
		let n = ln.nextSibling;
		while (n) {
			const nx = n.nextSibling;
			wrap.appendChild(n);
			n = nx;
		}
		row.appendChild(wrap);
	}
}

async function highlight(content, file, line) {
	const plain = () =>
		`<pre class="twinkleplop is-plain"><code>${plainRows(content, line)}</code></pre>`;
	const spec = langSpecFor(file);
	// unknown extension: plain text by design, not an error
	if (!spec) return { html: plain(), error: null };
	try {
		const mod = await import(/* @vite-ignore */ spec);
		if (!mod || typeof mod.language !== 'function')
			throw new Error(`no language in ${spec}`);
		const hl = mod.language();
		return {
			html: hl(content, {
				line_numbers: true,
				overlays: line ? [{ line, class: 'is-highlight' }] : [],
			}),
			error: null,
		};
	} catch (e) {
		// missing vendor chunk, old browser, huge file — surface it instead
		// of silently falling back (a 404 here once cost us highlighting)
		return { html: plain(), error: e?.message || String(e) };
	}
}

function fileBackLabel() {
	const v = S.fileReturnTo?.view;
	if (v === 'bug') return '← Bug';
	if (v === 'pr') return '← PR';
	if (v === 'repo') return '← Repo';
	if (v === 'file') return '← File';
	return '← Queue';
}

function goFileBack() {
	const rt = S.fileReturnTo;
	if (
		rt &&
		(rt.view === 'queue' ||
			rt.view === 'repo' ||
			(rt.view === 'bug' && rt.selectedBugId) ||
			(rt.view === 'pr' && rt.selectedRepo && rt.selectedPR) ||
			(rt.view === 'file' && rt.filePath))
	) {
		S.view = rt.view;
		S.selectedRepo = rt.selectedRepo || null;
		S.selectedPR = rt.selectedPR || null;
		S.selectedBugId = rt.selectedBugId || null;
		S.filePath = rt.filePath || null;
		S.fileLine = rt.fileLine ?? null;
		pushUrl();
		render();
		return;
	}
	S.view = 'queue';
	pushUrl();
	render();
}

function syncDark() {
	try {
		document.documentElement.classList.toggle(
			'dark',
			document.documentElement.dataset.theme === 'dark',
		);
	} catch {}
}

// imported once via app.js — one listener, guarded by view
document.addEventListener('grom:theme', () => {
	if (S.view === 'file') syncDark();
});
document.addEventListener('click', (e) => {
	const menu = document.getElementById('editorMenu');
	if (!menu || menu.classList.contains('is-hidden')) return;
	if (!e.target.closest || !e.target.closest('#editorGroup')) {
		menu.classList.add('is-hidden');
		menu.classList.remove('is-open');
		document
			.getElementById('editorArrow')
			?.setAttribute('aria-expanded', 'false');
	}
});

export async function renderFile() {
	const repo = S.selectedRepo;
	const file = S.filePath;
	const line = S.fileLine;
	syncDark();
	if (!repo || !file) {
		$app.innerHTML = `<div class="file-view__topbar"><button class="btn" id="fileBackBtn">${fileBackLabel()}</button></div><div class="card"><div class="card-b">No file selected — open a <span class="mono">path:line</span> link from a bug or PR.</div></div>`;
		document.getElementById('fileBackBtn').addEventListener('click', () => {
			goFileBack();
		});
		updateChrome();
		return;
	}
	const fileKey = `${repo}\n${file}\n${line ?? ''}`;
	if (fileKey === fileActiveKey) return;
	fileActiveKey = fileKey;
	const myGen = ++fileGen;
	fileTargetLine = null;
	let editorId = 'vscode';
	try {
		editorId = localStorage.getItem(EDITOR_KEY) || 'vscode';
	} catch {}
	if (!EDITORS.some((e) => e.id === editorId)) editorId = 'vscode';
	const editorLabel =
		EDITORS.find((e) => e.id === editorId)?.label || 'VS Code';
	let wrapNowrap = false;
	try {
		wrapNowrap = localStorage.getItem(WRAP_KEY) === 'nowrap';
	} catch {}
	$app.innerHTML =
		`<div class="file-view__topbar"><button class="btn" id="fileBackBtn">${fileBackLabel()}</button><button class="btn" id="fileRepoBtn"><span class="bug-detail__repo-dot"></span><span class="bug-detail__repo-name">${esc(repo)}</span></button></div>` +
		`<div class="file-view__card"><div class="file-view__card-head"><div class="file-view__title"><span class="mono file-view__path">${esc(file)}</span>${line ? `<span class="badge st-in_review file-view__line-chip" id="fileLineChip" role="button" tabindex="0" title="Scroll to line ${line}">L${line}</span>` : ''}</div>` +
		`<div class="file-view__actions"><div class="file-view__wrap-toggle"><span class="filter-label">Wrap</span><label class="switch"><input type="checkbox" id="fileWrapToggle" aria-label="Wrap long lines"${wrapNowrap ? '' : ' checked'}><span class="switch-slider"></span></label></div><div class="btn-group btn-group--split" id="editorGroup"><button class="btn primary" id="editorPrimary" title="Open this file at line ${line || 1} in your editor">Open in ${esc(editorLabel)}</button><button class="btn primary btn--split-arrow" id="editorArrow" aria-haspopup="menu" aria-expanded="false" aria-label="Choose editor"></button><div class="dropdown is-hidden" id="editorMenu" role="menu">${EDITORS.map((e) => `<button role="menuitem" data-editor="${e.id}">${esc(e.label)} — ${esc(e.hint || e.cli)}</button>`).join('')}</div></div><button class="btn" id="fileCopyPath" title="Copy repo-relative path">Copy path</button><button class="btn" id="fileCopyCmd" title="Copy editor CLI command">Copy cmd</button><span id="fileGithubWrap"></span></div></div>` +
		`<div class="file-view__content${wrapNowrap ? ' is-nowrap' : ''}" id="fileContent"><div class="file-view__loading" role="status" aria-label="Loading ${esc(file)}"><div class="file-skel" aria-hidden="true"><span class="file-skel__line"></span><span class="file-skel__line"></span><span class="file-skel__line"></span><span class="file-skel__line"></span></div><div class="file-view__loading-label mono">${esc(file)}</div></div></div></div>`;
	scheduleDockUpdate();
	document
		.getElementById('fileWrapToggle')
		.addEventListener('change', (e) => {
			const nowrap = !e.target.checked;
			try {
				localStorage.setItem(WRAP_KEY, nowrap ? 'nowrap' : 'wrap');
			} catch {}
			document
				.getElementById('fileContent')
				?.classList.toggle('is-nowrap', nowrap);
		});
	const fileLineChip = document.getElementById('fileLineChip');
	if (fileLineChip) {
		fileLineChip.addEventListener('click', () => scrollToFileLine());
		fileLineChip.addEventListener('keydown', (e) => {
			if (e.key === 'Enter' || e.key === ' ') {
				e.preventDefault();
				scrollToFileLine();
			}
		});
	}
	scheduleDockUpdate();
	document.getElementById('fileBackBtn').addEventListener('click', () => {
		goFileBack();
	});
	document.getElementById('fileRepoBtn').addEventListener('click', () => {
		S.view = 'repo';
		pushUrl();
		render();
	});
	const _toggleEditorMenu = (force) => {
		const menu = document.getElementById('editorMenu');
		const arrow = document.getElementById('editorArrow');
		if (!menu || !arrow) return;
		const show =
			force !== undefined ? force : menu.classList.contains('is-hidden');
		menu.classList.toggle('is-hidden', !show);
		menu.classList.toggle('is-open', show);
		arrow.setAttribute('aria-expanded', show ? 'true' : 'false');
	};
	document.getElementById('editorArrow').addEventListener('click', (e) => {
		e.stopPropagation();
		_toggleEditorMenu();
	});
	const launchEditor = async (id) => {
		const primary = document.getElementById('editorPrimary');
		const label = EDITORS.find((e) => e.id === id)?.label || 'editor';
		if (primary) {
			primary.disabled = true;
			primary.innerHTML = '<span class="spinner"></span> Opening…';
		}
		try {
			const r = await fetch('/api/open-in-editor', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({
					repo,
					path: file,
					line: line || 1,
					editor: id,
				}),
			});
			const j = await r.json().catch(() => ({}));
			if (!r.ok) throw new Error(j.error || `open failed (${r.status})`);
			showToast(`Opened in ${label} ✓`);
		} catch (e) {
			showToast(e.message || 'open failed', 4000);
		} finally {
			if (primary && S.view === 'file') {
				primary.disabled = false;
				primary.textContent = `Open in ${label}`;
			}
		}
	};
	document.getElementById('editorPrimary').addEventListener('click', () => {
		let id = 'vscode';
		try {
			id = localStorage.getItem(EDITOR_KEY) || 'vscode';
		} catch {}
		launchEditor(id);
	});
	document.getElementById('editorMenu').addEventListener('click', (e) => {
		const btn = e.target.closest ? e.target.closest('[data-editor]') : null;
		if (!btn) return;
		_toggleEditorMenu(false);
		try {
			localStorage.setItem(EDITOR_KEY, btn.dataset.editor);
		} catch {}
		const label =
			EDITORS.find((x) => x.id === btn.dataset.editor)?.label || 'editor';
		const primary = document.getElementById('editorPrimary');
		if (primary) primary.textContent = `Open in ${label}`;
		launchEditor(btn.dataset.editor);
	});
	let data = null;
	try {
		const r = await fetch(
			`/api/repos/${repo}/file?path=${encodeURIComponent(file)}${line ? `&line=${line}` : ''}`,
		);
		data = await r.json().catch(() => ({}));
		if (!r.ok) {
			const code = data.code || '';
			if (myGen !== fileGen || S.view !== 'file') return;
			const { scm, host } = getRepoScmHost(repo);
			const repoUrl = scmRepoUrl(repo, scm, host);
			const ghLink = `<a class="btn" href="${esc(repoUrl)}" target="_blank" rel="noopener">View repo ↗</a>`;
			const note =
				code === 'NO_CHECKOUT'
					? `No local checkout of ${esc(repo)} on the server — file view needs one.`
					: code === 'BINARY'
						? `${esc(file)} is binary — no text preview.`
						: `File not found: ${esc(file)}`;
			document.getElementById('fileContent').innerHTML =
				`<div class="card"><div class="card-b">${note}</div><div class="card-b">${ghLink}</div></div>`;
			document.getElementById('fileGithubWrap').innerHTML = ghLink;
			updateChrome();
			return;
		}
	} catch {
		if (myGen !== fileGen || S.view !== 'file') return;
		document.getElementById('fileContent').innerHTML =
			`<div class="card"><div class="card-b">Failed to load ${esc(file)} — server unreachable. <button class="btn" id="fileRetryBtn">Retry</button></div></div>`;
		document
			.getElementById('fileRetryBtn')
			?.addEventListener('click', () => {
				fileActiveKey = null;
				renderFile();
			});
		updateChrome();
		return;
	}
	if (myGen !== fileGen || S.view !== 'file') return;
	if (S.view !== 'file' || S.selectedRepo !== repo || S.filePath !== file)
		return;
	const target = data.line || line;
	const { html, error } = await highlight(
		data.truncated
			? data.content + '\n\n… [truncated — file over 500KB]'
			: data.content,
		data.path || file,
		target,
	);
	if (myGen !== fileGen || S.view !== 'file') return;
	if (error) showToast(`Highlight unavailable (${error}) — plain text`, 4000);
	const contentEl = document.getElementById('fileContent');
	contentEl.innerHTML = html;
	wrapCodeRows(contentEl);
	fileTargetLine = target;
	if (target) scrollToFileLine(target);
	else window.scrollTo(0, 0);
	// github blob link for the served revision — only when the file is on
	// the default branch, else blob/<branch> 404s (uncommitted worktree
	// files) and the repo root is the honest fallback
	try {
		const { scm, host } = getRepoScmHost(repo);
		const base = scmRepoUrl(repo, scm, host);
		const onBranch = data.onDefaultBranch !== false && data.defaultBranch;
		const blob = onBranch
			? `${base}/blob/${encodeURIComponent(data.defaultBranch)}/${(data.path || file).split('/').map(encodeURIComponent).join('/')}${target ? `#L${target}` : ''}`
			: base;
		const label = onBranch ? 'View on GitHub ↗' : 'View repo on GitHub ↗';
		const title = onBranch
			? ''
			: ` title="${esc(`${data.path || file} isn't on ${data.defaultBranch || 'the default branch'} yet`)}"`;
		document.getElementById('fileGithubWrap').innerHTML =
			`<a class="btn" href="${esc(blob)}" target="_blank" rel="noopener"${title}>${label}</a>`;
	} catch {}
	document.getElementById('fileCopyPath').addEventListener('click', () => {
		try {
			navigator.clipboard.writeText(data.path || file);
			showToast('Path copied ✓');
		} catch {
			showToast('Copy failed', 2500);
		}
	});
	document.getElementById('fileCopyCmd').addEventListener('click', () => {
		let id = 'vscode';
		try {
			id = localStorage.getItem(EDITOR_KEY) || 'vscode';
		} catch {}
		const ed = EDITORS.find((e) => e.id === id) || EDITORS[0];
		const cli = ed.cli || ed.hint;
		const abs = data.root
			? `${data.root}/${data.path || file}`
			: data.path || file;
		try {
			navigator.clipboard.writeText(`${cli} "${abs}:${target || 1}"`);
			showToast('Command copied ✓');
		} catch {
			showToast('Copy failed', 2500);
		}
	});
	updateChrome();
}
