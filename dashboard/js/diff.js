// diff.js — fast single-pass unified-diff renderer (GH #116).
// Pure string builder (no DOM access), runs under node for tests.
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

// fileId -> { lines, max, conflicted } for truncated files (cleared per
// renderDiff so a re-render never resurrects bodies for DOM that no longer
// exists). A conflict set arriving after expand is still covered: the late
// patch rescans the live DOM instead of reading this map.
const _pendingBodies = new Map();
let _fileSeq = 0;

// One conflict row builder shared by the render path and the late-patch
// path (markConflictedFiles) so both paint byte-identical rows. nums is
// {old, new} line-number strings ('' when unknown) — the must-not-miss
// rows stay located instead of going blank where numbers matter most.
export function conflictRowHtml(text, nums) {
	const o = (nums && nums.old) || '';
	const n = (nums && nums.new) || '';
	const parts = [];
	if (o) parts.push(`old ${o}`);
	if (n) parts.push(`new ${n}`);
	const where = parts.length ? `, ${parts.join(', ')}` : '';
	return `<div class="diff-line diff-line--conflict"><span class="diff-gutter" aria-hidden="true">!</span><span class="diff-nums" aria-hidden="true"><span class="diff-lno diff-lno--old">${o}</span><span class="diff-lno">${n}</span></span><span class="sr-only">conflict marker${where}: </span><span class="diff-text">${escDiff(text)}</span></div>`;
}

function fileNameFromHeader(header) {
	// quoted paths contain spaces (`diff --git "a/my file.js" "b/my file.js"`)
	// so a last-space split mangles them — match the trailing quoted b/ token.
	const quoted = header.match(/"b\/(.+)"$/);
	if (quoted) return quoted[1];
	const i = header.lastIndexOf(' ');
	const token = i === -1 ? header : header.slice(i + 1);
	return token.startsWith('b/') ? token.slice(2) : token;
}

// @@ -12,7 +12,9 @@ section -> starts + counts + trailing context.
// callers seed line numbers from the starts (count up from start - 1).
// null when malformed — the renderer falls back to the verbatim row.
function parseHunkStart(line) {
	const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/.exec(line);
	if (!m) return null;
	return {
		old: Number(m[1]),
		oldCount: m[2] === undefined ? 1 : Number(m[2]),
		new: Number(m[3]),
		newCount: m[4] === undefined ? 1 : Number(m[4]),
		context: (m[5] || '').trim(),
	};
}

// @@ headers in plain english: "Changed lines 180–186 · describe(...)".
// patch literacy shouldn't be a triage prerequisite — the raw header
// survives in title for those who want it, and the row stays verbatim
// when the header is malformed rather than inventing a range.
function formatHunkPlain(start) {
	const range = (s, c) => (c <= 1 ? `line ${s}` : `lines ${s}–${s + c - 1}`);
	if (start.oldCount === 0 && start.newCount > 0)
		return `New ${range(start.new, start.newCount)}`;
	if (start.newCount === 0 && start.oldCount > 0)
		return `Removed ${range(start.old, start.oldCount)}`;
	if (start.old === start.new && start.oldCount === start.newCount)
		return `Changed ${range(start.new, start.newCount)}`;
	return `Changed ${range(start.new, start.newCount)} (was ${range(start.old, start.oldCount)})`;
}
// Merge-conflict markers only mean something in a file the tracker already
// flagged: an unflagged ` ======= ` content line (markdown rule, fixture)
// must never light up red. Callers gate on the per-file flag.
const CONFLICT_RE = /^(<{7}|={7}|>{7}|\|{7})/;

