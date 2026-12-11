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
// The last build is served while a rebuild runs behind it.
describe('GET /api/overview cache (grom-113)', () => {
	let server, port, req, tmpDir, origConfig, origCache, origTtl;

	before(async () => {
		origConfig = process.env.XDG_CONFIG_HOME;
		origCache = process.env.XDG_CACHE_HOME;
		origTtl = process.env.GROM_OVERVIEW_CACHE_MS;
		tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-ovcache-'));
		writeConfig(tmpDir, { repos: {} });
		const { createServer } = await import('../lib/server.mjs');
		server = createServer();
		await new Promise((r) => server.listen(0, '127.0.0.1', r));
		port = server.address().port;
		req = makeReq(port);
	});

	after(async () => {
		for (const [k, v] of [
			['XDG_CONFIG_HOME', origConfig],
			['XDG_CACHE_HOME', origCache],
			['GROM_OVERVIEW_CACHE_MS', origTtl],
		]) {
			if (v === undefined) delete process.env[k];
			else process.env[k] = v;
		}
		await new Promise((r) => server.close(r));
		try {
			fs.rmSync(tmpDir, { recursive: true, force: true });
		} catch {}
	});

	it('serves memory, falls back to a stale copy, honors ?fresh=1 and invalidates on a mutation', async () => {
		process.env.GROM_OVERVIEW_CACHE_MS = '60000';
		assert.equal((await req('GET', '/api/overview')).json.servedFrom, 'build');
		assert.equal((await req('GET', '/api/overview')).json.servedFrom, 'memory');
		// past the TTL: answer now, rebuild behind the response
		process.env.GROM_OVERVIEW_CACHE_MS = '1';
		await new Promise((r) => setTimeout(r, 5));
		assert.equal((await req('GET', '/api/overview')).json.servedFrom, 'stale');
		// an explicit refresh waits for a real build instead
		process.env.GROM_OVERVIEW_CACHE_MS = '60000';
		assert.equal((await req('GET', '/api/overview?fresh=1')).json.servedFrom, 'build');
		// any mutation drops the cache so our own close shows up immediately
		await req('POST', '/api/notify/test', {});
		assert.equal((await req('GET', '/api/overview')).json.servedFrom, 'build');
		// 0 disables the cache entirely (opt-out for debugging)
		process.env.GROM_OVERVIEW_CACHE_MS = '0';
		assert.equal((await req('GET', '/api/overview')).json.servedFrom, 'build');
	});

	it('gzips JSON only when the caller advertises gzip', async () => {
		// seed a large cached overview so the body clears the 1KB gzip floor
		// (the live build in this fixture is tiny) — ?cached=1 serves it raw
		const cacheDir = path.join(tmpDir, 'cache', 'grom');
		fs.mkdirSync(cacheDir, { recursive: true });
		fs.writeFileSync(
			path.join(cacheDir, 'overview.json'),
			JSON.stringify({
				repos: [],
				queue: Array.from({ length: 120 }, (_, i) => ({ id: `grom-${i}`, title: `padding for the gzip floor ${i}` })),
				generatedAt: new Date().toISOString(),
			}),
		);
		const fetchRaw = (headers) =>
			new Promise((resolve, reject) => {
				const r = http.request(
					{ hostname: '127.0.0.1', port, path: '/api/overview?cached=1', method: 'GET', headers },
					(res) => {
						const chunks = [];
						res.on('data', (c) => chunks.push(c));
						res.on('end', () => resolve({ headers: res.headers, buf: Buffer.concat(chunks) }));
					},
				);
				r.on('error', reject);
				r.end();
			});
		const gz = await fetchRaw({ 'Accept-Encoding': 'gzip' });
		assert.equal(gz.headers['content-encoding'], 'gzip');
		assert.match(gz.headers.vary || '', /Accept-Encoding/);
		const decoded = JSON.parse(zlib.gunzipSync(gz.buf).toString());
		assert.equal(decoded.queue.length, 120, 'gzipped body still parses');
		const plain = await fetchRaw({});
		assert.equal(plain.headers['content-encoding'], undefined);
		assert.equal(JSON.parse(plain.buf.toString()).queue.length, 120);
	});
});
