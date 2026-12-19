import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

describe('checks autofix isolation', () => {
  let tmpCache;
  let tmpConfig;
  let prevCache;
  let prevConfig;
  let repoPath;

  before(() => {
    prevCache = process.env.XDG_CACHE_HOME;
    prevConfig = process.env.XDG_CONFIG_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-checks-cache-'));
    tmpConfig = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-checks-cfg-'));
    process.env.XDG_CACHE_HOME = tmpCache;
    process.env.XDG_CONFIG_HOME = tmpConfig;

    repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-checks-repo-'));
    git(repoPath, ['init', '-q', '-b', 'main']);
    git(repoPath, ['config', 'user.email', 't@t.t']);
    git(repoPath, ['config', 'user.name', 't']);
    fs.writeFileSync(path.join(repoPath, 'a.txt'), 'hi\n');
    git(repoPath, ['add', '.']);
    git(repoPath, ['commit', '-qm', 'init']);
    git(repoPath, ['checkout', '-qb', 'my-feature']);
    fs.writeFileSync(path.join(repoPath, 'a.txt'), 'hi feature\n');
    git(repoPath, ['commit', '-qam', 'feature']);
    git(repoPath, ['checkout', '-q', 'main']);
    const sha = git(repoPath, ['rev-parse', 'my-feature']).trim();
    git(repoPath, ['update-ref', 'refs/remotes/origin/my-feature', sha]);
    git(repoPath, ['update-ref', 'refs/remotes/origin/main', git(repoPath, ['rev-parse', 'main']).trim()]);

    const cfg = {
      scanRoots: [],
      hosts: {},
      serve: { host: '127.0.0.1', port: 4747, token: null },
      auth: { mode: 'token' },
      notify: 'auto',
      repos: { 'testorg/testrepo': { path: repoPath } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
      scan: { enabled: false },
    };
    fs.mkdirSync(path.join(tmpConfig, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(tmpConfig, 'grom/config.json'), JSON.stringify(cfg));
  });

  after(() => {
    if (prevCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = prevCache;
    if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevConfig;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tmpConfig, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(repoPath, { recursive: true, force: true }); } catch {}
  });

  it('missing headRef throws instead of falling back to main checkout', async () => {
    const { startChecksAutofix } = await import('../lib/autofix.mjs');
    await assert.rejects(
      () => startChecksAutofix({ repo: 'testorg/testrepo', pr: '41', baseRef: 'main', headRef: undefined, failingChecks: [] }, { dryRun: true }),
      /missing head ref/,
    );
  });

  it('creates an isolated worktree, never the main checkout', async () => {
    const { startChecksAutofix } = await import('../lib/autofix.mjs'); git(repoPath, ['checkout', '-q', 'my-feature']);
    try {
      const res = await startChecksAutofix({ repo: 'testorg/testrepo', pr: '42', baseRef: 'main', headRef: 'my-feature', failingChecks: [{ name: 'ci / tests', conclusion: 'FAILURE' }] }, { dryRun: true });
      assert.ok(res.worktreePath); assert.notEqual(path.resolve(res.worktreePath), path.resolve(repoPath)); assert.ok(res.worktreePath.includes('pr-42')); assert.ok(fs.existsSync(res.worktreePath));
      assert.equal(git(res.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'HEAD'); assert.equal(git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'my-feature'); assert.equal(res.failingChecks.length, 1);
    } finally { git(repoPath, ['checkout', '-q', 'main']); }
  });
});
