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
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-pr-actions-test-'));
    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'devflow'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'devflow/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: {
        'o/r': { scm: 'github' },
        'group/proj': { scm: 'gitlab' },
      },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.DEVFLOW_TOKEN;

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

  it('close on OPEN returns ok and forwards opts', async () => {
    const r = await post('/api/prs/o/r/1/close', { comment: 'nope', deleteBranch: true });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.closed, true);
    assert.equal(closeCalls.length, 1);
    assert.equal(closeCalls[0].opts.comment, 'nope');
    assert.equal(closeCalls[0].opts.deleteBranch, true);
  });

  it('close on CLOSED returns 409 ALREADY_CLOSED without calling provider', async () => {
    githubProvider.getPR = async () => ({ number: 2, state: 'CLOSED', body: '' });
    const before = closeCalls.length;
    const r = await post('/api/prs/o/r/2/close', {});
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_CLOSED');
    assert.equal(closeCalls.length, before);
  });

  it('close on MERGED returns 409 ALREADY_MERGED', async () => {
    githubProvider.getPR = async () => ({ number: 3, state: 'MERGED', body: '' });
    const r = await post('/api/prs/o/r/3/close', {});
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_MERGED');
  });

  it('reopen on OPEN returns 409 ALREADY_OPEN', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '' });
    const r = await post('/api/prs/o/r/1/reopen', {});
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_OPEN');
  });

  it('reopen on CLOSED returns ok', async () => {
    githubProvider.getPR = async () => ({ number: 2, state: 'CLOSED', body: '' });
    const r = await post('/api/prs/o/r/2/reopen', { comment: 'my bad' });
    assert.equal(r.status, 200);
    assert.equal(r.json.reopened, true);
  });

  it('review REQUEST_CHANGES without body returns 400', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '' });
    const r = await post('/api/prs/o/r/1/review', { event: 'REQUEST_CHANGES', body: '' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'EMPTY_BODY');
  });

  it('review with body returns decision', async () => {
    const r = await post('/api/prs/o/r/1/review', { event: 'REQUEST_CHANGES', body: 'fix this' });
    assert.equal(r.status, 200);
    assert.equal(r.json.reviewed, true);
    assert.equal(r.json.reviewDecision, 'CHANGES_REQUESTED');
  });

  it('review on MERGED returns 409', async () => {
    githubProvider.getPR = async () => ({ number: 9, state: 'MERGED', body: '' });
    const r = await post('/api/prs/o/r/9/review', { event: 'COMMENT', body: 'late note' });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_MERGED');
  });

  it('close with closeLinkedIssue but no bug warns and still closes', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: 'no bug here' });
    const r = await post('/api/prs/o/r/1/close', { closeLinkedIssue: true, closeState: 'dismissed' });
    assert.equal(r.status, 200);
    assert.equal(r.json.closed, true);
    assert.match(r.json.closeWarning || '', /no linked bug/);
  });

  it('bad review event returns 400', async () => {
    const r = await post('/api/prs/o/r/1/review', { event: 'BOGUS', body: 'x' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BAD_EVENT');
  });

  it('review on CLOSED returns 409 ALREADY_CLOSED', async () => {
    githubProvider.getPR = async () => ({ number: 4, state: 'CLOSED', body: '' });
    const r = await post('/api/prs/o/r/4/review', { event: 'COMMENT', body: 'late note' });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_CLOSED');
  });

  it('close on DECLINED returns 409 ALREADY_CLOSED', async () => {
    githubProvider.getPR = async () => ({ number: 5, state: 'DECLINED', body: '' });
    const r = await post('/api/prs/o/r/5/close', {});
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_CLOSED');
  });

  it('ok responses carry scm provider name', async () => {
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '' });
    const r = await post('/api/prs/o/r/1/close', { comment: 'bye' });
    assert.equal(r.status, 200);
    assert.equal(r.json.scm, 'github');
  });
  it('ready on non-github repo is rejected as GitHub-only', async () => {
    const r = await post('/api/prs/group/proj/1/ready', {});
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'GITHUB_ONLY');
  });
});
