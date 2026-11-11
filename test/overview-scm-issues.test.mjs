import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildOverview } from '../lib/overview.mjs';

// GH #117: opt-in SCM-issue union. Stubs the bug + scm singletons (same
// pattern as bug-close-reopen.test.mjs) so no gh/detail/network runs.
describe('overview supplementary SCM issues', () => {
	let tmpCache;
	let origCache;
	let detailProvider;
	let githubProvider;
	let scmGithub;
	let seenSecondaryOpts;

	const BUG_ID = 'bug_aaaaaaaa-1111-2222-3333-444444444444';
	const detailBugs = () => ([
		{ id: BUG_ID, repo: 'o/r', title: 'detail bug', linkedIssues: [{ issueId: '#123' }] },
	]);
	const githubBugs = () => ([
		{ id: 'gh-123', number: 123, repo: 'o/r', title: 'mirrored', body: '' },
		{ id: 'gh-124', number: 124, repo: 'o/r', title: 'orphan from the web', body: 'filed on github directly' },
	]);

	const matched = [{ fullName: 'o/r', path: null, scm: 'github', host: null, source: 'config', enabled: true }];
	const cfgOn = {
		scanRoots: [],
		repos: { 'o/r': { bugs: 'detail', scm: 'github', includeScmIssues: true } },
		defaults: { bugs: 'detail', scm: 'github', includeScmIssues: false },
	};

	before(async () => {
		origCache = process.env.XDG_CACHE_HOME;
		tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scm-issues-test-'));
		process.env.XDG_CACHE_HOME = tmpCache;
		({ detailProvider } = await import('../lib/bugs/detail.mjs'));
		({ githubProvider } = await import('../lib/bugs/github.mjs'));
		({ githubProvider: scmGithub } = await import('../lib/scm/github.mjs'));
		detailProvider.listBugs = async () => detailBugs();
		seenSecondaryOpts = null;
		githubProvider.listBugs = async (a, b) => {
			const opts = (a && typeof a === 'object' && !Array.isArray(a)) ? a : (b || {});
			seenSecondaryOpts = opts;
			return githubBugs();
		};
		scmGithub.listPRs = async () => [];
	});

	after(() => {
		if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = origCache;
		fs.rmSync(tmpCache, { recursive: true, force: true });
	});

	it('unions orphan gh issues and suppresses linked mirrors', async () => {
		const ov = await buildOverview(matched, cfgOn, { skipDeployProbe: true });
		const bugs = ov.repos[0].pendingBugs;
		const ids = bugs.map(b => b.id).sort();
		assert.deepEqual(ids, [BUG_ID, 'gh-124'].sort());
		assert.equal(bugs._secondarySuppressed, 1);
		assert.ok(ov.queue.some(b => b.id === 'gh-124'));
		assert.ok(!ov.queue.some(b => b.id === 'gh-123'));
	});

	it('tags secondary bugs with their source', async () => {
		const ov = await buildOverview(matched, cfgOn, { skipDeployProbe: true });
		const orphan = ov.repos[0].pendingBugs.find(b => b.id === 'gh-124');
		assert.equal(orphan.source, 'github');
		const primary = ov.repos[0].pendingBugs.find(b => b.id === BUG_ID);
		assert.equal(primary.source, 'detail');
	});

	it('flag off skips the secondary fetch', async () => {
		const cfgOff = {
			scanRoots: [],
			repos: { 'o/r': { bugs: 'detail', scm: 'github', includeScmIssues: false } },
			defaults: { bugs: 'detail', scm: 'github', includeScmIssues: false },
		};
		const ov = await buildOverview(matched, cfgOff, { skipDeployProbe: true });
		assert.deepEqual(ov.repos[0].pendingBugs.map(b => b.id), [BUG_ID]);
		assert.equal(ov.repos[0].pendingBugs._secondarySuppressed, undefined);
	});

	it('secondary failure still returns primary with _secondaryError', async () => {
		const orig = githubProvider.listBugs;
		githubProvider.listBugs = async () => { throw new Error('gh exploded'); };
		try {
			const ov = await buildOverview(matched, cfgOn, { skipDeployProbe: true });
			assert.deepEqual(ov.repos[0].pendingBugs.map(b => b.id), [BUG_ID]);
			assert.match(ov.repos[0].pendingBugs._secondaryError || '', /gh exploded/);
		} finally {
			githubProvider.listBugs = orig;
		}
	});
});
