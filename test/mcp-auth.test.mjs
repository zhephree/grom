import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('mcp auth + route', () => {
	let server;
	let port;
	let tmpDir;
	const TOKEN = 'test-mcp-token-1234567890-abcdef';

	function post(body, headers = {}) {
		return new Promise((resolve, reject) => {
			const data = JSON.stringify(body);
			const opts = { hostname: '127.0.0.1', port, path: '/api/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers } };
			const req = http.request(opts, (res) => {
				let d = '';
				res.on('data', (c) => d += c);
				res.on('end', () => resolve({ status: res.statusCode, body: d }));
			});
			req.on('error', reject);
			req.write(data);
			req.end();
		});
	}

	before(async () => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-mcp-test-'));
		const cfgDir = path.join(tmpDir, 'config');
		fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
		fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
			scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0, token: TOKEN }, mcp: { enabled: true }, repos: {}, defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
		}, null, 2));
		process.env.XDG_CONFIG_HOME = cfgDir;
		process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
		process.env.GROM_TOKEN = TOKEN;
		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(() => new Promise((resolve) => {
		server.close(resolve);
		try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
		delete process.env.GROM_TOKEN;
		delete process.env.XDG_CONFIG_HOME;
		delete process.env.XDG_CACHE_HOME;
	}));

	it('proxied without token -> 401', async () => {
		const r = await post({ jsonrpc: '2.0', id: 1, method: 'ping', params: {} }, { 'X-Forwarded-For': '1.2.3.4' });
		assert.equal(r.status, 401);
	});

	it('proxied with bearer pings', async () => {
		const r = await post({ jsonrpc: '2.0', id: 2, method: 'ping', params: {} }, { 'X-Forwarded-For': '1.2.3.4', Authorization: `Bearer ${TOKEN}` });
		assert.equal(r.status, 200);
		const j = JSON.parse(r.body);
		assert.deepEqual(j.result, { ok: true });
	});

	it('loopback bypass works without token', async () => {
		const r = await post({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
		assert.equal(r.status, 200);
		const j = JSON.parse(r.body);
		assert.equal(j.result.serverInfo.name, 'grom');
	});
});
