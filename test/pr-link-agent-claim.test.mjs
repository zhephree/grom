import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// Agent claim follows the work: an open PR linked to an agent-claimed
// in_progress issue flips it to in_review (claim cleared). All provider
// I/O is faked — no CLI or network.
describe('pr-link agent claim release', () => {
	it('linkedBugIdsFromOpenPRs keeps open links, skips closed/draft/scan', async () => {
		const { linkedBugIdsFromOpenPRs } = await import('../lib/issues/pr-link.mjs');
		const provider = { prLinkedBugId: (pr) => pr.linkedBugId || null };
		const ids = linkedBugIdsFromOpenPRs(
			[
				{ state: 'OPEN', linkedBugId: 'gh-1' },
				{ state: 'CLOSED', linkedBugId: 'gh-2' },
				{ state: 'OPEN', isDraft: true, linkedBugId: 'gh-3' },
				{ state: 'OPEN', linkedBugId: 'scan-abc' },
				null,
			],
			provider,
		);
		assert.deepEqual([...ids], ['gh-1']);
	});

	it('batch flips claimed in_progress, patches rows, skips the rest', async () => {
		const { releaseAgentClaimsOnPrLink } = await import('../lib/issues/pr-link.mjs');
		const calls = [];
		const bugSource = {
			updateBug: async (repo, id, patch) => { calls.push([repo, id, patch]); return { id }; },
		};
		const bug = { id: 'gh-1', status: 'in_progress', claimedByAgent: true };
		const bugs = [
			bug,
			{ id: 'gh-2', status: 'in_progress', claimedByAgent: true }, // no open PR links it
			{ id: 'gh-3', status: 'in_progress', claimedByAgent: false }, // not agent-claimed
			{ id: 'scan-abc', status: 'in_progress', claimedByAgent: true, source: 'scan' },
		];
		const openPRs = [{ state: 'OPEN', linkedBugId: 'gh-1' }, { state: 'OPEN', linkedBugId: 'gh-3' }];
		const released = await releaseAgentClaimsOnPrLink('o/r', { bugs, openPRs, bugSource });
		assert.deepEqual(released, ['gh-1']);
		assert.deepEqual(calls, [['o/r', 'gh-1', { status: 'in_review', claimedByAgent: false }]]);
		assert.equal(bug.status, 'in_review');
		assert.equal(bug.claimedByAgent, false);
	});

	it('single flips only agent-claimed in_progress, null otherwise', async () => {
		const { releaseAgentClaimForBug } = await import('../lib/issues/pr-link.mjs');
		const calls = [];
		const mk = (cur, fail) => ({
			getBug: async () => { if (fail) throw new Error('gone'); return cur; },
			updateBug: async (repo, id, patch) => { calls.push([id, patch]); return { id }; },
		});
		const ok = await releaseAgentClaimForBug('o/r', 'gh-1', {
			bugSource: mk({ id: 'gh-1', status: 'in_progress', claimedByAgent: true }),
		});
		assert.equal(ok, 'gh-1');
		assert.deepEqual(calls, [['gh-1', { status: 'in_review', claimedByAgent: false }]]);
		const plain = await releaseAgentClaimForBug('o/r', 'gh-2', {
			bugSource: mk({ id: 'gh-2', status: 'in_progress', claimedByAgent: false }),
		});
		assert.equal(plain, null);
		const missing = await releaseAgentClaimForBug('o/r', 'gh-9', { bugSource: mk(null, true) });
		assert.equal(missing, null);
		const scan = await releaseAgentClaimForBug('o/r', 'scan-abc', { bugSource: mk({ id: 'scan-abc' }) });
		assert.equal(scan, null);
		assert.equal(calls.length, 1);
	});
});
