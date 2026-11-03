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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-auth-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'devflow'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'devflow/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0, token: TOKEN }, auth: { mode: 'token' }, notify: 'auto', repos: {}, defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 }
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    process.env.DEVFLOW_TOKEN = TOKEN;
    // force fresh config load
    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => new Promise(resolve => {
    server.close(resolve);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    delete process.env.DEVFLOW_TOKEN;
  }));

  it('health is open without auth', async () => {
    const r = await request('/api/health');
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    assert.equal(j.ok, true);
    assert.equal(j.auth, true);
  });

  it('direct loopback bypasses auth without token', async () => {
    const r = await request('/api/overview');
    assert.equal(r.status, 200);
  });

  it('proxied loopback requires token', async () => {
    const r = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4' });
    assert.equal(r.status, 401);
    assert.match(r.body, /unauthorized/);
  });

  it('proxied with X-Forwarded-Proto requires token', async () => {
    const r = await request('/api/overview', { 'X-Forwarded-Proto': 'https' });
    assert.equal(r.status, 401);
  });

  it('bearer succeeds for proxied request', async () => {
    const r = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Authorization: `Bearer ${TOKEN}` });
    assert.equal(r.status, 200);
  });

  it('wrong bearer fails for proxied request', async () => {
    const r = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Authorization: 'Bearer wrong-token' });
    assert.equal(r.status, 401);
  });

  it('login sets cookie', async () => {
    const r = await request('/api/auth/login', { Authorization: `Bearer ${TOKEN}` }, 'POST', '{}');
    assert.equal(r.status, 200);
    const j = JSON.parse(r.body);
    assert.equal(j.ok, true);
    const sc = r.headers['set-cookie'];
    assert.ok(sc, 'missing set-cookie');
    const cookieStr = Array.isArray(sc) ? sc.join(';') : sc;
    assert.match(cookieStr, /devflow_token=/);
    assert.match(cookieStr, /HttpOnly/);
    assert.match(cookieStr, /SameSite=Lax/);
  });

  it('login with wrong token is 401', async () => {
    const r = await request('/api/auth/login', { Authorization: 'Bearer wrong' }, 'POST', '{}');
    assert.equal(r.status, 401);
  });

  it('cookie authenticates proxied request', async () => {
    // login first
    const lr = await request('/api/auth/login', { Authorization: `Bearer ${TOKEN}` }, 'POST', '{}');
    const sc = lr.headers['set-cookie'];
    const raw = Array.isArray(sc) ? sc[0] : sc;
    const cookie = raw.split(';')[0];
    const r = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Cookie: cookie });
    assert.equal(r.status, 200);
  });

  it('proxied html without auth returns login page (401 html)', async () => {
    const r = await request('/', { 'X-Forwarded-For': '1.2.3.4', Accept: 'text/html' });
    assert.equal(r.status, 401);
    assert.match(r.body, /login required/i);
  });

  it('proxied api without auth returns json 401', async () => {
    const r = await request('/api/config', { 'X-Forwarded-For': '1.2.3.4', Accept: 'application/json' });
    assert.equal(r.status, 401);
    const j = JSON.parse(r.body);
    assert.equal(j.error, 'unauthorized');
  });

  it('sets X-Content-Type-Options nosniff on responses', async () => {
    const r = await request('/api/health');
    assert.equal(r.headers['x-content-type-options'], 'nosniff');
    const r2 = await request('/api/overview', { 'X-Forwarded-For': '1.2.3.4', Authorization: `Bearer ${TOKEN}` });
    assert.equal(r2.headers['x-content-type-options'], 'nosniff');
  });
});
