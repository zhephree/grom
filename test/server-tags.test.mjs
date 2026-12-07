import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { initRepo, writeConfig, cleanup } from './helpers/repo.mjs';
import { makeReq } from './helpers/server.mjs';

// release tags: POST /api/tags creates + pushes, GET lists + suggests.
// The bare origin from initRepo stands in for the remote (file push, offline).
describe('server tags', () => {
  let server;
  let port;
  let tmpDir;
  let repoPath;
  let req;

  before(async () => {
    ({ tmpDir, repoPath } = initRepo({ branches: ['main'] }));
    writeConfig(tmpDir, { repos: { 'o/r': {} } });
    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    req = makeReq(port);
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    cleanup(tmpDir);
  });

  it('creates and pushes a tag', async () => {
    const sha = execFileSync('git', ['-C', repoPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    const r = await req('POST', '/api/tags', { repo: 'o/r', name: 'v0.1.0', sha });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.tag, 'v0.1.0');
    assert.equal(r.json.pushed, true);
    const local = execFileSync('git', ['-C', repoPath, 'tag', '--list'], { encoding: 'utf8' });
    assert.match(local, /v0\.1\.0/);
  });

  it('suggests the next patch once a semver tag exists', async () => {
    const r = await req('GET', '/api/tags?repo=o/r');
    assert.equal(r.status, 200);
    assert.ok(r.json.tags.some((t) => t.name === 'v0.1.0'));
    assert.equal(r.json.suggestion, 'v0.1.1');
    assert.ok(r.json.head && r.json.head.sha);
  });

  it('rejects bad names without touching git', async () => {
    const before = execFileSync('git', ['-C', repoPath, 'tag', '--list'], { encoding: 'utf8' });
    const r = await req('POST', '/api/tags', { repo: 'o/r', name: 'has space', sha: 'abc123' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BAD_NAME');
    const after = execFileSync('git', ['-C', repoPath, 'tag', '--list'], { encoding: 'utf8' });
    assert.equal(after, before);
  });

  it('rejects repos with no local checkout', async () => {
    const r = await req('POST', '/api/tags', { repo: 'o/missing', name: 'v1.0.0', sha: 'abc123' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'NO_CHECKOUT');
  });
});
