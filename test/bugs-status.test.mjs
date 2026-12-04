import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// GROM-42 provider status paths. gh/forgejo/detail shell out, so updateBug
// is exercised through opts.dryRun (cmd preview) — no CLI or network.
describe('provider status updates', () => {
	it('github updateBug dryRun: label surgery for active, close for terminal', async () => {
		const { GithubBugs } = await import('../lib/bugs/github.mjs');
		const p = new GithubBugs({ repo: 'o/r' });
		const active = await p.updateBug('o/r', 'gh-7', { status: 'in_progress' }, { dryRun: true });
		assert.equal(active.dryRun, true);
		assert.equal(active.status, 'in_progress');
		assert.match(active.cmd, /issue edit 7/);
		assert.match(active.cmd, /--add-label status:in_progress/);
		assert.match(active.cmd, /--remove-label status:blocked/);
		assert.match(active.cmd, /--remove-label status:in_review/);
		const terminal = await p.updateBug('o/r', 'gh-7', { status: 'dismissed' }, { dryRun: true });
		assert.match(terminal.cmd, /issue close 7/);
		assert.equal(terminal.status, 'dismissed');
		await assert.rejects(p.updateBug('o/r', 'gh-7', { status: 'nope' }, { dryRun: true }), e => e.code === 'BAD_STATUS');
		await assert.rejects(p.updateBug('o/r', 'gh-7', { status: 'open', labels: ['x'] }, { dryRun: true }), e => e.code === 'NOT_IMPLEMENTED');
		const titleOnly = await p.updateBug('o/r', 'gh-7', { title: 'new' }, { dryRun: true });
		assert.match(titleOnly.cmd, /--title new/);
	});

	it('forgejo updateBug dryRun previews status label, detail too', async () => {
		const { ForgejoBugs } = await import('../lib/bugs/forgejo.mjs');
		const f = new ForgejoBugs({ repo: 'o/r' });
		const active = await f.updateBug('o/r', 'forgejo-3', { status: 'blocked' }, { dryRun: true });
		assert.equal(active.dryRun, true);
		assert.equal(active.status, 'blocked');
		assert.equal(active.label, 'status:blocked');
		const terminal = await f.updateBug('o/r', 'forgejo-3', { status: 'resolved' }, { dryRun: true });
		assert.equal(terminal.status, 'resolved');
		await assert.rejects(f.updateBug('o/r', 'forgejo-3', { status: 'bogus' }, { dryRun: true }), e => e.code === 'BAD_STATUS');

		const { DetailBugs } = await import('../lib/bugs/detail.mjs');
		const d = new DetailBugs({ repo: 'o/r' });
		const dst = await d.updateBug('o/r', 'bug_abc', { status: 'in_review' }, { dryRun: true });
		assert.equal(dst.status, 'in_review');
		await assert.rejects(d.updateBug('o/r', 'bug_abc', { title: 'x' }, { dryRun: true }), e => e.code === 'NOT_IMPLEMENTED');
	});

	it('gitlab updateBug dryRun previews status label and rejects unknown fields', async () => {
		const { GitlabBugs } = await import('../lib/bugs/gitlab.mjs');
		const g = new GitlabBugs({ repo: 'o/r' });
		const active = await g.updateBug('o/r', 'gl-9', { status: 'in_review' }, { dryRun: true });
		assert.equal(active.dryRun, true);
		assert.equal(active.status, 'in_review');
		assert.match(active.cmd, /issue update 9/);
		assert.match(active.cmd, /--label status:in_review/);
		assert.match(active.cmd, /--unlabel status:blocked/);
		const terminal = await g.updateBug('o/r', 'gl-9', { status: 'resolved' }, { dryRun: true });
		assert.match(terminal.cmd, /issue close 9/);
		assert.equal(terminal.status, 'resolved');
		await assert.rejects(g.updateBug('o/r', 'gl-9', { status: 'nope' }, { dryRun: true }), e => e.code === 'BAD_STATUS');
		await assert.rejects(g.updateBug('o/r', 'gl-9', { status: 'open', labels: ['x'] }, { dryRun: true }), e => e.code === 'NOT_IMPLEMENTED');
		const titleOnly = await g.updateBug('o/r', 'gl-9', { title: 'new' }, { dryRun: true });
		assert.match(titleOnly.cmd, /--title new/);
	});

	it('grom listBugs shows actives, hides terminals; detail overlay fallback path', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-status-prov-'));
		const { GromBugs } = await import('../lib/bugs/grom.mjs');
		const p = new GromBugs({ config: {}, repo: 'acme/app' });
		const mk = (status) => p.createBug('acme/app', { title: `t-${status}`, status }, { dataHome: tmp });
		for (const s of ['open', 'in_progress', 'blocked', 'in_review', 'resolved', 'dismissed']) await mk(s);
		const bugs = await p.listBugs('acme/app', { dataHome: tmp });
		const got = new Set(bugs.map(b => b.status));
		assert.deepEqual([...got].sort(), ['blocked', 'in_progress', 'in_review', 'open']);
		// updateBug delegates to the store, terminal included
		const upd = await p.updateBug('acme/app', 'grom-1', { status: 'dismissed' }, { dataHome: tmp });
		assert.equal(upd.status, 'dismissed');
		const bugs2 = await p.listBugs('acme/app', { dataHome: tmp });
		assert.ok(!bugs2.some(b => b.id === 'grom-1'));

		// detail: active non-open writes overlay without a CLI, getBug merges it
		const { DetailBugs } = await import('../lib/bugs/detail.mjs');
		const { readOverlay } = await import('../lib/issues/overlay.mjs');
		const d = new DetailBugs({ repo: 'acme/app' });
		d.getBug = async () => ({ id: 'bug_x', repo: 'acme/app', status: 'pending', title: 't' });
		const out = await d.updateBug('acme/app', 'bug_x', { status: 'in_progress' }, { dataHome: tmp });
		assert.equal(out.status, 'in_progress');
		assert.equal(out._overlayFallback, true);
		assert.equal(readOverlay('acme/app', 'bug_x', { dataHome: tmp }).status, 'in_progress');
	});

	it('agent claim rides the agent label on hosted trackers (dryRun)', async () => {
		const { GithubBugs } = await import('../lib/bugs/github.mjs');
		const gh = new GithubBugs({ repo: 'o/r' });
		const claim = await gh.updateBug('o/r', 'gh-7', { status: 'in_progress', claimedByAgent: true }, { dryRun: true });
		assert.match(claim.cmd, /--add-label agent/);
		assert.equal(claim.claimedByAgent, true);
		// status transition without the flag clears a stale claim
		const move = await gh.updateBug('o/r', 'gh-7', { status: 'blocked' }, { dryRun: true });
		assert.match(move.cmd, /--remove-label agent/);
		const explicit = await gh.updateBug('o/r', 'gh-7', { status: 'in_progress', claimedByAgent: false }, { dryRun: true });
		assert.match(explicit.cmd, /--remove-label agent/);
		const terminal = await gh.updateBug('o/r', 'gh-7', { status: 'resolved' }, { dryRun: true });
		assert.equal(terminal.claimedByAgent, false);
		// non-boolean claimedByAgent is ignored (MCP schema + server coerce to boolean upstream);
		// a status transition still clears a stale claim
		const sloppy = await gh.updateBug('o/r', 'gh-7', { status: 'in_progress', claimedByAgent: 'yes' }, { dryRun: true });
		assert.match(sloppy.cmd, /--remove-label agent/);
		assert.equal(sloppy.claimedByAgent, false);

		const { GitlabBugs } = await import('../lib/bugs/gitlab.mjs');
		const gl = new GitlabBugs({ repo: 'o/r' });
		const gclaim = await gl.updateBug('o/r', 'gl-9', { status: 'in_progress', claimedByAgent: true }, { dryRun: true });
		assert.match(gclaim.cmd, /--label agent/);
		const gmove = await gl.updateBug('o/r', 'gl-9', { status: 'blocked' }, { dryRun: true });
		assert.match(gmove.cmd, /--unlabel agent/);

		const { ForgejoBugs } = await import('../lib/bugs/forgejo.mjs');
		const fj = new ForgejoBugs({ repo: 'o/r' });
		const fclaim = await fj.updateBug('o/r', 'forgejo-3', { status: 'in_progress', claimedByAgent: true }, { dryRun: true });
		assert.equal(fclaim.agent, 'add');
		const fmove = await fj.updateBug('o/r', 'forgejo-3', { status: 'blocked' }, { dryRun: true });
		assert.equal(fmove.agent, 'remove');
		const fkeep = await fj.updateBug('o/r', 'forgejo-3', { title: 't' }, { dryRun: true });
		assert.equal(fkeep.agent, 'keep');

		const { DetailBugs } = await import('../lib/bugs/detail.mjs');
		const d2 = new DetailBugs({ repo: 'o/r' });
		const dclaim = await d2.updateBug('o/r', 'bug_abc', { status: 'in_progress', claimedByAgent: true }, { dryRun: true });
		assert.equal(dclaim.claimedByAgent, true);
	});

	it('grom provider persists the agent flag end to end', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-agent-prov-'));
		const { GromBugs } = await import('../lib/bugs/grom.mjs');
		const p = new GromBugs({ config: {}, repo: 'acme/app' });
		const created = await p.createBug('acme/app', { title: 't' }, { dataHome: tmp });
		assert.equal(created.claimedByAgent ?? false, false);
		const claimed = await p.updateBug('acme/app', created.id, { status: 'in_progress', claimedByAgent: true }, { dataHome: tmp });
		assert.equal(claimed.claimedByAgent, true);
		assert.equal((await p.getBug('acme/app', created.id, { dataHome: tmp })).claimedByAgent, true);
		assert.ok((await p.listBugs('acme/app', { dataHome: tmp })).some(b => b.id === created.id && b.claimedByAgent === true));
		const moved = await p.updateBug('acme/app', created.id, { status: 'blocked' }, { dataHome: tmp });
		assert.equal(moved.claimedByAgent ?? false, false);
	});

	it('autofix start claims the bug through the provider seam (GROM-g-83)', async () => {
		// gap this fills: startAutofix never called updateBug at all, so no
		// provider suite could catch the missing claim — only an autofix-level
		// test through the real seam sees it.
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-autofix-claim-'));
		const prev = process.env.XDG_DATA_HOME;
		process.env.XDG_DATA_HOME = tmp;
		try {
			const { GromBugs } = await import('../lib/bugs/grom.mjs');
			const p = new GromBugs({ config: {}, repo: 'acme/app' });
			const created = await p.createBug('acme/app', { title: 't' }, { dataHome: tmp });
			const cfg = { repos: { 'acme/app': { bugs: 'grom' } }, defaults: { bugs: 'grom' } };
			const { claimBugForAutofix } = await import('../lib/autofix.mjs');
			const out = await claimBugForAutofix('acme/app', created.id, cfg);
			assert.deepEqual(out, { claimed: true, repo: 'acme/app', bugId: created.id });
			const bug = await p.getBug('acme/app', created.id, { dataHome: tmp });
			assert.equal(bug.status, 'in_progress');
			assert.equal(bug.claimedByAgent, true);
		} finally {
			if (prev === undefined) delete process.env.XDG_DATA_HOME;
			else process.env.XDG_DATA_HOME = prev;
		}
		// scan findings have no status to claim; unroutable ids throw instead
		// of silently looking claimed.
		const { claimBugForAutofix } = await import('../lib/autofix.mjs');
		assert.deepEqual(await claimBugForAutofix('acme/app', 'scan-abc', {}), { claimed: false, reason: 'scan-readonly' });
		await assert.rejects(
			claimBugForAutofix('acme/app', 'grom-1', {}, { getBugSourceForRepo: () => ({ provider: null, sourceName: 'grom' }) }),
			(e) => e.code === 'NO_PROVIDER',
		);
	});
});
