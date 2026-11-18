import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { ghPrMerge, ghPrDisableAuto, ghPrList } from '../lib/scm/github.mjs';

// grom-51: "merge when checks pass" queues GitHub-native auto-merge
// (gh pr merge --auto) instead of failing on pending CI.
describe('merge when checks pass (auto-merge)', () => {
	it('ghPrMerge dryRun includes --auto when asked', async () => {
		const r = await ghPrMerge('o/r', 7, 'squash', { dryRun: true, auto: true });
		assert.equal(r.dryRun, true);
		assert.match(r.cmd, /--auto/);
		assert.match(r.cmd, /--squash/);
	});

	it('ghPrMerge dryRun omits --auto by default', async () => {
		const r = await ghPrMerge('o/r', 7, 'squash', { dryRun: true });
		assert.equal(r.dryRun, true);
		assert.doesNotMatch(r.cmd, /--auto/);
	});

	it('ghPrMerge passes --auto through to gh', async () => {
		let got = null;
		const execFn = async (args) => {
			got = args;
			return { stdout: 'queued', stderr: '' };
		};
		await ghPrMerge('o/r', 7, 'squash', { auto: true, execFn });
		assert.ok(got.includes('--auto'), `expected --auto in ${got.join(' ')}`);
	});

	it('ghPrDisableAuto dryRun builds the disable command', async () => {
		const r = await ghPrDisableAuto('o/r', 7, { dryRun: true });
		assert.equal(r.dryRun, true);
		assert.match(r.cmd, /--disable-auto/);
	});

	it('ghPrList surfaces autoMergeRequest as autoMergeEnabled', async () => {
		const execFn = async () => ({
			stdout: JSON.stringify([
				{
					number: 7,
					title: 'queued',
					headRefName: 'feat-x',
					body: '',
					statusCheckRollup: [],
					mergeable: 'MERGEABLE',
					state: 'OPEN',
					isDraft: false,
					autoMergeRequest: { mergeMethod: 'SQUASH' },
				},
			]),
		});
		const prs = await ghPrList('o/r', { execFn, openOnly: true });
		assert.equal(prs.length, 1);
		assert.equal(prs[0].autoMergeEnabled, true);
	});

	it('merge modal offers the merge-when-green checkbox', () => {
		const src = fs.readFileSync(
			new URL('../dashboard/js/pr-detail.js', import.meta.url),
			'utf8',
		);
		assert.match(src, /mergeAutoCheck/);
		assert.match(src, /Merge when checks pass/);
		assert.match(src, /auto-merge queued/i);
		assert.match(src, /cancelAutoMergeBtn/);
	});

	it('auto-merge UI is offered on github/gitlab/forgejo, not bitbucket', () => {
		const src = fs.readFileSync(
			new URL('../dashboard/js/pr-detail.js', import.meta.url),
			'utf8',
		);
		assert.match(src, /_supportsAuto = \['github', 'gitlab', 'forgejo'\]/);
		assert.match(src, /Auto-merge isn't supported on/);
		assert.match(src, /_supportsAuto &&/);
	});

	it('merge request forwards the auto flag to /api/merge', () => {
		const src = fs.readFileSync(
			new URL('../dashboard/js/pr-detail.js', import.meta.url),
			'utf8',
		);
		assert.match(src, /auto,/);
		assert.match(src, /markAutoMergeQueued/);
		assert.match(src, /\/auto-merge/);
	});

	it('pr list flags auto-merge queued PRs', () => {
		const src = fs.readFileSync(
			new URL('../dashboard/js/pr-list.js', import.meta.url),
			'utf8',
		);
		assert.match(src, /isAutoMergeQueued/);
		assert.match(src, /auto-merge/);
	});

	it('auto-merge queue state persists across reloads', () => {
		const src = fs.readFileSync(
			new URL('../dashboard/js/overview-store.js', import.meta.url),
			'utf8',
		);
		assert.match(src, /grom:autoMergeQueued/);
		assert.match(src, /markAutoMergeQueued/);
		assert.match(src, /unmarkAutoMergeQueued/);
	});

	it('waiting-state styles exist', () => {
		const css = fs.readFileSync(
			new URL('../dashboard/styles/views/pr.css', import.meta.url),
			'utf8',
		);
		assert.match(css, /\.pill--auto/);
		assert.match(css, /\.pr-row\.is-automerge/);
		assert.match(css, /\.rail-step\.is-waiting/);
	});
});

// cancel endpoint with stubbed provider (no gh/network).
describe('auto-merge cancel endpoint', () => {
	let server;
	let port;
	let tmpDir;
	let githubProvider;
	let origDisable;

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
				res.on('end', () =>
					resolve({ status: res.statusCode, json: JSON.parse(buf) }),
				);
			});
			req.on('error', reject);
			req.write(data);
			req.end();
		});
	}

	before(async () => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-auto-merge-test-'));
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
					repos: { 'o/r': { scm: 'github' } },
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

		({ githubProvider } = await import('../lib/scm/github.mjs'));
		origDisable = githubProvider.disableAutoMerge;
		githubProvider.disableAutoMerge = async () => ({ disabled: true });

		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(() => {
		if (origDisable) githubProvider.disableAutoMerge = origDisable;
		else delete githubProvider.disableAutoMerge;
		return new Promise((resolve) => {
			server.close(resolve);
			try {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			} catch {}
		});
	});

	it('cancel on github repo returns ok', async () => {
		const r = await post('/api/prs/o/r/7/auto-merge', {});
		assert.equal(r.status, 200);
		assert.equal(r.json.ok, true);
	});

	it('cancel on bitbucket is rejected as unsupported (never silently queued)', async () => {
		const cfgPath = path.join(
			process.env.XDG_CONFIG_HOME,
			'grom/config.json',
		);
		const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
		cfg.repos['bb/repo'] = { scm: 'bitbucket' };
		fs.writeFileSync(cfgPath, JSON.stringify(cfg));
		const r = await post('/api/prs/bb/repo/7/auto-merge', {});
		assert.equal(r.status, 400);
		assert.equal(r.json.code, 'AUTO_MERGE_UNSUPPORTED');
	});
});
