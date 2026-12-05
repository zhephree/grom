import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

describe('bitbucket bbPrList state forwarding', () => {
	let binDir;
	let origPath;
	let origCache;
	let tmpCache;

	before(() => {
		binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-bb-'));
		// fake bb: records args, returns one open + one merged + one declined
		// PR; rejects --all when FAKE_BB_REJECT_ALL is set (old bb builds).
		const script = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.writeFileSync(process.env.FAKE_BB_ARGS_FILE, JSON.stringify(args));
if (args.includes('--all') && process.env.FAKE_BB_REJECT_ALL) {
  process.stderr.write('unknown flag: --all\\n');
  process.exit(1);
}
const prs = [
  { id: 1, title: 'open fix', source: { branch: { name: 'fix/open' } }, state: 'OPEN', links: { html: { href: 'https://bitbucket.org/o/r/pull-requests/1' } }, description: '' },
  { id: 2, title: 'merged fix', source: { branch: { name: 'fix/merged' } }, state: 'MERGED', links: { html: { href: 'https://bitbucket.org/o/r/pull-requests/2' } }, description: '' },
  { id: 3, title: 'declined fix', source: { branch: { name: 'fix/declined' } }, state: 'DECLINED', links: { html: { href: 'https://bitbucket.org/o/r/pull-requests/3' } }, description: '' },
];
process.stdout.write(JSON.stringify(prs));
`;
		process.env.FAKE_BB_ARGS_FILE = path.join(binDir, 'args.json');
		fs.writeFileSync(path.join(binDir, 'bb'), script, { mode: 0o755 });
		origPath = process.env.PATH;
		process.env.PATH = `${binDir}${path.delimiter}${origPath}`;
		origCache = process.env.XDG_CACHE_HOME;
		tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-test-cache-'));
		process.env.XDG_CACHE_HOME = tmpCache;
	});

	after(() => {
		process.env.PATH = origPath;
		delete process.env.FAKE_BB_ARGS_FILE;
		delete process.env.FAKE_BB_REJECT_ALL;
		if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = origCache;
		try { fs.rmSync(binDir, { recursive: true, force: true }); } catch {}
		try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
	});

	function readArgs() {
		return JSON.parse(fs.readFileSync(process.env.FAKE_BB_ARGS_FILE, 'utf8'));
	}

	it('asks for every state by default, open only when openOnly', async () => {
		const { bbPrList } = await import('../lib/scm/bitbucket.mjs');
		const all = await bbPrList('o/r', {});
		assert.ok(readArgs().includes('--all'), `expected --all, got: ${readArgs().join(' ')}`);
		const states = all.map((p) => p.state);
		assert.ok(states.includes('MERGED'), `expected MERGED, got: ${states.join(',')}`);
		assert.ok(states.includes('CLOSED'), `expected DECLINED normalized to CLOSED, got: ${states.join(',')}`);
		await bbPrList('o/r', { openOnly: true });
		assert.ok(!readArgs().includes('--all'), `expected no --all for openOnly, got: ${readArgs().join(' ')}`);
	});

	it('falls back to the open list when bb rejects --all', async () => {
		process.env.FAKE_BB_REJECT_ALL = '1';
		try {
			const { bbPrList } = await import('../lib/scm/bitbucket.mjs');
			const prs = await bbPrList('o/r', { openOnly: false });
			assert.ok(Array.isArray(prs) && prs.length === 3, `expected fallback list, got: ${JSON.stringify(prs).slice(0, 120)}`);
		} finally {
			delete process.env.FAKE_BB_REJECT_ALL;
		}
	});
});
