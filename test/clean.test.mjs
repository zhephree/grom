import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { classifyWorktree, classifyJob, isAlive, isDirty, isWorktreeDir, executeClean, matchPrForBranch, mapLimit } from '../lib/clean.mjs';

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
  it('stale dirs and clean merged/closed worktrees → remove', () => {
    assert.equal(classifyWorktree({ isWorktree: false, dirty: false, prState: null }), 'remove');
    assert.equal(classifyWorktree({ isWorktree: false, dirty: true, prState: 'OPEN' }), 'remove');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'MERGED' }), 'remove');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'CLOSED' }), 'remove');
  });
  it('dirty/open/unlinked worktrees → keep with reason', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: 'MERGED' }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: null }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'OPEN' }), 'keep:pr-open');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: null }), 'keep:no-pr');
  });
});

describe('classifyJob', () => {
  it('running/done route on pid liveness', () => {
    assert.equal(isAlive(process.pid), true);
    assert.equal(isAlive(999999), false);
    assert.equal(classifyJob({ status: 'running', pid: process.pid }), 'keep:running');
    assert.equal(classifyJob({ status: 'running', pid: 999999 }), 'remove');
    assert.equal(classifyJob({ status: 'done', pid: null }), 'remove');
  });
  it('error keeps unless forced', () => {
    assert.equal(classifyJob({ status: 'error', pid: 999999 }), 'keep:error');
    assert.equal(classifyJob({ status: 'error', pid: process.pid }), 'keep:error');
    assert.equal(classifyJob({ status: 'error', pid: 999999 }, { force: true }), 'remove');
  });
});

describe('matchPrForBranch', () => {
  it('matches exact head, rejects unknown states and empties', () => {
    const prs = [
      { headRefName: 'fix/gh-1', state: 'OPEN', number: 7 },
      { headRefName: 'fix/gh-2', state: 'MERGED', number: 8 },
    ];
    assert.deepEqual(matchPrForBranch(prs, 'fix/gh-2'), { state: 'MERGED', number: '8' });
    assert.equal(matchPrForBranch(prs, 'fix/nope').state, 'OPEN');
    assert.equal(matchPrForBranch([], 'fix/gh-1'), null);
    assert.equal(matchPrForBranch([{ headRefName: 'x', state: 'DRAFT' }], 'x'), null);
  });

  it('mapLimit preserves order under concurrency', async () => {
    const res = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      await new Promise(r => setTimeout(r, (6 - n) * 5));
      return n * 2;
    });
    assert.deepEqual(res, [2, 4, 6, 8, 10]);
  });

  it('listPrsForRepo caches hits and failures in-process', async () => {
    const { listPrsForRepo, clearPrListCache } = await import('../lib/clean.mjs');
    clearPrListCache();
    const t0 = Date.now();
    const first = await listPrsForRepo('zhephree/grom');
    const firstMs = Date.now() - t0;
    assert.ok(first.length > 0, 'expected live PRs for zhephree/grom');
    const t1 = Date.now();
    const second = await listPrsForRepo('zhephree/grom');
    assert.deepEqual(second, first);
    assert.ok(Date.now() - t1 < Math.min(1000, firstMs), 'second call should hit cache');
    clearPrListCache();
  });
});

describe('executeClean fail-closed', () => {
  it('isDirty fails closed when git status cannot run', async () => {
    assert.equal(await isDirty('/nonexistent/path/that/is/not/a/repo'), true);
  });

  it('keeps a dirty worktree marked remove — no force, no rm', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-dirty-'));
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
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-ok-'));
    const parent = await initParentRepo(tmp, 'parent');
    const wpath = path.join(tmp, 'wt');
    await execFileAsync('git', ['-C', parent, 'worktree', 'add', wpath, '-b', 'fix/testclean123']);
    const res = await executeClean({ worktrees: [{ wpath, bugId: 'testclean123', parent, repo: null, isWorktree: true, decision: 'remove' }], jobs: [] });
    assert.equal(res.removedW, 1);
    assert.ok(!fs.existsSync(wpath), 'clean worktree dir should be gone');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('isWorktreeDir fails closed: real worktree true, plain dir false, probe error true', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-probe-'));
    const parent = await initParentRepo(tmp, 'parent');
    const wpath = path.join(tmp, 'wt');
    await execFileAsync('git', ['-C', parent, 'worktree', 'add', wpath, '-b', 'fix/testprobe123']);
    assert.equal(await isWorktreeDir(wpath), true);
    const plain = path.join(tmp, 'plain');
    fs.mkdirSync(plain);
    fs.writeFileSync(path.join(plain, 'junk.txt'), 'stale\n');
    assert.equal(await isWorktreeDir(plain), false);
    // probe error that is not a definitive "not a git repository"
    // (e.g. missing path / timed-out git) must fail closed, not read as stale
    assert.equal(await isWorktreeDir(path.join(tmp, 'does-not-exist')), true);
    await execFileAsync('git', ['-C', parent, 'worktree', 'remove', wpath, '--force']);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('stale-dir plan entry pointing at a real worktree is kept (re-probe guard)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-flake-'));
    const parent = await initParentRepo(tmp, 'parent');
    const wpath = path.join(tmp, 'wt');
    await execFileAsync('git', ['-C', parent, 'worktree', 'add', wpath, '-b', 'fix/testflake123']);
    const dirtyFile = path.join(wpath, 'uncommitted.txt');
    fs.writeFileSync(dirtyFile, 'work in progress\n');
    // simulate a flaked plan-time probe: isWorktree false for a real worktree
    const res = await executeClean({ worktrees: [{ wpath, bugId: 'testflake123', parent, repo: null, isWorktree: false, decision: 'remove' }], jobs: [] });
    assert.equal(res.removedW, 0);
    assert.ok(fs.existsSync(wpath), 'misclassified worktree must survive');
    assert.equal(fs.readFileSync(dirtyFile, 'utf8'), 'work in progress\n');
    await execFileAsync('git', ['-C', parent, 'worktree', 'remove', wpath, '--force']);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('genuine stale dirs are still removed', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-stale-'));
    const stale = path.join(tmp, 'stale');
    fs.mkdirSync(stale);
    fs.writeFileSync(path.join(stale, 'junk.txt'), 'stale\n');
    const res = await executeClean({ worktrees: [{ wpath: stale, bugId: 'stale123', parent: null, repo: null, isWorktree: false, decision: 'remove' }], jobs: [] });
    assert.equal(res.removedW, 1);
    assert.ok(!fs.existsSync(stale), 'genuine stale dir should be gone');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});
