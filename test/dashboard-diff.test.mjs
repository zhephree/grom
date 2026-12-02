import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	renderDiff,
	renderDiffLines,
	expandDiffFile,
	collapseDiffFile,
	conflictRowHtml,
	markConflictedFiles,
	countDiffStats,
	MAX_DIFF_LINES_PER_FILE,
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
			assert.equal(html.match(/file-block-head/g).length, files);
			assert.match(html, new RegExp(counts.replace('+', '\\+').replace('−', '−')));
		}
	});

	it('conflicted files get the conflicted treatment', () => {
		const html = renderDiff(SMALL, new Set(['src/foo.js']));
		assert.match(html, /is-conflicted/);
		assert.match(html, /conflicted/);
		const plain = renderDiff(SMALL, new Set(['other.js']));
		assert.ok(!plain.includes('is-conflicted'));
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

	it('file heads are keyboard-operable with a legend above them', () => {
		const html = renderDiff(SMALL);
		assert.ok(html.includes('role="button"'));
		assert.ok(html.includes('tabindex="0"'));
		assert.ok(html.includes('aria-expanded="true"'));
		assert.ok(html.includes('aria-label="Collapse file src/foo.js"'));
		assert.ok(
			html.includes(
				'<div class="diff-legend">line numbers · ! marks a merge conflict</div>',
			),
		);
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
				'aria-label="View on GitHub src/foo.js ↗"',
			),
		);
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
	});

	it('expand/collapse swap announces its state', () => {
		assert.ok(PR.includes("b.setAttribute('aria-expanded', 'true')"));
		assert.ok(PR.includes("b.setAttribute('aria-expanded', 'false')"));
	});
});
