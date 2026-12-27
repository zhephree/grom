import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { getMonitorPath, spawnMonitor, runMonitor, prCreateInstructions } from '../lib/autofix.mjs';
import { GithubScm } from '../lib/scm/github.mjs';
import { GitlabScm } from '../lib/scm/gitlab.mjs';
import { ForgejoScm } from '../lib/scm/forgejo.mjs';
import { BitbucketScm } from '../lib/scm/bitbucket.mjs';

const scmWithPrs = (listPRs, extra = {}) => async () => ({ scmName: 'github', provider: { listPRs, ...extra } });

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
        resolveScmForRepo: scmWithPrs(async () => [{ number: 12, headRefName: `fix/${bugId}` }]),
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
        resolveScmForRepo: scmWithPrs(async () => []),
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
        resolveScmForRepo: scmWithPrs(async () => [{ number: 12, headRefName: `fix/${bugId}` }], {
          async addPrLabels(repo, pr, list) { labels = [repo, pr, list]; return { applied: true }; }
        }),
        spawnWatchFn: async () => {},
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
        resolveScmForRepo: scmWithPrs(async () => {
          calls++;
          if (calls === 1) throw new Error('transient');
          return [{ number: 99, headRefName: `fix/${bugId}` }];
        }),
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
        resolveScmForRepo: scmWithPrs(async () => { calls++; throw new Error('provider down'); }),
        spawnWatchFn: async () => {}
      });
      assert.equal(res.status, 'lookup-failed');
      assert.equal(calls, 3);
    });
  });

  it('finds the fix PR through github, gitlab, forgejo, and bitbucket providers', async () => {
    const ok = (stdout) => async () => ({ stdout });
    const cases = [
      ['github', new GithubScm({}), { execFn: ok(JSON.stringify([{ number: 31, headRefName: 'fix/bug_parity_github', state: 'OPEN', title: 't', body: '', statusCheckRollup: [] }])) }],
      ['gitlab', new GitlabScm({}), { execFn: ok(JSON.stringify([{ iid: 32, source_branch: 'fix/bug_parity_gitlab', title: 't', state: 'opened', description: '' }])) }],
      ['forgejo', new ForgejoScm({}), { fetchFn: async () => ({ ok: true, status: 200, statusText: 'OK', json: async () => [{ number: 33, title: 't', head: { ref: 'fix/bug_parity_forgejo' }, base: { ref: 'main' }, state: 'open' }] }), host: 'forgejo.test', config: { hosts: { 'forgejo.test': 'forgejo' }, repos: {} } }],
      ['bitbucket', new BitbucketScm({}), { execFn: ok(JSON.stringify({ values: [{ id: 34, title: 't', source: { branch: { name: 'fix/bug_parity_bitbucket' } }, destination: { branch: { name: 'main' } }, state: 'OPEN' }] })) }],
    ];
    for (const [name, real, inject] of cases) {
      const bugId = `bug_parity_${name}`;
      const dir = path.join(os.homedir(), '.cache/grom/autofix', bugId);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'log.txt'), 'start\n');
      try {
        const res = await runMonitor(bugId, 'o/r', 999999, {
          pollIntervalMs: 10, retryDelayMs: 10, testMode: true,
          spawnWatchFn: async () => {},
          resolveScmForRepo: async () => ({ scmName: name, provider: { listPRs: (repo, o) => real.listPRs(repo, { ...o, ...inject }) } }),
        });
        assert.equal(res.status, 'handed-off', name);
        assert.equal(res.pr, String(cases.findIndex(c => c[0] === name) + 31), name);
      } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
    }
  });

  it('builds SCM-native PR creation instructions', () => {
    assert.match(prCreateInstructions('gitlab', 'o/r', 'b1'), /glab mr create/);
    assert.match(prCreateInstructions('bitbucket', 'o/r', 'b1'), /bkt pr create/);
    assert.match(prCreateInstructions('forgejo', 'o/r', 'b1'), /Forgejo/);
    assert.match(prCreateInstructions('github', 'o/r', 'b1'), /gh pr create/);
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