function lineHtml(line, nums, isConflicted) {
	// Meta rows (`+++`/`---`) are provenance, not landmarks: muted, while
	// `@@` keeps the hunk wash as the true section break.
	if (line.startsWith('+++') || line.startsWith('---'))
		return `<div class="diff-line diff-line--meta">${escDiff(line)}</div>`;
	if (line.startsWith('@@')) {
		const start = parseHunkStart(line);
		if (start && nums) {
			nums.old = start.old - 1;
			nums.new = start.new - 1;
			nums.seen = true;
		}
		// plain english, not patch syntax: the raw header survives in title
		// AND — on conflicted files, where numbers decide the fix — an
		// sr-only copy (title alone is hover-only: keyboard, touch and most
		// SRs never reach it). malformed headers stay verbatim — no
		// invented ranges.
		if (!start)
			return `<div class="diff-line diff-line--hunk">${escDiff(line)}</div>`;
		const plain = escDiff(formatHunkPlain(start));
		const context = start.context ? ` · ${escDiff(start.context)}` : '';
		const raw = isConflicted
			? `<span class="sr-only"> Raw header: ${escDiff(line)}</span>`
			: '';
		return `<div class="diff-line diff-line--hunk" title="${escDiff(line)}">${plain}${context}${raw}</div>`;
	}
	// One marker gutter (`+`/`-`/blank) plus an old/new number pair; both
	// aria-hidden so screen readers hear code, not dash announcements.
	// (GH #116 — the raw +/- prefix used to leak into the text, doubling
	// up as `+-` / `--`.)
	const c0 = line.charCodeAt(0);
	const stripped =
		c0 === 43 || c0 === 45 || line.startsWith(' ') ? line.slice(1) : line;
	if (isConflicted && CONFLICT_RE.test(stripped)) {
		if (nums && nums.seen) {
			if (c0 === 43) nums.new++;
			else if (c0 === 45) nums.old++;
			else {
				nums.old++;
				nums.new++;
			}
		}
		// numbers follow the row's prefix class like ordinary rows: an
		// added marker has no old line, a deleted one no new line.
		const seen = !!(nums && nums.seen);
		return conflictRowHtml(stripped, {
			old: seen && c0 !== 43 ? String(nums.old) : '',
			new: seen && c0 !== 45 ? String(nums.new) : '',
		});
	}
	const num = (v) => (nums && nums.seen ? String(v) : '');
	const sr = (t) => (t ? `<span class="sr-only">${t}: </span>` : '');
	if (c0 === 43) {
		if (nums && nums.seen) nums.new++;
		const label = nums && nums.seen ? `new line ${nums.new}` : '';
		return `<div class="diff-line diff-line--add"><span class="diff-gutter" aria-hidden="true">+</span><span class="diff-nums" aria-hidden="true"><span class="diff-lno diff-lno--old"></span><span class="diff-lno">${num(nums && nums.new)}</span></span>${sr(label)}<span class="diff-text diff-text--add">${escDiff(line.slice(1))}</span></div>`;
	}
	if (c0 === 45) {
		if (nums && nums.seen) nums.old++;
		const label = nums && nums.seen ? `old line ${nums.old}` : '';
		return `<div class="diff-line diff-line--del"><span class="diff-gutter" aria-hidden="true">-</span><span class="diff-nums" aria-hidden="true"><span class="diff-lno diff-lno--old">${num(nums && nums.old)}</span><span class="diff-lno"></span></span>${sr(label)}<span class="diff-text diff-text--del">${escDiff(line.slice(1))}</span></div>`;
	}
	// `\ No newline at end of file` is provenance, not a content line on
	// either side: muted meta row, counters untouched.
	if (line.startsWith('\\'))
		return `<div class="diff-line diff-line--meta">${escDiff(line)}</div>`;
	// Context lines keep the marker column aligned too: strip the single
	// leading space (lines like `\ No newline` have no prefix — keep those).
	const ctx = line.startsWith(' ') ? line.slice(1) : line;
	if (nums && nums.seen) {
		nums.old++;
		nums.new++;
	}
	const clabel = nums && nums.seen ? `old ${nums.old}, new ${nums.new}` : '';
	// shifted ranges read old≠new: flag the row so the phone stylesheet can
	// keep both numbers (the single-slot rule would drop the old side
	// exactly where the shift matters).
	const shifted = !!(nums && nums.seen && nums.old !== nums.new);
	return `<div class="diff-line${shifted ? ' diff-line--shifted' : ''}"><span class="diff-gutter" aria-hidden="true"></span><span class="diff-nums" aria-hidden="true"><span class="diff-lno diff-lno--old">${num(nums && nums.old)}</span><span class="diff-lno">${num(nums && nums.new)}</span></span>${sr(clabel)}<span class="diff-text">${escDiff(ctx)}</span></div>`;
}

