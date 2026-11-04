import { describe, it, afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getBugSource } from '../lib/bugs/base.mjs';
import { resolveWorktreeBug, findBugHomeRepo } from '../lib/cmd/worktree.mjs';
import { getPrimaryBranch, clearPrimaryBranchCache, createWorktree, planSync } from '../lib/worktree.mjs';

const execFileAsync = promisify(execFile);

async function git(cwd, ...args) {
  await execFileAsync('git', ['-C', cwd, ...args], { timeout: 10000 });
}

// seed a bare remote with a single branch, then make a `git init + remote add + fetch`
// checkout (which typically has no origin/HEAD symbolic ref)
async function makeInitFetchLocal(defaultBranch) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-wt-'));
  const remote = path.join(tmp, 'remote.git');
  const seed = path.join(tmp, 'seed');
  const local = path.join(tmp, 'local');
  await execFileAsync('git', ['init', '--bare', '-b', defaultBranch, remote]);
  await execFileAsync('git', ['init', '-b', defaultBranch, seed]);
  await git(seed, 'config', 'user.email', 't@t.t');
  await git(seed, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(seed, 'file.txt'), 'hi\n');
  await git(seed, 'add', '.');
  await git(seed, 'commit', '-qm', 'init');
  await git(seed, 'remote', 'add', 'origin', remote);
  await git(seed, 'push', '-q', 'origin', defaultBranch);
  await execFileAsync('git', ['init', local]);
  await git(local, 'remote', 'add', 'origin', remote);
  await git(local, 'fetch', '-q', 'origin');
  try {
    await git(local, 'symbolic-ref', '--delete', 'refs/remotes/origin/HEAD');
  } catch {}
  return { tmp, remote, local };
}

const gh = getBugSource('github');
const origGetBug = gh.getBug;
const origListBugs = gh.listBugs;

afterEach(() => {
  gh.getBug = origGetBug;
  gh.listBugs = origListBugs;
});

const matched = [{ fullName: 'o/r', path: '/tmp/o-r' }];

describe('resolveWorktreeBug uses per-repo provider dispatch', () => {
  it('resolves a github bug via getBug when defaults.bugs=github', async () => {
    gh.getBug = async (repo, bugId) => {
      assert.equal(repo, 'o/r');
      return { id: bugId, repo, title: 'broken thing' };
    };
    const config = { defaults: { bugs: 'github' }, repos: {} };
    const { ownerRepo, bug } = await resolveWorktreeBug('gh-42', matched, config);
    assert.equal(ownerRepo.fullName, 'o/r');
    assert.equal(bug.id, 'gh-42');
  });

  it('honors per-repo bugs override over defaults', async () => {
    gh.getBug = async () => ({ id: 'gh-7', repo: 'o/r', title: 'seven' });
    const config = { defaults: { bugs: 'detail' }, repos: { 'o/r': { bugs: 'github' } } };
    const { ownerRepo, bug } = await resolveWorktreeBug('gh-7', matched, config);
    assert.equal(ownerRepo.fullName, 'o/r');
    assert.equal(bug.id, 'gh-7');
  });

  it('falls back to listBugs when getBug throws', async () => {
    gh.getBug = async () => { throw new Error('gh issue view failed'); };
    gh.listBugs = async () => [{ id: 'gh-9', repo: 'o/r', title: 'nine' }];
    const config = { defaults: { bugs: 'github' }, repos: {} };
    const { ownerRepo, bug } = await resolveWorktreeBug('gh-9', matched, config);
    assert.equal(ownerRepo.fullName, 'o/r');
    assert.equal(bug.id, 'gh-9');
  });

  it('returns null when no provider has the bug (no detail crash)', async () => {
    gh.getBug = async () => { throw new Error('not found'); };
    gh.listBugs = async () => [];
    const config = { defaults: { bugs: 'github' }, repos: {} };
    const { ownerRepo, bug } = await resolveWorktreeBug('gh-999', matched, config);
    assert.equal(ownerRepo, null);
    assert.equal(bug, null);
  });
});

describe('findBugHomeRepo never throws without a detail CLI', () => {
  it('returns null (not ENOENT) when detail is not on PATH', async () => {
    const savedPath = process.env.PATH;
    try {
      process.env.PATH = '';
      const home = await findBugHomeRepo('bug_does-not-exist');
      assert.equal(home, null);
    } finally {
      process.env.PATH = savedPath;
    }
  });
});

describe('getPrimaryBranch without origin/HEAD', () => {
  beforeEach(() => {
    clearPrimaryBranchCache();
  });

  it('master-only init+fetch checkout detects master', async () => {
    const { tmp, local } = await makeInitFetchLocal('master');
    try {
      // sanity: no origin/HEAD trace in this kind of checkout
      let headRef = null;
      try {
        const { stdout } = await execFileAsync('git', ['-C', local, 'symbolic-ref', 'refs/remotes/origin/HEAD']);
        headRef = stdout.trim();
      } catch {}
      assert.equal(headRef, null);
      const primary = await getPrimaryBranch(local);
      assert.equal(primary, 'master');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('main-only init+fetch checkout detects main', async () => {
    const { tmp, local } = await makeInitFetchLocal('main');
    try {
      const primary = await getPrimaryBranch(local);
      assert.equal(primary, 'main');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('no-evidence fallback is not cached', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-wt-'));
    const local = path.join(tmp, 'local');
    try {
      await execFileAsync('git', ['init', '-b', 'main', local]);
      await git(local, 'config', 'user.email', 't@t.t');
      await git(local, 'config', 'user.name', 't');
      fs.writeFileSync(path.join(local, 'f.txt'), 'x\n');
      await git(local, 'add', '.');
      await git(local, 'commit', '-qm', 'init');
      await git(local, 'remote', 'add', 'origin', 'https://example.com/o/r.git');
      // no origin/* refs at all -> falls back to main
      const first = await getPrimaryBranch(local);
      assert.equal(first, 'main');
      // simulate a later fetch populating only origin/master: second call
      // must re-probe and find master instead of returning a cached main
      const { stdout } = await execFileAsync('git', ['-C', local, 'rev-parse', 'HEAD']);
      const sha = stdout.trim();
      await git(local, 'update-ref', 'refs/remotes/origin/master', sha);
      const second = await getPrimaryBranch(local);
      assert.equal(second, 'master');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('planSync classifier still holds', () => {
    assert.equal(planSync({ ahead: 0, behind: 0, dirty: false }), 'noop');
    assert.equal(planSync({ ahead: 0, behind: 2, dirty: false }), 'ff');
    assert.equal(planSync({ ahead: 1, behind: 2, dirty: false }), 'merge');
    assert.equal(planSync({ ahead: 0, behind: 2, dirty: true }), 'skip:dirty');
  });
});

describe('createWorktree names the real cause when ref is missing', () => {
  it('throws origin/<primary> not found instead of bare invalid reference', async () => {
    clearPrimaryBranchCache();
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-wt-'));
    const repo = path.join(tmp, 'repo');
    try {
      await execFileAsync('git', ['init', '-b', 'main', repo]);
      await git(repo, 'config', 'user.email', 't@t.t');
      await git(repo, 'config', 'user.name', 't');
      fs.writeFileSync(path.join(repo, 'f.txt'), 'x\n');
      await git(repo, 'add', '.');
      await git(repo, 'commit', '-qm', 'init');
      await execFileAsync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://example.com/o/r.git']);
      await assert.rejects(
        () => createWorktree(repo, 'o/r', 'bug_missing_ref_test', { skipFetch: true }),
        /origin\/main not found/
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
