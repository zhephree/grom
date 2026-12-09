import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { classifyWorktree, classifyJob, isAlive, isDirty, isWorktreeDir, executeClean, matchPrForBranch, mapLimit, isBranchMerged, localDefaultBranch, currentBranch, collectWorktreePlan, removeSingleWorktree, getWorktreeParent, getCachedPlan } from '../lib/clean.mjs';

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
    // hermetic: stub gh on PATH (CI runners have no gh auth for live calls).
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-fake-gh-'));
    const outFile = path.join(bin, 'out.json');
    const callsFile = path.join(bin, 'calls');
    fs.writeFileSync(outFile, JSON.stringify([{ number: 7, state: 'OPEN', headRefName: 'fix/x' }]));
    fs.writeFileSync(callsFile, '');
    fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho x >> "$GROM_CLEAN_GH_CALLS"\ncat "$GROM_CLEAN_GH_OUT"\n');
    fs.chmodSync(path.join(bin, 'gh'), 0o755);
    const prevPath = process.env.PATH;
    const prevOut = process.env.GROM_CLEAN_GH_OUT;
    const prevCalls = process.env.GROM_CLEAN_GH_CALLS;
    const calls = () => fs.readFileSync(callsFile, 'utf8').split('\n').filter(Boolean).length;
    process.env.PATH = bin + path.delimiter + prevPath;
    process.env.GROM_CLEAN_GH_OUT = outFile;
    process.env.GROM_CLEAN_GH_CALLS = callsFile;
    try {
      clearPrListCache();
      const first = await listPrsForRepo('owner/repo');
      assert.ok(first.length > 0, 'expected stubbed PRs');
      assert.equal(calls(), 1);
      const second = await listPrsForRepo('owner/repo');
      assert.deepEqual(second, first);
      assert.equal(calls(), 1, 'second call should hit cache');
      // failures cache too: point the stub at a missing file so gh exits 1.
      clearPrListCache();
      process.env.GROM_CLEAN_GH_OUT = path.join(bin, 'missing.json');
      assert.deepEqual(await listPrsForRepo('owner/repo'), []);
      assert.equal(calls(), 2);
      assert.deepEqual(await listPrsForRepo('owner/repo'), []);
      assert.equal(calls(), 2, 'failed call should hit failure cache');
    } finally {
      process.env.PATH = prevPath;
      if (prevOut === undefined) delete process.env.GROM_CLEAN_GH_OUT;
      else process.env.GROM_CLEAN_GH_OUT = prevOut;
      if (prevCalls === undefined) delete process.env.GROM_CLEAN_GH_CALLS;
      else process.env.GROM_CLEAN_GH_CALLS = prevCalls;
      clearPrListCache();
      fs.rmSync(bin, { recursive: true, force: true });
    }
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
    fs.writeFileSync(path.join(stale, 'junk.txt'), 'stale\\n');
    const res = await executeClean({ worktrees: [{ wpath: stale, bugId: 'stale123', parent: null, repo: null, isWorktree: false, decision: 'remove' }], jobs: [] });
    assert.equal(res.removedW, 1);
    assert.ok(!fs.existsSync(stale), 'genuine stale dir should be gone');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('no-pr merge evidence', () => {
  // end-to-end through collectWorktreePlan with XDG_CACHE_HOME pointed at a
  // fixture tree: merged branch promotes to remove with proof, unmerged and
  // on-default checkouts stay kept. gh has no such repo, so PR matching
  // yields nothing and the merge pass decides alone.
  it('merged promotes, unmerged promotes as stale output, on-default stays kept', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-merge-'));
    const prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = path.join(tmp, 'cache');
    try {
      const parent = path.join(tmp, 'parent');
      fs.mkdirSync(parent, { recursive: true });
      const g = (...args) => execFileAsync('git', ['-C', parent, ...args]);
      await execFileAsync('git', ['init', '-b', 'main', parent]);
      await g('config', 'user.email', 'test@test.com');
      await g('config', 'user.name', 'test');
      await g('remote', 'add', 'origin', 'https://github.com/testowner/testrepo.git');
      await g('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
      fs.writeFileSync(path.join(parent, 'f.txt'), 'hi\\n');
      await g('add', '.');
      await g('commit', '-m', 'init');
      // merged branch
      await g('checkout', '-b', 'feature-merged');
      fs.writeFileSync(path.join(parent, 'm.txt'), 'merged\\n');
      await g('add', '.');
      await g('commit', '-m', 'merged work');
      await g('checkout', '-q', 'main');
      await g('merge', '--no-ff', '-q', '-m', 'merge it', 'feature-merged');
      // unmerged branch
      await g('checkout', '-qb', 'feature-open');
      fs.writeFileSync(path.join(parent, 'o.txt'), 'open\\n');
      await g('add', '.');
      await g('commit', '-m', 'open work');
      // park the parent on a throwaway so main is free for a worktree
      await g('checkout', '-qb', 'parking');
      const base = path.join(tmp, 'cache', 'grom', 'worktrees', 'testowner__testrepo');
      const w1 = path.join(base, 'b1');
      const w2 = path.join(base, 'b2');
      const w3 = path.join(base, 'b3');
      const w4 = path.join(base, 'b4');
      const w5 = path.join(base, 'b5');
      await g('worktree', 'add', w1, 'feature-merged');
      await g('worktree', 'add', w2, 'feature-open');
      await g('worktree', 'add', w3, 'main');
      const mergedSha = (await g('rev-parse', 'feature-merged')).stdout.trim();
      const openSha = (await g('rev-parse', 'feature-open')).stdout.trim();
      await g('worktree', 'add', '--detach', w4, mergedSha);
      await g('worktree', 'add', '--detach', w5, openSha);
      const autoDir = path.join(tmp, 'cache', 'grom', 'autofix', 'b2');
      const scanDir = path.join(tmp, 'cache', 'grom', 'scan', 'testowner__testrepo');
      // no jobs anywhere: unmerged promotes as stale output
      let plan = await collectWorktreePlan();
      let byId = Object.fromEntries(plan.map((r) => [r.bugId, r]));
      assert.equal(byId.b1.decision, 'remove');
      assert.equal(byId.b1.reason, 'merged into main');
      assert.equal(byId.b2.decision, 'remove');
      assert.equal(byId.b2.reason, 'stale output (no job, no PR)');
      assert.equal(byId.b2.deleteBranch, false);
      assert.equal(byId.b3.decision, 'keep:no-pr');
      assert.equal(byId.b3.reason, 'on main (kept)');
      // detached at a merged commit promotes without branch deletion;
      // detached at an unmerged commit names itself honestly
      assert.equal(byId.b4.decision, 'remove');
      assert.equal(byId.b4.reason, 'merged into main');
      assert.ok(!byId.b4.deleteBranch, 'detached rows never opt into branch deletion');
      assert.equal(byId.b5.decision, 'keep:no-pr');
      assert.equal(byId.b5.reason, 'detached HEAD (kept)');
      // a live job protects its checkout
      fs.mkdirSync(autoDir, { recursive: true });
      fs.writeFileSync(path.join(autoDir, 'job.json'), JSON.stringify({ status: 'running', pid: process.pid }));
      plan = await collectWorktreePlan();
      byId = Object.fromEntries(plan.map((r) => [r.bugId, r]));
      assert.equal(byId.b2.decision, 'keep:no-pr');
      assert.equal(byId.b2.reason, 'job running (kept)');
      // terminal job releases it, with the branch kept as a recoverable ref
      fs.writeFileSync(path.join(autoDir, 'job.json'), JSON.stringify({ status: 'done', pid: process.pid }));
      plan = await collectWorktreePlan();
      byId = Object.fromEntries(plan.map((r) => [r.bugId, r]));
      assert.equal(byId.b2.decision, 'remove');
      assert.equal(byId.b2.reason, 'stale output (job done, no PR)');
      assert.equal(byId.b2.deleteBranch, false);
      // an active scan daemon freezes the whole repo, merged rows included
      fs.mkdirSync(scanDir, { recursive: true });
      fs.writeFileSync(path.join(scanDir, 'daemon.json'), JSON.stringify({ scan: { pid: process.pid } }));
      plan = await collectWorktreePlan();
      byId = Object.fromEntries(plan.map((r) => [r.bugId, r]));
      assert.equal(byId.b1.decision, 'keep:no-pr');
      assert.equal(byId.b2.decision, 'keep:no-pr');
      fs.rmSync(path.join(scanDir, 'daemon.json'));
    } finally {
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prevCache;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('merge probes fail closed on unknown refs', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-mergefail-'));
    try {
      const parent = await initParentRepo(tmp, 'parent');
      assert.equal(await isBranchMerged(parent, 'no-such-branch', 'main'), false);
      assert.equal(await isBranchMerged(parent, 'main', 'no-such-def'), false);
      assert.equal(await localDefaultBranch(parent), null);
      assert.equal(await currentBranch(path.join(tmp, 'nope')), null);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('localDefaultBranch falls back to remote-tracking main without origin/HEAD', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-defbranch-'));
    try {
      const parent = path.join(tmp, 'parent');
      fs.mkdirSync(parent, { recursive: true });
      await execFileAsync('git', ['init', '-b', 'main', parent]);
      await execFileAsync('git', ['-C', parent, 'config', 'user.email', 'test@test.com']);
      await execFileAsync('git', ['-C', parent, 'config', 'user.name', 'test']);
      fs.writeFileSync(path.join(parent, 'f.txt'), 'hi\\n');
      await execFileAsync('git', ['-C', parent, 'add', '.']);
      await execFileAsync('git', ['-C', parent, 'commit', '-m', 'init']);
      // no origin remote at all: symref probe fails, tracking ref carries it
      await execFileAsync('git', ['-C', parent, 'update-ref', 'refs/remotes/origin/main', 'HEAD']);
      assert.equal(await localDefaultBranch(parent), 'main');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('execute keeps the branch for abandoned rows (deleteBranch false)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-keepbranch-'));
    const parent = await initParentRepo(tmp, 'parent');
    const wpath = path.join(tmp, 'wt');
    await execFileAsync('git', ['-C', parent, 'worktree', 'add', wpath, '-b', 'fix/stalebranch1']);
    const res = await executeClean({ worktrees: [{ wpath, bugId: 'stalebranch1', parent, repo: null, isWorktree: true, decision: 'remove', branch: 'fix/stalebranch1', deleteBranch: false }], jobs: [] });
    assert.equal(res.removedW, 1);
    assert.ok(!fs.existsSync(wpath), 'worktree dir should be gone');
    const { stdout } = await execFileAsync('git', ['-C', parent, 'branch', '--list', 'fix/stalebranch1']);
    assert.ok(stdout.trim() === 'fix/stalebranch1', 'branch ref must survive as a recoverable pointer');
    await execFileAsync('git', ['-C', parent, 'branch', '-D', 'fix/stalebranch1']);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('removeSingleWorktree resolves the parent itself (no parent needed)', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-single-'));
    const parent = await initParentRepo(tmp, 'parent');
    const wpath = path.join(tmp, 'wt');
    await execFileAsync('git', ['-C', parent, 'worktree', 'add', wpath, '-b', 'fix/single123']);
    // the dashboard row handler passes only wpath+bugId — no parent, no repo
    const res = await removeSingleWorktree(wpath, { bugId: 'single123' });
    assert.equal(res.removed, true);
    assert.ok(!fs.existsSync(wpath), 'worktree dir should be gone');
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('getWorktreeParent resolves submodule worktrees to the submodule checkout', async () => {
    // superproject/.git/modules/<sub>/... admin dirs break the naive
    // common-dir prefix strip (it lands on the superproject, whose
    // `worktree remove` fails with "not a working tree").
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-submod-'));
    try {
      const sub = path.join(tmp, 'sub');
      fs.mkdirSync(sub, { recursive: true });
      await execFileAsync('git', ['init', '-b', 'main', sub]);
      await execFileAsync('git', ['-C', sub, 'config', 'user.email', 'test@test.com']);
      await execFileAsync('git', ['-C', sub, 'config', 'user.name', 'test']);
      fs.writeFileSync(path.join(sub, 's.txt'), 'sub\\n');
      await execFileAsync('git', ['-C', sub, 'add', '.']);
      await execFileAsync('git', ['-C', sub, 'commit', '-m', 'sub init']);
      const parent = path.join(tmp, 'parent');
      fs.mkdirSync(parent, { recursive: true });
      await execFileAsync('git', ['init', '-b', 'main', parent]);
      await execFileAsync('git', ['-C', parent, 'config', 'user.email', 'test@test.com']);
      await execFileAsync('git', ['-C', parent, 'config', 'user.name', 'test']);
      fs.writeFileSync(path.join(parent, 'f.txt'), 'hi\\n');
      await execFileAsync('git', ['-C', parent, 'add', '.']);
      await execFileAsync('git', ['-C', parent, 'commit', '-m', 'init']);
      await execFileAsync('git', ['-C', parent, '-c', 'protocol.file.allow=always', 'submodule', 'add', sub, 'vendored']);
      await execFileAsync('git', ['-C', parent, 'commit', '-m', 'add submodule']);
      const subCheckout = path.join(parent, 'vendored');
      const wpath = path.join(tmp, 'wt-sub');
      await execFileAsync('git', ['-C', subCheckout, 'branch', 'fix/sub1', 'main']);
      await execFileAsync('git', ['-C', subCheckout, 'worktree', 'add', wpath, 'fix/sub1']);
      // /tmp is a symlink to /private/tmp on macOS — compare real paths
      assert.equal(fs.realpathSync(await getWorktreeParent(wpath)), fs.realpathSync(subCheckout));
      // and removal through the resolved parent actually works
      const res = await removeSingleWorktree(wpath, { bugId: 'sub1' });
      assert.equal(res.removed, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('removeSingleWorktree keeps unmerged branches, deletes merged ones', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-singlebranch-'));
    const parent = path.join(tmp, 'parent');
    fs.mkdirSync(parent, { recursive: true });
    const g = (...args) => execFileAsync('git', ['-C', parent, ...args]);
    await execFileAsync('git', ['init', '-b', 'main', parent]);
    await g('config', 'user.email', 'test@test.com');
    await g('config', 'user.name', 'test');
    await g('symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main');
    fs.writeFileSync(path.join(parent, 'f.txt'), 'hi\\n');
    await g('add', '.');
    await g('commit', '-m', 'init');
    await g('checkout', '-qb', 'feature-keep');
    fs.writeFileSync(path.join(parent, 'k.txt'), 'keep\\n');
    await g('add', '.');
    await g('commit', '-m', 'unmerged');
    await g('checkout', '-q', 'main');
    await g('checkout', '-qb', 'feature-gone');
    fs.writeFileSync(path.join(parent, 'm.txt'), 'gone\\n');
    await g('add', '.');
    await g('commit', '-m', 'merged');
    await g('checkout', '-q', 'main');
    await g('merge', '--no-ff', '-q', '-m', 'merge', 'feature-gone');
    await g('checkout', '-qb', 'parking');
    const wKeep = path.join(tmp, 'wkeep');
    const wGone = path.join(tmp, 'wgone');
    await g('worktree', 'add', wKeep, 'feature-keep');
    await g('worktree', 'add', wGone, 'feature-gone');
    const r1 = await removeSingleWorktree(wKeep, { bugId: 'keep1' });
    assert.equal(r1.removed, true);
    assert.equal(r1.reason, 'branch kept (not merged)');
    assert.ok(!fs.existsSync(wKeep), 'checkout dir should be gone');
    const kept = await g('branch', '--list', 'feature-keep');
    assert.ok(kept.stdout.trim() === 'feature-keep', 'unmerged branch must survive');
    const r2 = await removeSingleWorktree(wGone, { bugId: 'gone1' });
    assert.equal(r2.removed, true);
    assert.ok(!r2.reason, 'merged branch removal names no leftover');
    const gone = await g('branch', '--list', 'feature-gone');
    assert.ok(gone.stdout.trim() === '', 'merged branch should be deleted');
    // ship flow keeps its old behavior via caller-owned evidence
    const wShip = path.join(tmp, 'wship');
    await g('checkout', '-qb', 'feature-ship');
    fs.writeFileSync(path.join(parent, 's.txt'), 'ship\\n');
    await g('add', '.');
    await g('commit', '-m', 'ship');
    await g('checkout', '-q', 'parking');
    await g('worktree', 'add', wShip, 'feature-ship');
    const r3 = await removeSingleWorktree(wShip, { bugId: 'ship1', deleteBranch: true });
    assert.equal(r3.removed, true);
    const ship = await g('branch', '--list', 'feature-ship');
    assert.ok(ship.stdout.trim() === '', 'deleteBranch:true removes the branch without merge proof');
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('getCachedPlan', () => {
  // the 15s dashboard poll must not recompute the ~25s probe: second call
  // serves the cached reference, live bypasses, expiry revalidates.
  it('caches within TTL, live bypasses, stale serves-while-revalidating', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-clean-cache-'));
    const prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = path.join(tmp, 'cache');
    try {
      const first = await getCachedPlan({ live: true });
      const cached = await getCachedPlan();
      assert.equal(cached, first, 'second call serves the cached plan');
      const fresh = await getCachedPlan({ live: true });
      assert.notEqual(fresh, first, 'live bypasses the cache');
      assert.deepEqual(fresh, first, 'same inputs recompute the same plan');
      const stale = await getCachedPlan({ ttlMs: 0 });
      assert.equal(stale, fresh, 'expired TTL serves stale while revalidating');
    } finally {
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
      else process.env.XDG_CACHE_HOME = prevCache;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
