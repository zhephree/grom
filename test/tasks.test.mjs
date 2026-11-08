import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

describe('tasks store', () => {
  let tmpBase;
  let prevConfig, prevCache;

  before(() => {
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-tasks-test-'));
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

  it('createTask writes job.json + log with bulk progress totals', async () => {
    const { createTask } = await import('../lib/tasks/store.mjs');
    const { id, dir, job } = createTask('bulk-merge', { merges: [{ repo: 'o/r', pr: '1' }, { repo: 'o/r', pr: '2' }] });
    assert.ok(id);
    assert.equal(job.type, 'bulk-merge');
    assert.equal(job.status, 'queued');
    assert.deepEqual(job.progress, { total: 2, done: 0, succeeded: 0, failed: 0 });
    assert.ok(fs.existsSync(path.join(dir, 'job.json')));
    assert.ok(fs.existsSync(path.join(dir, 'log.txt')));
  });

  it('createTask rejects unknown types', async () => {
    const { createTask } = await import('../lib/tasks/store.mjs');
    assert.throws(() => createTask('bogus', {}), /unknown task type/);
  });

  it('writeTask merges progress key-wise', async () => {
    const { createTask, writeTask, getTask } = await import('../lib/tasks/store.mjs');
    const { id } = createTask('bulk-close', { items: [{ repo: 'o/r', pr: '3' }] });
    writeTask(id, { status: 'running', pid: 999999, progress: { done: 1, succeeded: 1 } });
    const t = getTask(id);
    // pid 999999 is dead → normalized to dead, but progress merge still applied
    assert.equal(t.status, 'dead');
    assert.equal(t.progress.total, 1);
    assert.equal(t.progress.done, 1);
    assert.equal(t.progress.succeeded, 1);
  });

  it('live pid stays running, dead pid normalizes to dead', async () => {
    const { createTask, writeTask, getTask } = await import('../lib/tasks/store.mjs');
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    try {
      const { id } = createTask('merge', { repo: 'o/r', pr: '9' });
      writeTask(id, { status: 'running', pid: child.pid });
      const t = getTask(id);
      assert.equal(t.status, 'running');
      assert.equal(t.pid, child.pid);
    } finally {
      try { process.kill(child.pid, 'SIGKILL'); } catch {}
    }
  });

  it('killTask cancels queued-no-pid tasks directly', async () => {
    const { createTask, killTask, getTask } = await import('../lib/tasks/store.mjs');
    const { id } = createTask('deploy', { repo: 'o/r' });
    const r = killTask(id);
    assert.equal(r.ok, true);
    assert.equal(r.killed, false);
    assert.equal(getTask(id).status, 'cancelled');
  });

  it('killTask signals a live runner pid', async () => {
    const { createTask, writeTask, killTask } = await import('../lib/tasks/store.mjs');
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    try {
      const { id } = createTask('bulk-merge', { merges: [{ repo: 'o/r', pr: '1' }] });
      writeTask(id, { status: 'running', pid: child.pid });
      const r = killTask(id);
      assert.equal(r.ok, true);
      assert.equal(r.killed, true);
      await new Promise(res => setTimeout(res, 300));
      let alive = true;
      try { process.kill(child.pid, 0); alive = true; } catch { alive = false; }
      assert.equal(alive, false);
    } finally {
      try { process.kill(child.pid, 'SIGKILL'); } catch {}
    }
  });

  it('killTask on terminal jobs returns ok without killing', async () => {
    const { createTask, writeTask, killTask } = await import('../lib/tasks/store.mjs');
    const { id } = createTask('merge', { repo: 'o/r', pr: '1' });
    writeTask(id, { status: 'done', endedAt: new Date().toISOString() });
    const r = killTask(id);
    assert.equal(r.ok, true);
    assert.equal(r.killed, false);
  });

  it('killTask on missing id returns ok:false', async () => {
    const { killTask } = await import('../lib/tasks/store.mjs');
    assert.equal(killTask('no-such-task').ok, false);
  });

  it('listTasks merges owned tasks + autofix/watch adapters, newest first', async () => {
    const { createTask, writeTask, listTasks } = await import('../lib/tasks/store.mjs');
    const cache = process.env.XDG_CACHE_HOME;
    // autofix + watch fixtures (dead pids → dead status)
    const afDir = path.join(cache, 'devflow/autofix', 'bug_test_1');
    fs.mkdirSync(afDir, { recursive: true });
    fs.writeFileSync(path.join(afDir, 'job.json'), JSON.stringify({ bugId: 'bug_test_1', repo: 'o/r', pid: 999999, status: 'running', startedAt: '2020-01-01T00:00:00Z', logPath: path.join(afDir, 'log.txt') }));
    const wDir = path.join(cache, 'devflow/watch', 'o__r__5');
    fs.mkdirSync(wDir, { recursive: true });
    fs.writeFileSync(path.join(wDir, 'job.json'), JSON.stringify({ type: 'watch', repo: 'o/r', pr: '5', pid: 999999, status: 'running', startedAt: '2021-01-01T00:00:00Z', logPath: path.join(wDir, 'log.txt') }));
    const { id } = createTask('bulk-merge', { merges: [{ repo: 'o/r', pr: '1' }] });
    writeTask(id, { startedAt: new Date().toISOString() });
    const all = listTasks();
    const mine = all.find(t => t.id === id);
    assert.ok(mine);
    assert.equal(mine.source, 'task');
    const af = all.find(t => t.id === 'bug_test_1');
    assert.ok(af);
    assert.equal(af.type, 'autofix');
    assert.equal(af.status, 'dead');
    const w = all.find(t => t.id === 'o/r#5');
    assert.ok(w);
    assert.equal(w.type, 'watch');
    // newest first — owned task (now) sorts before 2020/2021 fixtures
    assert.ok(all.indexOf(mine) < all.indexOf(w));
    assert.ok(all.indexOf(w) < all.indexOf(af));
  });

  it('pruneTasks removes only old terminal owned tasks', async () => {
    const { createTask, writeTask, pruneTasks, getTask } = await import('../lib/tasks/store.mjs');
    const old = createTask('merge', { repo: 'o/r', pr: '1' });
    writeTask(old.id, { status: 'done', endedAt: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString() });
    const fresh = createTask('merge', { repo: 'o/r', pr: '2' });
    writeTask(fresh.id, { status: 'done', endedAt: new Date().toISOString() });
    const running = createTask('merge', { repo: 'o/r', pr: '3' });
    writeTask(running.id, { status: 'queued' });
    const r = pruneTasks(7);
    assert.equal(r.removed, 1);
    assert.equal(getTask(old.id), null);
    assert.ok(getTask(fresh.id));
    assert.ok(getTask(running.id));
  });

  it('getTaskLog truncates at maxBytes with marker', async () => {
    const { createTask, appendTaskLog, getTaskLog } = await import('../lib/tasks/store.mjs');
    const { id } = createTask('deploy', { repo: 'o/r' });
    appendTaskLog(id, 'x'.repeat(5000));
    const small = getTaskLog(id, 1000);
    assert.ok(small.log.startsWith('…[truncated]'));
    assert.equal(small.log.length, '…[truncated]\n'.length + 1000);
    const full = getTaskLog(id);
    assert.ok(!full.log.startsWith('…[truncated]'));
    assert.equal(getTaskLog('no-such-task'), null);
  });

  it('jobs listJobs surfaces owned tasks with their type', async () => {
    const { createTask } = await import('../lib/tasks/store.mjs');
    const { listJobs } = await import('../lib/jobs.mjs');
    const { id } = createTask('bulk-merge', { merges: [{ repo: 'o/r', pr: '1' }] });
    const jobs = listJobs();
    const found = jobs.find(j => j.id === id);
    assert.ok(found);
    assert.equal(found.type, 'bulk-merge');
    assert.equal(found.source, 'task');
  });
});
