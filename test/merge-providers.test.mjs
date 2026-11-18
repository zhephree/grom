import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { glabMrMerge, glabMrCancelAuto, normalizeGlabMr } from '../lib/scm/gitlab.mjs';
import { forgejoPrMerge, forgejoPrCancelAuto } from '../lib/scm/forgejo.mjs';
import { bbPrMerge, bbPrCancelAuto } from '../lib/scm/bitbucket.mjs';

// grom-52: merge + auto-merge go through the provider seam on all four
// forges. Same dryRun-cmd style as test/merge-auto.test.mjs does for gh.
describe('provider merge auto flags (dryRun cmd building)', () => {
	it('gitlab merge queues with --auto-merge when auto', async () => {
		const r = await glabMrMerge('o/r', 7, 'squash', { dryRun: true, auto: true });
		assert.equal(r.dryRun, true);
		assert.match(r.cmd, /--auto-merge/);
		assert.doesNotMatch(r.cmd, /--auto-merge=false/);
		assert.match(r.cmd, /--squash/);
	});

	it('gitlab merge is explicit immediate without auto', async () => {
		const r = await glabMrMerge('o/r', 7, 'squash', { dryRun: true });
		assert.equal(r.dryRun, true);
		assert.match(r.cmd, /--auto-merge=false/);
	});

	it('forgejo merge sets merge_when_checks_succeed when auto', async () => {
		const r = await forgejoPrMerge('o/r', 7, 'squash', { dryRun: true, auto: true });
		assert.equal(r.dryRun, true);
		const body = JSON.parse(r.body);
		assert.equal(body.Do, 'squash');
		assert.equal(body.merge_when_checks_succeed, true);
	});

	it('forgejo merge omits merge_when_checks_succeed without auto', async () => {
		const r = await forgejoPrMerge('o/r', 7, 'merge', { dryRun: true });
		assert.equal(r.dryRun, true);
		const body = JSON.parse(r.body);
		assert.equal(body.Do, 'merge');
		assert.equal(body.merge_when_checks_succeed, undefined);
	});

	it('forgejo cancel builds a DELETE merge command', async () => {
		const r = await forgejoPrCancelAuto('o/r', 7, { dryRun: true });
		assert.equal(r.dryRun, true);
		assert.match(r.cmd, /^DELETE /);
		assert.match(r.cmd, /\/pulls\/7\/merge/);
	});

	it('bitbucket merge with auto throws instead of silently merging now', async () => {
		await assert.rejects(
			bbPrMerge('o/r', 7, 'squash', { auto: true }),
			(e) => e.code === 'AUTO_MERGE_UNSUPPORTED',
		);
	});

	it('bitbucket immediate merge builds a plain bb command', async () => {
		const r = await bbPrMerge('o/r', 7, 'squash', { dryRun: true });
		assert.equal(r.dryRun, true);
		assert.match(r.cmd, /^bb pr merge 7/);
		assert.doesNotMatch(r.cmd, /auto/i);
	});

	it('bitbucket cancel throws unsupported (nothing to cancel)', async () => {
		await assert.rejects(
			bbPrCancelAuto('o/r', 7, {}),
			(e) => e.code === 'AUTO_MERGE_UNSUPPORTED',
		);
	});

	it('gitlab cancel builds a glab api POST (new endpoint first)', async () => {
		const r = await glabMrCancelAuto('o/r', 7, { dryRun: true });
		assert.equal(r.dryRun, true);
		assert.match(r.cmd, /cancel_auto_merge/);
		assert.match(r.cmd, /cancel_merge_when_pipeline_succeeds/);
	});
});

