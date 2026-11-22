import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GROM-34: opaque x-view-nn classes renamed to semantic block__element names.
// Guard so no new x-* classes slip back into the dashboard.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..', 'dashboard');

function walk(dir, out = []) {
	for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
		const p = path.join(dir, e.name);
		if (e.isDirectory()) walk(p, out);
		else if (/\.(css|js|html)$/.test(e.name)) out.push(p);
	}
	return out;
}

describe('dashboard semantic classnames (GROM-34)', () => {
	it('no x-view-nn classes remain in dashboard css/js/html', () => {
		const bad = [];
		for (const f of walk(ROOT)) {
			const t = fs.readFileSync(f, 'utf8');
			const m = t.match(/\bx-[a-z]+-[0-9]+[a-z0-9-]*/g);
			if (m)
				bad.push(
					`${path.relative(ROOT, f)}: ${[...new Set(m)].join(' ')}`,
				);
		}
		assert.deepEqual(
			bad,
			[],
			'opaque classes found — use block__element names',
		);
	});
});

describe('dashboard dark washes (dark-mode legibility)', () => {
	// every full-width state wash with a fixed light background must have a
	// dark override — otherwise theme text goes unreadable (auto-merge row).
	it('row and card washes have :root[data-theme=dark] overrides', () => {
		const tokens = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/tokens.css'),
			'utf8',
		);
		const dark = (sel) =>
			assert.match(
				tokens,
				new RegExp(
					`:root\\[data-theme='dark'\\][^{]*\\.${sel.replace(/:/g, '\\:').replace(/\./g, '\\.')}(?![\\w-])`,
				),
				`missing dark override for ${sel}`,
			);
		for (const sel of [
			'pr-row.is-selected',
			'pr-row.is-automerge',
			'pr-row.is-mergefail',
			'pr-row.is-autofix',
			'pr-row.is-conflict',
			'pr-inline-head.is-conflict',
			'queue-row.is-selected',
			'bug-row.is-selected',
			'rail-step.is-waiting',
			'rail-step.is-warn',
			'rail-step.is-error',
			'lifecycle-card.is-closed',
			'bug-detail__not-found',
			'bug-detail__staged-banner',
		])
			dark(sel);
	});

	it('light pills have dark variants', () => {
		const tokens = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/styles/tokens.css'),
			'utf8',
		);
		for (const sel of [
			'pill--warn',
			'pill--ok',
			'pill--auto',
			'pill--ci',
			'review-badge--changes',
			'review-badge--approved',
			'mini-pill--ok',
		]) {
			assert.match(
				tokens,
				new RegExp(
					`:root\\[data-theme='dark'\\][^{]*\\.${sel}(?![\\w-])`,
				),
				`missing dark variant for ${sel}`,
			);
		}
	});
});

describe('dashboard primary nav (scan-a11y-73011a)', () => {
	// the Queue/Repos/PRs pills were click-only divs; scan flagged navRepos
	// again under a second id, so pin the markup instead of trusting rescan.
	it('Queue/Repos/PRs pills are natively keyboard-operable controls', () => {
		const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
		assert.match(
			html,
			/<nav[^>]*id="globalNav"[^>]*aria-label="Primary"/,
			'primary nav needs a nav landmark',
		);
		for (const id of ['navQueue', 'navRepos', 'navPRs']) {
			assert.match(
				html,
				new RegExp(`<(button|a)[^>]*id="${id}"`),
				`${id} must be a button or link so keyboard users can reach it`,
			);
		}
	});
});

describe('dashboard renamed anchors (GROM-34)', () => {
	it('renamed anchors exist where the old hooks lived', () => {
		const css = (f) =>
			fs.readFileSync(path.join(ROOT, 'styles', f), 'utf8');
		assert.match(css('views/bug.css'), /\.bug-detail__toolbar\b/);
		assert.match(css('views/bug.css'), /\.bug-detail__autofix-bar\b/);
		assert.match(css('views/pr.css'), /\.pr-detail__header\b/);
		assert.match(css('views/pr.css'), /\.pr-detail__conflict-modal\b/);
		assert.match(css('views/config.css'), /\.config__grid--2col\b/);
		assert.match(css('views/repo.css'), /\.repo__status-row\b/);
		const dock = fs.readFileSync(
			path.join(ROOT, 'js/bottom-dock.js'),
			'utf8',
		);
		assert.match(dock, /\.bug-detail__autofix-bar/);
	});
});
