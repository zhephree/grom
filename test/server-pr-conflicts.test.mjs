import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

// GH #116 follow-up: conflicted PRs took 5-8s because GET /conflicts ran
// gh + full discovery + a `detail` CLI round-trip + fetch serially, and the
// client fetched conflicts and diff serially too. The handler must resolve
// a discovered checkout without touching `detail`, and must honor an
// explicit config path without scanning at all.
describe('server pr conflicts resolution', () => {
	let server;
	let port;
	let tmpDir;
	let slowDetailMarker;

	function get(pathname) {
		return new Promise((resolve, reject) => {
			const opts = {
				hostname: '127.0.0.1',
				port,
				path: pathname,
				method: 'GET',
			};
			const req = http.request(opts, (res) => {
				let buf = '';
				res.on('data', (c) => (buf += c));
				res.on('end', () =>
					resolve({ status: res.statusCode, json: JSON.parse(buf) }),
				);
			});
			req.on('error', reject);
			req.end();
		});
	}

	async function git(dir, ...args) {
		return execFileAsync('git', ['-C', dir, ...args]);
	}

	async function makeConflictRepo(dir) {
		fs.mkdirSync(dir, { recursive: true });
		await git(dir, 'init', '-b', 'main');
		await git(dir, 'config', 'user.email', 'test@test.com');
		await git(dir, 'config', 'user.name', 'test');
		await git(dir, 'remote', 'add', 'origin', 'https://github.com/o/r.git');
		fs.writeFileSync(path.join(dir, 'f.txt'), 'common\n');
		await git(dir, 'add', '.');
		await git(dir, 'commit', '-m', 'base commit');
		await git(dir, 'checkout', '-b', 'base');
		fs.writeFileSync(path.join(dir, 'f.txt'), 'base change\n');
		await git(dir, 'commit', '-am', 'base side');
		await git(dir, 'checkout', 'main');
		await git(dir, 'checkout', '-b', 'head');
		fs.writeFileSync(path.join(dir, 'f.txt'), 'head change\n');
		await git(dir, 'commit', '-am', 'head side');
	}

	before(async () => {
		tmpDir = fs.mkdtempSync(
			path.join(os.tmpdir(), 'devflow-pr-conflicts-'),
		);
		const scanRoot = path.join(tmpDir, 'repos');
		await makeConflictRepo(path.join(scanRoot, 'r'));

		// fake bin: gh answers `pr view` with a conflicting PR; detail is
		// slow and leaves a marker — the handler must not call it when the
		// local checkout already resolves (GH #116).
		const bin = path.join(tmpDir, 'bin');
		fs.mkdirSync(bin, { recursive: true });
		slowDetailMarker = path.join(tmpDir, 'detail-was-called');
		fs.writeFileSync(
			path.join(bin, 'gh'),
			`#!/bin/sh\nif [ "$1" = "pr" ] && [ "$2" = "view" ]; then echo '{"number":7,"baseRefName":"base","headRefName":"head","mergeable":"CONFLICTING"}'; exit 0; fi\necho '{}'; exit 0\n`,
			{ mode: 0o755 },
		);
		fs.writeFileSync(
			path.join(bin, 'detail'),
			`#!/bin/sh\ntouch "${slowDetailMarker}"\nsleep 5\necho '{"items":[]}'; exit 0\n`,
			{ mode: 0o755 },
		);
		process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;

		const cfgDir = path.join(tmpDir, 'config');
		fs.mkdirSync(path.join(cfgDir, 'devflow'), { recursive: true });
		fs.writeFileSync(
			path.join(cfgDir, 'devflow/config.json'),
			JSON.stringify({
				scanRoots: [scanRoot],
				hosts: {},
				serve: { host: '127.0.0.1', port: 0 },
				auth: { mode: 'off' },
				notify: 'auto',
				repos: {},
				defaults: {
					bugs: 'detail',
					scm: 'github',
					agent: 'opencode',
					autoDiscover: false,
					maxAutoDiscovered: 50,
				},
			}),
		);
		process.env.XDG_CONFIG_HOME = cfgDir;
		process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
		delete process.env.DEVFLOW_TOKEN;

		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(async () => {
		if (server) await new Promise((resolve) => server.close(resolve));
		fs.rmSync(tmpDir, { recursive: true, force: true });
	});

	it('resolves a discovered checkout without calling detail', async () => {
		const t0 = Date.now();
		const { status, json } = await get('/api/prs/o/r/7/conflicts');
		const ms = Date.now() - t0;
		assert.equal(status, 200);
		assert.equal(json.baseRef, 'base');
		assert.equal(json.headRef, 'head');
		assert.deepEqual(json.conflicts, ['f.txt']);
		assert.ok(
			json.fileDetails.some(
				(fd) => fd.file === 'f.txt' && fd.hasConflicts,
			),
		);
		assert.ok(
			!fs.existsSync(slowDetailMarker),
			'detail CLI must not run when the local checkout resolves',
		);
		assert.ok(
			ms < 10000,
			`conflicts took ${ms}ms (detail fallback would add 5s)`,
		);
	});

	it('accepts caller refs and skips gh pr view', async () => {
		// The fake gh answers mergeable:CONFLICTING — a null mergeable proves
		// the handler never shelled out (GH #116: the PR view already knows).
		const { status, json } = await get(
			'/api/prs/o/r/7/conflicts?baseRef=base&headRef=head',
		);
		assert.equal(status, 200);
		assert.equal(json.mergeable, null);
		assert.deepEqual(json.conflicts, ['f.txt']);
		assert.ok(!fs.existsSync(slowDetailMarker));
		// Repeat views still agree (fetch throttle must not change results).
		const again = await get(
			'/api/prs/o/r/7/conflicts?baseRef=base&headRef=head',
		);
		assert.equal(again.status, 200);
		assert.deepEqual(again.json.conflicts, ['f.txt']);
	});
});
