import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	getIncludeScmIssuesForRepo,
	getSupplementaryBugSourcesForRepo,
	filterSupplementaryBugs,
} from '../lib/bugs/base.mjs';
import { validateConfig } from '../lib/config.mjs';

describe('includeScmIssues flag', () => {
	it('defaults to false', () => {
		assert.equal(getIncludeScmIssuesForRepo('o/r', { defaults: {}, repos: {} }), false);
		assert.equal(getIncludeScmIssuesForRepo('o/r', null), false);
	});

	it('per-repo wins over defaults', () => {
		const cfg = { defaults: { includeScmIssues: true }, repos: { 'o/r': { includeScmIssues: false } } };
		assert.equal(getIncludeScmIssuesForRepo('o/r', cfg), false);
		const cfg2 = { defaults: { includeScmIssues: false }, repos: { 'o/r': { includeScmIssues: true } } };
		assert.equal(getIncludeScmIssuesForRepo('o/r', cfg2), true);
	});

	it('validateConfig rejects non-boolean', () => {
		const badDefault = validateConfig({ scanRoots: [], defaults: { includeScmIssues: 'yes' } });
		assert.ok(badDefault.some(e => e.includes('defaults.includeScmIssues must be a boolean')), JSON.stringify(badDefault));
		const badRepo = validateConfig({ scanRoots: [], repos: { 'o/r': { includeScmIssues: 1 } } });
		assert.ok(badRepo.some(e => e.includes('o/r') && e.includes('includeScmIssues must be a boolean')), JSON.stringify(badRepo));
		assert.deepEqual(validateConfig({ scanRoots: [], defaults: { includeScmIssues: true }, repos: { 'o/r': { includeScmIssues: false } } }), []);
	});
});

describe('getSupplementaryBugSourcesForRepo routing', () => {
	it('returns [] when flag off', () => {
		const cfg = { defaults: { bugs: 'detail', scm: 'github', includeScmIssues: false }, repos: {} };
		assert.deepEqual(getSupplementaryBugSourcesForRepo('o/r', cfg), []);
	});

	it('returns github secondary for detail primary + github scm', () => {
		const cfg = { defaults: { bugs: 'detail', scm: 'github', includeScmIssues: true }, repos: {} };
		const supp = getSupplementaryBugSourcesForRepo('o/r', cfg);
		assert.equal(supp.length, 1);
		assert.equal(supp[0].sourceName, 'github');
		assert.equal(supp[0].provider.name, 'github');
	});

	it('returns [] when primary already equals scm', () => {
		const cfg = { defaults: { bugs: 'github', scm: 'github', includeScmIssues: true }, repos: {} };
		assert.deepEqual(getSupplementaryBugSourcesForRepo('o/r', cfg), []);
	});

	it('returns [] for gitlab/bitbucket scm (no BugProvider)', () => {
		for (const scm of ['gitlab', 'bitbucket']) {
			const cfg = { defaults: { bugs: 'detail', scm, includeScmIssues: true }, repos: {} };
			assert.deepEqual(getSupplementaryBugSourcesForRepo('o/r', cfg), [], scm);
		}
	});

	it('passes labelFilter/priorityLabels through to secondary opts', () => {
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

	it('suppresses secondary numbers in detail linkedIssues', () => {
		const primary = [detailBug('bug_aaaaaaaa-1111-2222-3333-444444444444', ['123'])];
		const secondary = [
			{ id: 'gh-123', number: 123, body: 'mirrored' },
			{ id: 'gh-124', number: 124, body: 'orphan' },
		];
		const { kept, suppressed } = filterSupplementaryBugs(primary, 'detail', secondary);
		assert.deepEqual(kept.map(b => b.id), ['gh-124']);
		assert.equal(suppressed, 1);
	});

	it('suppresses secondary whose body embeds a live detail bug id', () => {
		const bugId = 'bug_bbbbbbbb-1111-2222-3333-444444444444';
		const primary = [{ id: bugId, linkedIssues: [] }];
		const secondary = [
			{ id: 'gh-200', number: 200, body: `pushed from detail ${bugId}` },
			{ id: 'gh-201', number: 201, body: 'unrelated' },
		];
		const { kept, suppressed } = filterSupplementaryBugs(primary, 'detail', secondary);
		assert.deepEqual(kept.map(b => b.id), ['gh-201']);
		assert.equal(suppressed, 1);
	});

	it('never fuzzy-matches titles', () => {
		const primary = [{ id: 'bug_cccccccc-1111-2222-3333-444444444444', title: 'login crash', linkedIssues: [] }];
		const secondary = [{ id: 'gh-300', number: 300, title: 'login crash', body: 'same words, different issue' }];
		const { kept, suppressed } = filterSupplementaryBugs(primary, 'detail', secondary);
		assert.deepEqual(kept.map(b => b.id), ['gh-300']);
		assert.equal(suppressed, 0);
	});

	it('suppresses exact id duplicates', () => {
		const primary = [{ id: 'gh-5', linkedIssues: [] }];
		const { kept, suppressed } = filterSupplementaryBugs(primary, 'github', [{ id: 'gh-5', number: 5 }]);
		assert.deepEqual(kept, []);
		assert.equal(suppressed, 1);
	});
});
