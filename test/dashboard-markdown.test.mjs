import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Regression: PR zhephree/grom#120 italicized the entire right rail.
// Its body ends with `_Doc Drift PRs can be [configured here](https://app.detail.dev/org_72f0ad82-…)._`
// and mdToHtml's italic regex paired the prose `_` with an underscore inside
// the URL, emitting `</em>` inside the broken href — an unclosed <em> that
// swallowed the rest of the page. Generated <a>/<code> tags are now stashed
// before emphasis parsing, so URL underscores can't pair with prose markers.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UTILS_JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/utils.js'),
	'utf8',
);

function loadMd() {
	const start = UTILS_JS.indexOf('function esc(s)');
	const anchor = '\n\treturn text;\n}';
	const end =
		UTILS_JS.indexOf(anchor, UTILS_JS.indexOf('function mdToHtml(md)')) +
		anchor.length;
	assert.ok(
		start !== -1 && end > start,
		'esc/mdToHtml must be extractable from dashboard/js/utils.js',
	);
	const src = UTILS_JS.slice(start, end).replace(/^export /gm, '');
	return new Function(`${src}; return { esc, mdToHtml };`)();
}

function loadLinkify() {
	const start = UTILS_JS.indexOf('function scmIssueUrl');
	const linkifyStart = UTILS_JS.indexOf('function linkifyIssues');
	const anchor = '\n\treturn s;\n}';
	const end = UTILS_JS.indexOf(anchor, linkifyStart) + anchor.length;
	assert.ok(
		start !== -1 && end > start,
		'scmIssueUrl/linkifyIssues must be extractable from dashboard/js/utils.js',
	);
	const src = UTILS_JS.slice(start, end).replace(/^export /gm, '');
	return new Function(`${src}; return { linkifyIssues };`)();
}

function loadLinkedIds() {
	const start = UTILS_JS.indexOf('function prLinkedIssueIdsOf');
	const anchor = '\n}';
	const end = UTILS_JS.indexOf(anchor, start) + anchor.length;
	assert.ok(
		start !== -1 && end > start,
		'prLinkedIssueIdsOf must be extractable from dashboard/js/utils.js',
	);
	const src = UTILS_JS.slice(start, end).replace(/^export /gm, '');
	return new Function(`${src}; return { prLinkedIssueIdsOf };`)();
}

describe('dashboard mdToHtml emphasis vs URLs', () => {
	it('emphasis wrapping a link with underscores stays balanced with href intact', () => {
		const { mdToHtml } = loadMd();
		const out = mdToHtml(
			'_Doc Drift PRs can be [configured here](https://app.detail.dev/org_72f0ad82-565d-4fd5-9694-27e5ca00187a/settings/repos/repo_eafc6d8a-4d8a-402c-83f5-e4b751dff4fd/doc-drift)._',
		);
		const opens = (out.match(/<em>/g) || []).length;
		const closes = (out.match(/<\/em>/g) || []).length;
		assert.equal(opens, closes, `unbalanced <em>: ${out}`);
		assert.ok(
			out.includes(
				'<a href="https://app.detail.dev/org_72f0ad82-565d-4fd5-9694-27e5ca00187a/settings/repos/repo_eafc6d8a-4d8a-402c-83f5-e4b751dff4fd/doc-drift"',
			),
			`href broken: ${out}`,
		);
	});

	it('non-http(s) link schemes render as plain text, never a clickable href', () => {
		const { mdToHtml } = loadMd();
		for (const md of [
			'[x](javascript:alert(document.domain))',
			'[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg)',
			'[x](vbscript:msgbox(1))',
		]) {
			const out = mdToHtml(md);
			assert.ok(!/<a\s/i.test(out), `clickable link from ${md}: ${out}`);
		}
		const ok = mdToHtml('[t](https://x.com/?a=1&b=2)');
		assert.ok(ok.includes('<a href="https://x.com/?a=1&amp;b=2"'), ok);
	});
});

