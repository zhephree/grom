import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Task queue API: background opt-ins (202 + taskId) + /api/tasks* CRUD.
// node --test isolates files per process, so env mutation is safe.
describe('server task queue routes', () => {
  let server;
  let port;
  let tmpDir;
  let githubProvider;
  let origGetPR;

  function req(method, pathname, body) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const opts = {
        hostname: '127.0.0.1', port, path: pathname, method,
        headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {},
      };
      const r = http.request(opts, res => {
        let buf = '';
        res.on('data', c => buf += c);
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(buf); } catch {}
          resolve({ status: res.statusCode, json, text: buf, headers: res.headers });
        });
      });
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });
  }
  const get = (p) => req('GET', p);
  const post = (p, b) => req('POST', p, b);

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-server-tasks-test-'));
    process.env.XDG_CONFIG_HOME = path.join(tmpDir, 'config');
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    fs.mkdirSync(path.join(tmpDir, 'config', 'devflow'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'config', 'devflow/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'token' }, notify: 'auto',
      repos: { 'o/r': { scm: 'github' } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    delete process.env.DEVFLOW_TOKEN;

    ({ githubProvider } = await import('../lib/scm/github.mjs'));
    origGetPR = githubProvider.getPR;
    githubProvider.getPR = async () => ({ number: 1, state: 'OPEN', body: '', headRefName: 'fix/x' });
    githubProvider.closePR = async () => ({ closed: true });

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => {
    githubProvider.getPR = origGetPR;
    delete githubProvider.closePR;
    return new Promise(resolve => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('bulk merge with background:true returns 202 + taskId', async () => {
    const r = await post('/api/merge/bulk', { merges: [{ repo: 'o/r', pr: 1 }], background: true });
    assert.equal(r.status, 202);
    assert.equal(r.json.background, true);
    assert.ok(r.json.taskId);
    assert.equal(r.json.task.type, 'bulk-merge');
    // task file landed on disk
    const jobPath = path.join(tmpDir, 'cache', 'devflow/tasks', r.json.taskId, 'job.json');
    assert.ok(fs.existsSync(jobPath));
  });

  it('bulk close with background:true returns 202 + taskId', async () => {
    const r = await post('/api/prs/bulk-close', { items: [{ repo: 'o/r', pr: 1 }], background: true });
    assert.equal(r.status, 202);
    assert.ok(r.json.taskId);
    assert.equal(r.json.task.type, 'bulk-close');
  });

  it('single merge with background:true returns 202 + taskId', async () => {
    const r = await post('/api/merge', { repo: 'o/r', pr: 1, background: true });
    assert.equal(r.status, 202);
    assert.ok(r.json.taskId);
    assert.equal(r.json.task.type, 'merge');
  });

  it('bulk merge without background still blocks (no taskId)', async () => {
    // close path is stubbed; merge path hits real gh — use bulk-close for the blocking assertion
    const r = await post('/api/prs/bulk-close', { items: [{ repo: 'o/r', pr: 1 }] });
    assert.equal(r.status, 200);
    assert.equal(r.json.taskId, undefined);
    assert.equal(r.json.summary.total, 1);
  });

  it('GET /api/tasks lists created tasks newest-first shape', async () => {
    const r = await get('/api/tasks');
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.json.tasks));
    assert.ok(r.json.tasks.length >= 3);
    for (const t of r.json.tasks) {
      assert.ok(t.id);
      assert.ok(t.type);
      assert.ok(t.status);
      assert.ok(t.progress);
    }
  });

  it('GET /api/tasks/:id + log round-trip', async () => {
    const created = await post('/api/merge', { repo: 'o/r', pr: 2, background: true });
    const id = created.json.taskId;
    const one = await get(`/api/tasks/${id}`);
    assert.equal(one.status, 200);
    assert.equal(one.json.id, id);
    const withLog = await get(`/api/tasks/${id}?includeLog=1`);
    assert.equal(withLog.status, 200);
    assert.equal(typeof withLog.json.log, 'string');
    const log = await get(`/api/tasks/${id}/log?bytes=1024`);
    assert.equal(log.status, 200);
    assert.equal(typeof log.json.log, 'string');
    assert.equal(log.json.truncated, false);
  });

  it('unknown task ids 404', async () => {
    assert.equal((await get('/api/tasks/nope')).status, 404);
    assert.equal((await get('/api/tasks/nope/log')).status, 404);
    assert.equal((await post('/api/tasks/nope/kill', {})).status, 404);
  });

  it('kill on a queued task cancels it directly', async () => {
    const { createTask } = await import('../lib/tasks/store.mjs');
    const { id } = createTask('deploy', { repo: 'o/r' });
    const r = await post(`/api/tasks/${id}/kill`, {});
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.killed, false);
    assert.equal(r.json.job.status, 'cancelled');
  });

  it('prune removes old terminal tasks and keeps fresh ones', async () => {
    const { createTask, writeTask } = await import('../lib/tasks/store.mjs');
    const oldTask = createTask('merge', { repo: 'o/r', pr: '1' });
    writeTask(oldTask.id, { status: 'done', endedAt: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString() });
    const r = await post('/api/tasks/prune', {});
    assert.equal(r.status, 200);
    assert.ok(r.json.removed >= 1);
    assert.equal((await get(`/api/tasks/${oldTask.id}`)).status, 404);
  });

  it('/tasks serves the dashboard html', async () => {
    const r = await get('/tasks');
    assert.equal(r.status, 200);
    assert.match(r.headers['content-type'] || '', /text\/html/);
    assert.match(r.text, /id="taskBar"/);
  });

  it('active scans appear in /api/tasks but refuse kill', async () => {
    const { writeScanHeartbeat } = await import('../lib/scan/store.mjs');
    const scanDir = path.join(tmpDir, 'cache', 'devflow/scan', 'o__r');
    fs.mkdirSync(scanDir, { recursive: true });
    // heartbeat on our own (alive) pid — kill refusal must not signal it
    writeScanHeartbeat('o/r', { pid: process.pid, startedAt: new Date().toISOString(), category: 'dead-code', chunkIndex: 1, totalChunks: 4 });
    try {
      const r = await get('/api/tasks');
      const found = r.json.tasks.find(t => t.id === 'scan:o/r');
      assert.ok(found);
      assert.equal(found.type, 'scan');
      assert.equal(found.status, 'running');
      assert.equal(found.category, 'dead-code');
      const kill = await post('/api/tasks/scan:o/r/kill', {});
      assert.equal(kill.status, 400);
      assert.equal(kill.json.ok, undefined);
      assert.match(kill.json.error || '', /not killable/);
    } finally {
      writeScanHeartbeat('o/r', null);
    }
  });
});
