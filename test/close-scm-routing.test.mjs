import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeBugAndIssues, reopenBugAndIssues } from '../lib/close.mjs';

// GH #117 follow-up: closing/reopening an SCM-imported gh-/forgejo- issue in
// a detail-primary repo must route to its own source, not the detail path.
describe('close/reopen routes by id prefix, not repo primary', () => {
	let tmpCache;
	let origCache;
	let githubProvider;
	let detailProvider;
	let calls;

	const cfg = {
		scanRoots: [],
		repos: {
			'o/det': { bugs: 'detail', scm: 'github', includeScmIssues: true },
		},
		defaults: { bugs: 'detail', scm: 'github' },
	};

	before(async () => {
		origCache = process.env.XDG_CACHE_HOME;
		tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scm-route-test-'));
		process.env.XDG_CACHE_HOME = tmpCache;
		({ githubProvider } = await import('../lib/bugs/github.mjs'));
		({ detailProvider } = await import('../lib/bugs/detail.mjs'));
		calls = [];
		githubProvider.getBug = async (repo, bugId) => ({ id: bugId, repo, title: 'imported' });
		githubProvider.closeBug = async (repo, bugId) => { calls.push(['github-close', repo, bugId]); return { closed: true }; };
		githubProvider.reopenBug = async (repo, bugId) => { calls.push(['github-reopen', repo, bugId]); return { reopened: true }; };
		detailProvider.getBug = async (bugId) => ({ id: bugId, repo: 'o/det', title: 't', linkedIssues: [] });
		detailProvider.closeBug = async (bugId, state) => { calls.push(['detail-close', bugId, state]); return { stdout: 'closed' }; };
		detailProvider.reopenBug = async (bugId) => { calls.push(['detail-reopen', bugId]); return { reopened: true }; };
	});

	after(() => {
		if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = origCache;
		fs.rmSync(tmpCache, { recursive: true, force: true });
	});

	it('close gh- in a detail repo goes through github', async () => {
		calls.length = 0;
		const r = await closeBugAndIssues('gh-117', 'resolved', { repo: 'o/det', config: cfg });
		assert.equal(r.ok, true);
		assert.equal(r.source, 'github');
		assert.deepEqual(calls, [['github-close', 'o/det', 'gh-117']]);
	});

	it('reopen gh- in a detail repo goes through github', async () => {
		calls.length = 0;
		const r = await reopenBugAndIssues('gh-117', { repo: 'o/det', config: cfg });
		assert.equal(r.ok, true);
		assert.equal(r.source, 'github');
		assert.deepEqual(calls, [['github-reopen', 'o/det', 'gh-117']]);
	});

	it('detail bug_ in the same repo still goes through detail', async () => {
		calls.length = 0;
		const r = await closeBugAndIssues('bug_abc12345-1111-2222-3333-444444444444', 'resolved', { repo: 'o/det', config: cfg });
		assert.equal(r.ok, true);
		assert.equal(r.source, 'detail');
		assert.ok(calls.some(c => c[0] === 'detail-close'));
		assert.ok(!calls.some(c => c[0] === 'github-close'));
	});
});
