import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { initRepo, writeConfig, cleanup } from './helpers/repo.mjs';

// CLI paths — dry-run never execs; create runs against a temp checkout with a stubbed provider.
describe('cmd pr', () => {
  let tmpDir;
  let repoPath;
  let githubProvider;
  let origCreate;
  let origListPRs;
  let origConfig;
  let origCache;
  let logs;
  const realLog = console.log;
  const realErr = console.error;

  before(async () => {
    origConfig = process.env.XDG_CONFIG_HOME;
    origCache = process.env.XDG_CACHE_HOME;
    ({ tmpDir, repoPath } = initRepo({ branches: ['main', 'feat-a'] }));
    execFileSync('git', ['-C', repoPath, 'checkout', '-b', 'feat-local']);
    fs.writeFileSync(path.join(repoPath, 'local.txt'), 'local\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'local only']);
    execFileSync('git', ['-C', repoPath, 'checkout', 'feat-a']);
    writeConfig(tmpDir);
    ({ githubProvider } = await import('../lib/scm/github.mjs'));
    origCreate = githubProvider.createPR;
    origListPRs = githubProvider.listPRs;
    githubProvider.listPRs = async () => [];
    githubProvider.createPR = async (repo, { head, base, title, draft }, opts = {}) => opts.dryRun
      ? { dryRun: true, cmd: `gh pr create --repo ${repo} --head ${head} --base ${base} --title ${title}${draft ? ' --draft' : ''}` }
      : { number: 12, url: `https://github.com/${repo}/pull/12`, title, headRefName: head, baseRefName: base, isDraft: !!draft };
    logs = [];
    console.log = (...a) => logs.push(a.join(' '));
    console.error = (...a) => logs.push(a.join(' '));
  });

  after(() => {
    console.log = realLog;
    console.error = realErr;
    if (origCreate) githubProvider.createPR = origCreate; else delete githubProvider.createPR;
    githubProvider.listPRs = origListPRs;
    if (origConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = origConfig;
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = origCache;
    cleanup(tmpDir);
  });

  it('dry-run prints the provider command', async () => {
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    for (const [sub, repo, pr, flags, expect] of [
      ['close', 'o/r', '7', { dryRun: true, yes: false, body: 'nope', deleteBranch: true }, ['gh pr close 7', 'o/r']],
      ['close', 'o/r:123', undefined, { dryRun: true, yes: false, body: '' }, 'gh pr close 123'],
      ['close', 'o/r', '7', { dryRun: true, yes: false, body: '', closeIssue: true }, ['linked issue', 'resolved']],
      ['reopen', 'o/r', '7', { dryRun: true, yes: false, body: '' }, 'gh pr reopen 7'],
      ['review', 'o/r', '5', { dryRun: true, yes: false, body: 'fix this', reviewEvent: 'REQUEST_CHANGES' }, ['--request-changes', 'fix this']],
    ]) {
      logs.length = 0;
      await cmdPr(sub, repo, pr, flags, flags.closeIssue ? 'resolved' : 'dismissed');
      const need = Array.isArray(expect) ? expect : [expect];
      assert.ok(logs.some(l => need.every(s => l.includes(s))), `${sub}: got: ${logs.join('\n')}`);
    }
  });

  it('parseArgs accepts pr flags', async () => {
    const { parseArgs } = await import('../lib/cmd/shared.mjs');
    const { flags, positionals, closeState } = parseArgs(['node', 'grom', 'pr', 'review', 'o/r', '5', '--request-changes', '-m', 'fix this', '--dry-run']);
    assert.deepEqual(positionals.slice(0, 4), ['pr', 'review', 'o/r', '5']);
    assert.deepEqual([flags.reviewEvent, flags.body, flags.dryRun], ['REQUEST_CHANGES', 'fix this', true]);
    const c = parseArgs(['node', 'grom', 'pr', 'close', 'o/r', '7', '--close-issue', '--close-state', 'resolved']);
    assert.deepEqual([c.flags.closeIssue, c.closeState], [true, 'resolved']);
    const cr = parseArgs(['node', 'grom', 'pr', 'create', 'o/r', '--title', 'hi', '--head', 'feat', '--base', 'main', '--draft', '--push']);
    assert.deepEqual([cr.flags.title, cr.flags.head, cr.flags.base, cr.flags.draft, cr.flags.push], ['hi', 'feat', 'main', true, true]);
  });

  it('parseArgs --delete-branch never swallows flags or positionals', async () => {
    const { parseArgs } = await import('../lib/cmd/shared.mjs');
    // pr close documents a boolean --delete-branch: -y/-m after it must survive
    let r = parseArgs(['node', 'grom', 'pr', 'close', 'o/r', '7', '--delete-branch', '-y']);
    assert.deepEqual([r.flags.deleteBranch, r.flags.yes, r.positionals], [true, true, ['pr', 'close', 'o/r', '7']]);
    r = parseArgs(['node', 'grom', 'pr', 'close', 'o/r', '7', '--dry-run', '--delete-branch', '-m', 'work done']);
    assert.deepEqual([r.flags.deleteBranch, r.flags.body, r.positionals], [true, 'work done', ['pr', 'close', 'o/r', '7']]);
    r = parseArgs(['node', 'grom', 'pr', 'close', '--delete-branch', 'o/r', '7']);
    assert.deepEqual([r.flags.deleteBranch, r.positionals], [true, ['pr', 'close', 'o/r', '7']]);
    // bug close keeps the documented optional branch value, but not flags
    r = parseArgs(['node', 'grom', 'bug', 'close', 'gh-1', '--delete-branch', '-y']);
    assert.deepEqual([r.flags.deleteBranch, r.flags.yes], [true, true]);
    r = parseArgs(['node', 'grom', 'bug', 'close', 'gh-1', '--delete-branch', 'fix/foo-bar']);
    assert.deepEqual([r.flags.deleteBranch, r.positionals], ['fix/foo-bar', ['bug', 'close', 'gh-1']]);
  });

  it('creates a PR for the checked-out branch with --yes', async () => {
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    logs.length = 0;
    await cmdPr('create', 'o/r', undefined, { title: 'feat a', yes: true });
    assert.ok(logs.some(l => l.includes('PR #12: created') && l.includes('/pull/12')), logs.join('\n'));
  });

  it('dry-run shows the push then the create for an unpushed head', async () => {
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    logs.length = 0;
    await cmdPr('create', 'o/r', undefined, { title: 't', head: 'feat-local', base: 'main', push: true, draft: true, dryRun: true });
    assert.ok(logs.some(l => l.includes('git push origin feat-local')), logs.join('\n'));
    assert.ok(logs.some(l => l.includes('gh pr create') && l.includes('--head feat-local') && l.includes('--draft')), logs.join('\n'));
  });

  it('rejects an unpushed head without --push and hints at it', async () => {
    const { cmdPr } = await import('../lib/cmd/pr.mjs');
    await assert.rejects(() => cmdPr('create', 'o/r', undefined, { title: 't', head: 'feat-local', base: 'main', dryRun: true }), (e) => e.code === 'BRANCH_NOT_FOUND' && /--push/.test(e.message));
  });
});
