import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	renderDiff,
	expandDiffFile,
	countDiffStats,
	MAX_DIFF_LINES_PER_FILE,
} from '../dashboard/js/diff.js';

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
		assert.match(html, /\+0 −0/);
		const id = html.match(/data-diff-expand="([^"]+)"/)[1];
		const full = expandDiffFile(id);
		assert.ok(
			full.includes(`context ${n - 1}`),
			'expanded html has the tail lines',
		);
		assert.equal(full.match(/<div class="diff-line/g).length, total);
		assert.equal(expandDiffFile(id), null);
	});
});
