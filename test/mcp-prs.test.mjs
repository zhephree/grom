import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listPrs, getPr, createPr, reviewPr, closePr, reopenPr } from '../lib/mcp/handlers/prs.mjs';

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
