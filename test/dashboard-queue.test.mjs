import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static contract for the queue row open guard (P0: row click stole
// bulk intent). Rows navigate only on explicit affordances — title,
// Open button, keyboard Enter — never from controls, the checkbox
// cell, or a pointer drag. No DOM here; these pin the markers the
// guard depends on so a bare row-navigate can't come back silently.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/queue.js'),
	'utf8',
);

describe('queue row open guard', () => {
	it('rows carry no role=link (nested buttons must not sit in a link)', () => {
		assert.ok(
			!JS.includes('data-bug-row="${esc(b.id)}" tabindex="0" role="link"'),
			'bug-row template must not use role=link',
		);
	});

	it('row clicks go through the open-click guard', () => {
		assert.ok(
			JS.includes('isRowOpenClick(e, el)'),
			'row click handler must call isRowOpenClick',
		);
		assert.ok(
			JS.includes('.bulk-check-hit'),
			'guard must exempt the bulk checkbox cell',
		);
	});

	it('pointer movement suppresses drag-to-navigate', () => {
		assert.ok(
			JS.includes('trackRowPress(el)'),
			'rows must record press position for drag disambiguation',
		);
		assert.ok(
			JS.includes('Math.hypot(e.clientX - p.x, e.clientY - p.y)'),
			'guard must compare press-to-click distance',
		);
	});

	it('filter clarity: badge, chips, and per-dimension clear', () => {
		const filters = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/filters.js'),
			'utf8',
		);
		assert.ok(
			filters.includes('activeQueueFilters'),
			'filters.js must compute the active-filter chip list',
		);
		assert.ok(
			filters.includes('data-clear-filter'),
			'chips must carry a per-dimension clear target',
		);
		assert.ok(
			JS.includes('activeFilters'),
			'queue must render the active-filter chip row',
		);
		assert.ok(
			JS.includes('activeChips.length'),
			'Filter button must show the active count',
		);
	});

	it('row quieter: one primary, PR ref demoted to quiet mono', () => {
		assert.ok(
			JS.includes('row-pr-link'),
			'PR ref must render as quiet mono in the ID cell',
		);
		assert.ok(
			!JS.includes('btn btn--pr"'),
			'queue must not emit the competing PR button',
		);
		assert.ok(
			!JS.includes('View bug →'),
			'row primary must read Open in all cases',
		);
	});

	it('keyboard discoverability: head ? button plus overlay', () => {
		assert.ok(
			JS.includes('kbd-head-btn'),
			'queue must keep the ? shortcut button in the list head',
		);
		assert.ok(
			JS.includes('openShortcutOverlay'),
			'queue must provide the full shortcut overlay',
		);
		assert.ok(
			JS.includes("e.key === '?'"),
			'? key must open the shortcut overlay',
		);
		assert.ok(
			JS.includes("e.key === '/'"),
			'/ key must focus search',
		);
	});

	it('rescore follow-ups: sort button, group roles, honest chips', () => {
		const FS = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/filters.js'),
			'utf8',
		);
		// P1: sort pill is a real button that cycles the sort order
		assert.ok(
			JS.includes('ctrl-pill ctrl-pill--btn'),
			'sort pill must be a button, not a static span',
		);
		assert.ok(
			FS.includes("closest('#queueSortMenu')") ||
				JS.includes('queueSortMenu'),
			'sort control must anchor a real sort menu',
		);
		// P1: one row contract — group roles + shared guarded click
		assert.ok(
			!JS.includes('role="link"'),
			'queue rows must not claim link role over nested buttons',
		);
		assert.ok(
			JS.includes('role="group" aria-label'),
			'queue rows must name themselves as groups',
		);
		const prList = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/pr-list.js'),
			'utf8',
		);
		assert.ok(
			prList.includes('role="group" aria-label'),
			'PR rows must share the group contract',
		);
		assert.ok(
			prList.includes("from './queue.js'"),
			'PR rows must reuse the shared open-click guard',
		);
		// P2: one chip per value so Filter (n) counts honestly
		assert.ok(
			FS.includes("dim: 'prio'"),
			'priorities must chip per value, not per dimension',
		);
		assert.ok(
			FS.includes("dim: 'status'"),
			'statuses must chip per value, not per dimension',
		);
		assert.ok(
			FS.includes("case 'status':"),
			'per-value chips must clear per value',
		);
		// P2: scan explainer must reach touch + SR, not just title hover
		const utils = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/utils.js'),
			'utf8',
		);
		assert.ok(
			utils.includes('`${label}: ${tip}`'),
			'scan badge must announce its explainer',
		);
		// Sam: chip × must meet the 44px coarse target
		const css = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/views/queue.css'),
			'utf8',
		);
		assert.ok(
			css.includes('.filter-chip__x') && css.includes('min-width: 44px'),
			'chip × must clear the 44px touch target',
		);
		// Alex: j/k must not teleport focus out of the topbar
		assert.ok(
			JS.includes("closest?.('.topbar')"),
			'j/k must ignore keystrokes from topbar focus',
		);
	});

	it('round 3: sort menu, shared head, named groups', () => {
		assert.ok(
			JS.includes('queueSortMenu'),
			'sort pill must anchor a real menu, not a blind cycle',
		);
		// every QUEUE_SORT_* name used in this module must be imported —
		// a missing import is a runtime ReferenceError on first render
		const filtersImport = JS.slice(
			JS.indexOf("from './filters.js'") - 400,
			JS.indexOf("from './filters.js'"),
		);
		for (const name of ['QUEUE_SORT_VALUES', 'QUEUE_SORT_LABELS']) {
			if (JS.replace(filtersImport, '').includes(name)) {
				assert.ok(
					filtersImport.includes(name),
					`${name} is used but not imported from filters.js`,
				);
			}
		}
		assert.ok(
			JS.includes('menuitemradio'),
			'sort options must expose radio semantics with a checked current',
		);
		assert.ok(
			JS.includes('listHeadHtml('),
			'queue must render through the shared list-head helper',
		);
		const prList = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/pr-list.js'),
			'utf8',
		);
		assert.ok(
			prList.includes('listHeadHtml('),
			'PRs must render through the shared list-head helper',
		);
		assert.ok(
			prList.includes(".closest?.('.topbar')"),
			'PR j/k must ignore keystrokes from topbar focus',
		);
		assert.ok(
			JS.includes('activate to open') && prList.includes('activate to open'),
			'both row contracts must announce the open action',
		);
		assert.ok(
			!JS.includes('kbd-legend"'),
			'legend row must be folded away, keeping only the head ? button',
		);
		assert.ok(
			JS.includes('kbd-head-btn'),
			'the ? affordance must live in the list head',
		);
		const layoutCss = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/layout.css'),
			'utf8',
		);
		const pillBlock = layoutCss.slice(
			layoutCss.indexOf('.ctrl-pill {'),
			layoutCss.indexOf('.ctrl-pill {') + 300,
		);
		assert.ok(
			pillBlock.includes('button-primary-background-color') &&
				pillBlock.includes('button-primary-text-color'),
			'sort pill must ride the primary tokens so dark mode inverts it',
		);
		const queueCss = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/views/queue.css'),
			'utf8',
		);
		assert.ok(
			queueCss.includes("#queueSortMenu [role='menuitemradio']"),
			'sort menu options must have their own touch-sized styling',
		);
		// heads are quick-toggle sort buttons, pill is the full menu —
		// two controls with distinct roles, panel select stays out
		assert.ok(
			JS.includes('data-sort-col'),
			'table heads must be clickable sort toggles',
		);
		const filtersJs = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/filters.js'),
			'utf8',
		);
		assert.ok(
			filtersJs.includes("#tableHead [data-sort-col]"),
			'head clicks must drive setQueueSort',
		);
		const html = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/index.html'),
			'utf8',
		);
		assert.ok(
			!html.includes('id="filterSort"'),
			'filter panel must not host a second sort select',
		);
	});

	it('scan onboard: plain microcopy, disabled mixed submit', () => {
		assert.ok(
			!JS.includes('(MIXED_SOURCES)'),
			'user-facing copy must not expose the internal code',
		);
		assert.ok(
			JS.includes('needs one source'),
			'mixed-source notice must name the fix',
		);
		assert.ok(
			JS.includes('isMixed'),
			'mixed-source submit must be gated, not warn-then-400',
		);
		assert.ok(
			JS.includes('Promote as tracker issue'),
			'Promote must say what it does in its accessible name',
		);
		const utils = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/utils.js'),
			'utf8',
		);
		assert.ok(
			utils.includes('SCAN_STATUS_TIP'),
			'scan status pills must carry plain-language explainers',
		);
	});

	it('round 4: heads toggle, pill chooses, no native dialogs', () => {
		// heads quick-toggle, pill menu chooses, panel select stays out
		assert.ok(
			JS.includes('data-sort-col'),
			'table heads must be clickable sort toggles',
		);
		const html = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/index.html'),
			'utf8',
		);
		assert.ok(
			!html.includes('id="filterSort"'),
			'filter panel must not host a second sort select',
		);
		// P1 chrome: hint folded to title, single sticky bar
		assert.ok(
			!JS.includes('no deploy gate for bugs</span>'),
			'bulk hint must not spend a chrome row on jargon',
		);
		assert.ok(
			JS.includes('no deploy gate'),
			'the gate fact must survive as a tooltip, not vanish',
		);
		// P1 keyboard bulk: Space + Shift+arrows
		assert.ok(
			JS.includes("e.key === ' '"),
			'Space must toggle bulk on the focused row',
		);
		assert.ok(
			JS.includes('dir && e.shiftKey'),
			'Shift+arrows must extend the bulk range',
		);
		// P2: no native dialogs in queue flows
		assert.ok(
			!/[^a-zA-Z]alert\(/.test(JS),
			'queue must not use native alert()',
		);
		assert.ok(
			!/[^a-zA-Z]confirm\(/.test(JS),
			'queue must not use native confirm()',
		);
		assert.ok(
			JS.includes('Retry promote'),
			'failed promote must offer an inline retry',
		);
		// P3: honest placeholder + expanded chips
		assert.ok(
			html.includes('title, id, or path'),
			'search placeholder must name all matched fields',
		);
		assert.ok(
			JS.includes('activeChips.length > 8'),
			'chips must stay expanded to 8 before collapsing',
		);
	});

	it('sort menus flip inside the card instead of clipping', () => {
		// .list-card clips overflow and .dropdown is right-aligned, so a
		// menu opened from a left-of-center pill gets cut (phone widths).
		// both lists measure against the card on open and flip to
		// left-aligned via class only — no inline styles, no portals.
		const prJs = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/pr-list.js'),
			'utf8',
		);
		const queueCss = fs.readFileSync(
			path.join(
				__dirname,
				'..',
				'dashboard/styles/views/queue.css',
			),
			'utf8',
		);
		assert.ok(
			queueCss.includes('.sort-menu-wrap .dropdown.is-flip'),
			'flipped alignment must be class-driven in CSS',
		);
		assert.ok(
			queueCss.includes('.sort-menu-wrap .dropdown'),
			'menu must carry its own scroll guard, not the card clip',
		);
		for (const [name, src] of [
			['queue', JS],
			['pr-list', prJs],
		]) {
			assert.ok(
				src.includes("classList.toggle('is-flip'"),
				`${name} sort menu must flip against the card on open`,
			);
			assert.ok(
				src.includes("closest('.list-card')"),
				`${name} flip must measure against .list-card`,
			);
		}
		assert.ok(
			!/\.style\.(left|top|visibility)/.test(JS + prJs),
			'sort menus must not position via inline styles',
		);
	});
});
