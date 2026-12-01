import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// File view distill + harden (2026-11-30): the header carried 8 competing
// controls, the host label lied on non-GitHub hosts, the editor arrow was
// an empty nubbin with no keyboard contract, and copy buttons bound only
// after fetch. Static pins: dashboard JS has no DOM here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/file-view.js'),
	'utf8',
);

describe('dashboard file view header contract', () => {
	it('keeps one primary plus a More menu, not six buttons', () => {
		assert.ok(JS.includes('id="fileMoreMenu"'));
		assert.ok(JS.includes('id="fileMoreBtn"'));
		assert.ok(JS.includes('id="fileCopyPath"'));
		assert.ok(JS.includes('id="fileCopyCmd"'));
		assert.ok(JS.includes('<button role="menuitem" id="fileCopyPath">'));
		assert.ok(!JS.includes('file-view__wrap-toggle"><span'));
	});

	it('editor arrow uses the shared CSS caret, not a doubled icon', () => {
		assert.ok(JS.includes('aria-label="Choose editor"></button>'));
		assert.ok(JS.includes('_wireMenuKeys'));
		assert.ok(JS.includes('_focusFirstItem'));
		assert.ok(JS.includes("'Escape'"));
		assert.ok(JS.includes("'ArrowDown'"));
		assert.ok(JS.includes("'ArrowUp'"));
	});

	it('line chip is its own class, not a status badge', () => {
		assert.ok(JS.includes('class="file-view__line-chip"'));
		assert.ok(!JS.includes('st-in_review'));
	});

	it('host label rides the provider, copy waits for load', () => {
		assert.ok(JS.includes('scmLabel(scm)'));
		assert.ok(!JS.includes('View on GitHub'));
		assert.ok(JS.includes('Still loading'));
		assert.ok(!JS.includes("getElementById('fileCopyPath').addEventListener('click', () => {\n\t\ttry {"));
	});

	it('menus anchor right and flip against the viewport', () => {
		assert.ok(JS.includes('_flipMenu'));
		assert.ok(JS.includes("menu.classList.toggle('is-flip', r.left < 4)"));
		assert.ok(JS.includes("'is-above',"));
	});

	it('rescore leftovers: shared Esc, one menu, menu-voice link, named chip, referrer back', () => {
		assert.ok(!JS.includes('fileBackBtn'));
		assert.ok(JS.includes("getElementById('backBtn')"));
		assert.ok(JS.includes('_wireMenuFocusOut'));
		assert.ok(JS.includes("_closeFileMenu('fileMoreMenu', 'fileMoreBtn')"));
		assert.ok(JS.includes('ghMenuLink'));
		assert.ok(JS.includes('<a role="menuitem"'));
		assert.ok(JS.includes('aria-label="Go to line ${line}"'));
		assert.ok(JS.includes('← PR #${esc(S.fileReturnTo?.selectedPR'));
	});

	it('blob link shares the menuitem box', () => {
		assert.ok(JS.includes('<a role="menuitem"'));
		const css = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/views/file.css'),
			'utf8',
		);
		assert.ok(css.includes(".dropdown a[role='menuitem']"));
		assert.ok(css.includes('text-decoration: none;'));
	});

	it('single dock update per render', () => {
		assert.strictEqual(
			JS.split('scheduleDockUpdate()').length - 1,
			1,
			'one call per render (import has no parens)',
		);
	});
});
