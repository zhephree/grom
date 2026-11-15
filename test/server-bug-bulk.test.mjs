import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// POST /api/bugs/bulk-close + bulk-reopen + single reopen + extended /api/close.
// Providers are stubbed at the object level (node --test isolates per file).
describe('server bug bulk + reopen routes', () => {
  let server;
  let port;
  let tmpDir;
  let origConfig;
  let origCache;
  let githubProvider;
  let detailProvider;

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

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-bug-bulk-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: {
        'o/gh': { bugs: 'github' },
        'o/det': { bugs: 'detail' },
      },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.GROM_TOKEN;

    ({ githubProvider } = await import('../lib/bugs/github.mjs'));
    ({ detailProvider } = await import('../lib/bugs/detail.mjs'));
    githubProvider.getBug = async (repo, bugId) => ({ id: bugId, repo, title: 't' });
    githubProvider.closeBug = async (repo, bugId) => {
      if (bugId === 'gh-2') throw new Error('already closed');
      return { closed: true };
    };
    githubProvider.reopenBug = async () => ({ reopened: true });
    githubProvider.commentBug = async () => ({ commented: true });
    detailProvider.getBug = async (bugId) => ({ id: bugId, repo: 'o/det', title: 't', linkedIssues: [] });
    detailProvider.closeBug = async () => ({ stdout: 'closed' });
    detailProvider.reopenBug = async () => ({ reopened: true });
    detailProvider.commentBug = async () => ({ commented: true });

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
    return new Promise(resolve => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('bulk-close fans out sequentially with per-item results + summary', async () => {
    const r = await post('/api/bugs/bulk-close', {
      items: [{ bugId: 'gh-1', repo: 'o/gh' }, { bugId: 'gh-2', repo: 'o/gh' }],
      closeState: 'dismissed',
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.results.length, 2);
    assert.equal(r.json.results[0].ok, true);
    assert.equal(r.json.results[1].ok, true);
    assert.equal(r.json.results[1].alreadyClosed, true);
    assert.deepEqual(r.json.summary, { total: 2, succeeded: 2, failed: 0 });
  });

  it('bulk-close caps at 50', async () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ bugId: `gh-${i}`, repo: 'o/gh' }));
    const r = await post('/api/bugs/bulk-close', { items });
    assert.equal(r.status, 400);
    assert.match(r.json.error, /max 50/);
  });

  it('bulk-close without items 400s', async () => {
    const r = await post('/api/bugs/bulk-close', { items: [] });
    assert.equal(r.status, 400);
  });

  it('bulk-close rejects mixed sources with MIXED_SOURCES', async () => {
    const r = await post('/api/bugs/bulk-close', {
      items: [{ bugId: 'gh-1', repo: 'o/gh' }, { bugId: 'grom-1', repo: 'o/gh' }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'MIXED_SOURCES');
    assert.match(r.json.error, /mixed bug sources/);
  });

  it('bulk-close allows single source grom', async () => {
    const r = await post('/api/bugs/bulk-close', {
      items: [{ bugId: 'bug_aaa', repo: 'o/det' }, { bugId: 'bug_bbb', repo: 'o/det' }],
    });
    assert.equal(r.status, 200);
  });

  it('bulk-reopen reopens each item', async () => {
    const r = await post('/api/bugs/bulk-reopen', {
      items: [{ bugId: 'gh-1', repo: 'o/gh' }],
      comment: 'repro confirmed',
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.summary, { total: 1, succeeded: 1, failed: 0 });
  });

  it('bulk-reopen caps at 50', async () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ bugId: `gh-${i}`, repo: 'o/gh' }));
    const r = await post('/api/bugs/bulk-reopen', { items });
    assert.equal(r.status, 400);
  });

  it('bulk-reopen rejects mixed sources with MIXED_SOURCES', async () => {
    const r = await post('/api/bugs/bulk-reopen', {
      items: [{ bugId: 'gh-1', repo: 'o/gh' }, { bugId: 'grom-1', repo: 'o/gh' }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'MIXED_SOURCES');
  });

  it('single reopen reopens the bug', async () => {
    const r = await post('/api/bugs/gh-1/reopen', { repo: 'o/gh', comment: 'repro' });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.source, 'github');
  });

  it('single reopen on a detail bug works', async () => {
    const r = await post('/api/bugs/bug_xyz/reopen', { repo: 'o/det' });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.source, 'detail');
  });

  it('extended /api/close accepts comment + background 202', async () => {
    const r = await post('/api/close', { bugId: 'gh-1', closeState: 'resolved', repo: 'o/gh', comment: 'dup', background: true });
    assert.equal(r.status, 202);
    assert.equal(r.json.background, true);
    assert.ok(r.json.taskId);
    assert.equal(r.json.task.type, 'bug-close');
  });

  it('bulk-close background returns 202 + taskId', async () => {
    const r = await post('/api/bugs/bulk-close', {
      items: [{ bugId: 'gh-1', repo: 'o/gh' }],
      background: true,
    });
    assert.equal(r.status, 202);
    assert.equal(r.json.background, true);
    assert.ok(r.json.taskId);
  });
});
