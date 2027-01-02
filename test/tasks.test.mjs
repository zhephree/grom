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
    tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-tasks-test-'));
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

  it('create/write tasks with progress totals, rejects unknown types', async () => {
    const { createTask, writeTask, getTask } = await import('../lib/tasks/store.mjs');
    const { id, dir, job } = createTask('bulk-merge', { merges: [{ repo: 'o/r', pr: '1' }, { repo: 'o/r', pr: '2' }] });
    assert.equal(job.status, 'queued');
    assert.deepEqual(job.progress, { total: 2, done: 0, succeeded: 0, failed: 0 });
    assert.ok(fs.existsSync(path.join(dir, 'job.json')));
    assert.throws(() => createTask('bogus', {}), /unknown task type/);
    const w = createTask('bulk-close', { items: [{ repo: 'o/r', pr: '3' }] });
    writeTask(w.id, { status: 'running', pid: 999999, progress: { done: 1, succeeded: 1 } });
    const t = getTask(w.id);
    // pid 999999 is dead → normalized to dead, but progress merge still applied
    assert.equal(t.status, 'dead');
    assert.equal(t.progress.done, 1);
  });

  it('live pid stays running until killTask signals it', async () => {
    const { createTask, writeTask, getTask, killTask } = await import('../lib/tasks/store.mjs');
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{}, 1000)'], { detached: true, stdio: 'ignore' });
    child.unref();
    try {
      const { id } = createTask('bulk-merge', { merges: [{ repo: 'o/r', pr: '1' }] });
      writeTask(id, { status: 'running', pid: child.pid });
      assert.equal(getTask(id).status, 'running');
      assert.equal(killTask(id).killed, true);
      await new Promise(res => setTimeout(res, 300));
      let alive = true;
      try { process.kill(child.pid, 0); alive = true; } catch { alive = false; }
      assert.equal(alive, false);
    } finally {
      try { process.kill(child.pid, 'SIGKILL'); } catch {}
    }
  });

  it('killTask cancels queued, spares terminal, 404s missing', async () => {
    const { createTask, writeTask, killTask, getTask } = await import('../lib/tasks/store.mjs');
    const q = createTask('deploy', { repo: 'o/r' });
    assert.equal(killTask(q.id).killed, false);
    assert.equal(getTask(q.id).status, 'cancelled');
    const done = createTask('merge', { repo: 'o/r', pr: '1' });
    writeTask(done.id, { status: 'done', endedAt: new Date().toISOString() });
    assert.equal(killTask(done.id).killed, false);
    assert.equal(killTask('no-such-task').ok, false);
  });

  it('listTasks merges owned tasks + autofix/watch adapters, newest first', async () => {
    const { createTask, writeTask, listTasks } = await import('../lib/tasks/store.mjs');
    const cache = process.env.XDG_CACHE_HOME;
    // autofix + watch fixtures (dead pids → dead status)
    const afDir = path.join(cache, 'grom/autofix', 'bug_test_1');
    fs.mkdirSync(afDir, { recursive: true });
    fs.writeFileSync(path.join(afDir, 'job.json'), JSON.stringify({ bugId: 'bug_test_1', repo: 'o/r', pid: 999999, status: 'running', startedAt: '2020-01-01T00:00:00Z', logPath: path.join(afDir, 'log.txt'), agent: { command: '/usr/local/bin/opencode', args: ['run'] } }));
    const wDir = path.join(cache, 'grom/watch', 'o__r__5');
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
    assert.equal(af.agent.name, 'opencode'); assert.equal(af.agent.role, 'autofix'); assert.equal(af.owner, undefined);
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

  it('handoff lifecycle acknowledges, resolves, and guards delete/prune', async () => {
    const { createTask, writeTask, getTask, acknowledgeTaskHandoff, resolveTaskHandoff, deleteTask, pruneTasks } = await import('../lib/tasks/store.mjs');
    const { createHandoff } = await import('../lib/tasks/handoff.mjs');
    assert.equal(createHandoff({ decision: '  ' }), null);
    const { id } = createTask('chaperone', { repo: 'o/r', pr: '7' });
    const handoff = createHandoff({ decision: 'Decide how to proceed', responder: 'amy', requestedBy: 'chaperone (opencode)' });
    writeTask(id, { status: 'waiting-human', handoff, agent: { command: 'opencode', role: 'chaperone' }, reason: 'blocked', endedAt: new Date(Date.now() - 9 * 24 * 3600 * 1000).toISOString(), progress: { total: 1, done: 0, succeeded: 0, failed: 0 } });
    assert.equal(getTask(id).agent.name, 'opencode'); assert.equal(getTask(id).owner, 'amy'); assert.equal(getTask(id).handoff.requestedBy, 'chaperone (opencode)');
    const active = createTask('deploy', { repo: 'o/r' });
    writeTask(active.id, { status: 'queued', agent: { name: 'claude', role: 'autofix', model: 'm1' } });
    assert.equal(getTask(active.id).owner, 'claude'); assert.equal(getTask(active.id).agent.model, 'm1');
    assert.equal(deleteTask(id).code, 'HANDOFF_OPEN');
    assert.equal(pruneTasks(7).removed, 0);
    const notWaiting = createTask('deploy', { repo: 'o/r' });
    assert.equal(acknowledgeTaskHandoff(notWaiting.id).code, 'NOT_WAITING');
    const ack = acknowledgeTaskHandoff(id, { by: 'geoff' });
    assert.equal(ack.ok, true); assert.equal(ack.task.handoff.state, 'acknowledged'); assert.equal(ack.task.handoff.acknowledgedBy, 'geoff');
    assert.equal(acknowledgeTaskHandoff(id, { by: 'other' }).changed, false);
    const res = resolveTaskHandoff(id, { by: 'geoff', resolution: 'handled manually' });
    assert.equal(res.task.status, 'done'); assert.equal(res.task.reason, 'handoff-resolved'); assert.equal(res.task.handoff.state, 'resolved'); assert.equal(res.task.handoff.resolution, 'handled manually');
    assert.equal(resolveTaskHandoff(id).changed, false);
    assert.equal(deleteTask(id).ok, true);
    assert.equal(acknowledgeTaskHandoff('nope').status, 404);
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


});