describe('gate-view coverage (normalized views carry gate inputs)', () => {
	it('gitlab normalize maps opened/draft/conflict/pipelines', () => {
		const v = normalizeGlabMr({
			iid: 7,
			title: 'Draft: thing',
			state: 'opened',
			source_branch: 'feat',
			description: '',
			work_in_progress: true,
			detailed_merge_status: 'conflict',
			pipelines: [{ status: 'running' }],
		});
		assert.equal(v.state, 'OPEN');
		assert.equal(v.isDraft, true);
		assert.equal(v.mergeable, 'CONFLICTING');
		assert.equal(v.ci, 'pending');
		assert.ok('reviewDecision' in v);
		assert.equal(v.number, 7);
		assert.equal(v.headRefName, 'feat');
	});

	it('gitlab normalize maps clean mergeable + failed pipeline', () => {
		const v = normalizeGlabMr({
			iid: 8,
			title: 'fine',
			state: 'opened',
			source_branch: 'feat',
			description: '',
			merge_status: 'can_be_merged',
			pipelines: [{ status: 'failed' }],
		});
		assert.equal(v.state, 'OPEN');
		assert.equal(v.isDraft, false);
		assert.equal(v.mergeable, 'MERGEABLE');
		assert.equal(v.ci, 'fail');
	});

	it('gitlab normalize keeps raw fields for close/reopen callers', () => {
		const v = normalizeGlabMr({ iid: 9, state: 'opened', source_branch: 'feat', description: '' });
		assert.equal(v.source_branch, 'feat');
		assert.ok(v._raw);
	});
});

