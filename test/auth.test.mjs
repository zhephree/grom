import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('auth middleware', () => {
  let server;
  let port;
  let tmpDir;
  const TOKEN = 'test-token-1234567890-abcdef';

  function request(pathname, headers = {}, method = 'GET', body) {
    return new Promise((resolve, reject) => {
      const opts = { hostname: '127.0.0.1', port, path: pathname, method, headers };
      const req = http.request(opts, res => {
        let data = '';
        res.on('data', c => data += c);
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-auth-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0, token: TOKEN }, auth: { mode: 'token' }, notify: 'auto', repos: {}, defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 }
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    process.env.GROM_TOKEN = TOKEN;
    // force fresh config load
    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => new Promise(resolve => {
    server.close(resolve);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    delete process.env.GROM_TOKEN;
  }));

  it('health is open and responses carry nosniff', async () => {
    const r = await request('/api/health');
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.body).ok, true);
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    const authed = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Authorization: `Bearer ${TOKEN}` });
    assert.equal(authed.headers['x-content-type-options'], 'nosniff');
  });

  it('direct loopback bypasses auth without token', async () => {
    const r = await request('/api/overview');
    assert.equal(r.status, 200);
  });

  it('proxied and proto-forwarded loopback require token', async () => {
    const r = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4' });
    assert.equal(r.status, 401);
    assert.match(r.body, /unauthorized/);
    assert.equal((await request('/api/overview', { 'X-Forwarded-Proto': 'https' })).status, 401);
  });

  it('bearer succeeds with the token, 401s without', async () => {
    const ok = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Authorization: `Bearer ${TOKEN}` });
    assert.equal(ok.status, 200);
    assert.equal((await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Authorization: 'Bearer wrong-token' })).status, 401);
  });

  it('login sets a hardened cookie that authenticates, wrong token 401s', async () => {
    assert.equal((await request('/api/auth/login', { Authorization: 'Bearer wrong' }, 'POST', '{}')).status, 401);
    const r = await request('/api/auth/login', { Authorization: `Bearer ${TOKEN}` }, 'POST', '{}');
    assert.equal(r.status, 200);
    const sc = r.headers['set-cookie'];
    assert.ok(sc, 'missing set-cookie');
    const cookieStr = Array.isArray(sc) ? sc.join(';') : sc;
    assert.match(cookieStr, /grom_token=/);
    assert.match(cookieStr, /HttpOnly/);
    assert.match(cookieStr, /SameSite=Lax/);
    const raw = Array.isArray(sc) ? sc[0] : sc;
    const authed = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Cookie: raw.split(';')[0] });
    assert.equal(authed.status, 200);
  });

  it('proxied html gets a login page, api gets json 401', async () => {
    const html = await request('/', { 'X-Forwarded-For': '1.2.3.4', Accept: 'text/html' });
    assert.equal(html.status, 401);
    assert.match(html.body, /login required/i);
    const api = await request('/api/config', { 'X-Forwarded-For': '1.2.3.4', Accept: 'application/json' });
    assert.equal(api.status, 401);
    assert.equal(JSON.parse(api.body).error, 'unauthorized');
  });

  it('notifications list and actions require auth when proxied', async () => {
    assert.equal((await request('/api/notifications', { 'X-Forwarded-For': '1.2.3.4' })).status, 401);
    const act = await request('/api/notifications/ntf_00000000-0000-4000-8000-000000000000/resolve', { 'X-Forwarded-For': '1.2.3.4' }, 'POST', '{}');
    assert.equal(act.status, 401);
  });
});
