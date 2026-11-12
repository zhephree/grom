import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runForCategory } from '../lib/scan/daemon.mjs';
import { getScanPaths } from '../lib/scan/store.mjs';

const dead = [{ file: 'a.js', line: 1, summary: `Unused export 'foo' in a.js`, evidence: 'a.js:1 export foo — no imports/refs found', confidence: 'high' }];
const drift = [{ file: 'README.md', line: 42, summary: 'stale fetch docs', evidence: 'README:42 fetch(url, cb) vs src/api.mjs:12 fetch(url, opts)', confidence: 'high' }];

describe('dead-code skips jev verifier (grom-11)', () => {
	let tmpCache;
	let savedXdg;

	before(() => {
		savedXdg = process.env.XDG_CACHE_HOME;
		tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-scan-jevskip-'));
		process.env.XDG_CACHE_HOME = tmpCache;
	});

	after(() => {
		if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = savedXdg;
		try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
	});

	it('does not call the verifier for dead-code with an inherited jev model', async () => {
		let calls = 0;
		const r = await runForCategory('o/jev-skip', 'dead-code', {}, { verifierModel: 'jev-1.13', agent: 'opencode', ignorePatterns: [] }, '/tmp', [], 0, 1, {
			findDeadFn: async () => dead,
			verifyFn: async () => { calls++; return { yes: [] }; },
		});
		assert.equal(calls, 0);
		assert.equal(r.findings.length, 1);
		const { logPath } = getScanPaths('o/jev-skip');
		assert.ok(fs.readFileSync(logPath, 'utf8').includes('skipping jev for dead-code'));
	});

	it('still verifies dead-code with a generative model', async () => {
		let calls = 0;
		const r = await runForCategory('o/gen-verify', 'dead-code', {}, { verifierModel: 'opencode/haiku', agent: 'opencode', ignorePatterns: [] }, '/tmp', [], 0, 1, {
			findDeadFn: async () => dead,
			verifyFn: async () => { calls++; return { yes: [] }; },
		});
		assert.equal(calls, 1);
		assert.equal(r.findings.length, 0);
	});

	it('still verifies doc-drift with a jev model', async () => {
		let calls = 0;
		const r = await runForCategory('o/drift-jev', 'doc-drift', {}, { verifierModel: 'jev-1.13', agent: 'opencode', ignorePatterns: [] }, '/tmp', [], 0, 1, {
			findDriftFn: async () => drift,
			verifyFn: async (candidates) => { calls++; return { yes: candidates }; },
		});
		assert.equal(calls, 1);
		assert.equal(r.findings.length, 1);
	});
});
