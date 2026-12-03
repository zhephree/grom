import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GH #123: staring at a PR with running tests must refresh faster than the
// 60s global overview poll. Static contract for the live CI poll in renderPR().
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const JS = fs
	.readdirSync(JS_DIR)
	.filter((f) => f.endsWith('.js'))
	.sort()
	.map((f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8'))
	.join('\n');

describe('dashboard PR pending-CI live poll', () => {
	it('clears every PR-detail poll key on nav, not just the autofix pair (GROM-15)', () => {
		assert.match(JS, /export function clearPrDetailPolls\(\)/);
		for (const k of [
			'_prAutofixPoll',
			'_prPrPoll',
			'_prChecksPoll',
			'_prChecksPrPoll',
			'_prCiPoll',
		]) {
			assert.ok(
				JS.includes(`'${k}'`),
				`${k} missing from clearPrDetailPolls`,
			);
		}
		const app = fs.readFileSync(path.join(JS_DIR, 'app.js'), 'utf8');
		// both teardown spots: navChanged block + the S.view !== 'pr' guard
		assert.equal((app.match(/clearPrDetailPolls\(\)/g) || []).length, 2);
		// re-rendering a PR drops the previous PR's intervals too
		assert.match(JS, /clearPrDetailPolls\(\);\s*(let autofixPoll = null|const conflictFix = makePrAutofixRunner)/);
	});

	it('does not paint PR detail from a poll or async action whose view moved on (GROM-15)', () => {
		assert.match(JS, /function shouldRenderPr\(repo, prNum\)/);
		// poll edges are `await load(); if (!shouldRenderPr…) return; await
		// renderPR();`; modal completions add comment lines and the S.view='pr'
		// force between guard and paint — allow both shapes.
		const edges =
			JS.match(
				/if \(!shouldRenderPr\(repo, pr(?:Num)?\)\) return;(?:\s*\/\/[^\n]*)*\s*(?:S\.view = 'pr';\s*)?await renderPR\(\);/g,
			) || [];
		// 6 poll edges + mark-ready + merge/pr-action completions (incl. the
		// S.view='pr' forcing ones — the GROM-15 follow-up: foreground merge
		// finishing after nav yanked the view back with the URL unchanged)
		assert.ok(
			edges.length >= 10,
			`expected >= 10 guarded load->renderPR edges, got ${edges.length}`,
		);
	});

	it('polls while the PR is open — fast when pending, slow otherwise', () => {
		assert.match(JS, /function refreshCiState\(\)/);
		assert.ok(JS.includes("pr.ci === 'pending'"));
		assert.ok(
			JS.includes("String(pr.state || 'OPEN').toUpperCase() === 'OPEN'"),
		);
		// slow poll catches a push that restarts checks after green
		assert.ok(
			JS.includes('10000 : 30000') || JS.includes('? 10000 : 30000'),
		);
	});

	it('hits the single-PR endpoint on an interval', () => {
		assert.ok(JS.includes('setInterval(refreshCiState, ciPollFast'));
		assert.ok(JS.includes('/api/prs/${repo}/${prNum}'));
		assert.ok(JS.includes('refreshCiState'));
	});

	it('re-renders on checks/state change and stops when settled', () => {
		assert.match(
			JS,
			/await load\(\);\s*(?:if \(!shouldRenderPr\(repo, pr(?:Num)?\)\) return;\s*)?await renderPR\(\);\s*updateChrome\(\);/,
		);
		assert.match(JS, /function ciRollupSig\(rollup\)/);
	});
});
