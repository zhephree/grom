import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateConfig, loadConfig, saveConfig, ensureDefaultConfig, getConfigPath } from '../lib/config.mjs';

function withTmpConfig() {
	const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-mcp-config-'));
	const prevConfig = process.env.XDG_CONFIG_HOME;
	const prevCache = process.env.XDG_CACHE_HOME;
	process.env.XDG_CONFIG_HOME = path.join(tmpBase, 'config');
	process.env.XDG_CACHE_HOME = path.join(tmpBase, 'cache');
	return {
		tmpBase,
		restore() {
			if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevConfig;
			if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
			fs.rmSync(tmpBase, { recursive: true, force: true });
		},
	};
}

describe('mcp config', () => {
	it('defaults off, validates shape, migrates and round-trips', () => {
		assert.deepEqual(validateConfig({ scanRoots: [], mcp: { enabled: true } }), []);
		assert.ok(validateConfig({ scanRoots: [], mcp: { enabled: 'yes' } }).some(e => e.includes('mcp.enabled')));
		assert.ok(validateConfig({ scanRoots: [], mcp: 'off' }).length > 0);
		const t = withTmpConfig();
		try {
			ensureDefaultConfig();
			assert.equal(loadConfig().mcp.enabled, false);
			const cfg = loadConfig();
			cfg.mcp.enabled = true;
			saveConfig(cfg);
			assert.equal(loadConfig().mcp.enabled, true);
			const cfg2 = loadConfig();
			delete cfg2.mcp;
			saveConfig(cfg2);
			assert.equal(ensureDefaultConfig().mcp.enabled, false);
		} finally { t.restore(); }
	});

	it('saveConfig keeps a rolling .bak of the previous version', () => {
		const t = withTmpConfig();
		try {
			ensureDefaultConfig();
			const p = getConfigPath();
			assert.equal(fs.existsSync(p + '.bak'), false, 'first save has nothing to back up');
			const cfg = loadConfig();
			cfg.notify = 'off';
			saveConfig(cfg);
			assert.ok(fs.existsSync(p + '.bak'), '.bak written on second save');
			assert.equal(JSON.parse(fs.readFileSync(p + '.bak', 'utf8')).notify, 'auto', '.bak holds the previous version');
			assert.equal(loadConfig().notify, 'off');
			const cfg2 = loadConfig();
			cfg2.notify = 'auto';
			saveConfig(cfg2);
			assert.equal(JSON.parse(fs.readFileSync(p + '.bak', 'utf8')).notify, 'off', '.bak rolls forward');
		} finally { t.restore(); }
	});
});

describe('mcp server gate', () => {
	let server;
	let port;
	let tmpDir;

	function post(body) {
		return new Promise((resolve, reject) => {
			const data = JSON.stringify(body);
			const opts = { hostname: '127.0.0.1', port, path: '/api/mcp', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } };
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

	function writeMcp(enabled) {
		const cfg = loadConfig();
		cfg.mcp = { enabled };
		saveConfig(cfg);
	}

	before(async () => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-mcp-gate-'));
		process.env.XDG_CONFIG_HOME = path.join(tmpDir, 'config');
		process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
		ensureDefaultConfig();
		writeMcp(false);
		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(() => new Promise((resolve) => {
		server.close(resolve);
		try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
		delete process.env.XDG_CONFIG_HOME;
		delete process.env.XDG_CACHE_HOME;
	}));

	it('gates on enabled: disabled 404s with id echo, enabled passes through', async () => {
		const r = await post({ jsonrpc: '2.0', id: 7, method: 'ping', params: {} });
		assert.equal(r.status, 404);
		const j = JSON.parse(r.body);
		assert.equal(j.id, 7);
		assert.equal(j.error.code, -32601);
		writeMcp(true);
		const ok = await post({ jsonrpc: '2.0', id: 8, method: 'ping', params: {} });
		assert.equal(ok.status, 200);
		assert.deepEqual(JSON.parse(ok.body).result, { ok: true });
	});
});
