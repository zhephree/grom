import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// GET /api/bugs/:id/comments — read-only timeline across all 4 sources.
// Providers are stubbed at the object level (node --test isolates per file).
describe('server bug comments timeline', () => {
  let server;
  let port;
  let tmpDir;
  let origConfig;
  let origCache;
  let githubProvider;
  let detailProvider;
  let forgejoProvider;

  function get(pathname) {
    return new Promise((resolve, reject) => {
      const opts = { hostname: '127.0.0.1', port, path: pathname, method: 'GET' };
      const req = http.request(opts, res => {
        let buf = '';
        res.on('data', c => buf += c);
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(buf); } catch {}
          resolve({ status: res.statusCode, json });
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-bug-comments-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'devflow'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'devflow/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: {
        'o/gh': { bugs: 'github' },
        'o/det': { bugs: 'detail' },
        'o/fj': { bugs: 'forgejo' },
      },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.DEVFLOW_TOKEN;

    ({ githubProvider } = await import('../lib/bugs/github.mjs'));
    ({ detailProvider } = await import('../lib/bugs/detail.mjs'));
    ({ forgejoProvider } = await import('../lib/bugs/forgejo.mjs'));
    githubProvider.listComments = async () => [
      { id: 1, author: 'a', body: 'first', createdAt: '2026-01-01T00:00:00Z', url: null },
      { id: 2, author: 'b', body: 'second', createdAt: '2026-01-02T00:00:00Z', url: null },
    ];
    detailProvider.listComments = async () => [
      { id: 'c1', author: 'c', body: 'detail note', createdAt: '2026-02-01T00:00:00Z', url: null },
    ];
    forgejoProvider.listComments = async () => { throw new Error('forgejo: repo o/fj host unknown — refusing to guess'); };

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => {
    delete githubProvider.listComments;
    delete detailProvider.listComments;
    delete forgejoProvider.listComments;
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    return new Promise(resolve => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('github comments come back normalized', async () => {
    const r = await get('/api/bugs/gh-1/comments?repo=o/gh');
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'github');
    assert.equal(r.json.comments.length, 2);
    assert.equal(r.json.comments[0].author, 'a');
  });

  it('detail comments dispatch by repo hint', async () => {
    const r = await get('/api/bugs/bug_xyz/comments?repo=o/det');
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'detail');
    assert.equal(r.json.comments[0].body, 'detail note');
  });

  it('scan findings return empty plus scan note', async () => {
    const r = await get('/api/bugs/scan-abc/comments?repo=o/gh');
    assert.equal(r.status, 200);
    assert.equal(r.json.source, 'scan');
    assert.deepEqual(r.json.comments, []);
    assert.match(r.json.note, /no conversation/);
  });

  it('fail-closed forgejo host maps to actionable 400 UNKNOWN_HOST', async () => {
    const r = await get('/api/bugs/forgejo-9/comments?repo=o/fj');
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'UNKNOWN_HOST');
    assert.match(r.json.error, /hosts/);
  });

  it('caps at 100 with a more count', async () => {
    const orig = githubProvider.listComments;
    githubProvider.listComments = async () => Array.from({ length: 150 }, (_, i) => ({ id: i, author: 'a', body: `c${i}`, createdAt: null, url: null }));
    try {
      const r = await get('/api/bugs/gh-2/comments?repo=o/gh');
      assert.equal(r.status, 200);
      assert.equal(r.json.comments.length, 100);
      assert.equal(r.json.more, 50);
    } finally {
      githubProvider.listComments = orig;
    }
  });

  it('bad bug id 400s', async () => {
    const r = await get('/api/bugs/a/b/comments?repo=o/gh');
    assert.equal(r.status, 400);
  });
});
