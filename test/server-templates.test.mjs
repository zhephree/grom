import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('server templates', () => {
	let server;
	let port;
	let tmpDir;

	function req(method, pathname, body) {
		return new Promise((resolve, reject) => {
			const data = body ? JSON.stringify(body) : null;
			const opts = {
				hostname: '127.0.0.1', port, path: pathname, method,
				headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
			};
			const r = http.request(opts, (res) => {
				let buf = '';
				res.on('data', (c) => { buf += c; });
				res.on('end', () => {
					let json = null;
					try { json = JSON.parse(buf); } catch { json = { _raw: buf }; }
					resolve({ status: res.statusCode, json });
				});
			});
			r.on('error', reject);
			if (data) r.write(data);
			r.end();
		});
	}

	before(async () => {
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-tpl-srv-'));
		const cfgDir = path.join(tmpDir, 'config');
		fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
		fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
			scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
			repos: {}, defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
		}, null, 2));
		process.env.XDG_CONFIG_HOME = cfgDir;
		process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
		delete process.env.GROM_TOKEN;
		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(() => new Promise((resolve) => {
		server.close(resolve);
		try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
	}));

	it('GET includes built-in defaults alongside saved content', async () => {
		const pr = await req('GET', '/api/templates/pr');
		assert.equal(pr.status, 200);
		assert.equal(pr.json.content, null);
		assert.equal(pr.json.instructions, null);
		assert.match(pr.json.defaultContent, /## Summary/);
		const is = await req('GET', '/api/templates/issues');
		assert.equal(is.json.content, null);
		assert.match(is.json.defaultContent, /## Description/);
	});

	it('PUT then GET round-trips, empty deletes', async () => {
		const put = await req('PUT', '/api/templates/pr', { content: '## PR\nstuff' });
		assert.equal(put.status, 200);
		assert.equal(put.json.ok, true);
		const get = await req('GET', '/api/templates/pr');
		assert.equal(get.json.content, '## PR\nstuff');
		const del = await req('PUT', '/api/templates/pr', { content: '   ' });
		assert.equal(del.status, 200);
		const get2 = await req('GET', '/api/templates/pr');
		assert.equal(get2.json.content, null);
		const putI = await req('PUT', '/api/templates/pr', { instructions: 'Use sentence case' });
		assert.equal(putI.status, 200);
		assert.equal((await req('GET', '/api/templates/pr')).json.instructions, 'Use sentence case');
		await req('PUT', '/api/templates/pr', { instructions: '   ' });
		assert.equal((await req('GET', '/api/templates/pr')).json.instructions, null);
	});

	it('PUT rejects non-string and oversized', async () => {
		const bad = await req('PUT', '/api/templates/issues', { content: 42 });
		assert.equal(bad.status, 400);
		const big = await req('PUT', '/api/templates/issues', { content: 'x'.repeat(50001) });
		assert.equal(big.status, 400);
		assert.equal(big.json.code, 'CONTENT_TOO_LARGE');
		const badI = await req('PUT', '/api/templates/issues', { instructions: 42 });
		assert.equal(badI.status, 400);
		const bigI = await req('PUT', '/api/templates/issues', { instructions: 'x'.repeat(4001) });
		assert.equal(bigI.status, 400);
		assert.equal(bigI.json.code, 'CONTENT_TOO_LARGE');
	});

	it('repo instructions layer reads .grom/instructions and injects override rules', async () => {
		const { getRepoInstructions, getPromptInstructions, instructionsBlock } = await import('../lib/instructions.mjs');
		const repo = path.join(tmpDir, 'repo');
		fs.mkdirSync(path.join(repo, '.grom/instructions'), { recursive: true });
		fs.writeFileSync(path.join(repo, '.grom/instructions/pr.md'), 'REPO RULE');
		assert.equal(getRepoInstructions(repo, 'pr'), 'REPO RULE');
		assert.match(getPromptInstructions(repo, 'pr'), /REPO RULE/);
		assert.equal(getRepoInstructions(path.join(tmpDir, 'missing'), 'pr'), '');
		const block = instructionsBlock('Use tables');
		assert.match(block, /never override: output only the JSON object/);
		assert.match(block, /<instructions>\nUse tables\n<\/instructions>/);
	});
});
