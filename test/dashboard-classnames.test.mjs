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
			if (m) bad.push(`${path.relative(ROOT, f)}: ${[...new Set(m)].join(' ')}`);
		}
		assert.deepEqual(bad, [], 'opaque classes found — use block__element names');
	});

	it('renamed anchors exist where the old hooks lived', () => {
		const css = (f) => fs.readFileSync(path.join(ROOT, 'styles', f), 'utf8');
		assert.match(css('views/bug.css'), /\.bug-detail__toolbar\b/);
		assert.match(css('views/bug.css'), /\.bug-detail__autofix-bar\b/);
		assert.match(css('views/pr.css'), /\.pr-detail__header\b/);
		assert.match(css('views/pr.css'), /\.pr-detail__conflict-modal\b/);
		assert.match(css('views/config.css'), /\.config__grid--2col\b/);
		assert.match(css('views/repo.css'), /\.repo__status-row\b/);
		const dock = fs.readFileSync(path.join(ROOT, 'js/bottom-dock.js'), 'utf8');
		assert.match(dock, /\.bug-detail__autofix-bar/);
	});
});
