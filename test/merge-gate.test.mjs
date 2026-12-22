import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeMergeConfig, getMergeConfig } from '../lib/config.mjs';
import { reviewGateBlocked } from '../lib/scm/base.mjs';

const DEF = { strategy: 'squash', blockOnChangesRequested: false, autoMergeRisk: 'off' };
describe('merge config + review gate', () => {
	it('normalizes merge config, per-repo precedence and review gate', () => {
		for (const v of [undefined, null, 42]) assert.deepEqual(normalizeMergeConfig(v), DEF);
		assert.deepEqual(normalizeMergeConfig('merge'), { ...DEF, strategy: 'merge' });
		assert.equal(normalizeMergeConfig('bogus').strategy, 'squash');
		assert.deepEqual(normalizeMergeConfig({ strategy: 'rebase', blockOnChangesRequested: true }), { strategy: 'rebase', blockOnChangesRequested: true, autoMergeRisk: 'off' });
		assert.equal(normalizeMergeConfig({ autoMergeRisk: ' Low ' }).autoMergeRisk, 'low');
		assert.equal(normalizeMergeConfig({ autoMergeRisk: 'bogus' }).autoMergeRisk, 'off');
		const cfg = { defaults: { merge: { strategy: 'rebase', blockOnChangesRequested: true, autoMergeRisk: 'medium' } }, repos: { 'o/r': { merge: 'merge' } } };
		assert.deepEqual(getMergeConfig('o/r', cfg), { strategy: 'merge', blockOnChangesRequested: true, autoMergeRisk: 'medium' });
		assert.deepEqual(getMergeConfig('o/other', cfg), { strategy: 'rebase', blockOnChangesRequested: true, autoMergeRisk: 'medium' });
		assert.deepEqual(getMergeConfig('o/r', { defaults: {}, repos: {} }), DEF);
		const cfg2 = { defaults: { merge: { autoMergeRisk: 'medium', strategy: 'rebase', blockOnChangesRequested: true } }, repos: { 'o/r': { merge: { autoMergeRisk: 'off', strategy: 'squash' } } } };
		assert.deepEqual(getMergeConfig('o/r', cfg2), { strategy: 'squash', blockOnChangesRequested: true, autoMergeRisk: 'off' });
		assert.equal(getMergeConfig('o/other', cfg2).autoMergeRisk, 'medium');
		for (const [d, o, want] of [
			['CHANGES_REQUESTED', { blockOnChangesRequested: true }, true],
			['CHANGES_REQUESTED', { blockOnChangesRequested: false }, false],
			['changes_requested', { blockOnChangesRequested: true }, true],
			['CHANGES_REQUESTED', { blockOnChangesRequested: true, force: true }, false],
			...['APPROVED', 'COMMENTED', null, undefined, ''].map((d) => [d, { blockOnChangesRequested: true }, false]),
		]) assert.equal(reviewGateBlocked(d, o), want, `${d}/${JSON.stringify(o)}`);
	});
});

describe('delete-parent-branch merge guard', () => {
	let tmpDir;
	let prevConfig;
	before(() => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-merge-gate-test-'));
		prevConfig = process.env.XDG_CONFIG_HOME;
		process.env.XDG_CONFIG_HOME = path.join(tmpDir, 'config');
	});
	after(() => {
		if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = prevConfig;
		try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
	});

	it('refuses deleting a branch open child PRs are based on until confirmed', async () => {
		const { attemptSingleMerge } = await import('../lib/tasks/handlers/merge.mjs');
		const merged = [];
		const provider = {
			name: 'github',
			async getPR() {
				return { state: 'OPEN', isDraft: false, reviewDecision: null, mergeable: 'MERGEABLE', statusCheckRollup: [], headRefName: 'feat-parent', baseRefName: 'main' };
			},
			async listPRs(repo, opts) {
				assert.equal(opts.openOnly, true);
				return [
					{ number: 11, state: 'OPEN', baseRefName: 'feat-parent', headRefName: 'child', title: 'Child work' },
					{ number: 12, state: 'CLOSED', baseRefName: 'feat-parent', headRefName: 'old', title: 'Old' },
				];
			},
			async mergePR(repo, pr, strat, opts) {
				merged.push({ pr, opts });
				return { stdout: 'Merged' };
			},
		};
		const blocked = await attemptSingleMerge({ repo: 'o/r', pr: 10, deleteBranch: true }, { provider, skipStaleBase: true });
		assert.equal(blocked.ok, false);
		assert.equal(blocked.code, 'DELETE_PARENT_BRANCH');
		assert.deepEqual(blocked.deleteParentBranch.children.map((c) => c.number), [11]);
		assert.match(blocked.error, /will close 1 open PR/);
		assert.equal(merged.length, 0);
		const ok = await attemptSingleMerge({ repo: 'o/r', pr: 10, deleteBranch: true, allowDeleteParentBranch: true }, { provider, skipStaleBase: true });
		assert.equal(ok.ok, true);
		assert.equal(merged.length, 1);
		assert.equal(merged[0].opts.deleteBranch, true);
	});
});
