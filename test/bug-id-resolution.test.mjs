import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// grom-54: bare ids matching multiple repos throw AMBIGUOUS instead of
// first-match-wins; keyed (ONE-gh-42) and qualified (o/two#gh-42) refs pin
// the repo; the hint cache is never populated by an ambiguous resolution and
// keyed resolution never launders a multi-homed bare id.

describe('bug id resolution — loud ambiguity + keyed pinning (grom-54)', () => {
	let tmpCache;
	let origCache;
	let githubBugs;
	let githubScm;
	let origGetBug;
	let origListBugs;
	let origListPRs;

	const cfg = {
		scanRoots: [],
		repos: {
			'o/one': { bugs: 'github', key: 'ONE' },
			'o/two': { bugs: 'github' },
			'o/x': { bugs: 'github' },
		},
		defaults: { bugs: 'github', scm: 'github', autoDiscover: false, maxAutoDiscovered: 50 },
	};

	before(async () => {
		origCache = process.env.XDG_CACHE_HOME;
		tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-id-res-cache-'));
		process.env.XDG_CACHE_HOME = tmpCache;
		githubBugs = (await import('../lib/bugs/github.mjs')).githubProvider;
		githubScm = (await import('../lib/scm/github.mjs')).githubProvider;
		origGetBug = githubBugs.getBug;
		origListBugs = githubBugs.listBugs;
		origListPRs = githubScm.listPRs;
		// no network, no gh: listBugs/listPRs empty so overview + queues are inert
		githubBugs.listBugs = async () => [];
		githubScm.listPRs = async () => [];
	});

	after(() => {
		githubBugs.getBug = origGetBug;
		githubBugs.listBugs = origListBugs;
		githubScm.listPRs = origListPRs;
		if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = origCache;
		fs.rmSync(tmpCache, { recursive: true, force: true });
	});

	it('bare id in two repos throws AMBIGUOUS listing both, hint not written', async () => {
		const { resolveBugRepo } = await import('../lib/autofix.mjs');
		const { saveBugRepoHint, loadBugRepoHint } = await import('../lib/state.mjs');
		githubBugs.getBug = async (repo, id) => (id === 'gh-42' && (repo === 'o/one' || repo === 'o/two') ? { id, repo, title: 't' } : null);
		await assert.rejects(() => resolveBugRepo('gh-42', { config: cfg }), (e) => {
			assert.equal(e.code, 'AMBIGUOUS');
			assert.deepEqual(e.repos.sort(), ['o/one', 'o/two']);
			assert.match(e.message, /pass --repo.*keyed id/);
			return true;
		});
		assert.equal(loadBugRepoHint('gh-42'), null);
	});

	it('same ambiguity throws from resolveBugAndRepo (close path)', async () => {
		// resolveBugAndRepo is module-private; closeBugAndIssues exercises it
		// whenever no repo hint is given. No dryRun — it short-circuits
		// before resolution errors surface, and the throw happens before any
		// close action runs.
		const { closeBugAndIssues } = await import('../lib/close.mjs');
		githubBugs.getBug = async (repo, id) => (id === 'gh-43' && (repo === 'o/one' || repo === 'o/two') ? { id, repo, title: 't' } : null);
		githubBugs.closeBug = async () => ({ closed: true });
		await assert.rejects(() => closeBugAndIssues('gh-43', 'resolved', { config: cfg }), (e) => {
			assert.equal(e.code, 'AMBIGUOUS');
			return true;
		});
	});

	it('unique bare id resolves and populates the hint cache', async () => {
		const { resolveBugRepo } = await import('../lib/autofix.mjs');
		const { loadBugRepoHint } = await import('../lib/state.mjs');
		githubBugs.getBug = async (repo, id) => (id === 'gh-7' && repo === 'o/one' ? { id, repo, title: 't' } : null);
		const r = await resolveBugRepo('gh-7', { config: cfg });
		assert.equal(r.repoFullName, 'o/one');
		assert.equal(loadBugRepoHint('gh-7'), 'o/one');
	});

	it('keyed ref pins the repo even when the bare id is multi-homed', async () => {
		const { resolveBugRepo } = await import('../lib/autofix.mjs');
		const { loadBugRepoHint } = await import('../lib/state.mjs');
		githubBugs.getBug = async (repo, id) => (id === 'gh-42' && (repo === 'o/one' || repo === 'o/two') ? { id, repo, title: 't' } : null);
		const r = await resolveBugRepo('ONE-gh-42', { config: cfg });
		assert.equal(r.repoFullName, 'o/one');
		assert.equal(r.bug.id, 'gh-42');
		// keyed resolution caches the keyed form only — the bare id must stay
		// unlaundred (still ambiguous)
		assert.equal(loadBugRepoHint('ONE-gh-42'), 'o/one');
		assert.equal(loadBugRepoHint('gh-42'), null);
		await assert.rejects(() => resolveBugRepo('gh-42', { config: cfg }), (e) => e.code === 'AMBIGUOUS');
	});

	it('qualified ref pins the repo through the close path', async () => {
		const { closeBugAndIssues } = await import('../lib/close.mjs');
		githubBugs.getBug = async (repo, id) => (id === 'gh-42' && (repo === 'o/one' || repo === 'o/two') ? { id, repo, title: 't' } : null);
		githubBugs.closeBug = async (repo, id) => ({ closed: true });
		const r = await closeBugAndIssues('o/two#gh-42', 'resolved', { config: cfg });
		assert.equal(r.bugRepo, 'o/two');
		assert.equal(r.source, 'github');
	});

	it('stale hint cannot launder ambiguity when the overview shows two holders', async () => {
		const { resolveBugRepo } = await import('../lib/autofix.mjs');
		const { saveBugRepoHint, saveOverview } = await import('../lib/state.mjs');
		githubBugs.getBug = async (repo, id) => (id === 'gh-9' && (repo === 'o/one' || repo === 'o/two') ? { id, repo, title: 't' } : null);
		// a poisoned hint (as written by the old first-match code) + a cached
		// overview showing both holders — resolution must still throw
		saveBugRepoHint('gh-9', 'o/one');
		saveOverview({
			repos: [
				{ repo: 'o/one', pendingBugs: [{ id: 'gh-9' }] },
				{ repo: 'o/two', pendingBugs: [{ id: 'gh-9' }] },
			],
		});
		await assert.rejects(() => resolveBugRepo('gh-9', { config: cfg }), (e) => {
			assert.equal(e.code, 'AMBIGUOUS');
			return true;
		});
	});

	it('unknown repo key errors instead of guessing', async () => {
		const { resolveBugRepo } = await import('../lib/autofix.mjs');
		githubBugs.getBug = async (repo, id) => (id === 'gh-1' && repo === 'o/one' ? { id, repo, title: 't' } : null);
		await assert.rejects(() => resolveBugRepo('NOPE-gh-1', { config: cfg }), (e) => {
			assert.equal(e.code, 'BAD_KEY');
			assert.match(e.message, /unknown repo key "NOPE"/);
			return true;
		});
	});

	it('saveBugRepoHintsFromOverview skips multi-homed ids', async () => {
		const { saveBugRepoHintsFromOverview, loadBugRepoHint } = await import('../lib/state.mjs');
		saveBugRepoHintsFromOverview({
			repos: [
				{ repo: 'o/one', pendingBugs: [{ id: 'gh-5' }, { id: 'gh-6' }] },
				{ repo: 'o/two', pendingBugs: [{ id: 'gh-5' }] },
			],
		});
		assert.equal(loadBugRepoHint('gh-5'), null);
		assert.equal(loadBugRepoHint('gh-6'), 'o/one');
	});
});

