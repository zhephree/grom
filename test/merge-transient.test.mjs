import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isTransientMergeError } from '../lib/scm/base.mjs';

// The GraphQL internal error gh surfaces with a tracking id (e.g. PR #139:
// "GraphQL: Something went wrong while executing your query ... DB5F:...")
// is transient like a 504 — retryable, not a PR defect.
describe('isTransientMergeError', () => {
	it('matches the GraphQL something-went-wrong internal error', () => {
		assert.equal(
			isTransientMergeError(
				'GraphQL: Something went wrong while executing your query on 2026-11-10T16:26:31Z. Please include `DB5F:2BE6C4:239545:701B2D:6AF345B2` when reporting this issue.',
			),
			true,
		);
	});

	it('matches 504 Unicorn / gateway timeout variants', () => {
		assert.equal(isTransientMergeError('504 Gateway Timeout'), true);
		assert.equal(
			isTransientMergeError('GitHub hiccup (504 Unicorn)'),
			true,
		);
		assert.equal(isTransientMergeError('something Unicorn happened'), true);
	});

	it('does not match real blockers', () => {
		for (const msg of [
			'PR #139 has merge conflicts — resolve before merge.',
			'PR #140 is a draft — mark ready for review first',
			'CI is fail — not green. Failing: test.',
			'PR #141 has requested changes',
			'',
			null,
			undefined,
		]) {
			assert.equal(isTransientMergeError(msg), false, String(msg));
		}
	});
});
