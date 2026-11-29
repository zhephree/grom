// diff.js — fast single-pass unified-diff renderer (GH #116).
// Pure string builder (no DOM access), runs under node for tests; only
// dependency is the shared pure icon helper.
// Markup matches the old hand-rolled renderDiff/renderDiffLines exactly;
// only the file-block id prefix changed (df-N, deterministic counter).

import { icon } from './icons.js';

const ESC_MAP = {
	'&': '&amp;',
	'<': '&lt;',
	'>': '&gt;',
	'"': '&quot;',
	"'": '&#39;',
};
const ESC_RE = /[&<>"']/g;

export function escDiff(s) {
	return String(s ?? '').replace(ESC_RE, (c) => ESC_MAP[c]);
}

// Files longer than this render the first N lines plus a "show all"
// button. Each diff line is 2-4 DOM nodes with flex layout, so a 10k-line
// lockfile diff used to freeze the tab on innerHTML + layout; the +N/−N
// counts always reflect the full file.
export const MAX_DIFF_LINES_PER_FILE = 500;

// fileId -> full line array for truncated files (cleared per renderDiff so
// a re-render never resurrects bodies for DOM that no longer exists).
const _pendingBodies = new Map();
let _fileSeq = 0;

function fileNameFromHeader(header) {
	const i = header.lastIndexOf(' ');
	const token = i === -1 ? header : header.slice(i + 1);
	return token.startsWith('b/') ? token.slice(2) : token;
}

function lineHtml(line) {
	// The change marker lives in the gutter column, not the text: add shows
	// `— +`, del shows `- —`, context `— —` (GH #116 — the raw +/- prefix
	// used to leak into the text, doubling up as `+-` / `--`).
	const c0 = line.charCodeAt(0);
	if (
		line.startsWith('+++') ||
		line.startsWith('---') ||
		line.startsWith('@@')
	)
		return `<div class="diff-line diff-line--hunk">${escDiff(line)}</div>`;
	if (c0 === 43)
		return `<div class="diff-line diff-line--add"><span class="diff-gutter diff-gutter--blank">—</span><span class="diff-gutter">+</span><span class="diff-text diff-text--add">${escDiff(line.slice(1))}</span></div>`;
	if (c0 === 45)
		return `<div class="diff-line diff-line--del"><span class="diff-gutter">-</span><span class="diff-gutter diff-gutter--blank">—</span><span class="diff-text diff-text--del">${escDiff(line.slice(1))}</span></div>`;
	// Context lines keep the marker column aligned too: strip the single
	// leading space (lines like `\ No newline` have no prefix — keep those).
	const ctx = line.startsWith(' ') ? line.slice(1) : line;
	return `<div class="diff-line"><span class="diff-gutter">—</span><span class="diff-gutter">—</span><span class="diff-text">${escDiff(ctx)}</span></div>`;
}

function renderLines(arr, from, to) {
	const end = to === undefined ? arr.length : to;
	const out = [];
	for (let i = from; i < end; i++) out.push(lineHtml(arr[i]));
	return out.join('');
}

export function renderDiffLines(body) {
	return renderLines(String(body).split('\n'), 0, undefined);
}

export function renderDiff(diffText, conflictedSet, opts = {}) {
	if (typeof diffText !== 'string' || !/\S/.test(diffText))
		return '<div class="pr-detail__diff-empty">No diff.</div>';
	const maxLines = opts.maxLinesPerFile ?? MAX_DIFF_LINES_PER_FILE;
	_pendingBodies.clear();
	// Single split + single linear scan: no per-file re-split, no body
	// copies, no /^.../gm counting passes. A content line can never be
	// mistaken for a boundary: hunk bodies always carry a leading +/-/ /@.
	const lines = diffText.split('\n');
	const files = [];
	let cur = null;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line.startsWith('diff --git ')) {
			cur = {
				name: fileNameFromHeader(line.slice('diff --git '.length)),
				lines: [],
				adds: 0,
				dels: 0,
			};
			files.push(cur);
			continue;
		}
		if (!cur) {
			// Blank preamble before the first header (old code rendered it
			// as a bogus file block) — skip it.
			if (!line.trim()) continue;
			cur = {
				name: fileNameFromHeader(line),
				lines: [],
				adds: 0,
				dels: 0,
			};
			files.push(cur);
			continue;
		}
		cur.lines.push(line);
		const c0 = line.charCodeAt(0);
		if (c0 === 43) {
			if (!line.startsWith('+++')) cur.adds++;
		} else if (c0 === 45) {
			if (!line.startsWith('---')) cur.dels++;
		}
	}
	if (!files.length)
		return `<pre class="pr-detail__diff-plain">${escDiff(diffText.slice(0, 8000))}</pre>`;
	const out = [];
	for (const f of files) {
		const id = 'df-' + ++_fileSeq;
		const isConflicted = !!conflictedSet && conflictedSet.has(f.name);
		const total = f.lines.length;
		let inner;
		let more = '';
		if (total > maxLines) {
			inner = renderLines(f.lines, 0, maxLines);
			_pendingBodies.set(id, f.lines);
			more =
				`<div class="diff-more"><span class="meta">showing first ${maxLines} of ${total} lines</span>` +
				`<button class="btn btn--clear" data-diff-expand="${id}">Show all ${total} lines</button></div>`;
		} else {
			inner = renderLines(f.lines, 0, undefined);
		}
		out.push(
			`<div class="file-block${isConflicted ? ' is-conflicted' : ''}" data-diff-file="${escDiff(f.name)}"><div class="file-block-head is-open" data-toggle="${id}"><div class="queue-controls-actions"><span class="file-glyph${isConflicted ? ' is-warn' : ''}">${isConflicted ? icon('warning') : ''}</span><span class="mono file-name">${escDiff(f.name)}${isConflicted ? ' <span class="mini-flag mini-flag--err">conflicted</span>' : ''}</span><span class="mono file-counts">+${f.adds} −${f.dels}</span></div><span class="mono file-link">View on GitHub</span></div><div id="${id}"><pre class="file-pre">${inner}</pre>${more}</div></div>`,
		);
	}
	return out.join('');
}

