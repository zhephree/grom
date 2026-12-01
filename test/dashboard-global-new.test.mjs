import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Global-new contract (2026-12-01): scope line names the acting repo,
// busy guard across the async gaps, focus never strands on body.
// Static pins: dashboard JS has no DOM here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GLOBAL_NEW = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/global-new.js'),
	'utf8',
);
const INDEX = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/index.html'),
	'utf8',
);
const LAYOUT = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/layout.css'),
	'utf8',
);

describe('global-new contracts', () => {
	it('menus carry a scope line, not bare kind labels', () => {
		assert.ok(INDEX.includes('id="globalNewScope"'));
		assert.ok(INDEX.includes('id="thumbNewScope"'));
		assert.ok(GLOBAL_NEW.includes('syncScope'));
		assert.ok(GLOBAL_NEW.includes('pick a repo'));
		assert.ok(GLOBAL_NEW.includes('`in ${repo}`'));
	});

	it('trigger title tracks scope for hover users', () => {
		assert.ok(GLOBAL_NEW.includes('mouseenter'));
		assert.ok(GLOBAL_NEW.includes('New PR or issue in ${repo}'));
		assert.ok(GLOBAL_NEW.includes("btn.setAttribute('title', title)"));
		assert.ok(GLOBAL_NEW.includes("btn.setAttribute('aria-label', title)"));
	});

	it('busy guard blocks stacked creation fetches', () => {
		assert.ok(GLOBAL_NEW.includes("btn.classList.contains('is-busy')"));
		assert.ok(GLOBAL_NEW.includes("btn.classList.add('is-busy')"));
		assert.ok(GLOBAL_NEW.includes('aria-disabled'));
		assert.ok(GLOBAL_NEW.includes('finally'));
	});

	it('focus never strands: anchor on activation, close on focusout', () => {
		assert.ok(GLOBAL_NEW.includes('btn.focus()'));
		assert.ok(GLOBAL_NEW.includes('focusout'));
		assert.ok(GLOBAL_NEW.includes('e.relatedTarget'));
	});

	it('scope line fits: wider menu, ellipsis, no new hues', () => {
		assert.ok(LAYOUT.includes('min-width: 200px'));
		assert.ok(LAYOUT.includes('#globalNewScope'));
		assert.ok(LAYOUT.includes('#thumbNewScope'));
		assert.ok(LAYOUT.includes('text-overflow: ellipsis'));
	});

	it('menu flips when the right pin would clip the viewport', () => {
		assert.ok(GLOBAL_NEW.includes('flipIfClipped'));
		assert.ok(GLOBAL_NEW.includes('getBoundingClientRect'));
		assert.ok(GLOBAL_NEW.includes("'is-flip'"));
		assert.ok(GLOBAL_NEW.includes('< 8'));
		// stale flip must not poison the next measurement (alternating opens)
		assert.ok(GLOBAL_NEW.includes("menu.classList.remove('is-flip')"));
		assert.ok(LAYOUT.includes('.global-new-wrap .dropdown.is-flip'));
	});

	it('no inline styles on the creation path', () => {
		assert.ok(!GLOBAL_NEW.includes('.style.'));
	});
});