// Server-level: stubbed providers per scm, no CLIs, no network.
describe('merge + cancel across providers (stubbed)', () => {
	let server;
	let port;
	let tmpDir;
	let providers;
	const saved = {};

	function post(pathname, body) {
		return new Promise((resolve, reject) => {
			const data = JSON.stringify(body);
			const opts = {
				hostname: '127.0.0.1',
				port,
				path: pathname,
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'Content-Length': Buffer.byteLength(data),
				},
			};
			const req = http.request(opts, (res) => {
				let buf = '';
				res.on('data', (c) => (buf += c));
				res.on('end', () => {
					let json = null;
					try { json = JSON.parse(buf); } catch { json = { _raw: buf }; }
					resolve({ status: res.statusCode, json });
				});
			});
			req.on('error', reject);
			req.write(data);
			req.end();
		});
	}

	const greenView = (extra = {}) => ({
		state: 'OPEN',
		isDraft: false,
		reviewDecision: null,
		mergeable: 'MERGEABLE',
		statusCheckRollup: [],
		headRefName: 'feat',
		body: '',
		...extra,
	});

	before(async () => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-merge-providers-test-'));
		const cfgDir = path.join(tmpDir, 'config');
		fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
		fs.writeFileSync(
			path.join(cfgDir, 'grom/config.json'),
			JSON.stringify(
				{
					scanRoots: [],
					hosts: {},
					serve: { host: '127.0.0.1', port: 0 },
					auth: { mode: 'off' },
					notify: 'auto',
					repos: {
						'gh/r': { scm: 'github' },
						'gl/r': { scm: 'gitlab' },
						'fj/r': { scm: 'forgejo' },
						'bb/r': { scm: 'bitbucket' },
					},
					defaults: {
						bugs: 'github',
						scm: 'github',
						agent: 'opencode',
						autoDiscover: false,
						maxAutoDiscovered: 50,
					},
				},
				null,
				2,
			),
		);
		process.env.XDG_CONFIG_HOME = cfgDir;
		process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
		delete process.env.GROM_TOKEN;

		const github = await import('../lib/scm/github.mjs');
		const gitlab = await import('../lib/scm/gitlab.mjs');
		const forgejo = await import('../lib/scm/forgejo.mjs');
		const bitbucket = await import('../lib/scm/bitbucket.mjs');
		providers = { github, gitlab, forgejo, bitbucket };
		for (const [key, mod] of Object.entries(providers)) {
			const p = mod[`${key}Provider`];
			saved[key] = { getPR: p.getPR, mergePR: p.mergePR, disableAutoMerge: p.disableAutoMerge };
		}
		// green views everywhere; merge resolves immediately
		providers.github.githubProvider.getPR = async () => greenView();
		providers.github.githubProvider.mergePR = async () => ({ stdout: 'merged', stderr: '' });
		providers.github.githubProvider.disableAutoMerge = async () => ({ disabled: true });
		providers.gitlab.gitlabProvider.getPR = async () => greenView();
		providers.gitlab.gitlabProvider.mergePR = async () => ({ stdout: 'merged', stderr: '' });
		providers.gitlab.gitlabProvider.disableAutoMerge = async () => ({ cancelled: true });
		providers.forgejo.forgejoProvider.getPR = async () => greenView();
		providers.forgejo.forgejoProvider.mergePR = async () => ({ merged: true, data: {} });
		providers.forgejo.forgejoProvider.disableAutoMerge = async () => ({ cancelled: true });
		// bitbucket has no bb CLI here: stub the immediate path but keep the
		// real AUTO_MERGE_UNSUPPORTED guard semantics (unit-tested for real above)
		providers.bitbucket.bitbucketProvider.getPR = async () => greenView();
		providers.bitbucket.bitbucketProvider.mergePR = async (a, b, c, d) => {
			if (d?.auto) {
				const e = new Error('auto-merge is not supported on bitbucket — no per-PR queue-when-green flag exists');
				e.code = 'AUTO_MERGE_UNSUPPORTED';
				throw e;
			}
			return { stdout: 'merged', stderr: '' };
		};

		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(() => {
		for (const [key, mod] of Object.entries(providers)) {
			const p = mod[`${key}Provider`];
			if (saved[key].getPR) p.getPR = saved[key].getPR;
			if (saved[key].mergePR) p.mergePR = saved[key].mergePR;
			if (saved[key].disableAutoMerge) p.disableAutoMerge = saved[key].disableAutoMerge;
			else delete p.disableAutoMerge;
		}
		return new Promise((resolve) => {
			server.close(resolve);
			try {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			} catch {}
		});
	});

	it('merge works on github, gitlab, forgejo and bitbucket (immediate)', async () => {
		for (const repo of ['gh/r', 'gl/r', 'fj/r', 'bb/r']) {
			const r = await post('/api/merge', { repo, pr: 7 });
			assert.equal(r.status, 200, `${repo}: ${JSON.stringify(r.json)}`);
			assert.equal(r.json.ok, true, `${repo}: ${JSON.stringify(r.json)}`);
		}
	});

	it('merge with auto queues on gitlab when CI is pending', async () => {
		const orig = providers.gitlab.gitlabProvider.getPR;
		providers.gitlab.gitlabProvider.getPR = async () =>
			greenView({ statusCheckRollup: [{ status: 'running', name: 'build' }] });
		try {
			const r = await post('/api/merge', { repo: 'gl/r', pr: 7, auto: true });
			assert.equal(r.status, 200, JSON.stringify(r.json));
			assert.equal(r.json.ok, true);
			assert.equal(r.json.autoQueued, true);
		} finally {
			providers.gitlab.gitlabProvider.getPR = orig;
		}
	});

	it('merge with auto on bitbucket is 400, never a silent immediate merge', async () => {
		const r = await post('/api/merge', { repo: 'bb/r', pr: 7, auto: true });
		assert.equal(r.status, 400);
		assert.equal(r.json.code, 'AUTO_MERGE_UNSUPPORTED');
	});

	it('cancel auto-merge works per provider; bitbucket is 400', async () => {
		for (const [repo, want] of [['gh/r', 200], ['gl/r', 200], ['fj/r', 200]]) {
			const r = await post(`/api/prs/${repo}/7/auto-merge`, {});
			assert.equal(r.status, want, `${repo}: ${JSON.stringify(r.json)}`);
			assert.equal(r.json.ok, true);
		}
		const bb = await post('/api/prs/bb/r/7/auto-merge', {});
		assert.equal(bb.status, 400);
		assert.equal(bb.json.code, 'AUTO_MERGE_UNSUPPORTED');
	});
});
