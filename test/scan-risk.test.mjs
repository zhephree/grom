import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRisk, parseRiskFooter, isHotPath, isMarkdownOnly, normalizeRisk, isRiskAllowed, meetsMinSeverity } from '../lib/scan/risk.mjs';

describe('scoreRisk', () => {
	it('baselines low/medium and bumps on hot path, importers, size, no test', () => {
		assert.equal(scoreRisk({ category: 'doc-drift', file: 'README.md' }).risk, 'low');
		assert.equal(scoreRisk({ category: 'dead-code', file: 'docs/CHANGELOG.md' }).risk, 'low');
		assert.equal(scoreRisk({ category: 'unknown', file: 'lib/x.js' }).risk, 'medium');
		const hot = scoreRisk({ category: 'dead-code', file: 'src/auth/middleware.js' }, null, { importerCount: 2 });
		assert.equal(hot.risk, 'high');
		const low = scoreRisk({ category: 'dead-code', file: 'lib/util.mjs' }, null, { importerCount: 0 });
		const high = scoreRisk({ category: 'dead-code', file: 'lib/util.mjs' }, null, { importerCount: 5 });
		assert.ok(high.score > low.score);
		const withTest = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { hasAdjacentTest: true });
		const without = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { hasAdjacentTest: false });
		assert.ok(without.score > withTest.score);
		const small = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { lineCount: 5, fileCount: 1 });
		const large = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { lineCount: 120, fileCount: 4 });
		assert.ok(large.score > small.score);
	});
});

describe('path helpers', () => {
	it('detects hot paths and markdown', () => {
		assert.equal(isHotPath('src/auth/login.js'), true);
		assert.equal(isHotPath('lib/payment/stripe.js'), true);
		assert.equal(isHotPath('lib/foo.js'), false);
		assert.equal(isMarkdownOnly('README.md'), true);
		assert.equal(isMarkdownOnly('lib/foo.js'), false);
	});
});

describe('parseRiskFooter', () => {
	it('parses variants and returns last match', () => {
		assert.deepEqual(
			parseRiskFooter('---\n*Risk: low — isolated deletion, 1 file, covered by tests*\n*Created automatically by grom scan*'),
			{ risk: 'low', reason: 'isolated deletion, 1 file, covered by tests' },
		);
		assert.equal(parseRiskFooter('Risk: HIGH - auth module, no tests').risk, 'high');
		assert.equal(parseRiskFooter('Risk: medium – shared util with 3 consumers').risk, 'medium');
		assert.equal(parseRiskFooter('Risk: low — first\nRisk: high — second').risk, 'high');
	});

	it('returns null on missing and caps length', () => {
		assert.equal(parseRiskFooter('no risk here'), null);
		assert.equal(parseRiskFooter(null), null);
		const p = parseRiskFooter(`Risk: medium — ${'a'.repeat(200)}`);
		assert.ok(p.reason.length <= 160);
	});
});

describe('isRiskAllowed (GROM-44)', () => {
	it('threshold is max allowed, off disables, null fails closed', () => {
		assert.equal(normalizeRisk(' Low '), 'low');
		assert.equal(normalizeRisk('bogus'), null);
		assert.equal(isRiskAllowed('low', 'low'), true);
		assert.equal(isRiskAllowed('medium', 'low'), false);
		assert.equal(isRiskAllowed('low', 'medium'), true);
		assert.equal(isRiskAllowed('medium', 'medium'), true);
		assert.equal(isRiskAllowed('high', 'medium'), false);
		assert.equal(isRiskAllowed('high', 'high'), true);
		assert.equal(isRiskAllowed('low', 'high'), true);
		assert.equal(isRiskAllowed('low', 'off'), false);
		assert.equal(isRiskAllowed(null, 'low'), false);
		assert.equal(isRiskAllowed('low', 'bogus'), false);
	});
});

describe('meetsMinSeverity', () => {
	it('treats no floor and unknown severity as pass, rejects below floor', () => {
		assert.equal(meetsMinSeverity('low', null), true);
		assert.equal(meetsMinSeverity('low', 'none'), true);
		assert.equal(meetsMinSeverity(undefined, 'high'), true);
		assert.equal(meetsMinSeverity('critical', 'high'), true);
		assert.equal(meetsMinSeverity('medium', 'high'), false);
		assert.equal(meetsMinSeverity('info', 'low'), false);
	});
});
