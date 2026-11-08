import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMergeConfig, getMergeConfig } from '../lib/config.mjs';
import { reviewGateBlocked } from '../lib/scm/base.mjs';

// Opt-in CHANGES_REQUESTED merge gate: defaults.merge / repos[repo].merge
// blockOnChangesRequested. Strings stay valid forever; force overrides.
describe('merge config normalization', () => {
  it('absent merge means squash with no gate', () => {
    assert.deepEqual(normalizeMergeConfig(undefined), { strategy: 'squash', blockOnChangesRequested: false });
    assert.deepEqual(normalizeMergeConfig(''), { strategy: 'squash', blockOnChangesRequested: false });
    assert.deepEqual(normalizeMergeConfig(null), { strategy: 'squash', blockOnChangesRequested: false });
  });

  it('strategy strings pass through', () => {
    assert.deepEqual(normalizeMergeConfig('squash'), { strategy: 'squash', blockOnChangesRequested: false });
    assert.deepEqual(normalizeMergeConfig('merge'), { strategy: 'merge', blockOnChangesRequested: false });
    assert.deepEqual(normalizeMergeConfig('rebase'), { strategy: 'rebase', blockOnChangesRequested: false });
  });

  it('unknown strategy falls back to squash', () => {
    assert.equal(normalizeMergeConfig('bogus').strategy, 'squash');
  });

  it('object shape keeps strategy and gate', () => {
    assert.deepEqual(normalizeMergeConfig({ strategy: 'rebase', blockOnChangesRequested: true }), { strategy: 'rebase', blockOnChangesRequested: true });
    assert.deepEqual(normalizeMergeConfig({ blockOnChangesRequested: true }), { strategy: 'squash', blockOnChangesRequested: true });
    assert.deepEqual(normalizeMergeConfig({}), { strategy: 'squash', blockOnChangesRequested: false });
  });

  it('non-object junk falls back to defaults', () => {
    assert.deepEqual(normalizeMergeConfig(42), { strategy: 'squash', blockOnChangesRequested: false });
  });
});

describe('getMergeConfig precedence', () => {
  it('per-repo string wins over everything', () => {
    const cfg = { defaults: { merge: { strategy: 'rebase', blockOnChangesRequested: true } }, repos: { 'o/r': { merge: 'merge' } } };
    assert.deepEqual(getMergeConfig('o/r', cfg), { strategy: 'merge', blockOnChangesRequested: false });
  });

  it('per-repo object wins', () => {
    const cfg = { defaults: { merge: { blockOnChangesRequested: true } }, repos: { 'o/r': { merge: { strategy: 'rebase' } } } };
    assert.deepEqual(getMergeConfig('o/r', cfg), { strategy: 'rebase', blockOnChangesRequested: false });
  });

  it('falls back to defaults.merge', () => {
    const cfg = { defaults: { merge: { strategy: 'rebase', blockOnChangesRequested: true } }, repos: {} };
    assert.deepEqual(getMergeConfig('o/r', cfg), { strategy: 'rebase', blockOnChangesRequested: true });
  });

  it('absent everywhere means squash with no gate', () => {
    assert.deepEqual(getMergeConfig('o/r', { defaults: {}, repos: {} }), { strategy: 'squash', blockOnChangesRequested: false });
    assert.deepEqual(getMergeConfig('o/r', null), { strategy: 'squash', blockOnChangesRequested: false });
  });
});

describe('reviewGateBlocked matrix', () => {
  it('blocks CHANGES_REQUESTED only when the flag is on', () => {
    assert.equal(reviewGateBlocked('CHANGES_REQUESTED', { blockOnChangesRequested: true }), true);
    assert.equal(reviewGateBlocked('CHANGES_REQUESTED', { blockOnChangesRequested: false }), false);
    assert.equal(reviewGateBlocked('CHANGES_REQUESTED', {}), false);
  });

  it('matches case-insensitively', () => {
    assert.equal(reviewGateBlocked('changes_requested', { blockOnChangesRequested: true }), true);
  });

  it('force overrides the gate', () => {
    assert.equal(reviewGateBlocked('CHANGES_REQUESTED', { blockOnChangesRequested: true, force: true }), false);
  });

  it('other decisions never block', () => {
    for (const d of ['APPROVED', 'COMMENTED', null, undefined, '']) {
      assert.equal(reviewGateBlocked(d, { blockOnChangesRequested: true }), false, String(d));
    }
  });
});
