import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// GROM-42: POST /api/issues/create + PATCH accept status; new
// POST /api/bugs/:id/status routes through the repo's provider.
describe('server bug status routes', () => {
  let server;
  let port;
  let tmpDir;
  let origConfig;
  let origCache;
  let origData;

  function req(method, pathname, body) {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify(body || {});
      const opts = {
        hostname: '127.0.0.1', port, path: pathname, method,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      };
      const r = http.request(opts, res => {
        let buf = '';
        res.on('data', c => buf += c);
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(buf); } catch {}
          resolve({ status: res.statusCode, json });
        });
      });
      r.on('error', reject);
      r.write(data);
      r.end();
    });
  }
  const post = (p, b) => req('POST', p, b);
  const patch = (p, b) => req('PATCH', p, b);

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    origData = process.env.XDG_DATA_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-bug-status-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: {
        'o/grom': { bugs: 'grom' },
        'o/det': { bugs: 'detail' },
      },
      defaults: { bugs: 'grom', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    process.env.XDG_DATA_HOME = path.join(tmpDir, 'data');
    delete process.env.GROM_TOKEN;

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => {
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    if (origData === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = origData;
    return new Promise(resolve => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('create accepts status, status route transitions freely', async () => {
    const c = await post('/api/issues/create', { repo: 'o/grom', title: 'status me', status: 'in_progress' });
    assert.equal(c.status, 201);
    assert.equal(c.json.issue.status, 'in_progress');
    const id = c.json.issue.id;

    const s1 = await post(`/api/bugs/${id}/status`, { repo: 'o/grom', status: 'blocked' });
    assert.equal(s1.status, 200);
    assert.equal(s1.json.bug.status, 'blocked');

    const s2 = await post(`/api/bugs/${id}/status`, { repo: 'o/grom', status: 'resolved' });
    assert.equal(s2.status, 200);
    assert.equal(s2.json.bug.status, 'resolved');

    const p = await patch(`/api/issues/${id}`, { repo: 'o/grom', status: 'open' });
    assert.equal(p.status, 200);
    assert.equal(p.json.issue.status, 'open');
  });

  it('agent flag rides the status route and clears on human transition', async () => {
    const c = await post('/api/issues/create', { repo: 'o/grom', title: 'agent wip' });
    assert.equal(c.status, 201);
    const id = c.json.issue.id;
    assert.equal(c.json.issue.claimedByAgent ?? false, false);
    const s = await post(`/api/bugs/${id}/status`, { repo: 'o/grom', status: 'in_progress', agent: true });
    assert.equal(s.status, 200);
    assert.equal(s.json.bug.status, 'in_progress');
    assert.equal(s.json.bug.claimedByAgent, true);
    // queue reads go through the provider — flag survives the round trip
    const g = await req('GET', `/api/bugs/${id}?repo=o/grom`);
    assert.equal(g.status, 200);
    assert.equal(g.json.claimedByAgent, true);
    // non-boolean agent is ignored; a human transition clears the claim
    const h = await post(`/api/bugs/${id}/status`, { repo: 'o/grom', status: 'open', agent: 'yes' });
    assert.equal(h.status, 200);
    assert.equal(h.json.bug.claimedByAgent ?? false, false);
  });

  it('routes by bug id, not repo primary: grom id on detail-primary repo hits the store', async () => {
    const c = await post('/api/issues/create', { repo: 'o/det', title: 'union bug' });
    assert.equal(c.status, 201);
    const id = c.json.issue.id;
    assert.match(id, /^grom-/);
    const s = await post(`/api/bugs/${id}/status`, { repo: 'o/det', status: 'in_progress' });
    assert.equal(s.status, 200);
    assert.equal(s.json.bug.status, 'in_progress');
    // the grom store (what the queue reads) persisted it — no overlay detour
    const g = await req('GET', `/api/bugs/${id}?repo=o/det`);
    assert.equal(g.status, 200);
    assert.equal(g.json.status, 'in_progress');
  });

  it('rejects unknown status with BAD_STATUS, requires repo', async () => {
    const bad = await post('/api/issues/create', { repo: 'o/grom', title: 'x', status: 'nope' });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.code, 'BAD_STATUS');

    const c = await post('/api/issues/create', { repo: 'o/grom', title: 'y' });
    assert.equal(c.status, 201);
    const badRoute = await post(`/api/bugs/${c.json.issue.id}/status`, { repo: 'o/grom', status: 'nope' });
    assert.equal(badRoute.status, 400);
    assert.equal(badRoute.json.code, 'BAD_STATUS');

    const noRepo = await post(`/api/bugs/${c.json.issue.id}/status`, { status: 'open' });
    assert.equal(noRepo.status, 400);

    const badPatch = await patch(`/api/issues/${c.json.issue.id}`, { repo: 'o/grom', status: 'staged' });
    assert.equal(badPatch.status, 400);
    assert.equal(badPatch.json.code, 'BAD_STATUS');
  });
});
