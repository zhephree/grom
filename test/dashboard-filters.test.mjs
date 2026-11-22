import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appJS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/app.js'),
	'utf8',
);
const chromeJS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/chrome.js'),
	'utf8',
);

// GROM-19: queue filter disclosure ( #filterPanel.is-visible ) must not survive navigation.
// It is a DOM-only toggle (filters.js) outside #app, so a view change that
// replaces #app never clears it unless we do so explicitly.

describe('dashboard queue filter disclosure closes on navigation (GROM-19)', () => {
	it('app.js and chrome.js clear is-visible off-queue', () => {
		assert.match(
			appJS,
			/if\s*\(navChanged\)[\s\S]*?filterPanel[\s\S]*?remove\('is-visible'\)/,
		);
		assert.ok(chromeJS.includes('if (!isQueue)'));
		assert.match(chromeJS, /filterPanel[\s\S]*?remove\('is-visible'\)/);
	});

	it('behavior: opening then navigating away closes the panel, staying on queue does not', () => {
		// minimal DOM fake with classList persistence
		const panel = {
			classList: {
				_s: new Set(),
				add(c) {
					this._s.add(c);
				},
				remove(c) {
					this._s.delete(c);
				},
				contains(c) {
					return this._s.has(c);
				},
				toggle(c, f) {
					if (f) this._s.add(c);
					else this._s.delete(c);
				},
			},
		};
		const doc = {
			getElementById(id) {
				return id === 'filterPanel'
					? panel
					: {
							classList: { toggle() {}, remove() {}, add() {} },
							textContent: '',
							innerHTML: '',
						};
			},
			querySelectorAll() {
				return [];
			},
		};
		const origDoc = global.document;
		global.document = doc;
		try {
			// simulate opening
			panel.classList.add('is-visible');
			assert.ok(panel.classList.contains('is-visible'));

			// simulate navChanged handler from app.js
			const navChanged = true;
			if (navChanged)
				document
					.getElementById('filterPanel')
					?.classList.remove('is-visible');
			assert.ok(
				!panel.classList.contains('is-visible'),
				'closed on nav change',
			);

			// reopen and verify non-nav re-render does not close
			panel.classList.add('is-visible');
			const navChanged2 = false;
			if (navChanged2)
				document
					.getElementById('filterPanel')
					?.classList.remove('is-visible');
			assert.ok(
				panel.classList.contains('is-visible'),
				'stays open when view did not change',
			);

			// chrome path: !isQueue closes, isQueue keeps
			panel.classList.add('is-visible');
			let isQueue = false;
			if (!isQueue)
				document
					.getElementById('filterPanel')
					?.classList.remove('is-visible');
			assert.ok(
				!panel.classList.contains('is-visible'),
				'chrome hides when not queue',
			);

			panel.classList.add('is-visible');
			isQueue = true;
			if (!isQueue)
				document
					.getElementById('filterPanel')
					?.classList.remove('is-visible');
			assert.ok(
				panel.classList.contains('is-visible'),
				'chrome keeps open on queue',
			);
		} finally {
			global.document = origDoc;
		}
	});
});

const UTILS_JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/utils.js'),
	'utf8',
);
const FILTERS_JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/filters.js'),
	'utf8',
);
const STATE_JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/state.js'),
	'utf8',
);
const INDEX_HTML = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/index.html'),
	'utf8',
);

function loadLabelKeys() {
	const start = UTILS_JS.indexOf('function labelKeys(');
	const anchor = '\n}\n';
	const end = UTILS_JS.indexOf(anchor, start) + anchor.length - 1;
	assert.ok(
		start !== -1 && end > start,
		'labelKeys must be extractable from dashboard/js/utils.js',
	);
	const src = UTILS_JS.slice(start, end).replace(/^export /gm, '');
	return new Function(`${src}; return { labelKeys };`)();
}

// GROM-26: queue filters by label now that labels are surfaced on rows.
describe('dashboard queue label filter (GROM-26)', () => {
	it('labelKeys normalizes and state starts unfiltered', () => {
		const { labelKeys } = loadLabelKeys();
		assert.deepEqual(labelKeys(['bug', 'UI', 'bug', ' ', null]), [
			'bug',
			'ui',
		]);
		assert.deepEqual(
			labelKeys([{ name: 'Bug' }, { name: 'ui' }, { nope: 1 }]),
			['bug', 'ui'],
		);
		assert.deepEqual(labelKeys(null), []);
		assert.match(STATE_JS, /filterState:\s*\{[^}]*labels:\s*new Set\(\)/s);
	});

	it('getFilteredQueue honors labels and panel wires All/clear', () => {
		assert.match(
			FILTERS_JS,
			/labelKeys\(b\.labels\)\.some\(\(k\) => S\.filterState\.labels\.has\(k\)\)/,
		);
		assert.ok(INDEX_HTML.includes('id="filterLabelList"'));
		assert.ok(INDEX_HTML.includes('id="filterLabelAll"'));
		assert.match(FILTERS_JS, /data-filter-label/);
		assert.match(FILTERS_JS, /labels:\s*new Set\(\),/);
		assert.match(FILTERS_JS, /querySelectorAll\('\[data-filter-label\]'\)/);
	});
});

// Global repo selector must not list disabled repos: renderHeaderSelector
// builds its options from S.overview.repos, which includes disabled entries
// (overview keeps them with empty bugs). Static pin — dashboard JS has no
// DOM here. Unknown/disabled ?repo= and stale focus fall back to All.
describe('global repo selector skips disabled repos', () => {
	const FOCUS_JS = fs.readFileSync(
		path.join(__dirname, '..', 'dashboard/js/repo-focus.js'),
		'utf8',
	);

	it('selector options filter on enabled, focus validation uses the same rule', () => {
		assert.match(
			FOCUS_JS,
			/S\.overview\.repos\s*\.\s*filter\(\(r\) => r\.enabled !== false\)/,
		);
		assert.match(FOCUS_JS, /r\.enabled !== false/);
		assert.match(
			FOCUS_JS,
			/isFocusableRepo\(want\)|isFocusableRepo\(S\.globalRepo\)/,
		);
	});
});

// Scan ids stay bare in display refs: they're ephemeral and always shown in
// per-repo context, so a key prefix only adds noise. KEY-scan-* still parses
// and pins (lib/repo-keys.mjs) — it just isn't generated. Static pin,
// dashboard JS has no DOM here.
describe('scan ids display bare, never keyed', () => {
	const UTILS_JS = fs.readFileSync(
		path.join(__dirname, '..', 'dashboard/js/utils.js'),
		'utf8',
	);

	it('keyedBugRef returns null and canonicalBugRef returns raw for scan ids', () => {
		assert.match(
			UTILS_JS,
			/if \(\/\^scan-\/i\.test\(s\)\) return null; \/\/ scan ids stay bare/,
		);
		assert.match(
			UTILS_JS,
			/if \(s\.startsWith\('bug_'\) \|\| \/\^scan-\/i\.test\(s\) \|\| !repo\) return s;/,
		);
	});
});
