import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	renderDiff,
	renderDiffLines,
	expandDiffFile,
	expandDiffFilePartial,
	collapseDiffFile,
	conflictRowHtml,
	markConflictedFiles,
	countDiffStats,
	MAX_DIFF_LINES_PER_FILE,
	EXPAND_STEP_LINES,
} from '../dashboard/js/diff.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIFF_CSS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/components/diff.css'),
	'utf8',
);
const TOKENS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/tokens.css'),
	'utf8',
);
const QUEUE_CSS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/views/queue.css'),
	'utf8',
);
const PR_CSS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/views/pr.css'),
	'utf8',
);

// GH #116: single-pass rewrite of the hand-rolled diff renderer.
// Markup contract matches the old renderDiff/renderDiffLines.
// Kept minimal on purpose: one happy + one error path per helper, plus the
// XSS escape (security seam integration can't reach). Permutation coverage
// lives in the rendered PR view, not here.

const SMALL = `diff --git a/src/foo.js b/src/foo.js
index 1111111..2222222 100644
--- a/src/foo.js
+++ b/src/foo.js
@@ -1,3 +1,4 @@ context <tag>
 context line
-removed "quoted"
+added <script>alert("x")</script>
+another added`;

describe('dashboard diff renderer', () => {
	it('blank input renders the No-diff card', () => {
		assert.match(renderDiff(''), /No diff/);
		assert.match(renderDiff('   \n  '), /No diff/);
		assert.match(renderDiff(null), /No diff/);
	});

	it('splits files, names them, counts adds/dels', () => {
		const html = renderDiff(SMALL);
		assert.match(html, /src\/foo\.js/);
		assert.match(html, /\+2 −1/);
		assert.match(html, /diff-line--add/);
		assert.match(html, /diff-line--del/);
		assert.match(html, /diff-line--hunk/);
		assert.deepEqual(countDiffStats(SMALL), { files: 1, adds: 2, dels: 1 });
	});

	it('escapes html in changed lines', () => {
		const html = renderDiff(SMALL);
		assert.ok(!html.includes('<script>alert'), 'raw script tag leaked');
		assert.match(
			html,
			/&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/,
		);
	});

	it('headers and in-hunk markers never split files or inflate counts', () => {
		for (const [diff, files, counts] of [
			[`diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n same`, 1, '+0 −0'],
			[`diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n+\n-`, 1, '+1 −1'],
			[`diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1,2 @@\n+diff --git not a boundary\n same`, 1, '+1 −0'],
			['\n' + SMALL, 1, '+2 −1'],
		]) {
			const html = renderDiff(diff);
			assert.equal(html.match(/file-block-head /g).length, files);
			assert.match(html, new RegExp(counts.replace('+', '\\+').replace('−', '−')));
		}
	});

	it('conflicted files get the conflicted treatment', () => {
		const html = renderDiff(SMALL, new Set(['src/foo.js']));
		assert.match(html, /is-conflicted/);
		assert.match(html, /conflicted/);
		// wash + flag text only: chevron and border stay out of it
		assert.ok(!html.includes('is-warn'));
		const plain = renderDiff(SMALL, new Set(['other.js']));
		assert.ok(!plain.includes('is-conflicted'));
	});

	it('huge files expand in steps past the step threshold', () => {
		assert.equal(EXPAND_STEP_LINES, 1000);
		const n = EXPAND_STEP_LINES + 500;
		const headerLines = 3; // ---, +++, @@
		let body = `diff --git a/big.js b/big.js
--- a/big.js
+++ b/big.js
@@ -1 +1 @@`;
		for (let i = 0; i < n; i++) body += `\n context ${i}`;
		const total = n + headerLines;
		const html = renderDiff(body);
		const id = html.match(/data-diff-expand="([^"]+)"/)[1];
		// first stop is the step, not the full body
		const part = expandDiffFilePartial(id, EXPAND_STEP_LINES);
		assert.equal(
			part.match(/<div class="diff-line/g).length,
			EXPAND_STEP_LINES,
		);
		assert.ok(part.includes('context 0'));
		assert.ok(!part.includes(`context ${n - 1}`));
		// full body still available for the second step
		const full = expandDiffFile(id);
		assert.equal(full.match(/<div class="diff-line/g).length, total);
		assert.equal(expandDiffFilePartial('df-nope', 10), null);
	});

	it('huge files truncate with full counts and expand/collapse on demand', () => {
		const n = MAX_DIFF_LINES_PER_FILE + 10;
		const headerLines = 3; // ---, +++, @@
		let body = `diff --git a/big.js b/big.js
--- a/big.js
+++ b/big.js
@@ -1 +1 @@`;
		for (let i = 0; i < n; i++) body += `\n context ${i}`;
		const total = n + headerLines;
		const html = renderDiff(body);
		assert.match(
			html,
			new RegExp(
				`showing first ${MAX_DIFF_LINES_PER_FILE} of ${total} lines`,
			),
		);
		assert.match(html, /data-diff-expand="df-\d+"/);
		assert.match(html, /\+0 −0/);
		const id = html.match(/data-diff-expand="([^"]+)"/)[1];
		const full = expandDiffFile(id);
		assert.ok(
			full.includes(`context ${n - 1}`),
			'expanded html has the tail lines',
		);
		assert.equal(full.match(/<div class="diff-line/g).length, total);
		// expand is idempotent now (the button swaps to collapse instead of
		// vanishing), collapse re-renders the truncated head.
		assert.equal(expandDiffFile(id), full);
		const back = collapseDiffFile(id);
		assert.ok(back.includes('context 0'));
		assert.ok(!back.includes(`context ${n - 1}`));
		assert.equal(collapseDiffFile('df-nope'), null);
		assert.equal(expandDiffFile('df-nope'), null);
		// the more-row survives the swap: it sits outside the replaced pre
		// wrapper, so the button can swap labels instead of deleting itself.
		assert.match(html, /<\/pre><\/div><div class="diff-more"/);
	});

	it('conflict markers get conflict rows only in flagged files', () => {
		const body = `diff --git a/f b/f
--- a/f
+++ b/f
@@ -1,2 +1,2 @@
<<<<<<< HEAD
 ours
=======
 theirs
>>>>>>> branch`;
		const flagged = renderDiff(body, new Set(['f']));
		assert.equal(flagged.match(/diff-line--conflict/g).length, 3);
		const plain = renderDiff(body, new Set(['other.js']));
		assert.ok(!plain.includes('diff-line--conflict'));
		// a ======= content line in an unflagged file is just context
		const md = `diff --git a/n.md b/n.md
--- a/n.md
+++ b/n.md
@@ -1 +1 @@
 =======`;
		assert.ok(!renderDiff(md).includes('diff-line--conflict'));
	});

	it('hunk headers seed line numbers; meta rows stay quiet', () => {
		const html = renderDiff(SMALL);
		assert.match(html, /diff-line--meta/);
		assert.ok(!html.includes('diff-line--hunk">---'));
		// @@ -1,3 +1,4 @@: first context row is old 1 / new 1
		assert.match(
			html,
			/diff-lno diff-lno--old">1<\/span><span class="diff-lno">1</,
		);
		// removed "quoted" is old 2, first add is new 2
		assert.match(
			html,
			/diff-lno diff-lno--old">2<\/span><span class="diff-lno"><\/span>/,
		);
		assert.match(
			html,
			/diff-lno diff-lno--old"><\/span><span class="diff-lno">2</,
		);
		// gutters carry no dashes for screen readers to trip on
		assert.ok(!html.includes('diff-gutter--blank'));
		assert.ok(!html.includes('aria-hidden="true">—<'));
	});

	it('screen-reader text names positions, never dashes', () => {
		const html = renderDiff(SMALL, new Set(['other.js']));
		assert.ok(html.includes('<span class="sr-only">new line 2: </span>'));
		assert.ok(html.includes('<span class="sr-only">old line 2: </span>'));
		assert.ok(
			html.includes('<span class="sr-only">old 1, new 1: </span>'),
		);
		// no hunk context, no invented positions
		const bare = renderDiffLines('+ added\n- removed\n context');
		assert.ok(!bare.includes('sr-only'));
	});

	it('conflict rows announce themselves', () => {
		const body = `diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1,2 +1,2 @@\n+<<<<<<< HEAD\n ours\n=======\n theirs\n+>>>>>>> branch`;
		const html = renderDiff(body, new Set(['f']));
		assert.ok(
			html.includes(
				'<span class="sr-only">conflict marker, new 1: </span>',
			),
		);
	});

	it('conflictRowHtml is the single row builder for both paint paths', () => {
		const row = conflictRowHtml('<<<<<<< HEAD');
		assert.match(row, /diff-line--conflict/);
		assert.ok(row.includes('&lt;&lt;&lt;&lt;&lt;&lt;&lt; HEAD'));
		assert.ok(row.includes('conflict marker'));
	});

	it('file heads are native buttons with a legend above them', () => {
		const html = renderDiff(SMALL);
		assert.ok(
			html.includes('<button class="file-block-head-toggle"'),
		);
		assert.ok(html.includes('aria-expanded="true"'));
		assert.ok(html.includes('aria-label="Collapse file src/foo.js,'));
		// no custom controls: the toggle is a button, the link its sibling
		assert.ok(!html.includes('role="button"'));
		assert.ok(!html.includes('tabindex='));
		assert.ok(
			html.includes(
				'<div class="diff-legend">line numbers · ! marks a merge conflict</div>',
			),
		);
	});

	it('file heads name their counts in the accessible label', () => {
		const html = renderDiff(SMALL);
		assert.ok(
			html.includes(
				'aria-label="Collapse file src/foo.js, +2 −1"',
			),
		);
	});

	it('shifted context rows are flagged for the phone stylesheet', () => {
		const body = `diff --git a/f b/f
--- a/f
+++ b/f
@@ -1,2 +1,3 @@
 same
+added
 same2`;
		const html = renderDiff(body);
		assert.ok(html.includes('diff-line--shifted'));
		// unshifted rows stay unflagged
		assert.ok(!renderDiff(SMALL).includes('diff-line--shifted'));
	});

	it('context rows are well-formed elements, not split attributes', () => {
		// regression: a missing quote once fused the class attribute into
		// the row markup (includes() can't see malformed HTML — exact
		// open tags can).
		const html = renderDiff(SMALL);
		assert.ok(html.includes('<div class="diff-line"><span'));
		const shifted = renderDiff(
			`diff --git a/f b/f
--- a/f
+++ b/f
@@ -1,2 +1,3 @@
 same
+added
 same2`,
		);
		assert.ok(
			shifted.includes('<div class="diff-line diff-line--shifted"><span'),
		);
	});

	it('hunk rows read as plain english, raw header kept in title', () => {
		const html = renderDiff(SMALL);
		// @@ -1,3 +1,4 @@ context <tag>: same start, counts differ
		assert.ok(
			html.includes(
				'Changed lines 1–4 (was lines 1–3) · context &lt;tag&gt;',
			),
		);
		assert.ok(
			html.includes(
				'title="@@ -1,3 +1,4 @@ context &lt;tag&gt;"',
			),
		);
		// no raw @@ leaks into visible text
		assert.ok(!html.includes('>-1,3 +1,4 @@'));
		// singular, new-file, removed-file, and shifted ranges
		const solo = renderDiffLines('@@ -1 +1 @@');
		assert.ok(solo.includes('Changed line 1'));
		const added = renderDiffLines('@@ -1,0 +1,3 @@');
		assert.ok(added.includes('New lines 1–3'));
		const cut = renderDiffLines('@@ -5,2 +5,0 @@');
		assert.ok(cut.includes('Removed lines 5–6'));
		const moved = renderDiffLines('@@ -178,7 +180,7 @@ describe(x)');
		assert.ok(
			moved.includes(
				'Changed lines 180–186 (was lines 178–184) · describe(x)',
			),
		);
		// malformed @@ stays verbatim with no invented range
		const bare = renderDiffLines('@@ broken\n context');
		assert.ok(bare.includes('@@ broken'));
		assert.ok(!bare.includes('Changed'));
		assert.ok(!bare.includes('title='));
		// the raw header rides along for screen readers on conflicted
		// files only — title alone is hover-only, but doubling every hunk
		// is verbosity where numbers don't decide the fix
		const flaggedHtml = renderDiff(SMALL, new Set(['src/foo.js']));
		assert.ok(flaggedHtml.includes('Raw header: @@ -1,3 +1,4 @@'));
		assert.ok(!html.includes('Raw header'));
	});
	it('file link is a real anchor when given a URL, absent otherwise', () => {
		const withUrl = renderDiff(SMALL, null, {
			filesUrl: 'https://github.com/o/r/pull/1/files',
			filesLabel: 'View on GitHub',
		});
		assert.match(
			withUrl,
			/<a class="mono file-link" href="https:\/\/github\.com\/o\/r\/pull\/1\/files"/,
		);
		assert.ok(
			withUrl.includes(
				'aria-label="src/foo.js — View on GitHub"',
			),
		);
		// the external icon is visual only — screen readers hear the filename first
		assert.ok(withUrl.includes('icon--external'));
		assert.ok(!renderDiff(SMALL).includes('file-link'));
	});

	it('plain text renders as a file — no silent truncation path', () => {
		// the old pr-detail__diff-plain slice is gone by design: every
		// non-blank input becomes a file block, so there is no branch left
		// that could silently cut output. (the first line names the file.)
		const html = renderDiff('some title\njust some text');
		assert.ok(!html.includes('pr-detail__diff-plain'));
		assert.match(html, /just some text/);
	});

	it('show-all button exposes its expanded state', () => {
		const n = MAX_DIFF_LINES_PER_FILE + 2;
		let body = `diff --git a/big.js b/big.js
--- a/big.js
+++ b/big.js
@@ -1 +1 @@`;
		for (let i = 0; i < n; i++) body += `\n context ${i}`;
		const html = renderDiff(body);
		assert.ok(html.includes('aria-expanded="false"'));
	});

	it('quoted paths with spaces name the file instead of mangling it', () => {
		const body = `diff --git "a/my file.js" "b/my file.js"\n--- "a/my file.js"\n+++ "b/my file.js"\n@@ -1 +1 @@\n same`;
		const html = renderDiff(body, new Set(['my file.js']));
		assert.match(html, /my file\.js/);
		assert.match(html, /is-conflicted/);
	});

	it('empty diff says why, not just what', () => {
		assert.match(renderDiff(''), /No diff — no file changes/);
	});

	it('late conflicts repaint marker rows, not just the header', () => {
		// minimal fake DOM: exercises the real selector/dataset/classList
		// contract of markConflictedFiles without a browser.
		const fakeClassList = (initial = []) => {
			const set = new Set(initial);
			return {
				add: (c) => set.add(c),
				contains: (c) => set.has(c),
			};
		};
		const fakeRow = (classes, text, oldNum, newNum) => {
			const row = {
				classList: fakeClassList(classes),
				querySelector: (sel) => {
					if (sel === '.diff-text') return { textContent: text };
					if (sel === '.diff-lno--old')
						return oldNum ? { textContent: oldNum } : null;
					if (sel === '.diff-lno:not(.diff-lno--old)')
						return newNum ? { textContent: newNum } : null;
					return null;
				},
				_replaced: null,
				replaceWith: (node) => {
					row._replaced = node;
				},
			};
			return row;
		};
		const fakeBlock = (name, rows, flagged) => {
			const glyph = { classList: fakeClassList(), innerHTML: '' };
			const fileName = {
				querySelector: () => null,
				insertAdjacentHTML: () => {},
			};
			return {
				dataset: { diffFile: name },
				classList: fakeClassList(
					flagged ? ['is-conflicted'] : [],
				),
				querySelectorAll: (sel) =>
					sel === '.diff-line' ? rows : [],
				querySelector: (sel) => {
					if (sel === '.file-glyph') return glyph;
					if (sel === '.file-name') return fileName;
					return null;
				},
			};
		};
		const prevDoc = globalThis.document;
		globalThis.document = {
			createElement: () => {
				let html = '';
				return {
					set innerHTML(v) {
						html = v;
					},
					get content() {
						return { _html: html };
					},
				};
			},
		};
		try {
			const rows = [
				fakeRow(
					['diff-line', 'diff-line--add'],
					'<<<<<<< HEAD',
					'',
					'14',
				),
				fakeRow(['diff-line'], 'context', '1', '1'),
				fakeRow(['diff-line', 'diff-line--del'], 'removed', '2', ''),
				// special chars ride the same builder — the late patch
				// reads decoded textContent and must re-escape on rebuild
				fakeRow(
					['diff-line', 'diff-line--add'],
					'<<<<<<< HEAD & <tag>',
					'',
					'15',
				),
			];
			const other = fakeBlock(
				'other.js',
				[fakeRow(['diff-line'], ' same')],
				false,
			);
			const block = fakeBlock('f.js', rows, false);
			const container = { querySelectorAll: () => [block, other] };
			assert.equal(
				markConflictedFiles(container, new Set(['f.js'])),
				1,
			);
			assert.ok(block.classList.contains('is-conflicted'));
			assert.ok(
				rows[0]._replaced._html.includes('diff-line--conflict'),
			);
			assert.ok(
				rows[0]._replaced._html.includes(
					'&lt;&lt;&lt;&lt;&lt;&lt;&lt; HEAD',
				),
			);
			// numbers ride along into the repainted row
			assert.ok(
				rows[0]._replaced._html.includes(
					'<span class="diff-lno diff-lno--old"></span><span class="diff-lno">14</span>',
				),
			);
			assert.ok(
				rows[0]._replaced._html.includes(
					'conflict marker, new 14: ',
				),
			);
			assert.equal(rows[1]._replaced, null);
			assert.equal(rows[2]._replaced, null);
			// the special-chars row repainted with entities intact
			assert.ok(
				rows[3]._replaced._html.includes(
					'&lt;&lt;&lt;&lt;&lt;&lt;&lt; HEAD &amp; &lt;tag&gt;',
				),
			);
			assert.ok(
				rows[3]._replaced._html.includes(
					'conflict marker, new 15: ',
				),
			);
			// second pass is a no-op for already-flagged files
			assert.equal(
				markConflictedFiles(container, new Set(['f.js'])),
				0,
			);
		} finally {
			if (prevDoc === undefined) delete globalThis.document;
			else globalThis.document = prevDoc;
		}
	});
});

describe('dashboard diff styles', () => {
	it('add/del text colors survive the cascade in both themes', () => {
		assert.ok(DIFF_CSS.includes('.diff-line--add .diff-text'));
		assert.ok(DIFF_CSS.includes('.diff-line--del .diff-text'));
		assert.ok(!DIFF_CSS.includes('.diff-line .diff-text'));
		assert.ok(
			TOKENS.includes(
				":root[data-theme='dark'] .diff-line--add .diff-text",
			),
		);
		assert.ok(
			TOKENS.includes(
				":root[data-theme='dark'] .diff-line--del .diff-text",
			),
		);
	});

	it('phone keeps one honest number on deleted rows', () => {
		assert.ok(
			DIFF_CSS.includes('.diff-line--del .diff-lno--old'),
		);
		assert.ok(DIFF_CSS.includes('@media (max-width: 640px)'));
	});

	it('phone keeps both numbers on shifted context rows', () => {
		// the hunk's (was …) names the old range — the row must too
		assert.ok(
			DIFF_CSS.includes('.diff-line--shifted .diff-lno--old'),
		);
	});

	it('shifted rows read deeper on desktop, not just phones', () => {
		assert.ok(DIFF_CSS.includes('.diff-line--shifted .diff-lno {'));
	});

	it('conflict rows keep a signal under forced-colors', () => {
		assert.ok(DIFF_CSS.includes('@media (forced-colors: active)'));
		assert.ok(DIFF_CSS.includes('border-left: 3px solid Mark'));
	});

	it('empty gutters carry no dashes, no dead rules remain', () => {
		assert.ok(!DIFF_CSS.includes('diff-gutter--blank'));
		assert.ok(!DIFF_CSS.includes('diff-gutter + .diff-gutter'));
	});

	it('nowrap scroll regions are keyboard-reachable with a visible ring', () => {
		assert.ok(
			DIFF_CSS.includes('.diff-wrap.is-nowrap .file-pre:focus-visible'),
		);
		assert.ok(DIFF_CSS.includes('outline-offset: -2px'));
	});

	it('conflict signal is wash plus flag only', () => {
		assert.ok(!PR_CSS.includes('.file-glyph.is-warn'));
		assert.ok(
			!PR_CSS.includes('.file-block.is-conflicted {\n\tborder-left'),
		);
		assert.ok(PR_CSS.includes('.file-block-head-toggle:focus-visible'));
	});

	it('file index dropdown rides tokens', () => {
		assert.ok(PR_CSS.includes('.diff-file-select {'));
		assert.ok(!PR_CSS.includes('.diff-file-chip'));
	});

	it('hunk and meta rows keep the mono face', () => {
		// code-ish rows in the proportional UI face was accidental
		// inheritance, not a chosen exception to the Mono Rule.
		for (const sel of ['.diff-line--hunk {', '.diff-line--meta {']) {
			const at = DIFF_CSS.indexOf(sel);
			assert.ok(at !== -1);
			assert.ok(
				DIFF_CSS.slice(at, at + 400).includes(
					"'JetBrains Mono', monospace",
				),
			);
		}
	});

	it('sr-only is defined in a loaded stylesheet', () => {
		// diff.js leans on .sr-only in five places; the class itself lives
		// in the queue view stylesheet, loaded on every dashboard page.
		assert.ok(QUEUE_CSS.includes('.sr-only {'));
	});
});

describe('dashboard diff wrap wiring (static pins — no DOM here)', () => {
	const PR = fs.readFileSync(
		path.join(__dirname, '..', 'dashboard/js/pr-detail.js'),
		'utf8',
	);

	it('nowrap tabindex syncs on every render and every flip', () => {
		assert.ok(PR.includes('syncNowrapTabindex'));
		assert.ok(PR.includes('tabindex', PR.indexOf('syncNowrapTabindex')));
		const bindCall = PR.indexOf('syncNowrapTabindex();');
		assert.ok(bindCall !== -1);
		// called from bindDiffToggles (post-render) and the wrap switch
		assert.ok(PR.indexOf('syncNowrapTabindex();', bindCall + 1) !== -1);
		// ...and after every expand/collapse swap, whose fresh <pre>
		// otherwise drops the tab stop until the next flip
		assert.ok(
			PR.indexOf('syncNowrapTabindex();', bindCall + 2) !== -1,
		);
	});

	it('expand/collapse swap announces its state', () => {
		assert.ok(PR.includes("b.setAttribute('aria-expanded', 'true')"));
		assert.ok(PR.includes("b.setAttribute('aria-expanded', 'false')"));
	});

	it('conflict roll-up chip and jump live in the diff head', () => {
		assert.ok(PR.includes('id="diffConflictCount"'));
		// same box as the file/add/del pills beside it — not the mini flag
		assert.ok(
			PR.includes('pr__pill--danger is-hidden" id="diffConflictCount"'),
		);
		assert.ok(!PR.includes('mini-flag" id="diffConflictCount"'));
		assert.ok(PR.includes('id="diffConflictJump"'));
		assert.ok(PR.includes('Next conflict'));
		assert.ok(PR.includes('updateDiffConflictCount'));
		assert.ok(PR.includes('jumpToNextConflict'));
		// late repaints announce through the head live region
		assert.ok(PR.includes('id="diffConflictLive"'));
		assert.ok(PR.includes('marked conflicted'));
		// every jump announces its position — no blind cycling
		assert.ok(PR.includes('of ${blocks.length}'));
		// jumping opens collapsed blocks and lands focus on the head
		assert.ok(PR.includes('scrollIntoView'));
		assert.ok(PR.includes("head.focus({ preventScroll: true })"));
	});

	it('file heads use the native button path', () => {
		// the toggle class itself is pinned on the rendered html above;
		// here: the controller reads state off the head and stands its
		// manual keydown down for native buttons
		assert.ok(PR.includes("closest('.file-block-head')"));// native buttons bring their own Enter/Space — the manual keydown
		// stands down for them instead of double-firing
		assert.ok(PR.includes("h.tagName === 'BUTTON'"));
	});

	it('head buttons rebind after re-renders replace them', () => {
		// the bound-checks must sit before the once-guard: a refresh
		// replaces the head nodes, and buttons bound only on first paint
		// go dead silently (caught live: Expand all ignored clicks).
		const guard = PR.indexOf('if (_diffToggleDelegated) {');
		assert.ok(guard !== -1);
		for (const id of [
			"getElementById('diffConflictJump')",
			"getElementById('diffExpandAll')",
		]) {
			const at = PR.indexOf(id);
			assert.ok(at !== -1 && at < guard, id);
		}
	});

	it('per-render refresh runs on every bind, not just the first', () => {
		// the refresh block and the head-button rebinds must sit before
		// the once-guard: they used to trail it and silently never ran
		// (caught live: re-rendered head buttons ignored clicks).
		// order matters: refresh, rebind heads, delegate once, replay after.
		assert.ok(
			PR.includes('buildDiffFileIndex();\n\t// head buttons live'),
		);
		assert.ok(
			PR.includes(
				"const _all = document.getElementById('diffExpandAll');",
			),
		);
		const guard = PR.indexOf('if (_diffToggleDelegated) {');
		assert.ok(guard !== -1);
		assert.ok(
			PR.indexOf(
				"const _all = document.getElementById('diffExpandAll');",
			) < guard,
		);
		assert.ok(
			PR.includes(
				'reapplyExpanded(window._lastDiffKey);\n\tsyncExpandAll();\n}',
			),
		);
	});

	it('stepped expand stops partway past the threshold', () => {
		assert.ok(PR.includes('data-diff-expand-rest'));
		assert.ok(PR.includes('expandDiffFilePartial'));
		assert.ok(PR.includes('EXPAND_STEP_LINES'));
		assert.ok(PR.includes('Show remaining ${'));
	});

	it('expand-all head button caps bulk expansion', () => {
		assert.ok(PR.includes('id="diffExpandAll"'));
		assert.ok(PR.includes('syncExpandAll'));
		assert.ok(PR.includes('expandCollapseAll'));
		assert.ok(PR.includes("'Expand all'"));
		assert.ok(PR.includes("'Collapse all'"));
	});

	it('file index mirrors display order and jumps', () => {
		assert.ok(PR.includes('id="diffFileSelect"'));
		assert.ok(PR.includes('buildDiffFileIndex'));
		assert.ok(PR.includes('<option value="">'));
		assert.ok(PR.includes('sel.onchange'));
		assert.ok(PR.includes('focusFileBlock'));
		// navigation, not ranking: no re-sort between the blocks and the
		// options, so option N is block N.
		assert.ok(!PR.includes('b.churn - a.churn'));
	});

	it('file jump parks below the sticky bars', () => {
		assert.ok(PR.includes("querySelector('.topbar')"));
		assert.ok(PR.includes("querySelector('.diff-head')"));
		assert.ok(PR.includes('behavior: reduced ?'));
	});
	it('expanded files survive re-renders', () => {
		assert.ok(PR.includes('window._diffExpanded'));
		assert.ok(PR.includes('rememberExpanded'));
		assert.ok(PR.includes('reapplyExpanded(window._lastDiffKey)'));
	});

	it('index options announce conflict', () => {
		assert.ok(PR.includes('— conflicted'));
	});

	it('conflict navigation goes both directions', () => {
		assert.ok(PR.includes("getElementById('diffConflictPrev')"));
		assert.ok(PR.includes('Previous conflict'));
		assert.ok(PR.includes('jumpToPrevConflict'));
	});

	it('bulk expand is one announcement and one focus move', () => {
		assert.ok(PR.includes('id="diffBulkLive"'));
		assert.ok(PR.includes('expandMoreButton'));
		assert.ok(PR.includes('expandRestButton'));
		assert.ok(PR.includes('collapseBackButton'));
		assert.ok(PR.includes("removeAttribute('role')"));
		assert.ok(PR.includes('Expanded ${done}'));
	});

	it('unknown expand ids warn instead of vanishing', () => {
		assert.ok(PR.includes("console.warn('[grom:diff]"));
	});

	it('diff head wraps and sticks on narrow screens', () => {
		assert.ok(PR_CSS.includes('position: sticky;'));
		assert.ok(PR_CSS.includes('top: var(--header-height, 0px);'));
		assert.ok(PR_CSS.includes('.diff-head .queue-controls-actions {'));
		assert.ok(PR_CSS.includes('overflow: clip;'));
	});

	it('wrap switch names its effect for keyboard and SR users', () => {
		assert.ok(
			PR.includes(
				'aria-label="Wrap long diff lines (off means sideways scroll)"',
			),
		);
		// the off state is announced, not just titled
		assert.ok(PR.includes('Sideways scroll on'));
	});

	it('orchestration failures warn instead of vanishing', () => {
		for (const fn of [
			'syncExpandAll failed',
			'expandCollapseAll failed',
			'buildDiffFileIndex failed',
			'focusFileBlock failed',
			'rememberExpanded failed',
			'reapplyExpanded failed',
			'updateDiffConflictCount failed',
			'jumpToNextConflict failed',
			'jumpToPrevConflict failed',
		]) {
			assert.ok(PR.includes(`console.warn('[grom:diff] ${fn}`), fn);
		}
	});

	it('conflict cycle restarts on every fresh list', () => {
		assert.ok(PR.includes('export function resetConflictJump()'));
		// called from the conflict-count update and the index rebuild
		assert.ok(PR.split('resetConflictJump();').length >= 3);
		assert.ok(PR.includes('function announceConflictJump'));
		assert.ok(PR.includes('No conflicted files in this diff'));
	});

	it('conflict cluster travels as one unit', () => {
		assert.ok(PR.includes('diff-conflict-cluster'));
		assert.ok(PR_CSS.includes('.diff-conflict-cluster {'));
	});

	it('diff fetch errors never render as files (GROM-g-77)', () => {
		// large PRs 406 the gh diff (20k-line cap) — the server 502s JSON
		// and the old client painted that JSON as a fake file block with
		// a node:internal/child_process stack. r.ok gates the render.
		assert.ok(PR.includes('if (!r.ok)'));
		assert.ok(PR.includes('pr-detail__diff-error'));
		assert.ok(PR.includes('Diff too large to show'));
		assert.ok(PR.includes("Diff didn't load"));
		assert.ok(PR.includes('diffErrorHtml'));
		assert.ok(PR.includes('DIFF_TOO_LARGE'));
	});
});