// Lightweight single-scan file/add/del counts for the diff header.
// Same classification as the renderer: `+++`/`---` are hunk headers, never
// changes; a `diff --git` marker inside a hunk body can't split files.
export function countDiffStats(diffText) {
	const stats = { files: 0, adds: 0, dels: 0 };
	if (typeof diffText !== 'string' || !/\S/.test(diffText)) return stats;
	const lines = diffText.split('\n');
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (line.startsWith('diff --git ')) {
			stats.files++;
			continue;
		}
		const c0 = line.charCodeAt(0);
		if (c0 === 43) {
			if (!line.startsWith('+++')) stats.adds++;
		} else if (c0 === 45) {
			if (!line.startsWith('---')) stats.dels++;
		}
	}
	return stats;
}

// Full lines HTML for a truncated file (used by the show-all button);
// returns null when the file is unknown or already expanded.
export function expandDiffFile(fileId) {
	const arr = _pendingBodies.get(fileId);
	if (!arr) return null;
	_pendingBodies.delete(fileId);
	return renderLines(arr, 0, undefined);
}

// Patch conflict badges onto an already-rendered diff (two-phase paint:
// the diff renders the moment it arrives; badges follow when /conflicts
// resolves). Mirrors the is-conflicted markup in renderDiff. Returns the
// number of files marked.
export function markConflictedFiles(container, conflictedSet) {
	if (!container || !conflictedSet || !conflictedSet.size) return 0;
	let marked = 0;
	const blocks = container.querySelectorAll('[data-diff-file]');
	for (const block of blocks) {
		const name = block.dataset && block.dataset.diffFile;
		if (!name || !conflictedSet.has(name)) continue;
		if (block.classList.contains('is-conflicted')) continue;
		block.classList.add('is-conflicted');
		const glyph = block.querySelector('.file-glyph');
		if (glyph) {
			glyph.classList.add('is-warn');
			glyph.innerHTML = icon('warning');
		}
		const fileName = block.querySelector('.file-name');
		if (fileName && !fileName.querySelector('.mini-flag')) {
			fileName.insertAdjacentHTML(
				'beforeend',
				' <span class="mini-flag mini-flag--err">conflicted</span>',
			);
		}
		marked++;
	}
	return marked;
}