function renderLines(arr, from, to, isConflicted) {
	const end = to === undefined ? arr.length : to;
	// line numbers restart at every render (all callers start at the file
	// head or re-render a whole file), seeded by the first @@ header.
	const nums = { old: 0, new: 0, seen: false };
	const out = [];
	for (let i = from; i < end; i++)
		out.push(lineHtml(arr[i], nums, !!isConflicted));
	return out.join('');
}

export function renderDiffLines(body) {
	// no file/hunk context here, so numbers stay blank — honest unknown.
	return renderLines(String(body).split('\n'), 0, undefined, false);
}

export function renderDiff(diffText, conflictedSet, opts = {}) {
	if (typeof diffText !== 'string' || !/\S/.test(diffText))
		return `<div class="empty-state empty-state--compact" role="status"><div class="empty-state__icon">${icon('file', { size: 20 })}</div><div class="empty-state__title">No diff — no file changes in this PR.</div></div>`;
	const maxLines = opts.maxLinesPerFile ?? MAX_DIFF_LINES_PER_FILE;
	_pendingBodies.clear();
	// ids restart per render so a long session never grows df-N unboundedly.
	_fileSeq = 0;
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
	// NOTE: `files` is never empty here — any non-blank input line starts a
	// file block (the preamble skip), and blank-only input returns early
	// above. There is intentionally no plain-text fallback: an unreachable
	// branch with a silent 8000-char slice is worse than none.
	// one-line key above the first file: the ! gutter lives nowhere else.
	// hunk rows explain themselves inline now (plain english, no patch
	// syntax), so the legend doesn't have to teach @@.
	const out = [
		'<div class="diff-legend">line numbers · ! marks a merge conflict</div>',
	];
	for (const f of files) {
		const id = 'df-' + ++_fileSeq;
		const isConflicted = !!conflictedSet && conflictedSet.has(f.name);
		const total = f.lines.length;
		let inner;
		let more = '';
		if (total > maxLines) {
			inner = renderLines(f.lines, 0, maxLines, isConflicted);
			// keep the entry after expanding: collapse re-renders from the
			// same source, and the button swaps instead of vanishing.
			_pendingBodies.set(id, {
				lines: f.lines,
				max: maxLines,
				conflicted: isConflicted,
			});
			more =
				`<div class="diff-more" role="status"><span class="meta" data-diff-count>showing first ${maxLines} of ${total} lines</span>` +
				`<button class="btn btn--clear" data-diff-expand="${id}" data-diff-total="${total}" data-diff-max="${maxLines}" aria-expanded="false">Show all ${total} lines</button></div>`;
		} else {
			inner = renderLines(f.lines, 0, undefined, isConflicted);
		}
		// without a real URL the per-file link is a fake affordance (a span
		// that looks actionable but is not) — omit it instead of faking it.
		// the aria-label names the file: N files render N otherwise identical
		// "View on …" links, indistinguishable in a screen-reader link list.
		// filename first (that's the distinguishing part), icon hidden.
		const filesLink = opts.filesUrl
			? `<a class="mono file-link" href="${escDiff(opts.filesUrl)}" target="_blank" rel="noopener" aria-label="${escDiff(f.name)} — ${escDiff(opts.filesLabel || 'View')}">${escDiff(opts.filesLabel || 'View')} ${icon('external', { size: 12 })}</a>`
			: '';
		// the more-row lives OUTSIDE the #id wrapper: toggling replaces only
		// the <pre>, so the button survives to swap labels instead of
		// deleting itself with the truncated body.
		// the head toggle is a native button (Enter/Space come free); the
		// View link stays a sibling, never nested — a link inside a button
		// is invalid HTML and used to need a click guard. counts ride the
		// label: the visible +a −d is overridden by aria-label in SR
		// button lists, and triage needs the numbers there too.
		out.push(
			`<div class="file-block${isConflicted ? ' is-conflicted' : ''}" data-diff-file="${escDiff(f.name)}"><div class="file-block-head is-open"><button class="file-block-head-toggle" data-toggle="${id}" aria-expanded="true" aria-label="Collapse file ${escDiff(f.name)}, +${f.adds} −${f.dels}"><span class="queue-controls-actions"><span class="file-glyph"></span><span class="mono file-name">${escDiff(f.name)}${isConflicted ? ' <span class="mini-flag mini-flag--err">conflicted</span>' : ''}</span><span class="mono file-counts">+${f.adds} −${f.dels}</span></span></button>${filesLink}</div><div id="${id}"><pre class="file-pre">${inner}</pre></div>${more}</div>`,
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
// stays available so the button can swap to collapse (idempotent — repeat
// calls return the same body). Returns null when the file is unknown.
export function expandDiffFile(fileId) {
	const entry = _pendingBodies.get(fileId);
	if (!entry) return null;
	return renderLines(entry.lines, 0, undefined, entry.conflicted);
}

// First-N-lines HTML for a truncated file (used by the show-fewer button);
// null when the file is unknown (never truncated or already gone).
export function collapseDiffFile(fileId) {
	const entry = _pendingBodies.get(fileId);
	if (!entry) return null;
	return renderLines(entry.lines, 0, entry.max, entry.conflicted);
}

// Expanding straight to the full body on a 10k-line lockfile is the freeze
// truncation exists to prevent — past this many lines the first expand
// stops partway with a "show remaining" step instead of one leap. kept at
// 2x the initial window so the first step stays the cheapest one.
export const EXPAND_STEP_LINES = 1000;

// First-N-lines HTML for the stepped expand above; null when unknown.
export function expandDiffFilePartial(fileId, n) {
	const entry = _pendingBodies.get(fileId);
	if (!entry) return null;
	return renderLines(entry.lines, 0, n, entry.conflicted);
}

// Patch conflict badges onto an already-rendered diff (two-phase paint:
// the diff renders the moment it arrives; badges follow when /conflicts
// resolves). Mirrors the is-conflicted markup in renderDiff. Late arrivals
// also repaint the marker rows themselves — a header promising conflicted
// while the body stays plain is the failure mode this exists to kill.
// Returns the number of files marked.
export function markConflictedFiles(container, conflictedSet) {
	if (!container || !conflictedSet || !conflictedSet.size) return 0;
	let marked = 0;
	const blocks = container.querySelectorAll('[data-diff-file]');
	for (const block of blocks) {
		const name = block.dataset && block.dataset.diffFile;
		if (!name || !conflictedSet.has(name)) continue;
		if (!block.classList.contains('is-conflicted')) {
			block.classList.add('is-conflicted');
			marked++;
		}
		// the head keeps its chevron (collapse cue survives conflicted
		// state) — wash + flag text carry the signal, one marker fewer.
		const fileName = block.querySelector('.file-name');
		if (fileName && !fileName.querySelector('.mini-flag')) {
			fileName.insertAdjacentHTML(
				'beforeend',
				' <span class="mini-flag mini-flag--err">conflicted</span>',
			);
		}
		// repaint plain add/del/context rows whose text is a conflict marker
		// (rendered before the set arrived) into conflict rows — same shared
		// builder, and the row keeps whatever numbers it already had.
		for (const row of block.querySelectorAll('.diff-line')) {
			if (row.classList.contains('diff-line--conflict')) continue;
			const t = row.querySelector('.diff-text');
			if (!t || !CONFLICT_RE.test(t.textContent)) continue;
			const oldEl = row.querySelector('.diff-lno--old');
			const newEl = row.querySelector('.diff-lno:not(.diff-lno--old)');
			const tpl = document.createElement('template');
			tpl.innerHTML = conflictRowHtml(t.textContent, {
				old: oldEl?.textContent || '',
				new: newEl?.textContent || '',
			});
			row.replaceWith(tpl.content);
		}
	}
	return marked;
}