describe('buildOverview emits per-repo reference keys (grom-54)', () => {
	it('explicit key passes through, derived key appears, collision drops to null', async () => {
		const { buildOverview } = await import('../lib/overview.mjs');
		const githubBugsMod = await import('../lib/bugs/github.mjs');
		const scmGithubMod = await import('../lib/scm/github.mjs');
		const bugsSingleton = githubBugsMod.githubProvider;
		const scmSingleton = scmGithubMod.githubProvider;
		const savedListBugs = bugsSingleton.listBugs;
		const savedListPRs = scmSingleton.listPRs;
		bugsSingleton.listBugs = async () => [];
		scmSingleton.listPRs = async () => [];
		try {
			const cfg = {
				scanRoots: [],
				repos: { 'o/app': { key: 'MYAP' }, 'a/mbedtls': {}, 'b/mbedtls': {} },
				defaults: { bugs: 'github', scm: 'github' },
			};
			const matched = ['o/app', 'a/mbedtls', 'b/mbedtls'].map(fullName => ({ fullName, path: null, scm: 'github', host: null, source: 'config', enabled: true }));
			const ov = await buildOverview(matched, cfg, { skipDeployProbe: true });
			const byRepo = new Map(ov.repos.map(r => [r.repo, r.key]));
			assert.equal(byRepo.get('o/app'), 'MYAP');
			assert.equal(byRepo.get('a/mbedtls'), null); // derived collision — both dropped
			assert.equal(byRepo.get('b/mbedtls'), null);
		} finally {
			bugsSingleton.listBugs = savedListBugs;
			scmSingleton.listPRs = savedListPRs;
		}
	});
});
