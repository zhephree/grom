import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('merge auto-close linked bug', () => {
	it('autoCloseLinkedBug resolves Closes grom-9 and closes it', async () => {
		const { autoCloseLinkedBug } = await import('../lib/tasks/handlers/merge.mjs');
		const { prLinkedBugId } = await import('../lib/scm/base.mjs');
		const provider = {
			name: 'github',
			getPR: async () => ({ body: 'Fixes thing\n\nCloses grom-9' }),
			prLinkedBugId(v) { return prLinkedBugId(v, { name: 'github' }); },
		};
		let closed = null;
		const closeFn = async (bugId, state, opts) => { closed = { bugId, state, opts }; return { ok: true, bugId, source: 'grom' }; };
		const r = await autoCloseLinkedBug({ repo: 'o/r', pr: '1' }, { provider, closeFn });
		assert.equal(r.linkedBugId, 'grom-9');
		assert.deepEqual(closed, { bugId: 'grom-9', state: 'resolved', opts: { repo: 'o/r' } });
	});

	it('autoCloseLinkedBug returns null when no linked bug', async () => {
		const { autoCloseLinkedBug } = await import('../lib/tasks/handlers/merge.mjs');
		const provider = { name: 'github', getPR: async () => ({ body: 'no link here' }), prLinkedBugId: () => null };
		let called = false;
		const r = await autoCloseLinkedBug({ repo: 'o/r', pr: '2' }, { provider, closeFn: async () => { called = true; } });
		assert.equal(r, null);
		assert.equal(called, false);
	});

	it('autoCloseLinkedBug warns instead of throwing when close fails', async () => {
		const { autoCloseLinkedBug } = await import('../lib/tasks/handlers/merge.mjs');
		const provider = { name: 'github', getPR: async () => ({ body: 'Closes #7' }), prLinkedBugId: (v) => `gh-7` };
		const r = await autoCloseLinkedBug({ repo: 'o/r', pr: '3' }, { provider, closeFn: async () => { throw new Error('boom'); } });
		assert.equal(r.linkedBugId, null);
		assert.match(r.closeWarning, /boom/);
	});
});
