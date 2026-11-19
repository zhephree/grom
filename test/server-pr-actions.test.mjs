import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Server PR lifecycle routes with stubbed providers (no gh/glab/bb/network).
// node --test isolates files per process, so mutating provider objects is safe.
describe('server pr lifecycle routes', () => {
  let server;
  let port;
  let tmpDir;
  let githubProvider;
  let origGetPR;
  let origClose;
  let closeCalls;

  function get(pathname) {
    return new Promise((resolve, reject) => {
      const opts = { hostname: '127.0.0.1', port, path: pathname, method: 'GET' };
      const req = http.request(opts, res => {
        let buf = '';
        res.on('data', c => buf += c);
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(buf) }));
      });
      req.on('error', reject);
      req.end();
    });
  }
  function post(pathname, body) {
    return new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const opts = {
        hostname: '127.0.0.1', port, path: pathname, method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      };
      const req = http.request(opts, res => {
        let buf = '';
        res.on('data', c => buf += c);
        res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(buf) }));
      });
      req.on('error', reject);
      req.write(data);
      req.end();
    });
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-pr-actions-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: {
        'o/r': { scm: 'github' },
        'group/proj': { scm: 'gitlab' },
      },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.GROM_TOKEN;

    ({ githubProvider } = await import('../lib/scm/github.mjs'));
    origGetPR = githubProvider.getPR;
    origClose = githubProvider.closePR;
    closeCalls = [];
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '', headRefName: 'fix/x' });
    githubProvider.closePR = async (repo, pr, opts) => { closeCalls.push({ repo, pr, opts }); return { closed: true }; };
    githubProvider.reopenPR = async () => ({ reopened: true });
    githubProvider.reviewPR = async (repo, pr, opts) => ({ reviewed: true, reviewDecision: 'CHANGES_REQUESTED' });

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => {
    githubProvider.getPR = origGetPR;
    githubProvider.closePR = origClose;
    delete githubProvider.reopenPR;
    delete githubProvider.reviewPR;
    return new Promise(resolve => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('close preflight: OPEN closes and forwards opts, CLOSED/MERGED/DECLINED 409 without calling', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '' });
    const before0 = closeCalls.length;
    const r = await post('/api/prs/o/r/1/close', { comment: 'nope', deleteBranch: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.closed, true);
    assert.equal(closeCalls[closeCalls.length - 1].opts.comment, 'nope');
    assert.equal(closeCalls[closeCalls.length - 1].opts.deleteBranch, true);
    assert.equal(closeCalls.length, before0 + 1);
    for (const [n, state, code] of [[2, 'CLOSED', 'ALREADY_CLOSED'], [3, 'MERGED', 'ALREADY_MERGED'], [5, 'DECLINED', 'ALREADY_CLOSED']]) {
      const before = closeCalls.length;
      githubProvider.getPR = async () => ({ number: n, state, body: '' });
      const rr = await post(`/api/prs/o/r/${n}/close`, {});
      assert.equal(rr.status, 409, state);
      assert.equal(rr.json.code, code, state);
      assert.equal(closeCalls.length, before, `provider must not run for ${state}`);
    }
  });

  it('reopen preflight: OPEN 409s, CLOSED reopens', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '' });
    const r = await post('/api/prs/o/r/1/reopen', {});
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_OPEN');
    githubProvider.getPR = async () => ({ number: 2, state: 'CLOSED', body: '' });
    const ok = await post('/api/prs/o/r/2/reopen', { comment: 'my bad' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.reopened, true);
  });

  it('review validates body/event and preflights MERGED/CLOSED', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '' });
    const empty = await post('/api/prs/o/r/1/review', { event: 'REQUEST_CHANGES', body: '' });
    assert.equal(empty.status, 400);
    assert.equal(empty.json.code, 'EMPTY_BODY');
    const ok = await post('/api/prs/o/r/1/review', { event: 'REQUEST_CHANGES', body: 'fix this' });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.reviewDecision, 'CHANGES_REQUESTED');
    assert.equal((await post('/api/prs/o/r/1/review', { event: 'BOGUS', body: 'x' })).json.code, 'BAD_EVENT');
    githubProvider.getPR = async () => ({ number: 9, state: 'MERGED', body: '' });
    assert.equal((await post('/api/prs/o/r/9/review', { event: 'COMMENT', body: 'late note' })).json.code, 'ALREADY_MERGED');
    githubProvider.getPR = async () => ({ number: 4, state: 'CLOSED', body: '' });
    assert.equal((await post('/api/prs/o/r/4/review', { event: 'COMMENT', body: 'late note' })).json.code, 'ALREADY_CLOSED');
  });

  it('close warns without a linked bug and carries scm name; ready is GitHub-only', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: 'no bug here' });
    const r = await post('/api/prs/o/r/1/close', { closeLinkedIssue: true, closeState: 'dismissed' });
    assert.equal(r.status, 200);
    assert.equal(r.json.closed, true);
    assert.match(r.json.closeWarning || '', /no linked bug/);
    assert.equal(r.json.scm, 'github');
    const ready = await post('/api/prs/group/proj/1/ready', {});
    assert.equal(ready.status, 400);
    assert.equal(ready.json.code, 'GITHUB_ONLY');
  });

  it('comments returns thread and caps at 100 with more count', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '', url: 'https://github.com/o/r/pull/1' });
    const orig = githubProvider.listComments;
    try {
      githubProvider.listComments = async () => [
        { id: 1, author: 'amy', body: 'lgtm', createdAt: '2026-01-01T00:00:00Z', url: 'https://github.com/o/r/pull/1#issuecomment-1' },
        { id: 2, author: 'bob', body: 'needs work', createdAt: '2026-01-02T00:00:00Z', url: null },
      ];
      const r = await get('/api/prs/o/r/1/comments');
      assert.equal(r.status, 200);
      assert.equal(r.json.comments.length, 2);
      assert.equal(r.json.comments[0].author, 'amy');
      githubProvider.listComments = async () => Array.from({ length: 150 }, (_, i) => ({ id: i, author: 'a', body: `c${i}`, createdAt: null, url: null }));
      const capped = await get('/api/prs/o/r/1/comments');
      assert.equal(capped.json.comments.length, 100);
      assert.equal(capped.json.more, 50);
      assert.ok(capped.json.moreLink, 'more links back to the PR');
    } finally {
      if (orig) githubProvider.listComments = orig; else delete githubProvider.listComments;
    }
  });

  it('comments maps missing/fail-closed/degraded shapes', async () => {
    githubProvider.getPR = async () => { throw new Error('Not Found'); };
    const missing = await get('/api/prs/o/r/999/comments');
    assert.equal(missing.status, 404);
    assert.equal(missing.json.code, 'PR_NOT_FOUND');
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '' });
    const orig = githubProvider.listComments;
    try {
      githubProvider.listComments = async () => { throw new Error('forgejo: refusing to guess (2 hosts)'); };
      const closed = await get('/api/prs/o/r/1/comments');
      assert.equal(closed.status, 400);
      assert.equal(closed.json.code, 'UNKNOWN_HOST');
      githubProvider.listComments = async () => { throw new Error('boom'); };
      const degraded = await get('/api/prs/o/r/1/comments');
      assert.equal(degraded.status, 200);
      assert.deepEqual(degraded.json.comments, []);
    } finally {
      if (orig) githubProvider.listComments = orig; else delete githubProvider.listComments;
    }
  });

  it('bulk-close closes all and records per-item 409s', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: 'x' });
    const r = await post('/api/prs/bulk-close', { items: [{ repo: 'o/r', pr: 1 }, { repo: 'o/r', pr: 2 }], comment: 'bye' });
    assert.equal(r.status, 200);
    assert.equal(r.json.summary.succeeded, 2);
    githubProvider.getPR = async (repo, pr) => (String(pr) === '2' ? { number: 2, state: 'CLOSED', body: '' } : { number: 1, state: 'OPEN', body: '' });
    const mixed = await post('/api/prs/bulk-close', { items: [{ repo: 'o/r', pr: 1 }, { repo: 'o/r', pr: 2 }] });
    assert.equal(mixed.status, 200);
    assert.equal(mixed.json.summary.succeeded, 1);
    assert.equal(mixed.json.results[1].code, 'ALREADY_CLOSED');
  });

  it('bulk-close rejects over 50 items', async () => {
    const items = Array.from({ length: 51 }, (_, i) => ({ repo: 'o/r', pr: i + 1 }));
    const r = await post('/api/prs/bulk-close', { items });
    assert.equal(r.status, 400);
  });
});
