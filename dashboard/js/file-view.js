// file-view.js — full-page source view for `path:line` links (evidence,
// bug/PR bodies). Syntax highlight via vendored twinkleplop (dynamic import
// per extension, queue pays nothing); editor launch via POST /api/open-in-editor.
import { S, $app } from './state.js';
import { icon } from './icons.js';
import { esc, getRepoScmHost, scmLabel, scmRepoUrl } from './utils.js';
import { pushUrl } from './router.js';
import { render } from './app.js';
import { updateChrome, showToast } from './chrome.js';
import { scheduleDockUpdate } from './bottom-dock.js';
import { skeletonFor } from './skeleton.js';
import { emptyState, errorState } from './empty-state.js';
import { ensureView, clone, fragFromHtml, isViewReady } from './template.js';
import { armCopyFeedback, copyWithFeedback } from './copy-feedback.js';
import { specForPhp } from './highlight.js';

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

// @twinkleplop/php does not exist on npm — php-family sources are routed
// by content (see specForPhp in highlight.js): pure PHP highlights under
// the javascript grammar, mixed HTML+PHP templates under html.
const LANG_BY_EXT = {
	js: 'javascript',
	mjs: 'javascript',
	cjs: 'javascript',
	ts: 'typescript',
	tsx: 'typescript',
	html: 'html',
	htm: 'html',
	css: 'css',
	scss: 'css',
	less: 'css',
	json: 'json',
	md: 'markdown',
	markdown: 'markdown',
	py: 'python',
};
const PHP_EXTS = new Set(['php', 'phtml', 'inc']);

