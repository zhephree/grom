import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { scoreRisk, parseRiskFooter, isHotPath, isMarkdownOnly } from '../lib/scan/risk.mjs';

describe('scoreRisk', () => {
	it('doc-drift defaults to low', () => {
		const r = scoreRisk({ category: 'doc-drift', file: 'README.md' });
		assert.equal(r.risk, 'low');
		assert.ok(r.score <= 30);
		assert.ok(r.factors.some(f => /doc-drift/i.test(f)));
	});

	it('dead-code isolated single file is medium or lower', () => {
		const r = scoreRisk({ category: 'dead-code', file: 'lib/foo.mjs' }, null, { importerCount: 0, hasAdjacentTest: true, fileCount: 1, lineCount: 5 });
		assert.ok(['low', 'medium'].includes(r.risk));
	});

	it('hot path bumps to high', () => {
		const r = scoreRisk({ category: 'dead-code', file: 'src/auth/middleware.js' }, null, { importerCount: 2 });
		assert.equal(r.risk, 'high');
		assert.ok(r.factors.some(f => /hot path/i.test(f)));
	});

	it('markdown-only is low regardless of category', () => {
		const r = scoreRisk({ category: 'dead-code', file: 'docs/CHANGELOG.md' });
		assert.equal(r.risk, 'low');
	});

	it('many importers raises risk', () => {
		const low = scoreRisk({ category: 'dead-code', file: 'lib/util.mjs' }, null, { importerCount: 0 });
		const high = scoreRisk({ category: 'dead-code', file: 'lib/util.mjs' }, null, { importerCount: 5 });
		assert.ok(high.score > low.score);
		assert.equal(high.risk, 'high');
	});

	it('no adjacent test raises score', () => {
		const withTest = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { hasAdjacentTest: true });
		const without = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { hasAdjacentTest: false });
		assert.ok(without.score > withTest.score);
	});

	it('large diff raises risk', () => {
		const small = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { lineCount: 5, fileCount: 1 });
		const large = scoreRisk({ category: 'dead-code', file: 'lib/a.mjs' }, null, { lineCount: 120, fileCount: 4 });
		assert.ok(large.score > small.score);
	});

	it('unknown category treated as medium baseline', () => {
		const r = scoreRisk({ category: 'unknown', file: 'lib/x.js' });
		assert.equal(r.risk, 'medium');
	});
});

describe('isHotPath', () => {
	it('detects auth/payment/migration/infra', () => {
		assert.equal(isHotPath('src/auth/login.js'), true);
		assert.equal(isHotPath('lib/payment/stripe.js'), true);
		assert.equal(isHotPath('migrations/001.sql'), true);
		assert.equal(isHotPath('infra/deploy.sh'), true);
		assert.equal(isHotPath('lib/foo.js'), false);
	});
});

describe('isMarkdownOnly', () => {
	it('detects .md files', () => {
		assert.equal(isMarkdownOnly('README.md'), true);
		assert.equal(isMarkdownOnly('docs/guide.md'), true);
		assert.equal(isMarkdownOnly('lib/foo.js'), false);
	});
});

describe('parseRiskFooter', () => {
	it('parses Risk: low — reason', () => {
		const p = parseRiskFooter('---\n*Risk: low — isolated deletion, 1 file, covered by tests*\n*Created automatically by grom scan*');
		assert.deepEqual(p, { risk: 'low', reason: 'isolated deletion, 1 file, covered by tests' });
	});

	it('parses with dash and case insensitive', () => {
		const p = parseRiskFooter('Risk: HIGH - auth module, no tests');
		assert.equal(p.risk, 'high');
		assert.equal(p.reason, 'auth module, no tests');
	});

	it('returns last match when multiple', () => {
		const p = parseRiskFooter('Risk: low — first\nRisk: high — second');
		assert.equal(p.risk, 'high');
		assert.equal(p.reason, 'second');
	});

	it('returns null on missing', () => {
		assert.equal(parseRiskFooter('no risk here'), null);
		assert.equal(parseRiskFooter(''), null);
		assert.equal(parseRiskFooter(null), null);
	});

	it('caps reason length', () => {
		const long = 'a'.repeat(200);
		const p = parseRiskFooter(`Risk: medium — ${long}`);
		assert.ok(p.reason.length <= 160);
	});

	it('handles em dash variants', () => {
		const p = parseRiskFooter('Risk: medium – shared util with 3 consumers');
		assert.equal(p.risk, 'medium');
	});
});
