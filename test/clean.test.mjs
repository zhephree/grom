import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { classifyWorktree, classifyJob, isAlive, isDirty, executeClean } from '../lib/clean.mjs';

const execFileAsync = promisify(execFile);

async function initParentRepo(tmp, name) {
  const parent = path.join(tmp, name);
  fs.mkdirSync(parent, { recursive: true });
  await execFileAsync('git', ['init', parent]);
  await execFileAsync('git', ['-C', parent, 'config', 'user.email', 'test@test.com']);
  await execFileAsync('git', ['-C', parent, 'config', 'user.name', 'test']);
  fs.writeFileSync(path.join(parent, 'f.txt'), 'hi\n');
  await execFileAsync('git', ['-C', parent, 'add', '.']);
  await execFileAsync('git', ['-C', parent, 'commit', '-m', 'init']);
  return parent;
}

describe('classifyWorktree', () => {
  it('stale dir (not a worktree) → remove', () => {
    assert.equal(classifyWorktree({ isWorktree: false, dirty: false, prState: null }), 'remove');
    assert.equal(classifyWorktree({ isWorktree: false, dirty: true, prState: 'OPEN' }), 'remove');
  });
  it('dirty → keep:dirty even if PR merged', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: 'MERGED' }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: 'CLOSED' }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: 'OPEN' }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: null }), 'keep:dirty');
  });
  it('clean + MERGED → remove', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'MERGED' }), 'remove');
  });
  it('clean + CLOSED → remove', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'CLOSED' }), 'remove');
  });
  it('clean + OPEN → keep:pr-open', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'OPEN' }), 'keep:pr-open');
  });
  it('clean + no PR → keep:no-pr', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: null }), 'keep:no-pr');
  });
});

describe('classifyJob', () => {
  it('running with alive pid → keep:running', () => {
    assert.equal(classifyJob({ status: 'running', pid: process.pid }), 'keep:running');
  });
  it('running with dead pid → remove (pid-dead)', () => {
    assert.equal(classifyJob({ status: 'running', pid: 999999 }), 'remove');
  });
  it('done → remove', () => {
    assert.equal(classifyJob({ status: 'done', pid: 999999 }), 'remove');
    assert.equal(classifyJob({ status: 'done', pid: null }), 'remove');
  });
  it('error → keep:error by default', () => {
    assert.equal(classifyJob({ status: 'error', pid: 999999 }), 'keep:error');
    assert.equal(classifyJob({ status: 'error', pid: process.pid }), 'keep:error');
  });
  it('error with --force → remove', () => {
    assert.equal(classifyJob({ status: 'error', pid: 999999 }, { force: true }), 'remove');
  });
  it('isAlive helper', () => {
    assert.equal(isAlive(process.pid), true);
    assert.equal(isAlive(999999), false);
    assert.equal(isAlive(null), false);
    assert.equal(isAlive(undefined), false);
  });
});

describe('executeClean fail-closed', () => {
  it('isDirty fails closed when git status cannot run', async () => {
    assert.equal(await isDirty('/nonexistent/path/that/is/not/a/repo'), true);
  });

  it('keeps a dirty worktree marked remove — no force, no rm', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-clean-dirty-'));
    const parent = await initParentRepo(tmp, 'parent');
    const wpath = path.join(tmp, 'wt');
    await execFileAsync('git', ['-C', parent, 'worktree', 'add', wpath, '-b', 'fix/testdirty123']);
    const dirtyFile = path.join(wpath, 'uncommitted.txt');
    fs.writeFileSync(dirtyFile, 'work in progress\n');
    const res = await executeClean({ worktrees: [{ wpath, bugId: 'testdirty123', parent, repo: null, isWorktree: true, decision: 'remove' }], jobs: [] });
    assert.equal(res.removedW, 0);
    assert.ok(fs.existsSync(wpath), 'dirty worktree dir must survive');
    assert.equal(fs.readFileSync(dirtyFile, 'utf8'), 'work in progress\n');
    await execFileAsync('git', ['-C', parent, 'worktree', 'remove', wpath, '--force']);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('removes a clean worktree marked remove', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-clean-ok-'));
    const parent = await initParentRepo(tmp, 'parent');
    const wpath = path.join(tmp, 'wt');
    await execFileAsync('git', ['-C', parent, 'worktree', 'add', wpath, '-b', 'fix/testclean123']);
    const res = await executeClean({ worktrees: [{ wpath, bugId: 'testclean123', parent, repo: null, isWorktree: true, decision: 'remove' }], jobs: [] });
    assert.equal(res.removedW, 1);
    assert.ok(!fs.existsSync(wpath), 'clean worktree dir should be gone');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
