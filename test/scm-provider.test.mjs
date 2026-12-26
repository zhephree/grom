import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getScmProvider, getScmForRepo, listScmProviders, ScmProvider } from '../lib/scm/base.mjs';
import { GithubScm, ghPrDiff, ghPrList } from '../lib/scm/github.mjs';
import { GitlabScm, normalizeGlabMr } from '../lib/scm/gitlab.mjs';
import { BitbucketScm, normalizeBktPr } from '../lib/scm/bitbucket.mjs';
import { ForgejoScm, normalizeForgejoPr } from '../lib/scm/forgejo.mjs';

const CONTRACT = ['listPRs', 'getPR', 'mergePR', 'closePR', 'reopenPR', 'reviewPR', 'diffPR', 'listComments', 'listReviews', 'listChangedFiles', 'deleteBranch', 'createPR', 'listBranches', 'getDefaultBranch'];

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
		const r2 = await bb.getDefaultBranch({ execFn: async () => ({ stdout: JSON.stringify({ mainbranch: { name: 'master' } }) }) });
		assert.equal(r2.name, 'master');
	});

	it('ghPrDiff maps GitHub 406 too_large to DIFF_TOO_LARGE', async () => {
		const ok = await ghPrDiff('o/r', 1, { execFn: async () => ({ stdout: 'diff --git a/f b/f\n' }) });
		assert.match(ok, /diff --git/);
		const tooLarge = { message: 'Command failed', stderr: 'could not find pull request diff: HTTP 406: Sorry, the diff exceeded the maximum number of lines (20000)\nPullRequest.diff too_large\n' };
		await assert.rejects(() => ghPrDiff('o/r', 336, { execFn: async () => { throw tooLarge; } }), (e) => e.code === 'DIFF_TOO_LARGE' && /20,000 lines/.test(e.message));
	});

	it('normalizes PR author + labels and exposes best-effort addPrLabels', async () => {
		const gh = await ghPrList('o/r', { openOnly: true, execFn: async () => ({ stdout: JSON.stringify([{ number: 1, title: 't', author: { login: 'dependabot[bot]', is_bot: true }, labels: [{ name: 'grom-generated' }], body: '', statusCheckRollup: [], state: 'OPEN' }]) }) });
		assert.deepEqual([gh[0].author.login, gh[0].author.isBot, gh[0].labels[0]], ['dependabot[bot]', true, 'grom-generated']);
		const gl = normalizeGlabMr({ iid: 2, state: 'opened', author: { username: 'amy' }, labels: ['bot'], description: '' });
		assert.deepEqual([gl.author.login, gl.author.isBot, gl.labels[0]], ['amy', false, 'bot']);
		const fj = normalizeForgejoPr({ number: 3, user: { login: 'ops[bot]' }, labels: [{ name: 'automated' }], body: '', state: 'open' });
		assert.deepEqual([fj.author.login, fj.author.isBot, fj.labels[0]], ['ops[bot]', true, 'automated']);
		const bb = normalizeBktPr({ id: 4, author: { display_name: 'Cara' }, state: 'OPEN', description: '' });
		assert.deepEqual([bb.author.login, bb.author.isBot, bb.labels], ['Cara', false, []]);
		for (const name of ['github', 'gitlab', 'forgejo']) {
			const p = getScmProvider(name, { repo: 'o/r', host: 'codeberg.org' });
			const r = await p.addPrLabels('o/r', 5, ['grom-generated'], { dryRun: true });
			assert.ok(r.dryRun && /--add-label|labels=/.test(r.cmd), `${name}: ${r.cmd}`);
		}
		const neutral = await getScmProvider('bitbucket', { repo: 'o/r' }).addPrLabels('o/r', 5, ['grom-generated']);
		assert.equal(neutral.applied, false);
	});
});

