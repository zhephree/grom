import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

// Scan heartbeat (daemon.json scan key) + task-queue scan adapter.
// node --test isolates files per process, so env mutation is safe.
describe('scan heartbeat and adapter', () => {
  let tmpBase;
  let prevConfig, prevCache;

  before(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-hb-test-'));
    prevConfig = process.env.XDG_CONFIG_HOME;
    prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CONFIG_HOME = path.join(tmpBase, 'config');
    process.env.XDG_CACHE_HOME = path.join(tmpBase, 'cache');
  });

  after(() => {
    if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevConfig;
    if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  });

  function daemonPath(repo) {
    return path.join(tmpBase, 'cache', 'devflow/scan', repo.replaceAll('/', '__'), 'daemon.json');
  }
  function readDaemon(repo) {
    return JSON.parse(fs.readFileSync(daemonPath(repo), 'utf8'));
  }

  it('writeScanHeartbeat sets the scan key and preserves tick state', async () => {
    const { writeScanHeartbeat } = await import('../lib/scan/store.mjs');
    fs.mkdirSync(path.dirname(daemonPath('o/hb')), { recursive: true });
    fs.writeFileSync(daemonPath('o/hb'), JSON.stringify({ lastTickAt: '2026-01-01T00:00:00Z', lastChunk: 4 }));
    writeScanHeartbeat('o/hb', { pid: process.pid, startedAt: '2026-11-09T00:00:00Z', category: 'dead-code', chunkIndex: 2, totalChunks: 9 });
    const d = readDaemon('o/hb');
    assert.equal(d.lastTickAt, '2026-01-01T00:00:00Z');
    assert.equal(d.lastChunk, 4);
    assert.equal(d.scan.pid, process.pid);
    assert.equal(d.scan.category, 'dead-code');
    assert.equal(d.scan.chunkIndex, 2);
    assert.equal(d.scan.totalChunks, 9);
  });

  it('clear is pid-guarded and missing-file safe', async () => {
    const { writeScanHeartbeat } = await import('../lib/scan/store.mjs');
    // own heartbeat clears
    writeScanHeartbeat('o/hb', { pid: process.pid, startedAt: new Date().toISOString(), category: 'x', chunkIndex: 0, totalChunks: 1 });
    writeScanHeartbeat('o/hb', null);
    assert.equal(readDaemon('o/hb').scan, null);
    // another process's heartbeat survives our clear
    writeScanHeartbeat('o/hb', { pid: 999999, startedAt: new Date().toISOString(), category: 'x', chunkIndex: 0, totalChunks: 1 });
    writeScanHeartbeat('o/hb', null);
    assert.equal(readDaemon('o/hb').scan.pid, 999999);
    // clearing a repo that never scanned creates nothing
    assert.equal(writeScanHeartbeat('o/never', null), null);
    assert.ok(!fs.existsSync(daemonPath('o/never')));
  });

  it('runForCategory announces the heartbeat mid-run and clears after', async () => {
    const { runForCategory } = await import('../lib/scan/daemon.mjs');
    let midRun = null;
    const r = await runForCategory('o/wrap', 'custom-cat', {}, {}, tmpBase, [], 2, 9, {
      runScanFn: async () => {
        midRun = readDaemon('o/wrap').scan;
        return { findings: [] };
      },
    });
    assert.deepEqual(r, { findings: [], staged: [] });
    assert.ok(midRun);
    assert.equal(midRun.pid, process.pid);
    assert.equal(midRun.category, 'custom-cat');
    assert.equal(midRun.chunkIndex, 2);
    assert.equal(midRun.totalChunks, 9);
    assert.equal(readDaemon('o/wrap').scan, null);
  });

  it('runForCategory clears the heartbeat when the run throws', async () => {
    const { runForCategory } = await import('../lib/scan/daemon.mjs');
    await assert.rejects(
      runForCategory('o/wrap-err', 'custom-cat', {}, {}, tmpBase, [], 0, 1, {
        runScanFn: async () => { throw new Error('agent blew up'); },
      }),
      /agent blew up/
    );
    assert.equal(readDaemon('o/wrap-err').scan, null);
  });

  it('adapter lists pid-alive heartbeats only', async () => {
    const { writeScanHeartbeat } = await import('../lib/scan/store.mjs');
    const { listScanTasks, listTasks } = await import('../lib/tasks/store.mjs');
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    try {
      writeScanHeartbeat('o/live', { pid: child.pid, startedAt: new Date().toISOString(), category: 'dead-code', chunkIndex: 3, totalChunks: 12 });
      writeScanHeartbeat('o/dead', { pid: 999999, startedAt: new Date().toISOString(), category: 'doc-drift', chunkIndex: 0, totalChunks: 4 });
      fs.mkdirSync(path.dirname(daemonPath('o/legacy')), { recursive: true });
      fs.writeFileSync(daemonPath('o/legacy'), JSON.stringify({ lastTickAt: new Date().toISOString(), lastChunk: 1 }));
      // legacy daemon.json without scan key + dead pid are invisible (active only)
      const scans = listScanTasks();
      assert.equal(scans.length, 1);
      const t = scans[0];
      assert.equal(t.id, 'scan:o/live');
      assert.equal(t.type, 'scan');
      assert.equal(t.status, 'running');
      assert.equal(t.repo, 'o/live');
      assert.equal(t.category, 'dead-code');
      assert.deepEqual(t.progress, { total: 12, done: 3, succeeded: 0, failed: 0, current: { repo: 'o/live' } });
      assert.equal(t.pid, child.pid);
      assert.equal(t.source, 'scan');
      assert.ok(t.logPath.endsWith('o__live/scan.log'));
      // merged into the unified list
      assert.ok(listTasks().some(x => x.id === 'scan:o/live'));
      assert.ok(!listTasks().some(x => x.id === 'scan:o/dead'));
    } finally {
      try { process.kill(child.pid, 'SIGKILL'); } catch {}
    }
  });

  it('scan tasks are not killable (daemon tick pid may be the server)', async () => {
    const { writeScanHeartbeat } = await import('../lib/scan/store.mjs');
    const { killTask } = await import('../lib/tasks/store.mjs');
    writeScanHeartbeat('o/nokill', { pid: process.pid, startedAt: new Date().toISOString(), category: 'x', chunkIndex: 0, totalChunks: 1 });
    const r = killTask('scan:o/nokill');
    assert.equal(r.ok, false);
    assert.equal(r.status, 400);
    // our own pid was never signalled — we are still here
    assert.ok(process.pid);
  });

  it('jobs listJobs surfaces active scans', async () => {
    const { writeScanHeartbeat } = await import('../lib/scan/store.mjs');
    const { listJobs } = await import('../lib/jobs.mjs');
    writeScanHeartbeat('o/jobscan', { pid: process.pid, startedAt: new Date().toISOString(), category: 'dead-code', chunkIndex: 0, totalChunks: 2 });
    const jobs = listJobs();
    const found = jobs.find(j => j.id === 'scan:o/jobscan');
    assert.ok(found);
    assert.equal(found.type, 'scan');
    assert.equal(found.status, 'running');
  });
});
