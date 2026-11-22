import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	getIncludeScmIssuesForRepo,
	getSupplementaryBugSourcesForRepo,
	filterSupplementaryBugs,
} from '../lib/bugs/base.mjs';
import { validateConfig } from '../lib/config.mjs';

describe('includeScmIssues flag', () => {
	it('defaults false, per-repo wins, validates boolean', () => {
		assert.equal(getIncludeScmIssuesForRepo('o/r', { defaults: {}, repos: {} }), false);
		assert.equal(getIncludeScmIssuesForRepo('o/r', null), false);
		assert.equal(getIncludeScmIssuesForRepo('o/r', { defaults: { includeScmIssues: true }, repos: { 'o/r': { includeScmIssues: false } } }), false);
		assert.equal(getIncludeScmIssuesForRepo('o/r', { defaults: { includeScmIssues: false }, repos: { 'o/r': { includeScmIssues: true } } }), true);
		assert.ok(validateConfig({ scanRoots: [], defaults: { includeScmIssues: 'yes' } }).some(e => e.includes('must be a boolean')));
		assert.deepEqual(validateConfig({ scanRoots: [], defaults: { includeScmIssues: true }, repos: { 'o/r': { includeScmIssues: false } } }), []);
	});
});

describe('getSupplementaryBugSourcesForRepo routing', () => {
	it('returns github secondary only for detail primary + github scm', () => {
		const off = { defaults: { bugs: 'detail', scm: 'github', includeScmIssues: false }, repos: {} };
		assert.deepEqual(getSupplementaryBugSourcesForRepo('o/r', off), []);
		const same = { defaults: { bugs: 'github', scm: 'github', includeScmIssues: true }, repos: {} };
		assert.deepEqual(getSupplementaryBugSourcesForRepo('o/r', same), []);
		// bitbucket has no BugProvider — documented neutral, not a throw
		assert.deepEqual(getSupplementaryBugSourcesForRepo('o/r', { defaults: { bugs: 'detail', scm: 'bitbucket', includeScmIssues: true }, repos: {} }), []);
		// gitlab does now (#149)
		const gl = getSupplementaryBugSourcesForRepo('o/r', { defaults: { bugs: 'detail', scm: 'gitlab', includeScmIssues: true }, repos: {} });
		assert.equal(gl.length, 1);
		assert.equal(gl[0].sourceName, 'gitlab');
		assert.deepEqual(getSupplementaryBugSourcesForRepo('o/r', { defaults: { bugs: 'gitlab', scm: 'gitlab', includeScmIssues: true }, repos: {} }), []);
		const cfg = {
			defaults: { bugs: 'detail', scm: 'github', includeScmIssues: true },
			repos: { 'o/r': { priorityLabels: { p0: 'P1' }, issueLabelFilter: 'backend' } },
		};
		const supp = getSupplementaryBugSourcesForRepo('o/r', cfg);
		assert.equal(supp.length, 1);
		assert.equal(supp[0].opts.labelFilter, 'backend');
		assert.deepEqual(supp[0].opts.priorityLabels, { p0: 'P1' });
	});
});

describe('filterSupplementaryBugs dedupe', () => {
	const detailBug = (id, linked = []) => ({ id, linkedIssues: linked.map(n => ({ issueId: `#${n}` })) });

	it('suppresses linked numbers, embedded ids and exact dups, never titles', () => {
		const linked = filterSupplementaryBugs(
			[detailBug('bug_aaaaaaaa-1111-2222-3333-444444444444', ['123'])], 'detail',
			[{ id: 'gh-123', number: 123, body: 'mirrored' }, { id: 'gh-124', number: 124, body: 'orphan' }],
		);
		assert.deepEqual(linked.kept.map(b => b.id), ['gh-124']);
		const bugId = 'bug_bbbbbbbb-1111-2222-3333-444444444444';
		const embedded = filterSupplementaryBugs([{ id: bugId, linkedIssues: [] }], 'detail', [
			{ id: 'gh-200', number: 200, body: `pushed from detail ${bugId}` },
			{ id: 'gh-201', number: 201, body: 'unrelated' },
		]);
		assert.deepEqual(embedded.kept.map(b => b.id), ['gh-201']);
		const fuzzy = filterSupplementaryBugs(
			[{ id: 'bug_cccccccc-1111-2222-3333-444444444444', title: 'login crash', linkedIssues: [] }], 'detail',
			[{ id: 'gh-300', number: 300, title: 'login crash', body: 'same words, different issue' }],
		);
		assert.deepEqual(fuzzy.kept.map(b => b.id), ['gh-300']);
		assert.equal(fuzzy.suppressed, 0);
		const dup = filterSupplementaryBugs([{ id: 'gh-5', linkedIssues: [] }], 'github', [{ id: 'gh-5', number: 5 }]);
		assert.deepEqual(dup.kept, []);
	});
});