describe('dashboard linkifyIssues single-pass links (GH #142)', () => {
	// Regression: the closing-keyword pass ran first and inserted
	// `<a …>#n [icon]</a>`; the bare-#n pass then re-matched #n inside that anchor
	// (preceded by `>`), nesting anchors and rendering double icons.
	const count = (s, re) => (s.match(re) || []).length;

	it('Closes #n renders one link with one arrow, never nested', () => {
		const { linkifyIssues } = loadLinkify();
		const out = linkifyIssues('<p>Closes #123</p>', 'o/r', 'github');
		assert.equal(
			count(out, /<a[\s>]/g),
			1,
			`nested/double anchors: ${out}`,
		);
		assert.equal(count(out, /icon--external/g), 1, `double icons: ${out}`);
		assert.ok(
			out.includes('Closes <a href="https://github.com/o/r/issues/123"'),
			out,
		);
	});

	it('bare #n, multi-issue and Fixes#5 link each ref exactly once', () => {
		const { linkifyIssues } = loadLinkify();
		const out = linkifyIssues(
			'<p>Closes #123 and #456</p>',
			'o/r',
			'github',
		);
		assert.equal(count(out, /<a[\s>]/g), 2, out);
		assert.equal(count(out, /icon--external/g), 2, out);
		const bare = linkifyIssues('<p>see #456</p>', 'o/r', 'github');
		assert.equal(count(bare, /<a[\s>]/g), 1, bare);
		const nospace = linkifyIssues('<p>Fixes#5</p>', 'o/r', 'github');
		assert.equal(count(nospace, /<a[\s>]/g), 1, nospace);
		assert.ok(nospace.includes('issues/5'), nospace);
	});

	it('bare grom-N links to the internal bug view, once (GROM-21)', () => {
		const { linkifyIssues } = loadLinkify();
		const out = linkifyIssues(
			'<p>see GROM-21 and grom-22</p>',
			'o/r',
			'github',
		);
		assert.equal(count(out, /<a[\s>]/g), 2, out);
		assert.equal(count(out, /icon--external/g), 2, out);
		// caps display text, bare id when no key resolver, data-nav-bug for SPA nav
		assert.ok(
			out.includes(
				'<a href="/bugs/grom-21" data-nav-bug="grom-21" data-nav-bug-repo="o/r">GROM-21 ',
			),
			out,
		);
		assert.ok(loadLinkify().linkifyIssues('<p>see GROM-21</p>', 'o/r', 'github', null, (id) => `API-GR-${id.split('-')[1]}`).includes('href="/bugs/API-GR-21"'));
		const closes = linkifyIssues('<p>Closes grom-21</p>', 'o/r', 'github');
		assert.equal(count(closes, /<a[\s>]/g), 1, closes);
	});

	it('code blocks and pre-existing links are left alone', () => {
		const { linkifyIssues } = loadLinkify();
		const linked = linkifyIssues(
			'<p><a href="https://x.com">#9 [keep]</a> done</p>',
			'o/r',
			'github',
		);
		assert.equal(count(linked, /<a[\s>]/g), 1, linked);
		assert.equal(count(linked, /\[keep\]/g), 1, linked);
		for (const html of [
			'<p><code>Closes #3</code></p>',
			'<p><code>Closes grom-21</code></p>',
		]) {
			const code = linkifyIssues(html, 'o/r', 'github');
			assert.ok(!/<a[\s>]/g.test(code), code);
		}
	});
});

describe('dashboard prLinkedIssueIdsOf ignores code spans', () => {
	it('backtick refs never become linked issues (gh + grom)', () => {
		const { prLinkedIssueIdsOf } = loadLinkedIds();
		assert.deepEqual(
			prLinkedIssueIdsOf({
				body: 'cases (`Closes #123` single, `Fixes#5`) done\n```\nCloses #999\n```\nCloses #142',
			}),
			['142'],
		);
		assert.deepEqual(
			prLinkedIssueIdsOf({ body: 'real Closes #7 plus `Closes #8`' }),
			['7'],
		);
		assert.deepEqual(prLinkedIssueIdsOf({ body: 'Closes grom-21' }), [
			'grom-21',
		]);
		assert.deepEqual(
			prLinkedIssueIdsOf({ body: 'bare grom-21 is not a close' }),
			[],
		);
		assert.deepEqual(
			prLinkedIssueIdsOf({
				body: 'real Closes grom-21 plus `Closes grom-22`',
			}),
			['grom-21'],
		);
	});
});
