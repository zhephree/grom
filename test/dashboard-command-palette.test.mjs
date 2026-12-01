import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Command palette contracts (2026-12-01): P0 dead toggle, capped discovery,
// single repo rows, query preservation. Static pins: dashboard JS has no DOM here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PALETTE = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/command-palette.js'),
	'utf8',
);
const SEARCH = fs.readFileSync(
	path.join(
		__dirname,
		'..',
		'dashboard/js/command-palette-search.js',
	),
	'utf8',
);

describe('command palette contracts', () => {
	it('every static run is callable — no arrow returning a bare function', () => {
		assert.ok(PALETTE.includes('run: () => toggleNavStats(),'));
		// forbid `run: () => name,` (renders, scores, does nothing);
		// bare refs (`run: followPalette`) stay allowed — they are callable
		const bad = [...PALETTE.matchAll(/run: \(\) => ([A-Za-z_$][\w$]*),/g)];
		assert.deepEqual(
			bad.map((m) => m[1]),
			[],
		);
	});

	it('discovery view is capped like filtered queries, with totals', () => {
		assert.ok(!SEARCH.includes('if (!String(q ||')) // no empty-query bypass
		assert.ok(
			SEARCH.includes(
				'return { items: out.slice(0, MAX_PER_GROUP), total',
			),
		);
		assert.ok(PALETTE.includes('cmd-palette__more'));
		assert.ok(PALETTE.includes('type to narrow'));
		assert.ok(
			PALETTE.includes('Arrows navigate · Enter selects · Esc closes'),
		);
	});

	it('repo focus rows only list on a focus query, state rides the sub', () => {
		assert.ok(SEARCH.includes('wantsFocus'));
		assert.ok(SEARCH.includes(".includes('focus')"));
		assert.ok(SEARCH.includes('● focused · '));
	});

	it('hints tell the truth: nav rows blank, acting keys kept', () => {
		assert.ok(!PALETTE.includes("hint: 'G'"));
		assert.ok(!PALETTE.includes("hint: 'T'"));
		assert.ok(!PALETTE.includes("hint: 'P'"));
		assert.ok(!PALETTE.includes("hint: 'R'"));
		assert.ok(!PALETTE.includes("hint: 'N'"));
		assert.ok(PALETTE.includes("hint: 'A'"));
		assert.ok(PALETTE.includes("hint: 'M'"));
		assert.ok(PALETTE.includes("hint: '?'"));
	});

	it('repo rows disclose the focus keyword', () => {
		assert.ok(SEARCH.includes('type focus to set focus'));
	});

	it('recent group surfaces MRU verbatim', () => {
		assert.ok(SEARCH.includes("label: 'Recent'"));
		assert.ok(SEARCH.includes('byId'));
	});

	it('sub highlights when the title has no hit', () => {
		assert.ok(PALETTE.includes('titleHit'));
		assert.ok(PALETTE.includes('highlightMatch(e.sub'));
		assert.ok(PALETTE.includes('pendingQuery'));
		assert.ok(PALETTE.includes('openPalette()'));
		assert.ok(
			PALETTE.includes(
				'No results — try a bug id, owner/repo, or command',
			),
		);
	});
});
