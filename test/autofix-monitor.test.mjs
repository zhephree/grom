import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildPrLookupArgs, getMonitorPath, spawnMonitor, runMonitor } from '../lib/autofix.mjs';

describe('monitor PR-lookup args', () => {
  it('builds --head fix/<bug_id>', () => {
    const args = buildPrLookupArgs('myorg/myrepo', 'bug_abc123');
    assert.ok(args.includes('--repo'));
    assert.ok(args.includes('myorg/myrepo'));
    assert.ok(args.includes('--head'));
    assert.ok(args.includes('fix/bug_abc123'));
    assert.ok(args.includes('--state'));
    assert.ok(args.includes('open'));
    assert.ok(args.includes('--json'));
  });

  it('different bugIds produce distinct heads', () => {
    const a = buildPrLookupArgs('o/r', 'bug_1');
    const b = buildPrLookupArgs('o/r', 'bug_2');
    assert.notEqual(a.join(' '), b.join(' '));
    assert.ok(a.includes('fix/bug_1'));
    assert.ok(b.includes('fix/bug_2'));
  });
});

describe('spawnMonitor duplicate guard', () => {
  let bugId, dir;
  before(() => {
    bugId = 'bug_test_guard_' + Date.now() + '_' + Math.random().toString(36).slice(2,6);
    dir = path.join(os.homedir(), '.cache/devflow/autofix', bugId);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  after(() => {
    try {
      const mp = getMonitorPath(bugId);
      let pid = null;
      try { pid = JSON.parse(fs.readFileSync(mp,'utf8')).pid; } catch {}
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    } catch {}
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  });
  it('first spawn succeeds, second returns alreadyRunning when live', () => {
    const r1 = spawnMonitor(bugId, 'owner/repo', 999999);
    assert.ok(r1.ok);
    assert.equal(r1.status, 'running');
    assert.ok(r1.pid);
    const r2 = spawnMonitor(bugId, 'owner/repo', 999999);
    assert.equal(r2.alreadyRunning, true);
    assert.equal(r2.pid, r1.pid);
  });
  it('dead monitor can be re-spawned', async () => {
    const mp = getMonitorPath(bugId);
    // kill first monitor and wait for it to be dead
    let pid;
    try { pid = JSON.parse(fs.readFileSync(mp,'utf8')).pid; } catch {}
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    await new Promise(r => setTimeout(r, 300));
    // overwrite with dead pid to simulate crash (or wait for natural dead)
    // force dead: write dead pid
    const dead = { bugId, repo:'owner/repo', autofixPid: 999999, pid: 999999, status:'running', startedAt: new Date().toISOString(), prFound:null, handedOff:false, logPath: path.join(dir,'log.txt') };
    fs.writeFileSync(mp, JSON.stringify(dead, null, 2));
    const r3 = spawnMonitor(bugId, 'owner/repo', 999999);
    assert.ok(r3.ok, 'should respawn after dead monitor');
    assert.notEqual(r3.pid, 999999);
  });
});

describe('monitor state transitions', () => {
  async function withTempBug(fn) {
    const bugId = 'bug_test_state_' + Date.now() + '_' + Math.random().toString(36).slice(2,6);
    const dir = path.join(os.homedir(), '.cache/devflow/autofix', bugId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir,'log.txt'), 'start\n');
    try {
      await fn(bugId, dir);
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }

  it('running → handed-off when PR found', async () => {
    await withTempBug(async (bugId, dir) => {
      let spawned = null;
      const res = await runMonitor(bugId, 'owner/repo', 999999, {
        pollIntervalMs: 10,
        retryDelayMs: 10,
        testMode: true,
        execFn: async () => ({ stdout: JSON.stringify([{ number: 12, url: 'https://github.com/owner/repo/pull/12' }]) }),
        spawnWatchFn: async (repo, pr) => { spawned = { repo, pr }; return { ok: true }; }
      });
      assert.equal(res.status, 'handed-off');
      assert.equal(spawned.pr, '12');
      const mon = JSON.parse(fs.readFileSync(getMonitorPath(bugId),'utf8'));
      assert.equal(mon.status, 'handed-off');
      assert.equal(mon.handedOff, true);
      assert.equal(mon.prFound, '12');
    });
  });

  it('running → no-pr when lookup returns empty', async () => {
    await withTempBug(async (bugId, dir) => {
      const res = await runMonitor(bugId, 'owner/repo', 999999, {
        pollIntervalMs: 10,
        retryDelayMs: 10,
        testMode: true,
        execFn: async () => ({ stdout: JSON.stringify([]) }),
        spawnWatchFn: async () => { throw new Error('should not spawn'); }
      });
      assert.equal(res.status, 'no-pr');
      const mon = JSON.parse(fs.readFileSync(getMonitorPath(bugId),'utf8'));
      assert.equal(mon.status, 'no-pr');
      assert.equal(mon.handedOff, false);
      assert.equal(mon.prFound, null);
    });
  });

  it('running → lookup-failed after retries', async () => {
    await withTempBug(async (bugId, dir) => {
      let calls = 0;
      const res = await runMonitor(bugId, 'owner/repo', 999999, {
        pollIntervalMs: 10,
        retryDelayMs: 10,
        maxAttempts: 3,
        testMode: true,
        execFn: async () => { calls++; throw new Error('gh down'); },
        spawnWatchFn: async () => {}
      });
      assert.equal(res.status, 'lookup-failed');
      assert.equal(calls, 3);
      const mon = JSON.parse(fs.readFileSync(getMonitorPath(bugId),'utf8'));
      assert.equal(mon.status, 'lookup-failed');
    });
  });

  it('retries then succeeds on second attempt', async () => {
    await withTempBug(async (bugId, dir) => {
      let calls = 0;
      let spawned = null;
      const res = await runMonitor(bugId, 'owner/repo', 999999, {
        pollIntervalMs: 10,
        retryDelayMs: 10,
        testMode: true,
        execFn: async () => {
          calls++;
          if (calls === 1) throw new Error('transient');
          return { stdout: JSON.stringify([{ number: 99 }]) };
        },
        spawnWatchFn: async (repo, pr) => { spawned = pr; }
      });
      assert.equal(calls, 2);
      assert.equal(res.status, 'handed-off');
      assert.equal(spawned, '99');
    });
  });
});

describe('jobs monitor surface', () => {
  it('listJobs shows waiting for live monitor', async () => {
    const bugId = 'bug_jobs_wait_' + Date.now();
    const dir = path.join(os.homedir(), '.cache/devflow/autofix', bugId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir,'job.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: 999999, status:'running', startedAt: new Date().toISOString(), logPath: path.join(dir,'log.txt') }));
    fs.writeFileSync(path.join(dir,'monitor.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: process.pid, status:'running', startedAt: new Date().toISOString(), prFound:null, handedOff:false }));
    try {
      const { listJobs } = await import('../lib/jobs.mjs');
      const jobs = listJobs();
      const found = jobs.find(j => j.bugId === bugId);
      assert.ok(found);
      assert.ok(found.monitor);
      assert.equal(found.monitor.status, 'waiting');
      assert.equal(found.monitor.running, true);
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });
  it('listJobs shows dead for crashed monitor', async () => {
    const bugId = 'bug_jobs_dead_' + Date.now();
    const dir = path.join(os.homedir(), '.cache/devflow/autofix', bugId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir,'job.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: 999999, status:'running', startedAt: new Date().toISOString(), logPath: path.join(dir,'log.txt') }));
    fs.writeFileSync(path.join(dir,'monitor.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: 999999, status:'running', startedAt: new Date().toISOString(), prFound:null, handedOff:false }));
    try {
      const { listJobs } = await import('../lib/jobs.mjs');
      const jobs = listJobs();
      const found = jobs.find(j => j.bugId === bugId);
      assert.ok(found.monitor);
      assert.equal(found.monitor.status, 'dead');
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });
  it('listJobs shows handed-off', async () => {
    const bugId = 'bug_jobs_hand_' + Date.now();
    const dir = path.join(os.homedir(), '.cache/devflow/autofix', bugId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir,'job.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: 999999, status:'running', startedAt: new Date().toISOString(), logPath: path.join(dir,'log.txt') }));
    fs.writeFileSync(path.join(dir,'monitor.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: 999999, status:'handed-off', startedAt: new Date().toISOString(), prFound:'12', handedOff:true }));
    try {
      const { listJobs } = await import('../lib/jobs.mjs');
      const jobs = listJobs();
      const found = jobs.find(j => j.bugId === bugId);
      assert.equal(found.monitor.status, 'handed-off');
      assert.equal(found.monitor.prFound, '12');
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });
});
