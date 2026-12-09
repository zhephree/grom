import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// grom-72: mid viewports (split-screen / vertical tablet) broke two ways —
// the topbar wrapped into two rows, and the scan category tables clipped
// past the card instead of scrolling.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const layoutCss = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/layout.css'),
	'utf8',
);
const configCss = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/views/config.css'),
	'utf8',
);
const HTML = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/index.html'),
	'utf8',
);
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/config.js'),
	'utf8',
);

describe('dashboard mid-width topbar (grom-72)', () => {
	it('collapses nav pills into the hamburger between phone and desktop', () => {
		assert.ok(
			/@media \(min-width: 641px\) and \(max-width: 1023px\)[\s\S]*?\.nav--in-topbar \{\s*display: none;/.test(
				layoutCss,
			),
			'pills hide in the mid range',
		);
		assert.ok(
			/@media \(min-width: 641px\) and \(max-width: 1023px\)[\s\S]*?\.mobile-nav-wrap \{\s*display: inline-flex;/.test(
				layoutCss,
			),
			'hamburger shows in the mid range',
		);
	});

	it('keeps controls, not chrome, at the narrow end of mid', () => {
		assert.ok(
			layoutCss.includes('.brand-link .brand'),
			'brand wordmark rule exists for trimming',
		);
		assert.ok(
			layoutCss.includes('.refresh-btn__label'),
			'refresh label rule exists for icon-only mode',
		);
	});

	it('hamburger is a generic icon button, not a view label', () => {
		assert.ok(
			HTML.includes('aria-label="Navigation menu"><svg'),
			'trigger is an icon with a generic accessible name',
		);
		assert.ok(
			!HTML.includes('mobileNavLabel'),
			'no per-view label in the trigger',
		);
	});

	it('nav lives in exactly one place per width', () => {
		assert.ok(
			!HTML.includes('data-mobile-nav="config"'),
			'config stays on the gear, not duplicated in the hamburger',
		);
		assert.ok(
			/mobile-nav-wrap \.mobile-nav-btn \{\s*min-height: 32px/.test(
				layoutCss,
			),
			'hamburger matches desktop control height',
		);
	});
});

describe('dashboard scan table overflow (grom-72)', () => {
	it('wraps every scan table in a scroll container', () => {
		assert.ok(
			/\.config__table-wrap \{\s*overflow-x: auto;/.test(configCss),
			'tables scroll instead of clipping',
		);
		// markup lives in JS strings and view templates (GROM-GR-68) —
		// count both so migrating a table never reads as unwrapping it
		const viewsDir = path.join(__dirname, '..', 'dashboard/views');
		const viewHtml = fs
			.readdirSync(viewsDir, { recursive: true })
			.filter((f) => f.endsWith('.html'))
			.map((f) => fs.readFileSync(path.join(viewsDir, f), 'utf8'))
			.join('\n');
		const wraps =
			(JS.match(/config__table-wrap/g) || []).length +
			(viewHtml.match(/config__table-wrap/g) || []).length;
		// 3 opening divs
		assert.ok(wraps >= 3, `expected 3 wrapped tables, found ${wraps}`);
	});
});
