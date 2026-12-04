import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getScmProvider, getScmForRepo, listScmProviders, ScmProvider } from '../lib/scm/base.mjs';
import { GithubScm, ghPrDiff } from '../lib/scm/github.mjs';
import { GitlabScm } from '../lib/scm/gitlab.mjs';
import { BitbucketScm } from '../lib/scm/bitbucket.mjs';
import { ForgejoScm } from '../lib/scm/forgejo.mjs';

const CONTRACT = ['listPRs', 'getPR', 'mergePR', 'closePR', 'reopenPR', 'reviewPR', 'listComments', 'deleteBranch', 'createPR', 'listBranches', 'getDefaultBranch'];

describe('scm plugin architecture', () => {
	it('lists four providers implementing the full contract with matching names', () => {
		assert.deepEqual(listScmProviders().sort(), ['bitbucket', 'forgejo', 'github', 'gitlab']);
		assert.equal(new GithubScm().name, 'github');
		assert.equal(new GitlabScm().name, 'gitlab');
		assert.equal(new BitbucketScm().name, 'bitbucket');
		assert.equal(new ForgejoScm().name, 'forgejo');
		for (const name of listScmProviders()) {
			const p = getScmProvider(name, { repo: 'o/r' });
			assert.ok(p instanceof ScmProvider, `${name} extends ScmProvider`);
			for (const fn of CONTRACT) {
				assert.equal(typeof p[fn], 'function', `${name}.${fn}`);
			}
			assert.doesNotThrow(() => p.extractBugId(null));
			assert.deepEqual(p.extractLinkedIssueIds(null), []);
		}
	});

	it('getScmForRepo binds repo per instance with compat overloads', async () => {
		const cfg = { defaults: { scm: 'github' }, repos: { 'o/r': { scm: 'gitlab' } } };
		const a = getScmForRepo('o/r', cfg);
		assert.equal(a.name, 'gitlab');
		assert.equal(a.repo, 'o/r');
		const b = getScmForRepo('o/other', cfg);
		assert.notEqual(a, b);
		const p = getScmProvider('github', { repo: 'o/r' });
		const r = await p.closePR(7, { comment: 'nope', deleteBranch: true, dryRun: true });
		assert.ok(r.dryRun);
		const compat = getScmProvider('github');
		assert.ok((await compat.closePR('o/r', 7, { dryRun: true })).dryRun);
	});

	it('bitbucket normalizes close label, getDefaultBranch resolves per provider', async () => {
		const p = getScmProvider('bitbucket', { repo: 'o/r' });
		assert.equal(p.normalizeActionLabel('close'), 'decline');
		const gh = getScmProvider('github', { repo: 'o/r' });
		const r = await gh.getDefaultBranch({ execFn: async () => ({ stdout: '"main"\n' }) });
		assert.equal(r.name, 'main');
		const bb = getScmProvider('bitbucket', { repo: 'o/r' });
		const r2 = await bb.getDefaultBranch({ fetchFn: async () => ({ ok: true, json: async () => ({ mainbranch: { name: 'master' } }) }) });
		assert.equal(r2.name, 'master');
	});

	it('ghPrDiff maps GitHub 406 too_large to DIFF_TOO_LARGE', async () => {
		const ok = await ghPrDiff('o/r', 1, { execFn: async () => ({ stdout: 'diff --git a/f b/f\n' }) });
		assert.match(ok, /diff --git/);
		const tooLarge = { message: 'Command failed', stderr: 'could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000)\nPullRequest.diff too_large\n' };
		await assert.rejects(() => ghPrDiff('o/r', 336, { execFn: async () => { throw tooLarge; } }), (e) => e.code === 'DIFF_TOO_LARGE' && /20,000 lines/.test(e.message));
	});
});
