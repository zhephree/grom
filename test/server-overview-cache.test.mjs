import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import zlib from 'node:zlib';
import { makeReq } from './helpers/server.mjs';
import { writeConfig } from './helpers/repo.mjs';

// grom-113: every dashboard poll rebuilt the whole overview fan-out (measured
// 5.7-9.1s live vs 6-15ms for the cached file) once a minute per open tab.
describe('GET /api/overview cache (grom-113)', () => {
	let server, port, req, tmpDir, saved;

	before(async () => {
		saved = ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'GROM_OVERVIEW_CACHE_MS'].map(
			(k) => [k, process.env[k]],
		);
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-ovcache-'));
		writeConfig(tmpDir, { repos: {} });
		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((r) => server.listen(0, '127.0.0.1', r));
		port = server.address().port;
		req = makeReq(port);
	});

	after(async () => {
		for (const [k, v] of saved) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		await new Promise((r) => server.close(r));
		try {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		} catch {}
	});

	it('serves memory, a stale copy, honors ?fresh=1 and invalidates on a mutation', async () => {
		const seen = async (qs = '') =>
			(await req('GET', '/api/overview' + qs)).json.servedFrom;
		process.env.GROM_OVERVIEW_CACHE_MS = '60000';
		assert.equal(await seen(), 'build');
		assert.equal(await seen(), 'memory');
		// past the TTL: answer now, rebuild behind the response
		process.env.GROM_OVERVIEW_CACHE_MS = '1';
		await new Promise((r) => setTimeout(r, 5));
		assert.equal(await seen(), 'stale');
		// an explicit refresh waits for a real build instead
		process.env.GROM_OVERVIEW_CACHE_MS = '60000';
		assert.equal(await seen('?fresh=1'), 'build');
		// any mutation drops the cache so our own close shows up immediately
		await req('POST', '/api/notify/test', {});
		assert.equal(await seen(), 'build');
		// 0 disables the cache entirely
		process.env.GROM_OVERVIEW_CACHE_MS = '0';
		assert.equal(await seen(), 'build');
	});

	it('gzips JSON only when the caller advertises gzip', async () => {
		// seed a large cached overview so the body clears the 1KB gzip floor
		const cacheDir = path.join(tmpDir, 'cache', 'grom');
		fs.mkdirSync(cacheDir, { recursive: true });
		fs.writeFileSync(
			path.join(cacheDir, 'overview.json'),
			JSON.stringify({
				repos: [],
				queue: Array.from({ length: 120 }, (_, i) => ({
					id: `grom-${i}`,
					title: `gzip floor ${i}`,
				})),
				generatedAt: new Date().toISOString(),
			}),
		);
		const raw = (headers) =>
			new Promise((resolve, reject) => {
				const r = http.request(
					{ hostname: '127.0.0.1', port, path: '/api/overview?cached=1', method: 'GET', headers },
					(res) => {
						const chunks = [];
						res.on('data', (c) => chunks.push(c));
						res.on('end', () =>
							resolve({ headers: res.headers, buf: Buffer.concat(chunks) }),
						);
					},
				);
				r.on('error', reject);
				r.end();
			});
		const gz = await raw({ 'Accept-Encoding': 'gzip' });
		assert.equal(gz.headers['content-encoding'], 'gzip');
		assert.match(gz.headers.vary || '', /Accept-Encoding/);
		assert.equal(JSON.parse(zlib.gunzipSync(gz.buf).toString()).queue.length, 120);
		const plain = await raw({});
		assert.equal(plain.headers['content-encoding'], undefined);
		assert.equal(JSON.parse(plain.buf.toString()).queue.length, 120);
	});
});
