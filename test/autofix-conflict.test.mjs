import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
}

describe('conflict autofix isolation (bug_9f871119)', () => {
  let tmpCache;
  let tmpConfig;
  let prevCache;
  let prevConfig;
  let repoPath;

  before(() => {
    prevCache = process.env.XDG_CACHE_HOME;
    prevConfig = process.env.XDG_CONFIG_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-conflict-cache-'));
    tmpConfig = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-conflict-cfg-'));
    process.env.XDG_CACHE_HOME = tmpCache;
    process.env.XDG_CONFIG_HOME = tmpConfig;

    // temp repo with a feature branch + fake origin ref
    repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-conflict-repo-'));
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
    // fake origin/my-feature so worktree add --detach origin/<head> works without network
    const sha = git(repoPath, ['rev-parse', 'my-feature']).trim();
    git(repoPath, ['update-ref', 'refs/remotes/origin/my-feature', sha]);
    git(repoPath, ['update-ref', 'refs/remotes/origin/main', git(repoPath, ['rev-parse', 'main']).trim()]);

    // minimal config pointing at the temp repo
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
    const { startConflictAutofix } = await import('../lib/autofix.mjs');
    await assert.rejects(
      () => startConflictAutofix({ repo: 'testorg/testrepo', pr: '41', baseRef: 'main', headRef: undefined, conflictedFiles: [] }, { dryRun: true }),
      /missing head ref/,
    );
  });

  it('creates an isolated worktree, never the main checkout', async () => {
    const { startConflictAutofix } = await import('../lib/autofix.mjs'); git(repoPath, ['checkout', '-q', 'my-feature']);
    try {
      const res = await startConflictAutofix({ repo: 'testorg/testrepo', pr: '42', baseRef: 'main', headRef: 'my-feature', conflictedFiles: [] }, { dryRun: true });
      assert.ok(res.worktreePath); assert.notEqual(path.resolve(res.worktreePath), path.resolve(repoPath)); assert.ok(res.worktreePath.includes('pr-42')); assert.ok(fs.existsSync(res.worktreePath));
      // detached at origin/<headRef> so a branch checked out in the main checkout isn't reset/duplicated
      assert.equal(git(res.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'HEAD'); assert.equal(git(res.worktreePath, ['rev-parse', 'HEAD']).trim(), git(repoPath, ['rev-parse', 'origin/my-feature']).trim()); assert.equal(git(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD']).trim(), 'my-feature');
    } finally { git(repoPath, ['checkout', '-q', 'main']); }
  });

  it('prose-only conflicts skip the test suite', async () => {
    const { buildConflictPrompt } = await import('../lib/autofix.mjs');
    const base = { pr: '1', repoFullName: 'o/r', baseRef: 'main', headRef: 'feat', resolvedBugId: 'bug_x', worktreePath: '/tmp/wt', filesList: 'AGENTS.md', hunkSection: '' };
    const prose = buildConflictPrompt({ ...base, proseOnly: true });
    assert.match(prose, /do NOT run the test suite/);
    assert.doesNotMatch(prose, /npm test/);
    const code = buildConflictPrompt({ ...base, filesList: 'lib/a.mjs', proseOnly: false });
    assert.match(code, /npm test/);
    assert.doesNotMatch(code, /do NOT run the test suite/);
  });

  it('mixed md + code conflicts still run the suite', async () => {
    const { buildConflictPrompt } = await import('../lib/autofix.mjs');
    const prompt = buildConflictPrompt({ pr: '1', repoFullName: 'o/r', baseRef: 'main', headRef: 'feat', resolvedBugId: 'bug_x', worktreePath: '/tmp/wt', filesList: 'AGENTS.md, lib/a.mjs', hunkSection: '', proseOnly: false });
    assert.match(prompt, /npm test/);
  });

  it('buildAutofixContext slices around line, handles missing file', async () => {
    const { buildAutofixContext } = await import('../lib/autofix/context.mjs');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-ctx-'));
    try {
      const lines = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`);
      fs.writeFileSync(path.join(dir, 'f.js'), lines.join('\n'));
      const ctx = buildAutofixContext({ repoPath: dir, file: 'f.js', line: 100 });
      assert.ok(ctx.fileSlice.includes('100: line 100'));
      assert.ok(ctx.fileSlice.split('\n').length <= 101);
      const miss = buildAutofixContext({ repoPath: dir, file: 'nope.js', line: 5 });
      assert.match(miss.fileSlice, /could not read/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('selectTestCommand maps dashboard-only to node --check, shared core to full suite', async () => {
    const { selectTestCommand } = await import('../lib/autofix/test-map.mjs');
    const dash = selectTestCommand(['dashboard/js/queue.js', 'dashboard/js/bug-detail.js']);
    assert.match(dash.cmd, /node --check/);
    assert.doesNotMatch(dash.cmd, /npm test/);
    const core = selectTestCommand(['lib/server.mjs']);
    assert.equal(core.cmd, 'npm test');
    const md = selectTestCommand(['FIXES.md']);
    assert.equal(md.cmd, null);
  });

  it('tryMdResolve skips non-md, refuses main checkout', async () => {
    const { tryMdResolve } = await import('../lib/autofix/md-resolve.mjs');
    const skip = await tryMdResolve({ worktreePath: '/tmp/wt', mainCheckoutPath: '/tmp/other', conflictedFiles: ['lib/a.mjs', 'README.md'], logPath: null });
    assert.equal(skip.ok, false);
    assert.equal(skip.reason, 'non-md-present');
    await assert.rejects(
      () => tryMdResolve({ worktreePath: repoPath, mainCheckoutPath: repoPath, conflictedFiles: ['README.md'], logPath: null }),
      /refusing/,
    );
  });

  it('async claim starts at once, dedupes a duplicate, surfaces bg failure', async () => {
    const { startConflictAutofixAsync, getJob } = await import('../lib/autofix.mjs');
    const p = { repo: 'testorg/missing', pr: '99', headRef: 'f', conflictedFiles: [] };
    const a = startConflictAutofixAsync(p, {}), b = startConflictAutofixAsync(p, {});
    assert.ok(a.started && a.status === 'starting' && b.alreadyRunning && b.bugId === a.bugId);
    assert.ok(startConflictAutofixAsync({ repo: 'x', pr: '1', conflictedFiles: [] }, {}).started);
    let j; for (let i = 0; i < 100 && (j = getJob(a.bugId))?.status !== 'failed'; i++) await new Promise(r => setTimeout(r, 100));
    assert.match(j?.error || '', /no local checkout/);
  });

  it('buildConflictContext reads sides from refs on a clean worktree, skips unknown files', async () => {
    const { buildConflictContext } = await import('../lib/autofix/context.mjs');
    // repoPath is clean (no unmerged stages) — stage reads fail, ref fallback must kick in
    const { sides } = await buildConflictContext({ worktreePath: repoPath, baseRef: 'main', headRef: 'my-feature', conflictedFiles: ['a.txt'] });
    assert.equal(sides.length, 1);
    assert.match(sides[0].ours, /feature/);
    assert.match(sides[0].theirs, /hi/);
    const hollow = await buildConflictContext({ worktreePath: repoPath, baseRef: 'main', headRef: 'my-feature', conflictedFiles: ['nope-missing.txt'] });
    assert.equal(hollow.sides.length, 0);
  });

  it('reads .grom/ship.md and injects it into conflict/checks prompts', async () => {
    const [{ readRepoConventions }, { buildConflictPrompt, buildChecksPrompt, buildStaleBasePrompt }] = await Promise.all([import('../lib/autofix/context.mjs'), import('../lib/autofix.mjs')]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-conv-'));
    assert.equal(readRepoConventions(dir), '');
    fs.mkdirSync(path.join(dir, '.grom'), { recursive: true }); fs.writeFileSync(path.join(dir, '.grom/ship.md'), '  leave reviewer comments to the author\n');
    const conv = readRepoConventions(dir); assert.equal(conv, 'leave reviewer comments to the author');
    const p = { pr: '1', repoFullName: 'o/r', baseRef: 'main', headRef: 'feat', resolvedBugId: 'bug_x', worktreePath: '/tmp/wt', filesList: 'lib/a.mjs', hunkSection: '', proseOnly: false, conventions: conv };
    assert.match(buildConflictPrompt(p), /leave reviewer comments to the author/); assert.match(buildChecksPrompt({ ...p, fails: [] }), /leave reviewer comments to the author/); assert.match(buildStaleBasePrompt({ ...p, files: ['a.php'], detail: [] }), /leave reviewer comments to the author/);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
