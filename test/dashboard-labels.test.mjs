import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GROM-5: labels were fetched by every provider (bug.labels) but never
// rendered — bug detail Properties and the queue listing both ignored them.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const UTILS_JS = fs.readFileSync(
	path.join(ROOT, 'dashboard/js/utils.js'),
	'utf8',
);
const QUEUE_JS = fs.readFileSync(
	path.join(ROOT, 'dashboard/js/queue.js'),
	'utf8',
);
const BUG_JS = fs.readFileSync(
	path.join(ROOT, 'dashboard/js/bug-detail.js'),
	'utf8',
);
const BADGES_CSS = fs.readFileSync(
	path.join(ROOT, 'dashboard/styles/components/badges.css'),
	'utf8',
);
const QUEUE_CSS = fs.readFileSync(
	path.join(ROOT, 'dashboard/styles/views/queue.css'),
	'utf8',
);
const BUG_CSS = fs.readFileSync(
	path.join(ROOT, 'dashboard/styles/views/bug.css'),
	'utf8',
);

function loadLabelsHtml() {
	const start = UTILS_JS.indexOf('export function labelsHtml');
	assert.ok(start !== -1, 'labelsHtml must exist in dashboard/js/utils.js');
	const anchor = '\n}';
	const end = UTILS_JS.indexOf(anchor, start) + anchor.length;
	assert.ok(end > start, 'labelsHtml must be extractable');
	// esc is a sibling helper — pull it in too so escaping is really exercised
	const escStart = UTILS_JS.indexOf('export function esc(');
	const escEnd = UTILS_JS.indexOf('\n}', escStart) + '\n}'.length;
	const src =
		UTILS_JS.slice(start, end).replace(/^export /gm, '') +
		'\n' +
		UTILS_JS.slice(escStart, escEnd).replace(/^export /gm, '');
	return new Function(`${src}; return { labelsHtml };`)();
}

describe('dashboard labelsHtml', () => {
	it('renders plain-string labels (grom/detail) as escaped pills', () => {
		const { labelsHtml } = loadLabelsHtml();
		const out = labelsHtml(['bug', 'P1']);
		assert.equal(
			(out.match(/class="label-pill"/g) || []).length,
			2,
			out,
		);
		assert.ok(out.includes('>bug</span>') && out.includes('>P1</span>'), out);
	});

	it('renders gh-style {name,color} objects by name', () => {
		const { labelsHtml } = loadLabelsHtml();
		const out = labelsHtml([
			{ name: 'security', color: 'd73a4a' },
			{ name: 'good first issue', color: '7057ff' },
		]);
		assert.ok(out.includes('>security</span>'), out);
		assert.ok(out.includes('>good first issue</span>'), out);
		// color is deliberately not emitted — no inline style="" in the dashboard
		assert.ok(!/style=/.test(out), out);
		assert.ok(!/d73a4a/.test(out), out);
	});

	it('escapes label text (labels come from tracker input)', () => {
		const { labelsHtml } = loadLabelsHtml();
		const out = labelsHtml(['<img src=x onerror=alert(1)>']);
		assert.ok(!/<img/.test(out), out);
		assert.ok(out.includes('&lt;img'), out);
	});

	it('dedupes case-insensitively and drops blanks', () => {
		const { labelsHtml } = loadLabelsHtml();
		const out = labelsHtml(['Bug', 'bug', '', '  ', null, { name: '' }, 'P1']);
		assert.equal((out.match(/class="label-pill"/g) || []).length, 2, out);
	});

	it('truncates at limit with a +N more pill', () => {
		const { labelsHtml } = loadLabelsHtml();
		const out = labelsHtml(['a', 'b', 'c', 'd', 'e'], 3);
		// exact-match class: the overflow pill carries label-pill--more too
		assert.equal((out.match(/class="label-pill"/g) || []).length, 3, out);
		assert.equal(
			(out.match(/class="label-pill label-pill--more"/g) || []).length,
			1,
			out,
		);
		assert.ok(out.includes('+2 more'), out);
	});

	it('returns empty string for missing/empty labels', () => {
		const { labelsHtml } = loadLabelsHtml();
		assert.equal(labelsHtml(undefined), '');
		assert.equal(labelsHtml(null), '');
		assert.equal(labelsHtml([]), '');
		assert.equal(labelsHtml('not-an-array'), '');
		assert.equal(labelsHtml([{ name: '' }]), '');
	});
});

describe('GROM-5 surfaces labels in both views', () => {
	it('queue rows render labels via labelsHtml with a truncation limit', () => {
		assert.match(QUEUE_JS, /import \{[^}]*labelsHtml[^}]*\} from '\.\/utils\.js'/);
		assert.match(QUEUE_JS, /labelsHtml\(b\.labels,\s*3\)/);
		assert.match(QUEUE_JS, /class="row-labels"/);
	});

	it('queue CSS has a wrapping container for the pills', () => {
		assert.match(QUEUE_CSS, /\.row-labels\s*\{[^}]*flex-wrap:\s*wrap/);
	});

	it('bug detail Properties renders a Labels row', () => {
		assert.match(BUG_JS, /import \{[^}]*labelsHtml[^}]*\} from '\.\/utils\.js'/);
		assert.match(BUG_JS, /filter-label">Labels</);
		assert.match(BUG_JS, /labelsHtml\(bug\.labels\)/);
	});

	it('bug detail shows an em dash placeholder when there are no labels', () => {
		assert.match(BUG_JS, /labelsHtml\(bug\.labels\) \|\| '<span class="x-bug-59">—<\/span>'/);
	});

	it('bug detail CSS wraps pills inside the narrow rail', () => {
		assert.match(BUG_CSS, /\.prop-labels\s*\{[^}]*flex-wrap:\s*wrap/);
	});

	it('label pills use semantic tokens only (dark mode + no raw hex)', () => {
		const rules = BADGES_CSS.slice(BADGES_CSS.indexOf('.label-pill {'));
		const block = rules.slice(0, rules.indexOf('.label-pill--more'));
		assert.ok(!/#[0-9a-fA-F]{3,6}/.test(block), 'semantic vars only');
		assert.match(block, /var\(--surface-muted-background\)/);
		assert.match(block, /var\(--border-default\)/);
		assert.match(block, /var\(--text-muted\)/);
	});
});
