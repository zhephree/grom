import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMergeConfig, getMergeConfig } from '../lib/config.mjs';
import { reviewGateBlocked } from '../lib/scm/base.mjs';

describe('merge config normalization', () => {
	it('absent/junk falls back, strings and objects pass through', () => {
		assert.deepEqual(normalizeMergeConfig(undefined), { strategy: 'squash', blockOnChangesRequested: false });
		assert.deepEqual(normalizeMergeConfig(null), { strategy: 'squash', blockOnChangesRequested: false });
		assert.deepEqual(normalizeMergeConfig(42), { strategy: 'squash', blockOnChangesRequested: false });
		assert.deepEqual(normalizeMergeConfig('merge'), { strategy: 'merge', blockOnChangesRequested: false });
		assert.equal(normalizeMergeConfig('bogus').strategy, 'squash');
		assert.deepEqual(normalizeMergeConfig({ strategy: 'rebase', blockOnChangesRequested: true }), { strategy: 'rebase', blockOnChangesRequested: true });
	});
});

describe('getMergeConfig precedence', () => {
	it('per-repo wins, then defaults, then squash', () => {
		const cfg = { defaults: { merge: { strategy: 'rebase', blockOnChangesRequested: true } }, repos: { 'o/r': { merge: 'merge' } } };
		assert.deepEqual(getMergeConfig('o/r', cfg), { strategy: 'merge', blockOnChangesRequested: false });
		assert.deepEqual(getMergeConfig('o/other', cfg), { strategy: 'rebase', blockOnChangesRequested: true });
		assert.deepEqual(getMergeConfig('o/r', { defaults: {}, repos: {} }), { strategy: 'squash', blockOnChangesRequested: false });
	});
});

describe('reviewGateBlocked matrix', () => {
	it('blocks CHANGES_REQUESTED only when on, case-insensitive, force overrides', () => {
		assert.equal(reviewGateBlocked('CHANGES_REQUESTED', { blockOnChangesRequested: true }), true);
		assert.equal(reviewGateBlocked('CHANGES_REQUESTED', { blockOnChangesRequested: false }), false);
		assert.equal(reviewGateBlocked('changes_requested', { blockOnChangesRequested: true }), true);
		assert.equal(reviewGateBlocked('CHANGES_REQUESTED', { blockOnChangesRequested: true, force: true }), false);
		for (const d of ['APPROVED', 'COMMENTED', null, undefined, '']) {
			assert.equal(reviewGateBlocked(d, { blockOnChangesRequested: true }), false, String(d));
		}
	});
});
