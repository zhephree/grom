import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { listPrs, getPr, createPr, reviewPr, closePr, reopenPr } from '../lib/mcp/handlers/prs.mjs';
import { githubProvider } from '../lib/scm/github.mjs';
import { gitlabProvider } from '../lib/scm/gitlab.mjs';
import { forgejoProvider } from '../lib/scm/forgejo.mjs';
import { bitbucketProvider } from '../lib/scm/bitbucket.mjs';

const config = { repos: {}, defaults: { bugs: 'github', scm: 'github' } };

describe('mcp prs validation', () => {
	it('rejects bad repo/number/state', async () => {
		await assert.rejects(() => listPrs({ repo: 'nope' }, { config }), /owner\/name/);
		await assert.rejects(() => listPrs({ repo: 'a/b', state: 'x' }, { config }), /open\|all/);
		await assert.rejects(() => getPr({ repo: 'a/b', number: 0 }, { config }), /positive integer/);
		await assert.rejects(() => reviewPr({ repo: 'a/b', number: 1, body: '' }, { config }), /1\.\.20000/);
	});

	it('create_pr rejects head==base + bad title', async () => {
		await assert.rejects(() => createPr({ repo: 'a/b', head: 'x', base: 'x', title: 't' }, { config }), /must differ/);
		await assert.rejects(() => createPr({ repo: 'a/b', head: 'h', base: 'b', title: '' }, { config }), /1\.\.240/);
	});

	it('close/reopen schemas strip deleteBranch', async () => {
		const { validateArgs } = await import('../lib/mcp/protocol.mjs');
		const { getTool } = await import('../lib/mcp/registry.mjs');
		assert.throws(() => validateArgs(getTool('close_pr').inputSchema, { repo: 'a/b', number: 1, deleteBranch: true }), /unknown argument/);
		void closePr;
		void reopenPr;
	});
});

describe('mcp list_prs state honoring (all four providers)', () => {
	const providers = [
		['github', githubProvider],
		['gitlab', gitlabProvider],
		['forgejo', forgejoProvider],
		['bitbucket', bitbucketProvider],
	];
	const saved = new Map();

	before(() => {
		for (const [, p] of providers) {
			saved.set(p, p.listPRs);
			// open-heavy mix: blind-slicing to the limit would drop every
			// closed PR, which is exactly the bug this guards.
			p.listPRs = async (repo, opts) => {
				p.__seenOpts = opts;
				return [
					{ number: 1, title: 'a', state: 'OPEN', body: '' },
					{ number: 2, title: 'b', state: 'OPEN', body: '' },
					{ number: 3, title: 'c', state: 'OPEN', body: '' },
					{ number: 4, title: 'd', state: 'CLOSED', body: '' },
					{ number: 5, title: 'e', state: 'MERGED', body: '' },
				];
			};
		}
	});

	after(() => {
		for (const [, p] of providers) {
			if (saved.get(p)) p.listPRs = saved.get(p);
			else delete p.listPRs;
			delete p.__seenOpts;
		}
	});

	it("state all forwards openOnly:false and keeps closed/merged within the limit", async () => {
		for (const [name, p] of providers) {
			const config = { repos: { 'o/r': { scm: name } }, defaults: {} };
			const out = await listPrs({ repo: 'o/r', state: 'all', limit: 3 }, { config });
			assert.equal(p.__seenOpts && p.__seenOpts.openOnly, false, `${name}: expected openOnly:false`);
			const states = out.prs.map((r) => r.state);
			assert.equal(out.prs.length, 3, `${name}: expected 3 prs`);
			assert.ok(states.includes('CLOSED'), `${name}: expected a CLOSED pr in ${states.join(',')}`);
			assert.ok(out.truncated, `${name}: expected truncated when the mix exceeds the limit`);
		}
	});

	it("state open forwards openOnly:true and drops closed", async () => {
		for (const [name, p] of providers) {
			const config = { repos: { 'o/r': { scm: name } }, defaults: {} };
			const out = await listPrs({ repo: 'o/r', state: 'open', limit: 10 }, { config });
			assert.equal(p.__seenOpts && p.__seenOpts.openOnly, true, `${name}: expected openOnly:true`);
			assert.ok(out.prs.length > 0 && out.prs.every((r) => r.state === 'OPEN'), `${name}: expected only OPEN prs`);
			assert.equal(out.truncated, false, `${name}: expected no truncation`);
		}
	});
});
