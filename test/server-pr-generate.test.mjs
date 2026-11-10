import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

function stubAgent(title, body) {
  const script = `console.log(JSON.stringify({title:${JSON.stringify(title)},body:${JSON.stringify(body)}}))`;
  return { command: 'node', args: ['-e', script, '{prompt}'], cwd: '{worktree}' };
}

describe('server pr generate', () => {
  let server;
  let port;
  let tmpDir;
  let repoPath;
  let cfgPath;
  let githubProvider;
  let origListPRs;

  function req(method, pathname, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const opts = {
        hostname: '127.0.0.1', port, path: pathname, method,
        headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers },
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

  function setAgent(agent) {
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.repos['o/r'].agent = agent;
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-prgen-test-'));
    repoPath = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoPath, { recursive: true });
    execFileSync('git', ['init', '-b', 'main', repoPath]);
    execFileSync('git', ['-C', repoPath, 'config', 'user.email', 't@t.t']);
    execFileSync('git', ['-C', repoPath, 'config', 'user.name', 't']);
    fs.writeFileSync(path.join(repoPath, 'a.txt'), 'hi\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'init']);
    execFileSync('git', ['-C', repoPath, 'checkout', '-b', 'feat-b']);
    fs.writeFileSync(path.join(repoPath, 'b.txt'), 'b\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'feat b body']);
    execFileSync('git', ['-C', repoPath, 'checkout', 'main']);

    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'devflow'), { recursive: true });
    cfgPath = path.join(cfgDir, 'devflow/config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: { 'o/r': { scm: 'github', path: repoPath, agent: stubAgent('feat: b', 'hello') } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.DEVFLOW_TOKEN;

    ({ githubProvider } = await import('../lib/scm/github.mjs'));
    origListPRs = githubProvider.listPRs;
    githubProvider.listPRs = async () => [];

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => {
    if (githubProvider) githubProvider.listPRs = origListPRs;
    return new Promise((resolve) => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('validation: missing args is 400 BAD_ARGS', async () => {
    const r = await req('POST', '/api/prs/generate', { repo: 'o/r', head: 'feat-b' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BAD_ARGS');
  });

  it('validation: head===base is 400 BAD_HEAD', async () => {
    const r = await req('POST', '/api/prs/generate', { repo: 'o/r', head: 'feat-b', base: 'feat-b' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BAD_HEAD');
  });

  it('validation: unknown head is 400 BRANCH_NOT_FOUND', async () => {
    const r = await req('POST', '/api/prs/generate', { repo: 'o/r', head: 'nope-zzz', base: 'main' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BRANCH_NOT_FOUND');
  });

  it('validation: unknown repo is 400', async () => {
    const r = await req('POST', '/api/prs/generate', { repo: 'nope/nope', head: 'a', base: 'main' });
    assert.equal(r.status, 400);
  });

  it('success: returns title/body shape', async () => {
    setAgent(stubAgent('feat: b', 'Summary\n\nCloses #1'));
    const r = await req('POST', '/api/prs/generate', { repo: 'o/r', head: 'feat-b', base: 'main' });
    assert.equal(r.status, 200);
    assert.equal(r.json.title, 'feat: b');
    assert.match(r.json.body, /Summary/);
    assert.equal(typeof r.json.truncated, 'boolean');
    assert.equal(typeof r.json.timings.totalMs, 'number');
  });

  it('missing agent binary is 500 PROVIDER_MISSING', async () => {
    setAgent({ command: 'definitely-not-a-real-binary-xyz', args: ['{prompt}'], cwd: '{worktree}' });
    const r = await req('POST', '/api/prs/generate', { repo: 'o/r', head: 'feat-b', base: 'main' });
    assert.equal(r.status, 500);
    assert.equal(r.json.code, 'PROVIDER_MISSING');
    setAgent(stubAgent('feat: b', 'hello'));
  });

  it('hanging agent maps to 504 TIMEOUT', async () => {
    setAgent({ command: 'node', args: ['-e', 'setTimeout(()=>{}, 8000)', '{prompt}'], cwd: '{worktree}' });
    process.env.DEVFLOW_PR_GEN_TIMEOUT_MS = '200';
    try {
      const r = await req('POST', '/api/prs/generate', { repo: 'o/r', head: 'feat-b', base: 'main' });
      assert.equal(r.status, 504);
      assert.equal(r.json.code, 'TIMEOUT');
    } finally {
      delete process.env.DEVFLOW_PR_GEN_TIMEOUT_MS;
      setAgent(stubAgent('feat: b', 'hello'));
    }
  });
});

describe('server pr generate auth gate', () => {
  it('proxied generate requires token when set', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-prgen-auth-'));
    const cfgDir = path.join(tmp, 'config');
    fs.mkdirSync(path.join(cfgDir, 'devflow'), { recursive: true });
    const token = 'test-token-1234567890-abcdef';
    fs.writeFileSync(path.join(cfgDir, 'devflow/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0, token }, auth: { mode: 'token' }, notify: 'auto',
      repos: {}, defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    const prevCfg = process.env.XDG_CONFIG_HOME;
    const prevCache = process.env.XDG_CACHE_HOME;
    const prevTok = process.env.DEVFLOW_TOKEN;
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmp, 'cache');
    process.env.DEVFLOW_TOKEN = token;
    const { createServer } = await import('../lib/server.mjs');
    const srv = createServer();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const p = srv.address().port;
    const proxied = (pathname, body) => new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const opts = {
        hostname: '127.0.0.1', port: p, path: pathname, method: 'POST',
        headers: { 'X-Forwarded-For': '1.2.3.4', 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      };
      const q = http.request(opts, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode })); });
      q.on('error', reject);
      q.write(data);
      q.end();
    });
    try {
      assert.equal((await proxied('/api/prs/generate', { repo: 'o/r', head: 'a', base: 'main' })).status, 401);
    } finally {
      await new Promise((r) => srv.close(r));
      if (prevCfg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevCfg;
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
      if (prevTok === undefined) delete process.env.DEVFLOW_TOKEN; else process.env.DEVFLOW_TOKEN = prevTok;
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  });
});
