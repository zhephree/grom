import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

describe('mcp queue caps', () => {
	it('queueOverview clamps + projects', async () => {
		const { queueOverview } = await import('../lib/mcp/handlers/queue.mjs');
		const fakeConfig = { scanRoots: [], repos: {}, defaults: { bugs: 'github', scm: 'github' } };
		// stub buildOverview path by calling with empty checkout — should not throw on empty roots
		const out = await queueOverview({ limitPerRepo: 2, includePRs: false }, { config: fakeConfig });
		assert.ok(Array.isArray(out.repos));
		assert.ok(out.totals);
		assert.equal(out.repos.length <= 50, true);
		for (const r of out.repos) {
			assert.ok((r.topBugs || []).length <= 2);
			assert.equal(r.topPRs, undefined);
		}
	});
});
