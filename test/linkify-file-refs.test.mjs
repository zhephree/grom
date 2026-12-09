import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// linkifyFileRefs turns `path:line` in scan evidence / bug-PR bodies into
// links to the in-app file view. Stash-first so `path:line` inside a fenced
// block or an existing anchor never nests; inline <code> spans DO link.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UTILS_JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/utils.js'),
	'utf8',
);

function loadFileRefs() {
	const escStart = UTILS_JS.indexOf('function esc(s)');
	assert.ok(escStart !== -1, 'esc must exist in dashboard/js/utils.js');
	const escEnd = UTILS_JS.indexOf('\n}', escStart) + 2;
	const start = UTILS_JS.indexOf('function linkifyFileRefs');
	assert.ok(
		start !== -1,
		'linkifyFileRefs must exist in dashboard/js/utils.js',
	);
	const anchor = '\n\treturn s;\n}';
	const end = UTILS_JS.indexOf(anchor, start) + anchor.length;
	assert.ok(end > start, 'linkifyFileRefs must end with return s');
	const src = (
		UTILS_JS.slice(escStart, escEnd) +
		'\n' +
		UTILS_JS.slice(start, end)
	).replace(/^export /gm, '');
	return new Function(`${src}; return { linkifyFileRefs };`)();
}

describe('dashboard linkifyFileRefs', () => {
	it('links evidence file:line to the file view', () => {
		const { linkifyFileRefs } = loadFileRefs();
		const out = linkifyFileRefs(
			'dashboard/index.html:99 &lt;input&gt; missing label',
			'zhephree/grom',
		);
		assert.ok(
			out.includes(
				'<a href="/repos/zhephree/grom/file?path=dashboard%2Findex.html&line=99"',
			),
			out,
		);
		assert.ok(out.includes('data-nav-file'), out);
		assert.ok(out.includes('dashboard/index.html:99'), out);
	});

	it('links nested paths, strips :col, one link per ref', () => {
		const { linkifyFileRefs } = loadFileRefs();
		const out = linkifyFileRefs(
			'see lib/scan/detectors/a11y.mjs:103 and dashboard/app.js:10:5 done',
			'o/r',
		);
		assert.equal((out.match(/<a[\s>]/g) || []).length, 2, out);
		assert.ok(out.includes('a11y.mjs:103</a>'), out);
		assert.ok(out.includes('app.js:10</a>'), out);
		assert.ok(out.includes('line=103'), out);
		assert.ok(out.includes('line=10'), out);
	});

	it('leaves pre blocks and existing anchors alone', () => {
		const { linkifyFileRefs } = loadFileRefs();
		const out = linkifyFileRefs('<p><pre>lib/a.mjs:3</pre></p>', 'o/r');
		assert.equal((out.match(/<a[\s>]/g) || []).length, 0, out);
		const linked = linkifyFileRefs(
			'<p><a href="https://x.com">lib/a.mjs:3 [keep]</a> done</p>',
			'o/r',
		);
		assert.equal((linked.match(/<a[\s>]/g) || []).length, 1, linked);
	});

	it('links path:line inside inline code spans', () => {
		const { linkifyFileRefs } = loadFileRefs();
		const out = linkifyFileRefs(
			'<p><code>dashboard/index.html:99</code></p>',
			'o/r',
		);
		assert.equal((out.match(/<a[\s>]/g) || []).length, 1, out);
		assert.ok(
			out.includes(
				'<code><a href="/repos/o/r/file?path=dashboard%2Findex.html&line=99"',
			),
			out,
		);
		assert.ok(out.includes('dashboard/index.html:99</a></code>'), out);
	});

	it('url-encodes repo segments in href so quotes cannot break out', () => {
		const { linkifyFileRefs } = loadFileRefs();
		const out = linkifyFileRefs('see lib/a.mjs:3 done', 'o"w/r?x');
		assert.ok(
			out.includes(
				'<a href="/repos/o%22w/r%3Fx/file?path=lib%2Fa.mjs&line=3"',
			),
			out,
		);
		assert.ok(!out.includes('o"w/r?x'), out);
		assert.ok(out.includes('data-repo="o&quot;w/r?x"'), out);
	});

	it('ignores bare words without extension and missing args', () => {
		const { linkifyFileRefs } = loadFileRefs();
		assert.equal(
			linkifyFileRefs('see foo:bar now', 'o/r'),
			'see foo:bar now',
		);
		assert.equal(linkifyFileRefs('no line here', 'o/r'), 'no line here');
		assert.equal(linkifyFileRefs('a.mjs:3', ''), 'a.mjs:3');
		assert.equal(linkifyFileRefs('', 'o/r'), '');
	});
});
