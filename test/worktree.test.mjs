import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getBugSource } from '../lib/bugs/base.mjs';
import { resolveWorktreeBug, findBugHomeRepo } from '../lib/cmd/worktree.mjs';
import { getPrimaryBranch, createWorktree, planSync } from '../lib/worktree.mjs';

const execFileAsync = promisify(execFile);

async function git(cwd, ...args) {
  await execFileAsync('git', ['-C', cwd, ...args], { timeout: 10000 });
}

// seed a bare remote with a single branch, then make a `git init + remote add + fetch`
// checkout (which typically has no origin/HEAD symbolic ref)
async function makeInitFetchLocal(defaultBranch) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-wt-'));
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
  it('resolves via getBug with per-repo override winning', async () => {
    gh.getBug = async (repo, bugId) => ({ id: bugId, repo, title: 't' });
    const { ownerRepo, bug } = await resolveWorktreeBug('gh-42', matched, { defaults: { bugs: 'github' }, repos: {} });
    assert.equal(bug.id, 'gh-42');
    gh.getBug = async () => ({ id: 'gh-7', repo: 'o/r', title: 'seven' });
    const over = await resolveWorktreeBug('gh-7', matched, { defaults: { bugs: 'detail' }, repos: { 'o/r': { bugs: 'github' } } });
    assert.equal(over.bug.id, 'gh-7');
  });

  it('falls back to listBugs, null when nothing found', async () => {
    gh.getBug = async () => { throw new Error('gh issue view failed'); };
    gh.listBugs = async () => [{ id: 'gh-9', repo: 'o/r', title: 'nine' }];
    const { bug } = await resolveWorktreeBug('gh-9', matched, { defaults: { bugs: 'github' }, repos: {} });
    assert.equal(bug.id, 'gh-9');
    gh.getBug = async () => { throw new Error('not found'); };
    gh.listBugs = async () => [];
    const miss = await resolveWorktreeBug('gh-999', matched, { defaults: { bugs: 'github' }, repos: {} });
    assert.equal(miss.ownerRepo, null);
    assert.equal(miss.bug, null);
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
  it('init+fetch checkout detects the seeded default', async () => {
    for (const def of ['master', 'main']) {
      const { tmp, local } = await makeInitFetchLocal(def);
      try {
        assert.equal(await getPrimaryBranch(local), def);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  });

  it('no-evidence fallback is not cached', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-wt-'));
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
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-wt-'));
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

describe('createWorktree reuses an existing fix branch', () => {
  it('resumes its worktree, then checks out the free branch', async () => {
    const { tmp, local } = await makeInitFetchLocal('main');
    const prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CACHE_HOME = tmp;
    const other = path.join(tmp, 'other-wt');
    try {
      await git(local, 'branch', 'fix/collide', 'origin/main');
      await git(local, 'worktree', 'add', other, 'fix/collide');
      const opts = { branch: 'fix/collide', startPoint: 'fix/collide', skipFetch: true };
      const hit = await createWorktree(local, 'o/r', 'collide', opts);
      assert.equal(fs.realpathSync(hit.path), fs.realpathSync(other));
      assert.equal(hit.resumed, true);
      assert.equal(hit.branch, 'fix/collide');
      await git(local, 'worktree', 'remove', other);
      const free = await createWorktree(local, 'o/r', 'collide', opts);
      assert.equal(free.reusedBranch, 'fix/collide');
      assert.equal((await execFileAsync('git', ['-C', free.path, 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim(), 'fix/collide');
    } finally {
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