function langSpecFor(file, content) {
	const ext = String(file || '')
		.split('.')
		.pop()
		.toLowerCase();
	if (PHP_EXTS.has(ext)) return `@twinkleplop/${specForPhp(content)}`;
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
	const spec = langSpecFor(file, content);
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

function _shortId(id, n = 16) {
	const s = String(id || '');
	return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function fileBackLabel() {
	const v = S.fileReturnTo?.view;
	if (v === 'bug')
		return `← Bug ${esc(_shortId(S.fileReturnTo?.selectedBugId))}`;
	if (v === 'pr') return `← PR #${esc(S.fileReturnTo?.selectedPR ?? '?')}`;
	if (v === 'repo') {
		const repo = String(S.fileReturnTo?.selectedRepo || '');
		return `← ${esc(repo.split('/').pop() || repo || 'Repo')}`;
	}
	if (v === 'file') {
		const p = String(S.fileReturnTo?.filePath || '');
		return `← ${esc(p.split('/').pop() || 'File')}`;
	}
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
		S.selectedBugRepo = rt.selectedBugRepo || null;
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

// imported once via app.js — one listener per menu, guarded by view
document.addEventListener('grom:theme', () => {
	if (S.view === 'file') syncDark();
});
const _closeFileMenu = (menuId, btnId) => {
	const menu = document.getElementById(menuId);
	if (!menu || menu.classList.contains('is-hidden')) return;
	menu.classList.add('is-hidden');
	menu.classList.remove('is-open');
	document.getElementById(btnId)?.setAttribute('aria-expanded', 'false');
};
document.addEventListener('click', (e) => {
	if (!e.target.closest || !e.target.closest('#editorGroup')) {
		_closeFileMenu('editorMenu', 'editorArrow');
	}
	if (!e.target.closest || !e.target.closest('#fileMoreGroup')) {
		_closeFileMenu('fileMoreMenu', 'fileMoreBtn');
	}
});

export async function renderFile() {
	const repo = S.selectedRepo;
	const file = S.filePath;
	const line = S.fileLine;
	syncDark();
	if (!repo || !file) {
		$app.innerHTML =
			`<div class="file-view__topbar"><button class="btn" id="backBtn">${fileBackLabel()}</button></div>` +
			emptyState({
				icon: 'file',
				title: 'No file selected',
				sub: 'Open a path:line link from a bug or PR.',
			});
		document.getElementById('backBtn').addEventListener('click', () => {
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
	if (!isViewReady('file')) {
		try {
			await ensureView('file');
		} catch (e) {
			try {
				console.warn('[file] view load failed', e);
			} catch {}
			if (myGen !== fileGen || S.view !== 'file') return;
			showToast(
				`File view failed to load (${e?.message || 'unknown error'})`,
				3500,
			);
			return;
		}
		if (myGen !== fileGen || S.view !== 'file') return;
	}
	const viewFrag = clone('file-view');
	{
		const backBtn = viewFrag.querySelector('#backBtn');
		backBtn.replaceChildren(fragFromHtml(fileBackLabel()));
		backBtn.setAttribute(
			'aria-label',
			'Back to ' + backBtn.textContent.replace(/^←\s*/, ''),
		);
	}
	viewFrag.querySelector('[data-bind="repoName"]').textContent = repo;
	viewFrag.querySelector('[data-bind="filePath"]').textContent = file;
	{
		const chip = viewFrag.querySelector('[data-bind="lineChip"]');
		if (line)
			chip.replaceChildren(
				fragFromHtml(
					`<button type="button" class="file-view__line-chip" id="fileLineChip" title="Scroll to line ${line}" aria-label="Go to line ${line}">L${line}</button>`,
				),
			);
		else chip.remove();
	}
	{
		const primary = viewFrag.querySelector('[data-bind="editorPrimary"]');
		primary.textContent = `Open in ${editorLabel}`;
		primary.title = `Open this file at line ${line || 1} in your editor`;
	}
	viewFrag
		.querySelector('[data-bind="editorMenu"]')
		.replaceChildren(
			fragFromHtml(
				EDITORS.map(
					(e) =>
						`<button role="menuitem" data-editor="${e.id}">${esc(e.label)} — ${esc(e.hint || e.cli)}</button>`,
				).join(''),
			),
		);
	viewFrag.querySelector('#fileWrapToggle').checked = !wrapNowrap;
	viewFrag
		.querySelector('[data-bind="content"]')
		.classList.toggle('is-nowrap', wrapNowrap);
	viewFrag
		.querySelector('[data-bind="loadingWrap"]')
		.setAttribute('aria-label', `Loading ${file}`);
	viewFrag.querySelector('[data-bind="loadingFile"]').textContent = file;
	$app.replaceChildren(viewFrag);
	scheduleDockUpdate();
	// fetched payload lands here; static copy buttons read it through a
	// load guard instead of binding after the fetch (no dead clicks).
	let data = null;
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
	document
		.getElementById('fileLineChip')
		?.addEventListener('click', () => scrollToFileLine());
	document.getElementById('backBtn').addEventListener('click', () => {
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
		if (show) {
			// one disclosure at a time — opening here stands down the other
			_closeFileMenu('fileMoreMenu', 'fileMoreBtn');
			_flipMenu(menu);
			_focusFirstItem('editorMenu');
		}
	};
	const _toggleFileMoreMenu = (force) => {
		const menu = document.getElementById('fileMoreMenu');
		const btn = document.getElementById('fileMoreBtn');
		if (!menu || !btn) return;
		const show =
			force !== undefined ? force : menu.classList.contains('is-hidden');
		menu.classList.toggle('is-hidden', !show);
		menu.classList.toggle('is-open', show);
		btn.setAttribute('aria-expanded', show ? 'true' : 'false');
		if (show) {
			// one disclosure at a time — opening here stands down the other
			_closeFileMenu('editorMenu', 'editorArrow');
			_flipMenu(menu);
			_focusFirstItem('fileMoreMenu');
		}
	};
	// flip against the viewport when the open menu would stick out —
	// right-aligned menus pin above the anchor near the fold; class only,
	// no inline styles (same contract as the bug/PR sort menus).
	const _flipMenu = (menu) => {
		menu.classList.toggle('is-above', false);
		let r = menu.getBoundingClientRect();
		menu.classList.toggle('is-flip', r.left < 4);
		r = menu.getBoundingClientRect();
		menu.classList.toggle(
			'is-above',
			r.bottom > window.innerHeight - 4 && r.top > r.height + 8,
		);
	};
	// menu keyboard contract: arrows move, Esc closes and returns focus.
	// opening moves focus into the menu so the contract is reachable.
	const _focusFirstItem = (menuId) => {
		document
			.getElementById(menuId)
			?.querySelector(
				'button[role="menuitem"], a[role="menuitem"], .menu-check input[type="checkbox"]',
			)
			?.focus();
	};
	const _wireMenuKeys = (menuId, btnId, toggle) => {
		document.getElementById(menuId)?.addEventListener('keydown', (e) => {
			const menu = document.getElementById(menuId);
			if (!menu || menu.classList.contains('is-hidden')) return;
			const items = [
				...menu.querySelectorAll(
					'button[role="menuitem"], a[role="menuitem"], .menu-check input[type="checkbox"]',
				),
			].filter((el) => !el.disabled);
			const i = items.indexOf(document.activeElement);
			if (e.key === 'Escape') {
				e.stopPropagation();
				toggle(false);
				document.getElementById(btnId)?.focus();
			} else if (e.key === 'ArrowDown') {
				e.preventDefault();
				(items[i + 1] || items[0])?.focus();
			} else if (e.key === 'ArrowUp') {
				e.preventDefault();
				(items[i - 1] || items[items.length - 1])?.focus();
			}
		});
		document.getElementById(btnId)?.addEventListener('keydown', (e) => {
			const menu = document.getElementById(menuId);
			if (
				e.key === 'Escape' &&
				menu &&
				!menu.classList.contains('is-hidden')
			) {
				e.stopPropagation();
				toggle(false);
			}
		});
	};
	// Tab-away dismisses: an open menu that no longer holds focus (and
	// isn't returning to its trigger) stands down instead of lingering
	// for screen-reader rotors. async — focus lands after focusout fires.
	const _wireMenuFocusOut = (menuId, btnId, toggle) => {
		document.getElementById(menuId)?.addEventListener('focusout', () => {
			setTimeout(() => {
				const menu = document.getElementById(menuId);
				if (!menu || menu.classList.contains('is-hidden')) return;
				const t = document.getElementById(btnId);
				if (
					menu.contains(document.activeElement) ||
					document.activeElement === t
				)
					return;
				toggle(false);
			}, 0);
		});
	};
	_wireMenuFocusOut('editorMenu', 'editorArrow', _toggleEditorMenu);
	_wireMenuFocusOut('fileMoreMenu', 'fileMoreBtn', _toggleFileMoreMenu);
	_wireMenuKeys('editorMenu', 'editorArrow', _toggleEditorMenu);
	_wireMenuKeys('fileMoreMenu', 'fileMoreBtn', _toggleFileMoreMenu);
	document.getElementById('editorArrow').addEventListener('click', (e) => {
		e.stopPropagation();
		_toggleEditorMenu();
	});
	document.getElementById('fileMoreBtn').addEventListener('click', (e) => {
		e.stopPropagation();
		_toggleFileMoreMenu();
	});
	const fileCopyPathBtn = document.getElementById('fileCopyPath');
	const fileCopyCmdBtn = document.getElementById('fileCopyCmd');
	armCopyFeedback(fileCopyPathBtn);
	armCopyFeedback(fileCopyCmdBtn);
	fileCopyPathBtn.addEventListener('click', async () => {
		_toggleFileMoreMenu(false);
		if (!data) {
			showToast('Still loading — try again in a moment', 2500);
			return;
		}
		const ok = await copyWithFeedback(fileCopyPathBtn, data.path || file);
		if (ok) showToast('Path copied ✓');
		else showToast('Copy failed', 2500);
	});
	fileCopyCmdBtn.addEventListener('click', async () => {
		_toggleFileMoreMenu(false);
		if (!data) {
			showToast('Still loading — try again in a moment', 2500);
			return;
		}
		let id = 'vscode';
		try {
			id = localStorage.getItem(EDITOR_KEY) || 'vscode';
		} catch {}
		const ed = EDITORS.find((e) => e.id === id) || EDITORS[0];
		const cli = ed.cli || ed.hint;
		const abs = data.root
			? `${data.root}/${data.path || file}`
			: data.path || file;
		const ok = await copyWithFeedback(
			fileCopyCmdBtn,
			`${cli} "${abs}:${fileTargetLine || 1}"`,
		);
		if (ok) showToast('Command copied ✓');
		else showToast('Copy failed', 2500);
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
			const ghLink = `<a class="btn" href="${esc(repoUrl)}" target="_blank" rel="noopener">View repo ${icon('external', { size: 12 })}</a>`;
			const ghMenuLink = `<a role="menuitem" href="${esc(repoUrl)}" target="_blank" rel="noopener">View repo ${icon('external', { size: 12 })}</a>`;
			const note =
				code === 'NO_CHECKOUT'
					? `No local checkout of ${repo} on the server — file view needs one.`
					: code === 'BINARY'
						? `${file} is binary — no text preview.`
						: `File not found: ${file}`;
			document.getElementById('fileContent').innerHTML = emptyState({
				icon: code === 'BINARY' ? 'file' : 'warning',
				title: note,
				actionHtml: ghLink,
				compact: true,
			});
			document.getElementById('fileGithubWrap').innerHTML = ghMenuLink;
			updateChrome();
			return;
		}
	} catch {
		if (myGen !== fileGen || S.view !== 'file') return;
		document.getElementById('fileContent').innerHTML = errorState({
			title: `Failed to load ${file} — server unreachable`,
			retryId: 'fileRetryBtn',
		});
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
	// host blob link for the served revision — only when the file is on
	// the default branch, else blob/<branch> 404s (uncommitted worktree
	// files) and the repo root is the honest fallback
	try {
		const { scm, host } = getRepoScmHost(repo);
		const base = scmRepoUrl(repo, scm, host);
		const onBranch = data.onDefaultBranch !== false && data.defaultBranch;
		const blob = onBranch
			? `${base}/blob/${encodeURIComponent(data.defaultBranch)}/${(data.path || file).split('/').map(encodeURIComponent).join('/')}${target ? `#L${target}` : ''}`
			: base;
		const hostName = scmLabel(scm);
		const label = onBranch
			? `View on ${hostName} ${icon('external', { size: 12 })}`
			: `View repo on ${hostName} ${icon('external', { size: 12 })}`;
		const title = onBranch
			? ''
			: ` title="${esc(`${data.path || file} isn't on ${data.defaultBranch || 'the default branch'} yet`)}"`;
		document.getElementById('fileGithubWrap').innerHTML =
			`<a role="menuitem" href="${esc(blob)}" target="_blank" rel="noopener"${title}>${label}</a>`;
	} catch {}
	updateChrome();
}
