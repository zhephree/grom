import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { getBugSource } from '../lib/bugs/base.mjs';
import { resolveWorktreeBug, findBugHomeRepo } from '../lib/cmd/worktree.mjs';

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
