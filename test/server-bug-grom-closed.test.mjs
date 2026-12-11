import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeConfig } from './helpers/repo.mjs';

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
		writeConfig(tmpDir, { repos: {} });
		process.env.XDG_DATA_HOME = path.join(tmpDir, 'data');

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

	// grom-113: the tag ranker's corpus — slim, capped, and never a path escape
	it('issue history serves slim records and rejects a malformed repo', async () => {
		const r = await get('/api/issues/history?repo=o%2Fgrom');
		assert.equal(r.status, 200);
		assert.deepEqual(Object.keys(r.json.issues[0]).sort(), ['createdAt', 'id', 'labels', 'status', 'title'], 'no body in history');
		assert.equal(r.json.issues[0].id, 'grom-1');
		assert.equal((await get('/api/issues/history?repo=..%2F..')).status, 400);
		assert.equal((await get('/api/issues/history?repo=o%2Fgrom&limit=1')).json.issues.length, 1);
	});
});
