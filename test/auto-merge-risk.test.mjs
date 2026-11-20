import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { maybeAutoMergeByRisk } from '../lib/tasks/handlers/merge.mjs';
import { validateConfig } from '../lib/config.mjs';

function fakeProvider({ ci = 'pending', calls = [], failUnsupported = false } = {}) {
	return {
		name: 'github',
		deriveCi: () => ci,
		getPR: async () => ({ state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', statusCheckRollup: [], reviewDecision: null, ci }),
		mergePR: async (repo, num, strategy, opts) => {
			if (failUnsupported) {
				const e = new Error('auto-merge is not supported on bitbucket');
				e.code = 'AUTO_MERGE_UNSUPPORTED';
				throw e;
			}
			calls.push({ repo, num, strategy, opts });
			return { ok: true };
		},
	};
}

function cfgWith(risk) {
	return { defaults: { merge: { strategy: 'squash', blockOnChangesRequested: false, autoMergeRisk: risk } }, repos: {} };
}

describe('maybeAutoMergeByRisk (GROM-44)', () => {
	it('off disables without calling provider', async () => {
		const calls = [];
		const r = await maybeAutoMergeByRisk('o/r', { number: 1, state: 'OPEN', risk: 'low' }, cfgWith('off'), { provider: fakeProvider({ calls }) });
		assert.equal(r.skipped, 'off');
		assert.equal(calls.length, 0);
	});

	it('low risk at low threshold queues when pending, merges when passing', async () => {
		const pendingCalls = [];
		const q = await maybeAutoMergeByRisk('o/r', { number: 7, state: 'OPEN', risk: 'low', ci: 'pending' }, cfgWith('low'), { provider: fakeProvider({ ci: 'pending', calls: pendingCalls }) });
		assert.equal(q.queued, true);
		assert.equal(pendingCalls[0].opts.auto, true);

		const passCalls = [];
		const m = await maybeAutoMergeByRisk('o/r', { number: 8, state: 'OPEN', risk: 'low', ci: 'pass' }, cfgWith('low'), { provider: fakeProvider({ ci: 'pass', calls: passCalls }) });
		assert.equal(m.merged, true);
		assert.equal(passCalls[0].opts.auto, false);
	});

	it('threshold is max allowed: medium allows low+medium, blocks high', async () => {
		const calls = [];
		const prov = () => fakeProvider({ ci: 'pass', calls });
		const low = await maybeAutoMergeByRisk('o/r', { number: 1, state: 'OPEN', risk: 'low', ci: 'pass' }, cfgWith('medium'), { provider: prov() });
		assert.equal(low.merged, true);
		const med = await maybeAutoMergeByRisk('o/r', { number: 2, state: 'OPEN', risk: 'MEDIUM', ci: 'pass' }, cfgWith('medium'), { provider: prov() });
		assert.equal(med.merged, true);
		const high = await maybeAutoMergeByRisk('o/r', { number: 3, state: 'OPEN', risk: 'high', ci: 'pass' }, cfgWith('medium'), { provider: prov() });
		assert.equal(high.skipped, 'risk-above-threshold');
		assert.equal(calls.length, 2);
	});

	it('skips draft, changes-requested gate, failing CI, missing risk', async () => {
		const calls = [];
		const prov = () => fakeProvider({ ci: 'pass', calls });
		assert.equal((await maybeAutoMergeByRisk('o/r', { number: 1, state: 'OPEN', risk: 'low', isDraft: true }, cfgWith('low'), { provider: prov() })).skipped, 'draft');
		assert.equal((await maybeAutoMergeByRisk('o/r', { number: 1, state: 'OPEN', risk: 'low', reviewDecision: 'CHANGES_REQUESTED' }, { defaults: { merge: { strategy: 'squash', blockOnChangesRequested: true, autoMergeRisk: 'low' } }, repos: {} }, { provider: prov() })).skipped, 'changes-requested');
		assert.equal((await maybeAutoMergeByRisk('o/r', { number: 1, state: 'OPEN', risk: 'low', ci: 'failing' }, cfgWith('low'), { provider: fakeProvider({ ci: 'failing', calls }) })).skipped, 'ci-failing');
		assert.equal((await maybeAutoMergeByRisk('o/r', { number: 1, state: 'OPEN' }, cfgWith('low'), { provider: prov() })).skipped, 'risk-above-threshold');
		assert.equal(calls.length, 0);
	});

	it('bitbucket unsupported never silently merges', async () => {
		const r = await maybeAutoMergeByRisk('bb/r', { number: 7, state: 'OPEN', risk: 'low', ci: 'pending' }, cfgWith('low'), { provider: { name: 'bitbucket', deriveCi: () => 'pending', getPR: async () => ({ state: 'OPEN', mergeable: 'MERGEABLE', ci: 'pending' }), mergePR: async () => { const e = new Error('auto-merge is not supported on bitbucket'); e.code = 'AUTO_MERGE_UNSUPPORTED'; throw e; } } });
		assert.equal(r.skipped, 'unsupported');
	});

	it('bitbucket merges immediately when already green (no queue flag needed)', async () => {
		const calls = [];
		const r = await maybeAutoMergeByRisk('bb/r', { number: 9, state: 'OPEN', risk: 'low', ci: 'pass', mergeable: 'MERGEABLE' }, cfgWith('low'), {
			provider: {
				name: 'bitbucket',
				deriveCi: () => 'pass',
				getPR: async () => ({ state: 'OPEN', mergeable: 'MERGEABLE', ci: 'pass' }),
				mergePR: async (repo, num, strategy, opts) => { calls.push({ repo, num, strategy, opts }); return { ok: true }; },
			},
		});
		assert.equal(r.merged, true);
		assert.equal(r.queued, false);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].opts.auto, false);
	});

	it('conflicting PRs skip without calling the provider', async () => {
		const calls = [];
		const r = await maybeAutoMergeByRisk('o/r', { number: 11, state: 'OPEN', risk: 'low', ci: 'pass', mergeable: 'CONFLICTING' }, cfgWith('low'), { provider: fakeProvider({ ci: 'pass', calls }) });
		assert.equal(r.skipped, 'conflicting');
		assert.equal(calls.length, 0);
	});

	it('validateConfig rejects bad autoMergeRisk', () => {
		const errs = validateConfig({ scanRoots: [], defaults: { merge: { autoMergeRisk: 'bogus' } }, repos: {} });
		assert.ok(errs.some((e) => e.includes('autoMergeRisk')));
		assert.deepEqual(validateConfig({ scanRoots: [], defaults: { merge: { autoMergeRisk: 'low' } }, repos: {} }).filter((e) => e.includes('autoMergeRisk')), []);
	});
});
