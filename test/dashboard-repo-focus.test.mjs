import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Repo-focus contract (2026-12-01): persistent exit, Focus/Open disambiguation,
// single menu builder + controller, toast on stale links, menu-local search,
// no inline styles, shared plural. Static pins: dashboard JS has no DOM here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FOCUS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/repo-focus.js'),
	'utf8',
);
const CHROME = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/chrome.js'),
	'utf8',
);
const VIEWS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/repo-views.js'),
	'utf8',
);
const INDEX = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/index.html'),
	'utf8',
);
const UTILS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/utils.js'),
	'utf8',
);
const REPO_CSS = fs.readFileSync(
	path.join(
		__dirname,
		'..',
		'dashboard/styles/components/repo-select.css',
	),
	'utf8',
);

describe('repo-focus contracts', () => {
	it('no inline clear affordance — pill stays exactly as it was', () => {
		assert.ok(!INDEX.includes('repoSelectClear'));
		assert.ok(!INDEX.includes('repoMenuClear'));
		assert.ok(!FOCUS.includes('syncClearButtons'));
		assert.ok(!FOCUS.includes('has-clear'));
		assert.ok(!REPO_CSS.includes('repo-clear'));
	});

	it('explainer copy stays out of the menus', () => {
		assert.ok(!FOCUS.includes('repo-select-menu__about'));
		assert.ok(!FOCUS.includes('Open just visits it'));
	});

	it('keyboard focus mimics the palette selected wash', () => {
		assert.ok(REPO_CSS.includes('--blue-50'));
		assert.ok(REPO_CSS.includes('selected-dark-background'));
		assert.ok(REPO_CSS.includes("[role='menuitem']:focus-visible"));
	});

	it('repo rows offer Focus next to Open, distinctly wired', () => {
		assert.ok(VIEWS.includes('data-repo-focus'));
		assert.ok(VIEWS.includes("aria-label=\"Focus ${esc(r.repo)}"));
		assert.ok(VIEWS.includes('setGlobalRepo'));
		assert.ok(VIEWS.includes('dataset.repoFocus'));
	});

	it('stale shared links toast once instead of failing silent', () => {
		assert.ok(FOCUS.includes('noteBadRepo'));
		assert.ok(FOCUS.includes('badRepoWarned'));
		assert.ok(FOCUS.includes('not found — showing All repos'));
		assert.ok(FOCUS.includes("import { updateChrome, showToast } from './chrome.js'"));
	});

	it('one builder + one controller own both menus', () => {
		assert.ok(FOCUS.includes('function repoMenuItems('));
		assert.ok(FOCUS.includes('function attachRepoMenu('));
		assert.ok(FOCUS.includes('function paintRepoMenu('));
		// no second copy of the keyboard/behavior matrix
		const closes = FOCUS.match(/const close = \(returnFocus\) =>/g) || [];
		assert.equal(closes.length, 1);
	});

	it('menus filter in place without losing typed text', () => {
		assert.ok(FOCUS.includes('data-menu-filter'));
		assert.ok(FOCUS.includes('applyMenuFilter'));
		assert.ok(FOCUS.includes('menu.dataset.filter'));
		assert.ok(FOCUS.includes("querySelectorAll('[data-repo]:not(.is-hidden)')"));
		// the menuitem display rules (id-scoped flex) beat the global
		// .is-hidden utility — filtered rows need an equal-specificity hide
		assert.ok(
			REPO_CSS.includes("#repoSelectMenu [role='menuitem'].is-hidden"),
		);
	});

	it('no inline styles on the focus path', () => {
		assert.ok(!FOCUS.includes('.style.'));
		assert.ok(!CHROME.includes('thumbOpen.style'));
		assert.ok(!CHROME.includes('thumbBody.style'));
	});

	it('counts use the shared plural helper', () => {
		assert.ok(UTILS.includes('export function plural'));
		assert.ok(FOCUS.includes("plural(totalBugs, 'bug', 'bugs')"));
		assert.ok(!FOCUS.includes('const plural ='));
	});

	it('reduced-motion respected on repo scroll', () => {
		assert.ok(FOCUS.includes('prefers-reduced-motion'));
	});
});
