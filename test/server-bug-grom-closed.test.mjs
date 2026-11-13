import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// GROM-21: a closed grom issue is in no overview (open-only) and no tracker,
// so GET /api/bugs/:id 404'd it. The handler now probes the per-repo grom
// stores directly, ?repo= first when the client knows it.
describe('server closed grom issue lookup', () => {
	let server;
	let port;
	let tmpDir;
	let origConfig;
	let origCache;
	let origData;
	let origToken;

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
				res.on('end', () => {
					let json = null;
					try {
						json = JSON.parse(buf);
					} catch {}
					resolve({ status: res.statusCode, json });
				});
			});
			req.on('error', reject);
			req.end();
		});
	}

	before(async () => {
		origConfig = process.env.XDG_CONFIG_HOME;
		origCache = process.env.XDG_CACHE_HOME;
		origData = process.env.XDG_DATA_HOME;
		origToken = process.env.GROM_TOKEN;
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-bug-grom-test-'));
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
					repos: {},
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
		process.env.XDG_DATA_HOME = path.join(tmpDir, 'data');
		delete process.env.GROM_TOKEN;

		// a closed grom issue: invisible to listBugs (open-only)
		const dir = path.join(tmpDir, 'data', 'grom', 'issues', 'o__grom');
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, 'grom-1.json'),
			JSON.stringify({
				id: 'grom-1',
				repo: 'o/grom',
				title: 'closed thing',
				body: '',
				labels: [],
				priority: 'none',
				status: 'resolved',
				createdAt: '2026-11-13T00:00:00.000Z',
				updatedAt: '2026-11-13T00:00:00.000Z',
				comments: [],
			}),
		);

		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(() => {
		if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = origConfig;
		if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
		else process.env.XDG_CACHE_HOME = origCache;
		if (origData === undefined) delete process.env.XDG_DATA_HOME;
		else process.env.XDG_DATA_HOME = origData;
		if (origToken !== undefined) process.env.GROM_TOKEN = origToken;
		return new Promise((resolve) => {
			server.close(resolve);
			try {
				fs.rmSync(tmpDir, { recursive: true, force: true });
			} catch {}
		});
	});

	it('closed grom issue resolves with ?repo= hint', async () => {
		const r = await get('/api/bugs/grom-1?repo=o%2Fgrom');
		assert.equal(r.status, 200);
		assert.equal(r.json.id, 'grom-1');
		assert.equal(r.json.status, 'resolved');
		assert.equal(r.json.source, 'grom');
	});

	it('unknown grom id still 404', async () => {
		const r = await get('/api/bugs/grom-999?repo=o%2Fgrom');
		assert.equal(r.status, 404);
	});
});
