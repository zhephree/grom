import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

describe('jobs liveness', () => {
  let tmpBase, tmpWatch, tmpAutofix;
  let origHomedir;

  before(() => {
    // Save original homedir handling by mocking os.homedir via env override
    // We will create temp cache dirs and test listJobs logic directly via fs operations
    // Simpler: test isAlive via process.kill
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-jobs-test-'));
  });

  after(() => {
    try { fs.rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  });

  it('process.kill liveness identifies dead pid', () => {
    const fakePid = 999999;
    let alive = true;
    try { process.kill(fakePid, 0); alive = true; } catch { alive = false; }
    assert.equal(alive, false);
  });

  it('listJobs marks stale job as done (pid-dead)', async () => {
    const { listJobs } = await import('../lib/jobs.mjs');
    // Create a fake watch job with dead pid in real cache (will be listed)
    const watchDir = path.join(os.homedir(), '.cache/grom/watch', '__test__jobs__999');
    fs.mkdirSync(watchDir, { recursive: true });
    const jobPath = path.join(watchDir, 'job.json');
    const logPath = path.join(watchDir, 'log.txt');
    fs.writeFileSync(logPath, 'test');
    const deadJob = {
      type: 'watch',
      repo: '__test__/jobs',
      pr: '999',
      pid: 999999,
      status: 'running',
      startedAt: new Date().toISOString(),
      logPath,
    };
    fs.writeFileSync(jobPath, JSON.stringify(deadJob));
    try {
      const jobs = listJobs();
      const found = jobs.find(j => j.repo === '__test__/jobs' && j.pr === '999');
      assert.ok(found, 'found fake job');
      assert.equal(found.status, 'done');
      assert.ok(found.reason === 'pid-dead' || found.status === 'done');
    } finally {
      try { fs.rmSync(watchDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('listJobs merges both autofix and watch dirs', async () => {
    const { listJobs } = await import('../lib/jobs.mjs');
    // create a fake autofix and a fake watch job so the test doesn't depend on real cache state
    const autofixDir = path.join(os.homedir(), '.cache/grom/autofix', '__test__autofix__777');
    const watchDir = path.join(os.homedir(), '.cache/grom/watch', '__test__autofixwatch__777');
    fs.mkdirSync(autofixDir, { recursive: true });
    fs.mkdirSync(watchDir, { recursive: true });
    const afJobPath = path.join(autofixDir, 'job.json');
    const afLogPath = path.join(autofixDir, 'log.txt');
    fs.writeFileSync(afLogPath, 'test');
    fs.writeFileSync(afJobPath, JSON.stringify({ bugId: '__test__autofix__777', repo: '__test__/autofix', pid: 999999, status: 'running', startedAt: new Date().toISOString(), logPath: afLogPath }));
    const wJobPath = path.join(watchDir, 'job.json');
    const wLogPath = path.join(watchDir, 'log.txt');
    fs.writeFileSync(wLogPath, 'test');
    fs.writeFileSync(wJobPath, JSON.stringify({ type: 'watch', repo: '__test__/watch777', pr: '777', pid: 999999, status: 'running', startedAt: new Date().toISOString(), logPath: wLogPath }));
    try {
      const jobs = listJobs();
      assert.ok(Array.isArray(jobs));
      const types = new Set(jobs.map(j => j.type));
      assert.ok(types.has('autofix'));
      assert.ok(types.has('watch'));
      const foundAf = jobs.find(j => j.bugId === '__test__autofix__777');
      assert.ok(foundAf, 'found fake autofix job');
    } finally {
      try { fs.rmSync(autofixDir, { recursive: true, force: true }); } catch {}
      try { fs.rmSync(watchDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('getJob handles repo#pr and bugId ids', async () => {
    const { getJob } = await import('../lib/jobs.mjs');
    // create watch job for getJob test
    const watchDir = path.join(os.homedir(), '.cache/grom/watch', '__test__getjob__888');
    fs.mkdirSync(watchDir, { recursive: true });
    const jobPath = path.join(watchDir, 'job.json');
    const logPath = path.join(watchDir, 'log.txt');
    fs.writeFileSync(logPath, 'log');
    const job = { type: 'watch', repo: '__test__/getjob', pr: '888', pid: 999999, status: 'running', startedAt: new Date().toISOString(), logPath };
    fs.writeFileSync(jobPath, JSON.stringify(job));
    try {
      const fetched = getJob('__test__/getjob#888');
      assert.ok(fetched);
      assert.equal(fetched.pr, '888');
      assert.equal(fetched.status, 'done'); // normalized dead pid
    } finally {
      try { fs.rmSync(watchDir, { recursive: true, force: true }); } catch {}
    }
  });

  it('getJob resolves autofix jobs across bare/keyed/qualified id forms', async () => {
    // isolated cache so fixtures never touch the real ~/.cache
    const tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-jobs-xform-'));
    const prev = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = tmpCache;
    try {
      const { getJob, getJobLog } = await import('../lib/jobs.mjs');
      const { getJob: getAutofixJob, killJob, getJobWithLog } = await import('../lib/autofix.mjs');
      const mkJob = (dirName, bugId) => {
        const dir = path.join(tmpCache, 'grom/autofix', dirName);
        fs.mkdirSync(dir, { recursive: true });
        const logPath = path.join(dir, 'log.txt');
        fs.writeFileSync(logPath, 'log');
        fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ bugId, pid: 999999, status: 'done', startedAt: new Date().toISOString(), logPath }));
      };
      mkJob('gh-12', 'gh-12');
      mkJob('GROM-gh-99', 'GROM-gh-99'); // legacy pre-normalization keyed dir
      for (const id of ['gh-12', 'GROM-gh-12', 'owner/repo#gh-12']) {
        assert.ok(getJob(id), `jobs getJob(${id})`);
        assert.ok(getAutofixJob(id), `autofix getJob(${id})`);
        assert.ok(getJobWithLog(id), `autofix getJobWithLog(${id})`);
        assert.ok(getJobLog(id), `jobs getJobLog(${id})`);
      }
      for (const id of ['gh-99', 'GROM-gh-99', 'owner/repo#gh-99']) {
        assert.ok(getJob(id), `jobs getJob(${id}) legacy`);
        assert.ok(getAutofixJob(id), `autofix getJob(${id}) legacy`);
      }
      const killed = killJob('GROM-gh-12', { reason: 'test' });
      assert.equal(killed.ok, true);
    } finally {
      if (prev === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prev;
      try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
    }
  });
});
