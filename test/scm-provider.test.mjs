import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getScmProvider, getScmForRepo, listScmProviders, ScmProvider } from '../lib/scm/base.mjs';
import { GithubScm } from '../lib/scm/github.mjs';
import { GitlabScm } from '../lib/scm/gitlab.mjs';
import { BitbucketScm } from '../lib/scm/bitbucket.mjs';
import { ForgejoScm } from '../lib/scm/forgejo.mjs';

const CONTRACT = ['listPRs', 'getPR', 'mergePR', 'closePR', 'reopenPR', 'reviewPR', 'listComments', 'deleteBranch', 'createPR', 'listBranches', 'getDefaultBranch'];

describe('scm plugin architecture', () => {
	it('lists four providers', () => {
		assert.deepEqual(listScmProviders().sort(), ['bitbucket', 'forgejo', 'github', 'gitlab']);
	});

	it('every provider implements the full contract', () => {
		for (const name of listScmProviders()) {
			const p = getScmProvider(name, { repo: 'o/r' });
			assert.ok(p instanceof ScmProvider, `${name} extends ScmProvider`);
			for (const fn of CONTRACT) {
				assert.equal(typeof p[fn], 'function', `${name}.${fn}`);
			}
		}
	});

	it('classes match names', () => {
		assert.equal(new GithubScm().name, 'github');
		assert.equal(new GitlabScm().name, 'gitlab');
		assert.equal(new BitbucketScm().name, 'bitbucket');
		assert.equal(new ForgejoScm().name, 'forgejo');
	});

	it('getScmForRepo binds repo per instance', () => {
		const cfg = { defaults: { scm: 'github' }, repos: { 'o/r': { scm: 'gitlab' } } };
		const a = getScmForRepo('o/r', cfg);
		assert.equal(a.name, 'gitlab');
		assert.equal(a.repo, 'o/r');
		const b = getScmForRepo('o/other', cfg);
		assert.equal(b.name, 'github');
		assert.equal(b.repo, 'o/other');
		assert.notEqual(a, b);
	});

	it('per-repo instance supports repo-less calls', async () => {
		const p = getScmProvider('github', { repo: 'o/r' });
		const r = await p.closePR(7, { comment: 'nope', deleteBranch: true, dryRun: true });
		assert.ok(r.dryRun);
		assert.ok(r.cmd.includes('gh pr close 7'));
		const r2 = await p.listComments(5, { dryRun: true });
		assert.ok(r2.dryRun);
	});

	it('old repo-first calls still work (compat overload)', async () => {
		const p = getScmProvider('github');
		const r = await p.closePR('o/r', 7, { dryRun: true });
		assert.ok(r.dryRun);
	});

	it('bitbucket normalizes close label', () => {
		const p = getScmProvider('bitbucket', { repo: 'o/r' });
		assert.equal(p.normalizeActionLabel('close'), 'decline');
		assert.equal(p.normalizeActionLabel('reopen'), 'reopen');
	});

	it('extract helpers never throw on empty', () => {
		for (const name of listScmProviders()) {
			const p = getScmProvider(name, { repo: 'o/r' });
			assert.doesNotThrow(() => p.extractBugId(null));
			assert.doesNotThrow(() => p.extractLinkedIssueIds(null));
			assert.deepEqual(p.extractLinkedIssueIds(null), []);
			assert.equal(typeof p.deriveCi(null), 'string');
		}
	});

	it('getDefaultBranch resolves per provider without switch', async () => {
		const gh = getScmProvider('github', { repo: 'o/r' });
		const r = await gh.getDefaultBranch({ execFn: async () => ({ stdout: '"main"\n' }) });
		assert.equal(r.name, 'main');
		assert.equal(r.source, 'api');
		const bb = getScmProvider('bitbucket', { repo: 'o/r' });
		const r2 = await bb.getDefaultBranch({ fetchFn: async () => ({ ok: true, json: async () => ({ mainbranch: { name: 'master' } }) }) });
		assert.equal(r2.name, 'master');
	});
});
