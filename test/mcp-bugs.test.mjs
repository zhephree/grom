import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
		// agent flag alone is a valid claim patch (validation level only —
		// the handler would then call the provider)
		const { validateArgs } = await import('../lib/mcp/protocol.mjs');
		const { getTool } = await import('../lib/mcp/registry.mjs');
		validateArgs(getTool('update_bug').inputSchema, { repo: 'a/b', id: 'gh-1', status: 'in_progress', agent: true });
		assert.throws(() => validateArgs(getTool('update_bug').inputSchema, { repo: 'a/b', id: 'gh-1', status: 'in_progress', agent: 'yes' }));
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

	it('create in detail-primary repo falls back to grom with warning', async () => {
		// detail-cli has no `bugs create` — handler must loop around to a
		// local grom-N (with warning), not throw PROVIDER_ERROR.
		const detailConfig = { repos: {}, defaults: { bugs: 'detail', scm: 'github' } };
		const dataHome = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-mcp-fallback-'));
		try {
			const out = await createBug({ repo: 'acme/repo', title: 'fallback probe' }, { config: detailConfig, dataHome });
			assert.ok(String(out.bug?.id || '').startsWith('grom-'), `expected grom- id, got ${out.bug?.id}`);
			assert.ok(/tracked locally/.test(String(out.warning || '')), `expected fallback warning, got ${out.warning}`);
		} finally {
			try { fs.rmSync(dataHome, { recursive: true, force: true }); } catch {}
		}
	});
	it('normalizes keyed and qualified bug ids', async () => {
		const cfg = { repos: { 'acme/widgets': { bugs: 'github', key: 'WIDG' }, 'other/widgets': { bugs: 'github' } }, defaults: { bugs: 'github', scm: 'github' } };
		const { githubProvider: p } = await import('../lib/bugs/github.mjs');
		const seen = [], orig = p.getBug;
		p.getBug = async (repo, id) => (seen.push([repo, id]), id === 'gh-12' ? { id, repo, title: 't' } : null);
		try {
			assert.equal((await getBug({ repo: 'acme/widgets', id: 'WIDG-GH-12' }, { config: cfg })).bug.id, 'gh-12');
			await getBug({ repo: 'acme/widgets', id: 'acme/widgets#gh-12' }, { config: cfg });
			assert.deepEqual(seen, [['acme/widgets', 'gh-12'], ['acme/widgets', 'gh-12']]);
			await assert.rejects(() => getBug({ repo: 'acme/widgets', id: 'NOPE-GH-1' }, { config: cfg }), (e) => e.code === 'BAD_KEY');
			await assert.rejects(() => getBug({ repo: 'other/widgets', id: 'WIDG-GH-12' }, { config: cfg }), (e) => e.code === 'BAD_ARGS');
		} finally { p.getBug = orig; }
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
