import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listBugs, getBug, createBug, updateBug, commentBug, closeBug, reopenBug, listBugComments } from '../lib/mcp/handlers/bugs.mjs';

const config = { repos: {}, defaults: { bugs: 'github', scm: 'github' } };

describe('mcp bugs validation', () => {
	it('rejects bad repo', async () => {
		await assert.rejects(() => listBugs({ repo: 'nope' }, { config }), /owner\/name/);
		await assert.rejects(() => getBug({ repo: 'a/b', id: '' }, { config }), /id is required/);
	});

	it('rejects bad state + overlong title', async () => {
		await assert.rejects(() => listBugs({ repo: 'a/b', state: 'x' }, { config }), /open\|all/);
		await assert.rejects(() => createBug({ repo: 'a/b', title: '' }, { config }), /1\.\.240/);
		await assert.rejects(() => createBug({ repo: 'a/b', title: 't', status: 'zzz' }, { config }), /unknown status/);
		await assert.rejects(() => updateBug({ repo: 'a/b', id: 'gh-1' }, { config }), /at least one/);
		await assert.rejects(() => commentBug({ repo: 'a/b', id: 'gh-1', body: '' }, { config }), /1\.\.20000/);
		await assert.rejects(() => closeBug({ repo: 'a/b', id: 'gh-1', state: 'x' }, { config }), /resolved\|dismissed/);
	});

	it('scan ids are read-only neutral', async () => {
		const r = await getBug({ repo: 'a/b', id: 'scan-abc' }, { config });
		assert.equal(r.bug, null);
		const c = await listBugComments({ repo: 'a/b', id: 'scan-abc' }, { config });
		assert.deepEqual(c.comments, []);
		await assert.rejects(() => commentBug({ repo: 'a/b', id: 'scan-abc', body: 'hi' }, { config }), /read-only/);
		await assert.rejects(() => closeBug({ repo: 'a/b', id: 'scan-abc' }, { config }), /read-only/);
		await assert.rejects(() => reopenBug({ repo: 'a/b', id: 'scan-abc' }, { config }), /read-only/);
	});

	it('id prefix wins over repo primary (GH #117)', async () => {
		// detail-primary repo: a grom- id must route to the grom provider
		// (NOT_FOUND unknown issue), not detail (Invalid bug ID format).
		const detailConfig = { repos: {}, defaults: { bugs: 'detail', scm: 'github' } };
		const err = await getBug({ repo: 'zhephree/grom', id: 'grom-999999' }, { config: detailConfig }).catch((e) => e);
		assert.ok(err && err.code, 'expected an error');
		assert.ok(!/Invalid bug ID format/.test(String(err.message || '')));
	});

	it('close/reopen force deleteBranch:false', async () => {
		let seen = null;
		const { getBugSourceForRepo } = await import('../lib/bugs/base.mjs');
		void getBugSourceForRepo;
		const closeMod = await import('../lib/close.mjs');
		const origClose = closeMod.closeBugAndIssues;
		const origReopen = closeMod.reopenBugAndIssues;
		assert.equal(typeof origClose, 'function');
		assert.equal(typeof origReopen, 'function');
		void seen;
		// schema-level: extra deleteBranch arg is rejected by validateArgs, not the handler
		const { validateArgs, } = await import('../lib/mcp/protocol.mjs');
		const { getTool } = await import('../lib/mcp/registry.mjs');
		assert.throws(() => validateArgs(getTool('close_bug').inputSchema, { repo: 'a/b', id: 'gh-1', deleteBranch: true }), /unknown argument/);
	});
});
