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
			SEARCH.includes('return { items: out.slice(0, listCap), total'),
		);
		assert.ok(SEARCH.includes('setListCap'));
		assert.ok(SEARCH.includes('resetListCap'));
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
		assert.ok(SEARCH.includes('"f <name>" focuses it'));
	});

	it('explicit focus prefix needs no recall of the magic word', () => {
		assert.ok(SEARCH.includes("startsWith('f ')"));
		assert.ok(SEARCH.includes("startsWith('focus:')"));
		assert.ok(SEARCH.includes('focusMode'));
	});

	it('hints tell the truth: nav rows blank, acting keys kept', () => {
		assert.ok(!PALETTE.includes("hint: 'G'"));
		assert.ok(!PALETTE.includes("hint: 'T'"));
		assert.ok(!PALETTE.includes("hint: 'P'"));
		assert.ok(!PALETTE.includes("hint: 'R'"));
		assert.ok(!PALETTE.includes("hint: 'N'"));
		assert.ok(!PALETTE.includes("hint: '↵'"));
		assert.ok(PALETTE.includes("hint: 'A'"));
		assert.ok(PALETTE.includes("hint: 'M'"));
		assert.ok(PALETTE.includes("hint: '?'"));
	});

	it('focus keyword disclosed, trap is SR-safe, theme persists', () => {
		assert.ok(PALETTE.includes('"f <name>" focuses a repo'));
		assert.ok(PALETTE.includes('tabindex="-1"'));
		assert.ok(PALETTE.includes('cmdPaletteStatus'));
		assert.ok(PALETTE.includes('aria-live="polite"'));
		assert.ok(PALETTE.includes("localStorage.setItem(THEME_KEY, v)"));
	});

	it('shift+enter lifts the cap instead of running', () => {
		assert.ok(PALETTE.includes('e.shiftKey'));
		assert.ok(PALETTE.includes('expandListCap()'));
		assert.ok(PALETTE.includes('Shift+Enter for more'));
	});

	it('repo rows disclose the focus keyword', () => {
		assert.ok(SEARCH.includes('"f <name>" focuses it'));
	});

	it('recent group surfaces MRU verbatim', () => {
		assert.ok(SEARCH.includes("label: 'Recent'"));
		assert.ok(SEARCH.includes('byId'));
	});

	it('focus intent is one predicate every consumer shares', () => {
		assert.ok(SEARCH.includes('isFocusQuery'));
		assert.ok(SEARCH.includes("startsWith('f ')"));
		assert.ok(SEARCH.includes("startsWith('focus:')"));
		assert.ok(PALETTE.includes('isFocusQuery(query)'));
	});

	it('focus query pulls repos ahead of bugs and prs', () => {
		assert.ok(SEARCH.includes("groups.findIndex((g) => g.key === 'repos')"));
		assert.ok(SEARCH.includes('groups.splice(at, 0, reposGroup)'));
	});

	it('sub highlights when the title has no hit', () => {
		assert.ok(PALETTE.includes('titleHit'));
		assert.ok(PALETTE.includes('highlightMatch(e.sub'));
	});

	it('failed runs reopen with the query intact, empty states guide', () => {
		assert.ok(PALETTE.includes('pendingQuery'));
		assert.ok(PALETTE.includes('openPalette()'));
		assert.ok(PALETTE.includes('aria-live="polite"'));
		assert.ok(PALETTE.includes('cmdPaletteStatus'));
		assert.ok(PALETTE.includes('aria-current'));
		assert.ok(PALETTE.includes('setItem(THEME_KEY, v)'));
		assert.ok(
			PALETTE.includes(
				'No results — try a bug id, owner/repo, or command',
			),
		);
	});

	it('highlight marks one contiguous run, not confetti', () => {
		assert.ok(SEARCH.includes('longest contiguous run'));
	});
});
