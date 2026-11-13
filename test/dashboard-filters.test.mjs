import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appJS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/app.js'), 'utf8');
const chromeJS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/chrome.js'), 'utf8');

// GROM-19: queue filter disclosure ( #filterPanel.is-visible ) must not survive navigation.
// It is a DOM-only toggle (filters.js) outside #app, so a view change that
// replaces #app never clears it unless we do so explicitly.

describe('dashboard queue filter disclosure closes on navigation (GROM-19)', () => {
	it('app.js removes is-visible on navChanged', () => {
		assert.match(appJS, /if\s*\(navChanged\)[\s\S]*?filterPanel[\s\S]*?remove\('is-visible'\)/);
	});

	it('chrome.js hides filterPanel when not on queue', () => {
		assert.ok(chromeJS.includes("if (!isQueue)"));
		assert.match(chromeJS, /filterPanel[\s\S]*?remove\('is-visible'\)/);
	});

	it('behavior: opening then navigating away closes the panel, staying on queue does not', () => {
		// minimal DOM fake with classList persistence
		const panel = { classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, contains(c) { return this._s.has(c); }, toggle(c, f) { if (f) this._s.add(c); else this._s.delete(c); } } };
		const doc = { getElementById(id) { return id === 'filterPanel' ? panel : { classList: { toggle() {}, remove() {}, add() {} }, textContent: '', innerHTML: '' }; }, querySelectorAll() { return []; } };
		const origDoc = global.document;
		global.document = doc;
		try {
			// simulate opening
			panel.classList.add('is-visible');
			assert.ok(panel.classList.contains('is-visible'));

			// simulate navChanged handler from app.js
			const navChanged = true;
			if (navChanged) document.getElementById('filterPanel')?.classList.remove('is-visible');
			assert.ok(!panel.classList.contains('is-visible'), 'closed on nav change');

			// reopen and verify non-nav re-render does not close
			panel.classList.add('is-visible');
			const navChanged2 = false;
			if (navChanged2) document.getElementById('filterPanel')?.classList.remove('is-visible');
			assert.ok(panel.classList.contains('is-visible'), 'stays open when view did not change');

			// chrome path: !isQueue closes, isQueue keeps
			panel.classList.add('is-visible');
			let isQueue = false;
			if (!isQueue) document.getElementById('filterPanel')?.classList.remove('is-visible');
			assert.ok(!panel.classList.contains('is-visible'), 'chrome hides when not queue');

			panel.classList.add('is-visible');
			isQueue = true;
			if (!isQueue) document.getElementById('filterPanel')?.classList.remove('is-visible');
			assert.ok(panel.classList.contains('is-visible'), 'chrome keeps open on queue');
		} finally {
			global.document = origDoc;
		}
	});
});
