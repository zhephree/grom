// icons.js — shared line-drawing SVG icon set (no emoji / no text-symbol glyphs).
//
// Single source of truth so output is consistent and a different icon set can
// be swapped in by editing ONE table (ICON_SET) — no call sites change.
//
// House style (applied to every icon in `icon()`, independent of the set):
//   viewBox 0 0 16 16, fill=none, stroke=currentColor, rounded caps/joins,
//   aria-hidden + focusable=false (decorative; meaning lives in the label).
//
// To swap icon sets: replace the inner markup / viewBox in ICON_SET entries.
// Keep names stable (`check`, `x`, `circle-x`, `warning`, `lock`, `sparkles`)
// so callers keep working. A future external `.svg`-file set only needs to
// re-export `icon()` with the same names; nothing else changes.

/** @typedef {{ viewBox?: string, inner: string, strokeWidth?: number }} IconDef */

/** @type {Record<string, IconDef>} */
export const ICON_SET = {
	// plain check (replaces ✓ when used as an icon)
	check: { inner: '<path d="m4 8.5 3.5 3.5L12 5"/>', strokeWidth: 1.8 },
	// plain X (replaces ✕ / ✗ when used as an icon)
	x: { inner: '<path d="m4 4 8 8M12 4l-8 8"/>', strokeWidth: 1.8 },
	// circled X (replaces ⊘ when used as an icon)
	'circle-x': {
		inner: '<circle cx="8" cy="8" r="6.5"/><path d="m5.5 5.5 5 5M10.5 5.5l-5 5"/>',
		strokeWidth: 1.6,
	},
	// warning triangle (replaces ⚠ when used as an icon)
	warning: {
		inner: '<path d="M8 2.5 14.5 13.5h-13z"/><path d="M8 7v3"/><path d="M8 11.6v.4"/>',
		strokeWidth: 1.6,
	},
	// padlock (replaces 🔒 when used as an icon)
	lock: {
		inner: '<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>',
		strokeWidth: 1.6,
	},
	// sparkle (replaces ✨ when used as an icon)
	sparkles: {
		inner: '<path d="M8 2.5 9.2 6.8 13.5 8 9.2 9.2 8 13.5 6.8 9.2 2.5 8 6.8 6.8z"/>',
		strokeWidth: 1.4,
	},
	// copy sheets (replaces ⧉ when used as an icon)
	copy: {
		inner: '<rect x="5.8" y="5.8" width="6.7" height="6.7" rx="1.5"/><path d="M10.5 5.8V4.3a1.8 1.8 0 0 0-1.8-1.8H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 1.8 1.8h1.5"/>',
		strokeWidth: 1.6,
	},
	// stop square (replaces ⏹ when used as an icon)
	stop: {
		inner: '<rect x="4.5" y="4.5" width="7" height="7" rx="1.5"/>',
		strokeWidth: 1.6,
	},
	// chevrons (replace ＋/− collapse glyphs and ▼▲ carets as icons)
	'chevron-down': {
		inner: '<path d="m4 6 4 4 4-4"/>',
		strokeWidth: 1.8,
	},
	'chevron-up': {
		inner: '<path d="m4 10 4-4 4 4"/>',
		strokeWidth: 1.8,
	},
	// plus / minus (collapse affordance — folded shows plus, open shows minus)
	plus: { inner: '<path d="M8 3v10M3 8h10"/>', strokeWidth: 1.8 },
	minus: { inner: '<path d="M3 8h10"/>', strokeWidth: 1.8 },
	// down arrow (replaces ↓ when used as an icon; → · … stay as text)
	'arrow-down': {
		inner: '<path d="M8 2.5v11M4.8 9.8 8 13l3.2-3.2"/>',
		strokeWidth: 1.8,
	},
	// filled dot (replaces ● / · when used as a status icon)
	dot: {
		inner: '<circle cx="8" cy="8" r="4" fill="currentColor" stroke="none"/>',
		strokeWidth: 1.6,
	},
	// clock (replaces ◷ merge-pending/auto-merge waiting markers)
	clock: {
		inner: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 2"/>',
		strokeWidth: 1.6,
	},
	// half circle (replaces ◐ draft markers)
	half: {
		inner: '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" stroke="none"/>',
		strokeWidth: 1.6,
	},
	// external link (replaces ↗ used as an icon — renders as emoji on iOS)
	external: {
		inner: '<path d="M6.5 3.5H3.5v9h9V9.5M9 3h4v4M13 3l-5.5 5.5"/>',
		strokeWidth: 1.6,
	},
	// refresh (replaces ↻ / ⟳ used as icons)
	refresh: {
		inner: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2v3h-3"/>',
		strokeWidth: 1.6,
	},
	// hamburger (mobile nav; mirrors the inline markup in index.html)
	menu: {
		inner: '<path d="M2 4.5h12M2 8h12M2 11.5h12"/>',
		strokeWidth: 1.6,
	},
	// magnifier (command palette; mirrors the inline markup in index.html)
	search: {
		inner: '<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L13.5 13.5"/>',
		strokeWidth: 1.6,
	},
	// gear (config; scaled from the product's own 24-grid gear, same teeth)
	gear: {
		inner: '<path d="M12.51 6.79L14.58 6.96L14.58 9.04L12.51 9.21L12.04 10.33L13.39 11.92L11.92 13.39L10.33 12.04L9.21 12.51L9.04 14.58L6.96 14.58L6.79 12.51L5.67 12.04L4.08 13.39L2.61 11.92L3.96 10.33L3.49 9.21L1.42 9.04L1.42 6.96L3.49 6.79L3.96 5.67L2.61 4.08L4.08 2.61L5.67 3.96L6.79 3.49L6.96 1.42L9.04 1.42L9.21 3.49L10.33 3.96L11.92 2.61L13.39 4.08L12.04 5.67Z"/><circle cx="8" cy="8" r="1.87"/>',
		strokeWidth: 1.6,
	},
	// chevron-right (replaces › used as an icon; up/down already exist)
	'chevron-right': {
		inner: '<path d="m6 4 4 4-4 4"/>',
		strokeWidth: 1.8,
	},
};

const DEFAULT_VIEWBOX = '0 0 16 16';
const DEFAULT_STROKE_WIDTH = 1.6;

/**
 * Render an icon as an inline SVG string.
 * @param {string} name key in ICON_SET
 * @param {{size?: number, strokeWidth?: number, className?: string}} [opts]
 * @returns {string} trusted HTML (no user data)
 */
export function icon(name, opts = {}) {
	const def = ICON_SET[name];
	if (!def) return '';
	const size = opts.size ?? 16;
	const w = opts.strokeWidth ?? def.strokeWidth ?? DEFAULT_STROKE_WIDTH;
	const viewBox = def.viewBox ?? DEFAULT_VIEWBOX;
	const cls =
		'icon icon--' + name + (opts.className ? ' ' + opts.className : '');
	return (
		`<svg class="${cls}" viewBox="${viewBox}" width="${size}" height="${size}" ` +
		`fill="none" stroke="currentColor" stroke-width="${w}" ` +
		`stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">` +
		`${def.inner}</svg>`
	);
}
