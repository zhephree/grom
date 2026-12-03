import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	staleViewSig,
	staleHotSig,
	staleIsStale,
} from '../dashboard/js/stale-sig.js';

// GH #113 follow-up: the banner cried wolf on cosmetic churn (body.length,
// rollup conclusions, queue order). The hot signature carries only
// act-on-it fields; the quiet tier must stay silent on cosmetic diffs.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const read = (f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8');

function overview() {
	return {
		generatedAt: 't0',
		queue: [{ id: 'b1', title: 'T', status: 'open', priority: 'P1' }],
		repos: [
			{
				repo: 'o/r',
				pendingBugs: [],
				openPRs: [
					{
						number: 1,
						title: 'T',
						body: 'abc',
						state: 'OPEN',
						ci: 'pending',
						mergeable: 'MERGEABLE',
						isDraft: false,
						reviewDecision: '',
						statusCheckRollup: [
							{ name: 'test', conclusion: 'SUCCESS' },
						],
					},
				],
			},
		],
	};
}

describe('dashboard stale banner tiers', () => {
	it('cosmetic churn trips the full sig but not the hot sig', () => {
		const a = overview();
		const b = overview();
		b.repos[0].openPRs[0].title = 'T edited';
		b.repos[0].openPRs[0].body = 'abcdef';
		b.queue = [...a.queue].reverse();
		assert.ok(
			staleIsStale(
				staleViewSig(a, 'prs', {}),
				staleViewSig(b, 'prs', {}),
			),
			'full sig must notice cosmetic edits',
		);
		assert.ok(
			!staleIsStale(
				staleHotSig(a, 'prs', {}),
				staleHotSig(b, 'prs', {}),
			),
			'hot sig must ignore title/body/order churn',
		);
	});

	it('material transitions trip both sigs', () => {
		const a = overview();
		const b = overview();
		b.repos[0].openPRs[0].mergeable = 'CONFLICTING';
		assert.ok(
			staleIsStale(
				staleHotSig(a, 'pr', { repo: 'o/r', pr: 1 }),
				staleHotSig(b, 'pr', { repo: 'o/r', pr: 1 }),
			),
			'conflicting PR must be material',
		);
		const c = overview();
		c.queue = [];
		assert.ok(
			staleIsStale(
				staleHotSig(a, 'queue', {}),
				staleHotSig(c, 'queue', {}),
			),
			'membership change must be material',
		);
	});

	it('a CI pass is material, not cosmetic', () => {
		const a = overview();
		const b = overview();
		b.repos[0].openPRs[0].ci = 'pass';
		assert.ok(
			staleIsStale(
				staleHotSig(a, 'pr', { repo: 'o/r', pr: 1 }),
				staleHotSig(b, 'pr', { repo: 'o/r', pr: 1 }),
			),
			'pending→pass unblocks a waiting merger',
		);
	});

	it('quiet tier renders without the warn wash or chime', () => {
		const bannerJs = read('stale-banner.js');
		assert.ok(
			bannerJs.includes('is-quiet'),
			'quiet variant must exist',
		);
		assert.ok(
			bannerJs.includes('Minor updates available'),
			'quiet copy must differ from the warn copy',
		);
		const css = fs.readFileSync(
			path.join(
				__dirname,
				'..',
				'dashboard/styles/components/banners.css',
			),
			'utf8',
		);
		assert.ok(
			/\.stale-banner\.is-quiet \{[^}]*--surface-muted-background/.test(
				css,
			),
			'quiet variant must drop the warn wash',
		);
	});

	it('dismiss leaves a behind marker until the next paint', () => {
		const bannerJs = read('stale-banner.js');
		assert.ok(bannerJs.includes('S._staleBehind = true'));
		assert.ok(bannerJs.includes('S._staleBehind = false'));
		const ringJs = read('refresh-ring.js');
		assert.ok(ringJs.includes('is-behind'));
	});

	it('ghost subjects route to the list, not a ghost detail', () => {
		const bannerJs = read('stale-banner.js');
		assert.ok(bannerJs.includes('merged or closed while you were reading'));
		assert.ok(bannerJs.includes("S.view = 'prs'"));
		assert.ok(bannerJs.includes("S.view = 'queue'"));
	});
});
