import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { statusBadge } from '../dashboard/js/utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

describe('statusBadge agent claim', () => {
	it('agent-claimed in_progress renders a rattle pill', () => {
		const html = statusBadge('in_progress', { claimedByAgent: true });
		assert.match(html, /is-agent/);
		assert.match(html, /<grom-rattle preset="breathe"/);
		assert.match(html, /In Progress/);
		assert.match(html, /title="Agent working"/);
	});

	it('label-only agent claim renders the rattle too', () => {
		const html = statusBadge('in_progress', { labels: ['Agent'] });
		assert.match(html, /is-agent/);
		assert.match(html, /<grom-rattle/);
	});

	it('human in_progress stays a static pill', () => {
		const html = statusBadge('in_progress', { claimedByAgent: false });
		assert.doesNotMatch(html, /grom-rattle/);
		assert.doesNotMatch(html, /is-agent/);
		assert.match(html, /In Progress/);
		const bare = statusBadge('in_progress');
		assert.doesNotMatch(bare, /grom-rattle/);
	});

	it('other statuses are unaffected', () => {
		assert.doesNotMatch(
			statusBadge('blocked', { claimedByAgent: true }),
			/grom-rattle/,
		);
		assert.doesNotMatch(
			statusBadge('resolved', { claimedByAgent: true }),
			/grom-rattle/,
		);
		assert.match(statusBadge('open', null), /Open/);
	});
});

describe('statusBadge agent pill clipping (grom-73)', () => {
	it('agent pill opts out of the status ellipsis clip', () => {
		const css = fs.readFileSync(
			path.join(
				__dirname,
				'..',
				'dashboard/styles/components/badges.css',
			),
			'utf8',
		);
		assert.ok(
			/\.badge\.st-in_progress\.is-agent\s*\{\s*overflow:\s*visible;/.test(
				css,
			),
			'fallback-font braille is taller than the 14px line box — hidden clips the top dots',
		);
	});
});
