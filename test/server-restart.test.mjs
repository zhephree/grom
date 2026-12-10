import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { makeReq } from './helpers/server.mjs';

// GROM-106: POST /api/server/restart — local-only self-restart. The
// deploy-verification gap this owns: a broken loopback guard would either
// expose restarts to the network (403 must hold even with no auth
// configured) or orphan a second server on the test port (close must
// cancel the pending respawn — the after() probe proves it).
describe('POST /api/server/restart', () => {
  let server;
  let port;
  let tmpDir;
  let origConfig;
  let origCache;
  let origData;
  let req;

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    origData = process.env.XDG_DATA_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-server-restart-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto', repos: {},
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    process.env.XDG_DATA_HOME = path.join(tmpDir, 'data');
    delete process.env.GROM_TOKEN;

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    req = makeReq(port);
  });

  after(async () => {
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    if (origData === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = origData;
    await new Promise(resolve => server.close(resolve));
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    // the loopback restart below schedules its respawn on a 250ms timer —
    // the close above cancels it. prove no orphan rebound this port.
    await new Promise(r => setTimeout(r, 900));
    let refused = false;
    try {
      await req('GET', '/api/health');
    } catch (e) {
      refused = /ECONNREFUSED/.test(e.message);
    }
    assert.ok(refused, 'no orphan server rebound the test port after close');
  });

  it('rejects proxied restart with 403 even and only loopback passes', async () => {
    const r = await req('POST', '/api/server/restart', {}, { 'X-Forwarded-For': '1.2.3.4' });
    assert.equal(r.status, 403);
    assert.equal(r.json.code, 'FORBIDDEN');
  });

  it('loopback restart answers ok with the listener address', async () => {
    const r = await req('POST', '/api/server/restart', {});
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.restarting, true);
    assert.equal(r.json.port, port);
    const h = await req('GET', '/api/health');
    assert.equal(h.status, 200);
    assert.equal(h.json.ok, true);
  });
});
