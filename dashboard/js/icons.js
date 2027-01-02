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
// Keep names stable (`check`, `x`, `circle-x`, `warning`, `lock`)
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
	pause: {
		inner: '<path d="M5.5 4v8M10.5 4v8"/>',
		strokeWidth: 1.6,
	},
	play: {
		inner: '<path d="M5.5 3.8 12 8l-6.5 4.2z"/>',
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
	// compass (config rail: Discovery — finding local checkouts)
	compass: {
		inner: '<circle cx="8" cy="8" r="6"/><path d="M11 5 8.8 8.8 5 11 7.2 7.2z"/>',
		strokeWidth: 1.6,
	},
	// bolt (config rail: Automation — agents, models, autofix)
	bolt: {
		inner: '<path d="M10 2 4 9h3.5L6 14l6-7H8.5z"/>',
		strokeWidth: 1.6,
	},
	// scan (config rail: Scanning — viewfinder corners + finding dot)
	scan: {
		inner: '<path d="M2.5 6V4.5a2 2 0 0 1 2-2H6M10 2.5h1.5a2 2 0 0 1 2 2V6M13.5 10v1.5a2 2 0 0 1-2 2H10M6 13.5H4.5a2 2 0 0 1-2-2V10"/><circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none"/>',
		strokeWidth: 1.6,
	},
	// bell (config rail: Notifications)
	bell: {
		inner: '<path d="M8 2a4.5 4.5 0 0 1 4.5 4.5c0 2.4.7 3.1 1.2 3.5H2.3c.5-.4 1.2-1.1 1.2-3.5A4.5 4.5 0 0 1 8 2z"/><circle cx="8" cy="12.2" r="1" fill="currentColor" stroke="none"/>',
		strokeWidth: 1.6,
	},
	// globe (config rail: Network — serve host/port)
	globe: {
		inner: '<circle cx="8" cy="8" r="6"/><path d="M8 2c1.7 0 3 2.7 3 6s-1.3 6-3 6-3-2.7-3-6 1.3-6 3-6z"/><path d="M2 8h12"/>',
		strokeWidth: 1.6,
	},
	// moon (config rail: Appearance — theme)
	moon: {
		inner: '<path d="M13.2 10A5.8 5.8 0 0 1 6 2.8a5.8 5.8 0 1 0 7.2 7.2z"/>',
		strokeWidth: 1.6,
	},
	// stack (config rail: Tasks — job queue layers)
	stack: {
		inner: '<path d="M8 2.5 13.8 5.2 8 7.9 2.2 5.2z"/><path d="M2.5 9.5 8 12.5l5.5-3"/>',
		strokeWidth: 1.6,
	},
	// terminal (config rail: Shell log)
	terminal: {
		inner: '<rect x="3" y="4" width="10" height="8" rx="1.5"/><path d="M5.5 6.8 7.3 8.6l-1.8 1.8M9 10.4h2"/>',
		strokeWidth: 1.6,
	},
	// trash (config rail: Cleanup)
	trash: {
		inner: '<path d="M2.5 4.5h11M6.5 4.5v-1a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v1"/><path d="M4 4.5h8l-.6 7.2a1.6 1.6 0 0 1-1.6 1.5H6.2a1.6 1.6 0 0 1-1.6-1.5z"/>',
		strokeWidth: 1.6,
	},
	// folder (config rail: Repos)
	folder: {
		inner: '<path d="M2.5 5A1.5 1.5 0 0 1 4 3.5h2.8L8.3 5.5H12A1.5 1.5 0 0 1 13.5 7v4.5a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5z"/>',
		strokeWidth: 1.6,
	},
	// inbox (empty states: all-clear / no results)
	inbox: {
		inner: '<path d="M2.5 9.5 3.5 4h9l1 5.5v2a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 11.5z"/><path d="M2.5 9.5H6a2 2 0 0 0 4 0h3.5"/>',
		strokeWidth: 1.6,
	},
	// discussion (linked decision thread)
	discussion: {
		inner: '<path d="M2.5 3.5h11v7.5H7.2L4.2 13.2V11H2.5z"/><path d="M5 6h6M5 8.2h4"/>',
		strokeWidth: 1.5,
	},
	// handoff (task waiting on a person)
	handoff: {
		inner: '<circle cx="5.5" cy="4.6" r="1.7"/><path d="M2.6 12.6a3 3 0 0 1 5.8 0"/><path d="M9.6 8h3.6M11.5 6.1 13.4 8l-1.9 1.9"/>',
		strokeWidth: 1.5,
	},
	// git-branch (empty states: no open PRs)
	'git-branch': {
		inner: '<circle cx="5" cy="4" r="1.6"/><circle cx="5" cy="12" r="1.6"/><circle cx="11" cy="8" r="1.6"/><path d="M5 5.6v4.8M6.6 7H9.4"/>',
		strokeWidth: 1.6,
	},
	// file (empty states: no file selected / no diff)
	file: {
		inner: '<path d="M4 2.5h5.5L12.5 5.5V13.5H4z"/><path d="M9.5 2.5v3h3"/>',
		strokeWidth: 1.6,
	},
	// notification-type icons (16-grid, ICONS.md)
	'pull-request': {
		inner: '<circle cx="3.8" cy="3.4" r="1.4"/><circle cx="3.8" cy="12.6" r="1.4"/><path d="M3.8 4.8v6.4"/><path d="M12.2 3.2v5a3 3 0 0 1-3 3H8.4"/><path d="M9.8 9.4 8.2 11.2l1.6 1.8"/>',
		strokeWidth: 1.6,
	},
	autofix: {
		inner: '<path d="M2.6 13.4 7.4 8.6"/><path d="M10.9 1.9 11.75 3.75 13.6 4.6 11.75 5.45 10.9 7.3 10.05 5.45 8.2 4.6 10.05 3.75z"/>',
		strokeWidth: 1.6,
	},
	deploy: {
		inner: '<path d="M8 10.5V4M4.9 7.1 8 4l3.1 3.1"/><path d="M3 13h10"/>',
		strokeWidth: 1.6,
	},
	bug: {
		inner: '<rect x="5.2" y="4.8" width="5.6" height="8.4" rx="2.8"/><path d="M6.3 4.8 5.2 2.8M9.7 4.8l1.1-2M5 7.8H3M11 7.8h2M5 11h-2M11 11h2"/>',
		strokeWidth: 1.6,
	},
	model: {
		inner: '<rect x="4" y="4" width="8" height="8" rx="1.5"/><rect x="6.5" y="6.5" width="3" height="3" rx=".7"/><path d="M8 2.3V4M8 12v1.7M2.3 8H4M12 8h1.7"/>',
		strokeWidth: 1.6,
	},
	provider: {
		inner: '<path d="M6 2.5v3M10 2.5v3M4.8 5.5h6.4v2.2a3.2 3.2 0 0 1-6.4 0z"/><path d="M8 10.9v2.6"/>',
		strokeWidth: 1.6,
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
