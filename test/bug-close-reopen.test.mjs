import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeBugAndIssues, reopenBugAndIssues, formatCloseResult } from '../lib/close.mjs';
import { inferSourceFromBugId } from '../lib/bugs/base.mjs';
import { swallowBranchDeleteError } from '../lib/scm/base.mjs';

// Bug detail parity v1: close/reopen core across all 4 sources with stubbed
// providers (no detail/gh/network). opts.repo + opts.config hit the fast path
// so resolveBugAndIssues (findLocalRepos + buildOverview) never runs.
describe('close/reopen core', () => {
  let tmpCache;
  let origCache;
  let githubProvider;
  let detailProvider;
  let forgejoProvider;
  let calls;

  const cfg = {
    scanRoots: [],
    repos: {
      'o/gh': { bugs: 'github' },
      'o/det': { bugs: 'detail' },
      'o/fj': { bugs: 'forgejo' },
      'o/scan': { bugs: 'github' },
    },
    defaults: { bugs: 'github', scm: 'github' },
  };

  before(async () => {
    origCache = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-bug-core-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
    ({ githubProvider } = await import('../lib/bugs/github.mjs'));
    ({ detailProvider } = await import('../lib/bugs/detail.mjs'));
    ({ forgejoProvider } = await import('../lib/bugs/forgejo.mjs'));
    calls = [];
    githubProvider.getBug = async (repo, bugId) => ({ id: bugId, repo, title: 't' });
    githubProvider.closeBug = async (repo, bugId) => { calls.push(['close', repo, bugId]); return { closed: true }; };
    githubProvider.reopenBug = async (repo, bugId) => { calls.push(['reopen', repo, bugId]); return { reopened: true }; };
    githubProvider.commentBug = async (repo, bugId, body) => { calls.push(['comment', repo, bugId, body]); return { commented: true }; };
    detailProvider.getBug = async (bugId) => ({ id: bugId, repo: 'o/det', title: 't', linkedIssues: [] });
    detailProvider.closeBug = async (bugId, state) => { calls.push(['close', 'detail', bugId, state]); return { stdout: 'closed' }; };
    detailProvider.reopenBug = async (bugId) => { calls.push(['reopen', 'detail', bugId]); return { reopened: true }; };
    detailProvider.commentBug = async (bugId, body) => { calls.push(['comment', 'detail', bugId, body]); return { commented: true }; };
    forgejoProvider.getBug = async (repo, bugId) => ({ id: bugId, repo, title: 't' });
    forgejoProvider.closeBug = async (repo, bugId) => { calls.push(['close', repo, bugId]); return { closed: true }; };
    forgejoProvider.reopenBug = async (repo, bugId) => { calls.push(['reopen', repo, bugId]); return { reopened: true }; };
    forgejoProvider.commentBug = async (repo, bugId, body) => { calls.push(['comment', repo, bugId, body]); return { commented: true }; };
  });

  after(() => {
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    fs.rmSync(tmpCache, { recursive: true, force: true });
  });

  it('inferSourceFromBugId maps prefixes', () => {
    assert.equal(inferSourceFromBugId('gh-1', 'detail'), 'github');
    assert.equal(inferSourceFromBugId('forgejo-2', 'github'), 'forgejo');
    assert.equal(inferSourceFromBugId('scan-abc', 'github'), 'scan');
    assert.equal(inferSourceFromBugId('bug_xyz', 'github'), 'detail');
    assert.equal(inferSourceFromBugId('weird', 'github'), 'github');
  });

  it('github close posts comment before close', async () => {
    calls.length = 0;
    const r = await closeBugAndIssues('gh-5', 'resolved', { repo: 'o/gh', config: cfg, comment: 'dup of #3' });
    assert.equal(r.ok, true);
    assert.equal(r.source, 'github');
    assert.deepEqual(calls, [
      ['comment', 'o/gh', 'gh-5', 'dup of #3'],
      ['close', 'o/gh', 'gh-5'],
    ]);
  });

  it('github already-closed stays green', async () => {
    const orig = githubProvider.closeBug;
    githubProvider.closeBug = async () => { const e = new Error('already closed'); throw e; };
    try {
      const r = await closeBugAndIssues('gh-6', 'resolved', { repo: 'o/gh', config: cfg });
      assert.equal(r.ok, true);
      assert.equal(r.githubResult.alreadyClosed, true);
      const { out } = formatCloseResult(r, 'resolved');
      assert.deepEqual(out, ['GitHub: gh-6 already closed']);
    } finally {
      githubProvider.closeBug = orig;
    }
  });

  it('detail close + reopen round-trip through providers', async () => {
    calls.length = 0;
    const c = await closeBugAndIssues('bug_abc', 'dismissed', { repo: 'o/det', config: cfg, comment: 'wontfix' });
    assert.equal(c.ok, true);
    assert.equal(c.source, 'detail');
    assert.deepEqual(calls, [
      ['comment', 'detail', 'bug_abc', 'wontfix'],
      ['close', 'detail', 'bug_abc', 'dismissed'],
    ]);
    calls.length = 0;
    const r = await reopenBugAndIssues('bug_abc', { repo: 'o/det', config: cfg, comment: 'repro' });
    assert.equal(r.ok, true);
    assert.equal(r.source, 'detail');
    assert.deepEqual(calls, [
      ['comment', 'detail', 'bug_abc', 'repro'],
      ['reopen', 'detail', 'bug_abc'],
    ]);
  });

  it('detail reopen maps missing CLI to UNSUPPORTED', async () => {
    const orig = detailProvider.reopenBug;
    detailProvider.reopenBug = async () => { throw new Error("unknown command 'reopen'"); };
    try {
      await assert.rejects(reopenBugAndIssues('bug_abc', { repo: 'o/det', config: cfg }), e => e.code === 'UNSUPPORTED');
    } finally {
      detailProvider.reopenBug = orig;
    }
  });

  it('isUnknownCommandError never matches a real bug-not-found', async () => {
    const { isUnknownCommandError } = await import('../lib/bugs/detail.mjs');
    assert.equal(isUnknownCommandError('Error: Failed to reopen bug: API error: 403 Forbidden: Bug not found or access denied'), false);
    assert.equal(isUnknownCommandError("unknown command 'reopen'"), true);
    assert.equal(isUnknownCommandError("error: unrecognized subcommand 'update'"), true);
  });

  it('forgejo close + reopen go through the provider', async () => {
    calls.length = 0;
    const c = await closeBugAndIssues('forgejo-7', 'resolved', { repo: 'o/fj', config: cfg });
    assert.equal(c.ok, true);
    assert.equal(c.source, 'forgejo');
    const r = await reopenBugAndIssues('forgejo-7', { repo: 'o/fj', config: cfg });
    assert.equal(r.ok, true);
    assert.deepEqual(calls, [['close', 'o/fj', 'forgejo-7'], ['reopen', 'o/fj', 'forgejo-7']]);
  });

  it('scan close flips finding to fixed without network', async () => {
    const { readFindings, getScanPaths } = await import('../lib/scan/store.mjs');
    const id = `scan-ut-${Date.now()}`;
    const { findingsPath } = getScanPaths('o/scan');
    fs.mkdirSync(path.dirname(findingsPath), { recursive: true });
    fs.writeFileSync(findingsPath, JSON.stringify([{ id, fingerprint: 'fp', file: 'a.js', category: 'x', confidence: 'high', summary: 's', status: 'staged' }], null, 2) + '\n');
    assert.ok(readFindings('o/scan').some(f => f.id === id));
    const r = await closeBugAndIssues(id, 'resolved', { repo: 'o/scan' });
    assert.equal(r.ok, true);
    assert.equal(r.source, 'scan');
    assert.equal(readFindings('o/scan').find(f => f.id === id).status, 'fixed');
  });

  it('scan reopen flips finding back to open', async () => {
    const { updateFindingStatus, readFindings, getScanPaths } = await import('../lib/scan/store.mjs');
    const id = `scan-utr-${Date.now()}`;
    const { findingsPath: reopenPath } = getScanPaths('o/scan');
    fs.mkdirSync(path.dirname(reopenPath), { recursive: true });
    fs.writeFileSync(reopenPath, JSON.stringify([{ id, fingerprint: 'fp', file: 'a.js', category: 'x', confidence: 'high', summary: 's', status: 'fixed' }], null, 2) + '\n');
    updateFindingStatus('o/scan', id, 'fixed', { fingerprint: 'fp', file: 'a.js' });
    const r = await reopenBugAndIssues(id, { repo: 'o/scan' });
    assert.equal(r.ok, true);
    assert.equal(readFindings('o/scan').find(f => f.id === id).status, 'open');
  });

  it('deleteBranch dry-run shows the branch delete command', async () => {
    const r = await closeBugAndIssues('gh-9', 'resolved', { repo: 'o/gh', config: cfg, deleteBranch: 'fix/gh-9', dryRun: true });
    assert.equal(r.dryRun, true);
    assert.ok(r.commands.some(c => c.includes('git/refs/heads/fix/gh-9')));
  });

  it('deleteBranch dry-run uses the repo SCM (gitlab)', async () => {
    const glCfg = { ...cfg, repos: { ...cfg.repos, 'o/gl': { bugs: 'github', scm: 'gitlab' } } };
    const r = await closeBugAndIssues('gh-9', 'resolved', { repo: 'o/gl', config: glCfg, deleteBranch: 'fix/gh-9', dryRun: true });
    assert.equal(r.dryRun, true);
    assert.ok(r.commands.some(c => c.includes('glab') && c.includes('gh-9')), JSON.stringify(r.commands));
  });

  it('deleteBranch routes through the repo SCM provider', async () => {
    const { githubProvider: scmGithub } = await import('../lib/scm/github.mjs');
    const orig = scmGithub.deleteBranch;
    const seen = [];
    scmGithub.deleteBranch = async (repo, branch) => { seen.push([repo, branch]); return { deletedBranch: true }; };
    try {
      const r = await closeBugAndIssues('gh-5', 'resolved', { repo: 'o/gh', config: cfg, deleteBranch: 'fix/gh-5' });
      assert.equal(r.ok, true);
      assert.deepEqual(seen, [['o/gh', 'fix/gh-5']]);
      assert.equal(r.warning, undefined);
    } finally {
      scmGithub.deleteBranch = orig;
    }
  });

  it('deleteBranch provider warning surfaces on the result', async () => {
    const { githubProvider: scmGithub } = await import('../lib/scm/github.mjs');
    const orig = scmGithub.deleteBranch;
    scmGithub.deleteBranch = async () => ({ deletedBranch: false, warning: 'branch delete skipped: 403' });
    try {
      const r = await closeBugAndIssues('gh-5', 'resolved', { repo: 'o/gh', config: cfg, deleteBranch: 'fix/gh-5' });
      assert.equal(r.ok, true);
      assert.equal(r.warning, 'branch delete skipped: 403');
    } finally {
      scmGithub.deleteBranch = orig;
    }
  });

  it('swallowBranchDeleteError maps branch-delete noise to warning', () => {
    for (const code of ['403', '404', '422', 'protected branch', 'not found']) {
      const e = new Error(`gh api failed ${code}`);
      const r = swallowBranchDeleteError(e);
      assert.ok(r && r.warning, code);
      assert.equal(r.deletedBranch, false);
    }
    const other = new Error('totally unrelated explosion');
    assert.equal(swallowBranchDeleteError(other), null);
  });

  it('formatCloseResult surfaces branch warning', () => {
    const { out } = formatCloseResult({ bugId: 'gh-1', source: 'github', githubResult: { closed: true }, bugRepo: 'o/gh', warning: 'branch delete skipped: 404' }, 'resolved');
    assert.deepEqual(out, ['GitHub: closed gh-1 in o/gh', 'warning: branch delete skipped: 404']);
  });
});
