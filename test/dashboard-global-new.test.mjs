import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Global-new contract (2026-12-01): scope line names the acting repo,
// visible busy across the async gaps, focus never strands on body,
// one dropdown controller shared with the thumb menu.
// Static pins: dashboard JS has no DOM here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GLOBAL_NEW = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/global-new.js'),
	'utf8',
);
const DROPDOWN = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/dropdown.js'),
	'utf8',
);
const CONTEXT = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/context-menu.js'),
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
const BUTTONS = fs.readFileSync(
	path.join(
		__dirname,
		'..',
		'dashboard/styles/components/buttons.css',
	),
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

	it('scope line is exposed to AT and honest on first paint', () => {
		assert.ok(!INDEX.includes('globalNewScope" aria-hidden'));
		assert.ok(!INDEX.includes('thumbNewScope" aria-hidden'));
		assert.ok(INDEX.includes('id="globalNewScope">pick a repo'));
		assert.ok(INDEX.includes('id="thumbNewScope">pick a repo'));
	});

	it('closed trigger stays scope-blind on purpose, title carries it', () => {
		assert.ok(GLOBAL_NEW.includes('mouseenter'));
		assert.ok(GLOBAL_NEW.includes('New PR or issue in ${repo}'));
		assert.ok(GLOBAL_NEW.includes("btn.setAttribute('title', title)"));
		assert.ok(GLOBAL_NEW.includes("btn.setAttribute('aria-label', title)"));
		assert.ok(GLOBAL_NEW.includes('cramped enough'));
	});

	it('busy is visible: spinner swap + aria-busy, not a silent swallow', () => {
		assert.ok(GLOBAL_NEW.includes('setBusy'));
		assert.ok(GLOBAL_NEW.includes('clearBusy'));
		assert.ok(GLOBAL_NEW.includes('spinner spinner--sm'));
		assert.ok(GLOBAL_NEW.includes("aria-busy', 'true'"));
		assert.ok(GLOBAL_NEW.includes('finally'));
		assert.ok(BUTTONS.includes('.btn.is-busy'));
		assert.ok(BUTTONS.includes('cursor: wait'));
	});

	it('tracker fallback says so instead of failing silent', () => {
		assert.ok(GLOBAL_NEW.includes('trackerFallback'));
		assert.ok(GLOBAL_NEW.includes('defaulting to github'));
	});

	it('focus never strands: anchor on activation, close on focusout', () => {
		assert.ok(GLOBAL_NEW.includes('btn.focus()'));
		assert.ok(DROPDOWN.includes('focusout'));
		assert.ok(DROPDOWN.includes('e.relatedTarget'));
	});

	it('one dropdown controller, thumb is an instance not a fork', () => {
		assert.ok(GLOBAL_NEW.includes("from './dropdown.js'"));
		assert.ok(CONTEXT.includes("from './dropdown.js'"));
		assert.ok(CONTEXT.includes('initDropdownMenu({'));
		assert.ok(!CONTEXT.includes('function openThumbNew'));
		assert.ok(!CONTEXT.includes('function closeThumbNew'));
		assert.ok(DROPDOWN.includes('initDropdownMenu'));
		assert.ok(DROPDOWN.includes("querySelector('[role=\"menuitem\"]')"));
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
		assert.ok(!DROPDOWN.includes('.style.'));
	});
});
