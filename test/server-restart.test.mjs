import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeReq } from './helpers/server.mjs';
import { writeConfig } from './helpers/repo.mjs';

// GROM-106: restart is loopback-only (403 through a proxy) and close cancels
// the pending respawn, so no orphan rebinds the test port.
describe('POST /api/server/restart', () => {
  let server, port, tmpDir, req, origConfig, origCache;
  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-restart-'));
    writeConfig(tmpDir, { repos: {} });
    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    port = server.address().port;
    req = makeReq(port);
  });
  after(async () => {
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    await new Promise(r => server.close(r));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    await new Promise(r => setTimeout(r, 500));
    let refused = false;
    try { await req('GET', '/api/health'); } catch (e) { refused = /ECONNREFUSED/.test(e.message); }
    assert.ok(refused, 'no orphan rebound the port after close');
  });
  it('proxied 403s, loopback restarts and stays healthy', async () => {
    const bad = await req('POST', '/api/server/restart', {}, { 'X-Forwarded-For': '1.2.3.4' });
    assert.equal(bad.status, 403);
    assert.equal(bad.json.code, 'FORBIDDEN');
    const ok = await req('POST', '/api/server/restart', {});
    assert.equal(ok.status, 200);
    assert.equal(ok.json.port, port);
    assert.equal((await req('GET', '/api/health')).status, 200);
  });
});
