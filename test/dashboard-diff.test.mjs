import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	renderDiff,
	renderDiffLines,
	expandDiffFile,
	markConflictedFiles,
	countDiffStats,
	escDiff,
	MAX_DIFF_LINES_PER_FILE,
} from '../dashboard/js/diff.js';

// GH #116: single-pass rewrite of the hand-rolled diff renderer.
// Markup contract matches the old renderDiff/renderDiffLines.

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
	});

	it('escapes html in changed lines', () => {
		const html = renderDiff(SMALL);
		assert.ok(!html.includes('<script>alert'), 'raw script tag leaked');
		assert.match(
			html,
			/&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/,
		);
	});

	it('---/+++/@@ headers are hunks, never counted as adds/dels', () => {
		const html = renderDiff(
			`diff --git a/f b/f
--- a/f
+++ b/f
@@ -1 +1 @@
 same`,
		);
		assert.match(html, /\+0 −0/);
	});

	it('lone +/- lines (empty added/removed lines) count', () => {
		const html = renderDiff(
			`diff --git a/f b/f
--- a/f
+++ b/f
@@ -1 +1 @@
+
-`,
		);
		assert.match(html, /\+1 −1/);
	});

	it('a diff --git marker inside a hunk body does not split files', () => {
		const html = renderDiff(
			`diff --git a/f b/f
--- a/f
+++ b/f
@@ -1 +1,2 @@
+diff --git not a boundary
 same`,
		);
		assert.equal(html.match(/file-block-head/g).length, 1);
		assert.match(html, /\+1 −0/);
	});

	it('conflicted files get the conflicted treatment', () => {
		const html = renderDiff(SMALL, new Set(['src/foo.js']));
		assert.match(html, /is-conflicted/);
		assert.match(html, /conflicted/);
		const plain = renderDiff(SMALL, new Set(['other.js']));
		assert.ok(!plain.includes('is-conflicted'));
	});

	it('leading blank preamble does not invent a file', () => {
		const html = renderDiff('\n' + SMALL);
		assert.equal(html.match(/file-block-head/g).length, 1);
	});

	it('change markers sit in the gutter, text is stripped', () => {
		const html = renderDiffLines(
			' ctx\n+added\n-removed\n+- dash-add\n-- dash-del\n\\ No newline',
		);
		assert.match(
			html,
			/<span class="diff-gutter diff-gutter--blank">—<\/span><span class="diff-gutter">\+<\/span><span class="diff-text diff-text--add">added<\/span>/,
		);
		assert.match(
			html,
			/<span class="diff-gutter">-<\/span><span class="diff-gutter diff-gutter--blank">—<\/span><span class="diff-text diff-text--del">removed<\/span>/,
		);
		// content dashes survive — only the diff prefix is stripped
		assert.match(html, /diff-text--add">- dash-add</);
		assert.match(html, /diff-text--del">- dash-del</);
		// context loses its marker-column space so text aligns with add/del
		assert.match(
			html,
			/<span class="diff-gutter">—<\/span><span class="diff-gutter">—<\/span><span class="diff-text">ctx<\/span>/,
		);
		// `\ No newline` has no marker column — kept verbatim
		assert.match(html, /<span class="diff-text">\\ No newline<\/span>/);
	});

	it('gutter geometry is locked against flex shrink (GH #116)', () => {
		// Long unwrapped lines make each .diff-line flex container overflow;
		// without locked gutters they shrink to glyph width and the text
		// column jags — only on long-line files, which is why PR 147 showed
		// it and short diffs never did.
		const __dirname = path.dirname(fileURLToPath(import.meta.url));
		const css = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/components/diff.css'),
			'utf8',
		);
		const block = css.match(/\.diff-gutter\s*{([^}]*)}/);
		assert.ok(block, '.diff-gutter rule must exist');
		assert.match(block[1], /flex:\s*none/, 'gutters never shrink');
		assert.match(block[1], /overflow:\s*hidden/, 'gutters never stretch');
	});

	it('long lines wrap by default and scroll per-file under .is-nowrap (GROM-14)', () => {
		const __dirname = path.dirname(fileURLToPath(import.meta.url));
		const css = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/components/diff.css'),
			'utf8',
		);
		// Default mode: text wraps inside the pane so the page never scrolls
		// horizontally, with the flex column sized so long tokens can shrink.
		const textBlocks = [...css.matchAll(/\.diff-text\s*{([^}]*)}/g)].map(
			(m) => m[1],
		);
		assert.ok(
			textBlocks.some(
				(b) =>
					/white-space:\s*pre-wrap/.test(b) &&
					/overflow-wrap:\s*anywhere/.test(b) &&
					/flex:\s*1/.test(b) &&
					/min-width:\s*0/.test(b),
			),
			'.diff-text must wrap (pre-wrap + anywhere) inside a shrinkable column',
		);
		assert.match(
			css,
			/\.diff-line--hunk\s*{[^}]*white-space:\s*pre-wrap/s,
			'hunk headers wrap too',
		);
		// .is-nowrap: pre restored, rows size to content so add/del backgrounds
		// fill the scrolled width, and each file block scrolls instead of the page.
		assert.match(
			css,
			/\.diff-wrap\.is-nowrap \.diff-text[^{]*{[^}]*white-space:\s*pre/s,
			'nowrap mode restores pre',
		);
		assert.match(
			css,
			/\.diff-wrap\.is-nowrap \.diff-line\s*{[^}]*width:\s*max-content/s,
			'nowrap rows size to content',
		);
		assert.match(
			css,
			/\.diff-wrap\.is-nowrap \.file-pre\s*{[^}]*overflow-x:\s*auto/s,
			'nowrap scrolls the file block, not the page',
		);
		// Toggle wiring: header switch + persisted mode + wrapper class toggle.
		const detail = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/pr-detail.js'),
			'utf8',
		);
		assert.match(detail, /grom:diffWrap/, 'mode persists in localStorage');
		assert.match(detail, /id="diffWrapToggle"/, 'header switch exists');
		assert.match(
			detail,
			/classList\.toggle\('is-nowrap',\s*mode === 'nowrap'\)/,
			'switch flips the wrapper class',
		);
	});

	it('renderDiffLines renders one row per line with the right classes', () => {
		const html = renderDiffLines('@@ hunk\n+add\n-del\n ctx');
		const rows = html.match(/<div class="diff-line.*?<\/div>/g);
		assert.equal(rows.length, 4);
		assert.match(rows[0], /diff-line--hunk/);
		assert.match(rows[1], /diff-line--add/);
		assert.match(rows[2], /diff-line--del/);
		assert.ok(!rows[3].includes('diff-line--'));
	});

	it('escDiff escapes the five html metacharacters', () => {
		assert.equal(
			escDiff(`<a href="x">'y' & z</a>`),
			'&lt;a href=&quot;x&quot;&gt;&#39;y&#39; &amp; z&lt;/a&gt;',
		);
		assert.equal(escDiff('plain'), 'plain');
	});

	it('huge files truncate with full counts and expand on demand', () => {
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
		// counts still reflect the whole file
		assert.match(html, /\+0 −0/);
		const id = html.match(/data-diff-expand="([^"]+)"/)[1];
		const full = expandDiffFile(id);
		assert.ok(
			full.includes(`context ${n - 1}`),
			'expanded html has the tail lines',
		);
		assert.equal(full.match(/<div class="diff-line/g).length, total);
		// second expand is a no-op
		assert.equal(expandDiffFile(id), null);
	});

	it('renders a 300KB diff in well under the jank budget', () => {
		const parts = [];
		for (let f = 0; f < 40; f++) {
			parts.push(`diff --git a/src/f${f}.js b/src/f${f}.js
--- a/src/f${f}.js
+++ b/src/f${f}.js
@@ -1 +1 @@`);
			for (let i = 0; i < 300; i++)
				parts.push(
					i % 2
						? `+added ${i} <b>${i}</b> padded to grow the fixture`
						: ` context ${i} padded to grow the fixture`,
				);
		}
		const diff = parts.join('\n');
		assert.ok(
			diff.length > 200 * 1024,
			`fixture too small: ${diff.length}`,
		);
		const t0 = performance.now();
		const html = renderDiff(diff);
		const ms = performance.now() - t0;
		assert.ok(html.length > diff.length, 'expected expanded html output');
		assert.ok(ms < 5000, `300KB diff took ${ms.toFixed(0)}ms`);
	});

	it('tags file blocks with data-diff-file for badge patching', () => {
		const html = renderDiff(SMALL);
		assert.match(html, /data-diff-file="src\/foo\.js"/);
	});

	it('countDiffStats matches the renderer file/add/del counts', () => {
		assert.deepEqual(countDiffStats(SMALL), { files: 1, adds: 2, dels: 1 });
		assert.deepEqual(countDiffStats(''), { files: 0, adds: 0, dels: 0 });
		assert.deepEqual(countDiffStats(null), { files: 0, adds: 0, dels: 0 });
		// +++/---/@@ headers never count; marker in body never splits
		assert.deepEqual(
			countDiffStats(
				`diff --git a/f b/f
--- a/f
+++ b/f
@@ -1 +1 @@
+diff --git not a boundary
+`,
			),
			{ files: 1, adds: 2, dels: 0 },
		);
		assert.deepEqual(
			countDiffStats(
				`diff --git a/1 b/1
--- a/1
+++ b/1
@@ -1 +1 @@
+x
diff --git a/2 b/2
--- a/2
+++ b/2
@@ -1 +1 @@
-y`,
			),
			{ files: 2, adds: 1, dels: 1 },
		);
	});

	it('markConflictedFiles patches badges and skips clean files', () => {
		function fakeEl(dataset) {
			const classes = new Set();
			const kids = {};
			return {
				dataset,
				classList: {
					add: (c) => classes.add(c),
					contains: (c) => classes.has(c),
				},
				textContent: '',
				innerHTML: '',
				_kids: kids,
				kid(sel, el) {
					kids[sel] = el;
					return el;
				},
				querySelector(sel) {
					return kids[sel] || null;
				},
				insertAdjacentHTML(pos, html) {
					assert.equal(pos, 'beforeend');
					this.innerHTML += html;
				},
			};
		}
		const glyphA = fakeEl({});
		const nameA = fakeEl({});
		const blockA = fakeEl({ diffFile: 'a.js' });
		blockA.kid('.file-glyph', glyphA);
		blockA.kid('.file-name', nameA);
		const blockB = fakeEl({ diffFile: 'b.js' });
		blockB.kid('.file-glyph', fakeEl({}));
		blockB.kid('.file-name', fakeEl({}));
		const container = { querySelectorAll: () => [blockA, blockB] };
		assert.equal(markConflictedFiles(container, new Set(['b.js'])), 1);
		assert.ok(!blockA.classList.contains('is-conflicted'));
		assert.ok(blockB.classList.contains('is-conflicted'));
		assert.ok(blockB._kids['.file-glyph'].classList.contains('is-warn'));
		assert.equal(blockB._kids['.file-glyph'].textContent, '⚠');
		assert.match(blockB._kids['.file-name'].innerHTML, /mini-flag--err/);
		// second pass is a no-op
		assert.equal(markConflictedFiles(container, new Set(['b.js'])), 0);
		// empty set marks nothing
		assert.equal(markConflictedFiles(container, new Set()), 0);
	});
});
