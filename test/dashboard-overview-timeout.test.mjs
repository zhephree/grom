import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

// auth.js touches document at import time and api.js wraps window.fetch —
// stub the slivers they need (node runs each test file in its own process).
globalThis.window = globalThis.window || globalThis;
globalThis.document = globalThis.document || {
	addEventListener: () => {},
	getElementById: () => null,
};
const { fetchOverview } = await import('../dashboard/js/api.js');

// A hung /api/overview must fail, not hang forever: without a timeout the
// auto-refresh load() awaits forever — no clock reset, no failure flag,
// ring stuck full with "auto in 0s".
describe('dashboard overview fetch timeout', () => {
	const realFetch = globalThis.fetch;
	afterEach(() => {
		globalThis.fetch = realFetch;
	});

	it('a hung overview rejects instead of hanging', async () => {
		globalThis.fetch = () => new Promise(() => {});
		await assert.rejects(
			fetchOverview(false, { timeoutMs: 50 }),
			/timed out/,
		);
	});

	it('a fast overview still resolves', async () => {
		globalThis.fetch = async () => ({
			status: 200,
			ok: true,
			json: async () => ({ ok: true }),
		});
		assert.deepEqual(await fetchOverview(false, { timeoutMs: 1000 }), {
			ok: true,
		});
	});
});
