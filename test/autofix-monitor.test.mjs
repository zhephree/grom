import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { buildPrLookupArgs, getMonitorPath, spawnMonitor, runMonitor } from '../lib/autofix.mjs';

describe('monitor PR-lookup args', () => {
  it('builds repo/head/state/json args distinct per bug', () => {
    const args = buildPrLookupArgs('myorg/myrepo', 'bug_abc123');
    for (const want of ['--repo', 'myorg/myrepo', '--head', 'fix/bug_abc123', '--state', 'open', '--json']) {
      assert.ok(args.includes(want), want);
    }
    assert.notEqual(buildPrLookupArgs('o/r', 'bug_1').join(' '), buildPrLookupArgs('o/r', 'bug_2').join(' '));
  });
});

describe('spawnMonitor duplicate guard', () => {
  let bugId, dir;
  before(() => {
    bugId = 'bug_test_guard_' + Date.now() + '_' + Math.random().toString(36).slice(2,6);
    dir = path.join(os.homedir(), '.cache/grom/autofix', bugId);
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
  it('second spawn returns alreadyRunning when live, respawns when dead', async () => {
    const r1 = spawnMonitor(bugId, 'owner/repo', 999999);
    assert.ok(r1.ok);
    const r2 = spawnMonitor(bugId, 'owner/repo', 999999);
    assert.equal(r2.alreadyRunning, true);
    assert.equal(r2.pid, r1.pid);
    const mp = getMonitorPath(bugId);
    let pid;
    try { pid = JSON.parse(fs.readFileSync(mp,'utf8')).pid; } catch {}
    if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    await new Promise(r => setTimeout(r, 300));
    // force dead: write dead pid to simulate crash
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
    const dir = path.join(os.homedir(), '.cache/grom/autofix', bugId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir,'log.txt'), 'start\n');
    try {
      await fn(bugId, dir);
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  }

  it('running → handed-off when PR found, no-pr on empty', async () => {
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
      assert.equal(JSON.parse(fs.readFileSync(getMonitorPath(bugId),'utf8')).handedOff, true);
    });
    await withTempBug(async (bugId, dir) => {
      const res = await runMonitor(bugId, 'owner/repo', 999999, {
        pollIntervalMs: 10,
        retryDelayMs: 10,
        testMode: true,
        execFn: async () => ({ stdout: JSON.stringify([]) }),
        spawnWatchFn: async () => { throw new Error('should not spawn'); }
      });
      assert.equal(res.status, 'no-pr');
      assert.equal(JSON.parse(fs.readFileSync(getMonitorPath(bugId),'utf8')).prFound, null);
    });
  });

  it('applies the grom-generated label best-effort after finding a PR', async () => {
    await withTempBug(async (bugId, dir) => {
      let labels = null;
      const res = await runMonitor(bugId, 'owner/repo', 999999, {
        pollIntervalMs: 10,
        retryDelayMs: 10,
        testMode: true,
        execFn: async () => ({ stdout: JSON.stringify([{ number: 12 }]) }),
        spawnWatchFn: async () => {},
        resolveScmForRepo: async () => ({ provider: { async addPrLabels(repo, pr, list) { labels = [repo, pr, list]; return { applied: true }; } }, scmName: 'github' }),
      });
      assert.equal(res.status, 'handed-off');
      assert.deepEqual(labels, ['owner/repo', '12', ['grom-generated']]);
    });
  });

  it('retries on lookup failure, succeeds on retry, fails after max', async () => {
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
    });
  });
});

describe('jobs monitor surface', () => {
  it('listJobs projects waiting/dead/handed-off monitor states', async () => {
    const { listJobs } = await import('../lib/jobs.mjs');
    async function fixture(tag, monitorPid, monitorStatus, extra = {}) {
      const bugId = `bug_jobs_${tag}_` + Date.now();
      const dir = path.join(os.homedir(), '.cache/grom/autofix', bugId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir,'job.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: 999999, status:'running', startedAt: new Date().toISOString(), logPath: path.join(dir,'log.txt') }));
      fs.writeFileSync(path.join(dir,'monitor.json'), JSON.stringify({ bugId, repo:'owner/repo', pid: monitorPid, status: monitorStatus, startedAt: new Date().toISOString(), prFound: null, handedOff: false, ...extra }));
      return { bugId, dir };
    }
    const live = await fixture('wait', process.pid, 'running');
    const dead = await fixture('dead', 999999, 'running');
    const hand = await fixture('hand', 999999, 'handed-off', { prFound: '12', handedOff: true });
    try {
      const jobs = listJobs();
      assert.equal(jobs.find(j => j.bugId === live.bugId).monitor.status, 'waiting');
      assert.equal(jobs.find(j => j.bugId === dead.bugId).monitor.status, 'dead');
      const h = jobs.find(j => j.bugId === hand.bugId);
      assert.equal(h.monitor.status, 'handed-off');
      assert.equal(h.monitor.prFound, '12');
    } finally {
      for (const f of [live, dead, hand]) try { fs.rmSync(f.dir, { recursive: true, force: true }); } catch {}
    }
  });
});
