import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMergeConfig, getMergeConfig } from '../lib/config.mjs';
import { reviewGateBlocked } from '../lib/scm/base.mjs';

const DEF = { strategy: 'squash', blockOnChangesRequested: false, autoMergeRisk: 'off' };
describe('merge config + review gate', () => {
	it('normalizes merge config, per-repo precedence and review gate', () => {
		for (const v of [undefined, null, 42]) assert.deepEqual(normalizeMergeConfig(v), DEF);
		assert.deepEqual(normalizeMergeConfig('merge'), { ...DEF, strategy: 'merge' });
		assert.equal(normalizeMergeConfig('bogus').strategy, 'squash');
		assert.deepEqual(normalizeMergeConfig({ strategy: 'rebase', blockOnChangesRequested: true }), { strategy: 'rebase', blockOnChangesRequested: true, autoMergeRisk: 'off' });
		assert.equal(normalizeMergeConfig({ autoMergeRisk: ' Low ' }).autoMergeRisk, 'low');
		assert.equal(normalizeMergeConfig({ autoMergeRisk: 'bogus' }).autoMergeRisk, 'off');
		const cfg = { defaults: { merge: { strategy: 'rebase', blockOnChangesRequested: true } }, repos: { 'o/r': { merge: 'merge' } } };
		assert.deepEqual(getMergeConfig('o/r', cfg), { strategy: 'merge', blockOnChangesRequested: false, autoMergeRisk: 'off' });
		assert.deepEqual(getMergeConfig('o/other', cfg), { strategy: 'rebase', blockOnChangesRequested: true, autoMergeRisk: 'off' });
		assert.deepEqual(getMergeConfig('o/r', { defaults: {}, repos: {} }), DEF);
		const cfg2 = { defaults: { merge: { autoMergeRisk: 'medium' } }, repos: { 'o/r': { merge: { autoMergeRisk: 'low' } } } };
		assert.equal(getMergeConfig('o/r', cfg2).autoMergeRisk, 'low');
		assert.equal(getMergeConfig('o/other', cfg2).autoMergeRisk, 'medium');
		for (const [d, o, want] of [
			['CHANGES_REQUESTED', { blockOnChangesRequested: true }, true],
			['CHANGES_REQUESTED', { blockOnChangesRequested: false }, false],
			['changes_requested', { blockOnChangesRequested: true }, true],
			['CHANGES_REQUESTED', { blockOnChangesRequested: true, force: true }, false],
			...['APPROVED', 'COMMENTED', null, undefined, ''].map((d) => [d, { blockOnChangesRequested: true }, false]),
		]) assert.equal(reviewGateBlocked(d, o), want, `${d}/${JSON.stringify(o)}`);
	});
});
