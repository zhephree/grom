import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeSkillAgent, resolveSkillTarget, installSkillForAgent, SKILL_TARGETS, getSkillSourcePath } from '../lib/skills.mjs';

describe('skill targets', () => {
	it('maps the four supported agents', () => {
		assert.deepEqual(Object.keys(SKILL_TARGETS).sort(), ['claude', 'codex', 'gemini', 'opencode']);
		assert.equal(normalizeSkillAgent('opencode'), 'opencode');
		assert.equal(normalizeSkillAgent('Claude'), 'claude');
		assert.equal(normalizeSkillAgent(null), 'opencode');
	});

	it('rejects agents without a skill dir', () => {
		assert.throws(() => resolveSkillTarget('aider'), (e) => e.code === 'NOT_SUPPORTED');
		assert.throws(() => resolveSkillTarget('cursor'), (e) => e.code === 'NOT_SUPPORTED');
		assert.throws(() => installSkillForAgent('aider'), (e) => e.code === 'NOT_SUPPORTED');
	});

	it('copies SKILL.md under a temp HOME', () => {
		const prevHome = process.env.HOME;
		const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-skill-home-'));
		try {
			process.env.HOME = tmpHome;
			assert.ok(fs.existsSync(getSkillSourcePath()), 'repo skill source exists');
			const out = installSkillForAgent('opencode');
			assert.equal(out.ok, true);
			assert.equal(out.agent, 'opencode');
			assert.ok(out.path.startsWith(tmpHome));
			assert.ok(fs.existsSync(out.path));
			assert.equal(fs.readFileSync(out.path, 'utf8'), fs.readFileSync(getSkillSourcePath(), 'utf8'));
		} finally {
			if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
			fs.rmSync(tmpHome, { recursive: true, force: true });
		}
	});
});

describe('skill install endpoint', () => {
	let server;
	let port;
	let tmpDir;
	let prevHome;
	let tmpHome;

	function post(body) {
		return new Promise((resolve, reject) => {
			const data = JSON.stringify(body);
			const opts = { hostname: '127.0.0.1', port, path: '/api/skill/install', method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } };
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
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-skill-srv-'));
		tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-skill-srv-home-'));
		prevHome = process.env.HOME;
		process.env.HOME = tmpHome;
		process.env.XDG_CONFIG_HOME = path.join(tmpDir, 'config');
		process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
		const { ensureDefaultConfig } = await import('../lib/config.mjs');
		ensureDefaultConfig();
		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		port = server.address().port;
	});

	after(() => new Promise((resolve) => {
		server.close(resolve);
		try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
		try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
		if (prevHome === undefined) delete process.env.HOME; else process.env.HOME = prevHome;
		delete process.env.XDG_CONFIG_HOME;
		delete process.env.XDG_CACHE_HOME;
	}));

	it('installs for the default agent when body is empty', async () => {
		const r = await post({});
		assert.equal(r.status, 200);
		const j = JSON.parse(r.body);
		assert.equal(j.ok, true);
		assert.equal(j.agent, 'opencode');
		assert.ok(fs.existsSync(j.path));
	});

	it('400s on unsupported agents', async () => {
		const r = await post({ agent: 'aider' });
		assert.equal(r.status, 400);
		assert.equal(JSON.parse(r.body).code, 'NOT_SUPPORTED');
	});
});