describe('bitbucket bktPrList state forwarding', () => {
	let binDir;
	let origPath;
	let origCache;
	let tmpCache;

	before(() => {
		binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-bkt-'));
		// fake bkt: records args and answers the requested --state, the way bkt
		// does (one state per call, payload wrapped in pull_requests).
		const script = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_BKT_ARGS_FILE, JSON.stringify(args) + '\\n');
const state = args[args.indexOf('--state') + 1] || 'OPEN';
const byState = {
  OPEN: [{ id: 1, title: 'open fix', source: { branch: { name: 'fix/open' } }, state: 'OPEN', links: { html: { href: 'https://bitbucket.org/o/r/pull-requests/1' } }, description: '' }],
  MERGED: [{ id: 2, title: 'merged fix', source: { branch: { name: 'fix/merged' } }, state: 'MERGED', links: { html: { href: 'https://bitbucket.org/o/r/pull-requests/2' } }, description: '' }],
  DECLINED: [{ id: 3, title: 'declined fix', source: { branch: { name: 'fix/declined' } }, state: 'DECLINED', links: { html: { href: 'https://bitbucket.org/o/r/pull-requests/3' } }, description: '' }],
};
process.stdout.write(JSON.stringify({ workspace: 'o', repo: 'r', pull_requests: byState[state] || [] }));
`;
		process.env.FAKE_BKT_ARGS_FILE = path.join(binDir, 'args.jsonl');
		fs.writeFileSync(path.join(binDir, 'bkt'), script, { mode: 0o755 });
		origPath = process.env.PATH;
		process.env.PATH = `${binDir}${path.delimiter}${origPath}`;
		origCache = process.env.XDG_CACHE_HOME;
		tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-test-cache-'));
		process.env.XDG_CACHE_HOME = tmpCache;
	});

	after(() => {
		process.env.PATH = origPath;
		delete process.env.FAKE_BKT_ARGS_FILE;
		if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = origCache;
		try { fs.rmSync(binDir, { recursive: true, force: true }); } catch {}
		try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
	});

	function readCalls() {
		return fs.readFileSync(process.env.FAKE_BKT_ARGS_FILE, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
	}

	it('maps grom operations onto bkt flags', async () => {
		const bb = getScmProvider('bitbucket', { repo: 'o/r' });
		const cmd = async (p) => (await p).cmd;
		assert.match(await cmd(bb.mergePR('o/r', 7, 'merge', { dryRun: true, deleteBranch: true })), /--strategy merge_commit --close-source=true/);
		assert.match(await cmd(bb.mergePR('o/r', 7, 'rebase', { dryRun: true })), /--strategy rebase_fast_forward --close-source=false/);
		assert.match(await cmd(bb.createPR('o/r', { head: 'f', base: 'main', title: 't', body: 'b', draft: true }, { dryRun: true })), /pr create .*--source f --target main --title t --description b --draft/);
		assert.match(await cmd(bb.reviewPR('o/r', 7, { event: 'APPROVE', dryRun: true })), /pr approve 7/);
		assert.match(await cmd(bb.reviewPR('o/r', 7, { event: 'REQUEST_CHANGES', body: 'no', dryRun: true })), /pr comment 7 .*--text "\[CHANGES REQUESTED\] no"/);
		assert.match(await cmd(bb.deleteBranch('o/r', 'feat/x', { dryRun: true })), /api \/repositories\/o\/r\/refs\/branches\/feat%2Fx -X DELETE/);
		assert.match(await cmd(bb.diffPR('o/r', 7, { dryRun: true })), /--workspace o --repo r pr diff 7/);
	});

	it('asks one --state per call, forwards workspace/repo, and skips DECLINED for openOnly', async () => {
		const { bktPrList } = await import('../lib/scm/bitbucket.mjs');
		const all = await bktPrList('o/r', {});
		const calls = readCalls();
		assert.deepEqual(calls.map((c) => c[c.indexOf('--state') + 1]).sort(), ['DECLINED', 'MERGED', 'OPEN']);
		assert.ok(calls.every((c) => c.includes('--workspace') && c.includes('o') && c.includes('--repo') && c.includes('r')));
		const states = all.map((p) => p.state);
		assert.deepEqual(states.sort(), ['CLOSED', 'MERGED', 'OPEN']);
		fs.writeFileSync(process.env.FAKE_BKT_ARGS_FILE, '');
		await bktPrList('o/r', { openOnly: true });
		assert.equal(readCalls().length, 1);
	});
});
