import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

describe('autofix killed status survives pid-dead normalization', () => {
  it('monitor killed wins over done/pid-dead', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-af-'));
    process.env.XDG_CACHE_HOME = tmp;
    const { getAutofixJobDir } = await import('../lib/autofix.mjs');
    const dir = getAutofixJobDir('test-killed-1');
    fs.mkdirSync(dir, { recursive: true });
    // job still running with dead pid
    fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ bugId: 'test-killed-1', status: 'running', pid: 99999999, startedAt: new Date().toISOString(), logPath: path.join(dir, 'log.txt') }));
    fs.writeFileSync(path.join(dir, 'log.txt'), 'x');
    // monitor says killed/timeout
    fs.writeFileSync(path.join(dir, 'monitor.json'), JSON.stringify({ bugId: 'test-killed-1', status: 'killed', reason: 'timeout', pid: 99999998, endedAt: new Date().toISOString() }));
    const { getJob } = await import('../lib/autofix.mjs');
    const job = getJob('test-killed-1');
    assert.equal(job.status, 'killed');
    assert.equal(job.reason, 'timeout');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('autofix monitor outcome promotion (pid-dead collapse)', () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-af-promote-'));
    process.env.XDG_CACHE_HOME = tmp;
  });
  afterEach(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  });
  async function seed(bugId, { job = {}, mon = null, log = 'agent output\n' } = {}) {
    const { getAutofixJobDir, getJob } = await import('../lib/autofix.mjs');
    const dir = getAutofixJobDir(bugId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'log.txt'), log);
    fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify({ bugId, repo: 'owner/repo', pid: 99999999, status: 'running', startedAt: new Date().toISOString(), logPath: path.join(dir, 'log.txt'), ...job }));
    if (mon) fs.writeFileSync(path.join(dir, 'monitor.json'), JSON.stringify({ bugId, repo: 'owner/repo', pid: 99999998, status: 'running', startedAt: new Date().toISOString(), prFound: null, handedOff: false, ...mon }));
    return getJob(bugId);
  }

  it('promotes handed-off with the PR number', async () => {
    const job = await seed('test-promote-hand', { mon: { status: 'handed-off', pid: 99999998, prFound: '12', handedOff: true, endedAt: new Date().toISOString() } });
    assert.equal(job.status, 'done');
    assert.equal(job.reason, 'handed-off');
    assert.equal(job.pr, '12');
  });

  it('promotes no-pr, keeping already-fixed distinct', async () => {
    const plain = await seed('test-promote-nopr', { mon: { status: 'no-pr', pid: 99999998, endedAt: new Date().toISOString() } });
    assert.equal(plain.status, 'done');
    assert.equal(plain.reason, 'no-pr');
    const fixed = await seed('test-promote-fixed', { mon: { status: 'no-pr', pid: 99999998, endedAt: new Date().toISOString() }, log: 'nothing to commit, working tree clean\n' });
    assert.equal(fixed.status, 'done');
    assert.equal(fixed.reason, 'already-fixed');
  });

  it('marks lookup-failed and monitor-less crashes as failed', async () => {
    const lookup = await seed('test-promote-lookup', { mon: { status: 'lookup-failed', pid: 99999998, error: 'gh down', endedAt: new Date().toISOString() } });
    assert.equal(lookup.status, 'failed');
    assert.equal(lookup.reason, 'lookup-failed');
    const crash = await seed('test-promote-crash', {});
    assert.equal(crash.status, 'failed');
    assert.equal(crash.reason, 'pid-dead');
  });

  it('stays running while the monitor is still checking', async () => {
    const job = await seed('test-promote-pending', { mon: { status: 'running', pid: process.pid } });
    assert.equal(job.status, 'running');
  });
});
