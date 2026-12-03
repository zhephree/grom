import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Mobile thumb-bar batch contracts (28/40 first run): the refresh tap must
// not navigate, the teaser must announce itself, the context trigger must
// clear 44px, and the Scope list must stay usable at repo scale.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const read = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');
const JS = fs
	.readdirSync(JS_DIR)
	.filter((f) => f.endsWith('.js'))
	.sort()
	.map((f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8'))
	.join('\n');
const HTML = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/index.html'),
	'utf8',
);
const layoutCss = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/layout.css'),
	'utf8',
);

describe('dashboard thumb bar batch', () => {
	it('refresh and New taps never bubble to the teaser handler', () => {
		// bar-level navigation is scoped to the teaser body, not the bar
		assert.ok(JS.includes("getElementById('thumbNextBody')"));
		assert.ok(!JS.includes("getElementById('thumbBar')?.addEventListener"));
	});

	it('teaser announces itself on the Open button', () => {
		assert.ok(JS.includes('Open next up: ${nextLabel}'));
	});

	it('context trigger clears the 44px coarse floor', () => {
		assert.match(
			layoutCss,
			/\.context-menu-btn \{[^}]*min-height: 44px/,
		);
	});

	it('scope list filters as you type and stays scroll-capped', () => {
		assert.ok(HTML.includes('id="ctxRepoSearch"'));
		assert.ok(JS.includes("getElementById('ctxRepoSearch')"));
		assert.match(layoutCss, /#ctxRepoList \{[^}]*max-height: 264px/);
	});

	it('teaser is a real button with a hinted search', () => {
		assert.ok(
			HTML.includes(
				'<button type="button" class="thumb-bar__next" id="thumbNextBody"',
			),
		);
		assert.ok(HTML.includes('ctx-repo-hint'));
		assert.ok(JS.includes("setAttribute('role', 'status')"));
	});
});
