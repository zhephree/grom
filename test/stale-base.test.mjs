import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { initRepo, writeConfig, cleanup } from './helpers/repo.mjs';

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function tryGit(cwd, args) {
  try { return git(cwd, args); } catch { return ''; }
}

const VIEW = {
  state: 'OPEN', isDraft: false, reviewDecision: null, mergeable: 'MERGEABLE',
  statusCheckRollup: [], headRefName: 'feature', baseRefName: 'main', body: '',
};

describe('stale-base guard', () => {
  let tmpDir;
  let repoPath;

  // 504comedy #756, rebuilt: a branch is rebased onto newer main, the rebase
  // conflicts, and the resolution takes the whole pre-fix file. The PR looks
  // green because the tests were reverted along with the code they cover.
  before(() => {
    ({ tmpDir, repoPath } = initRepo());
    fs.writeFileSync(path.join(repoPath, 'a.php'), 'a1\na2\na3\n');
    fs.writeFileSync(path.join(repoPath, 'b.php'), 'b1\nb2\nb3\n');
    git(repoPath, ['add', '.']);
    git(repoPath, ['commit', '-qm', 'base files']);
    const fork = git(repoPath, ['rev-parse', 'HEAD']).trim();
    git(repoPath, ['push', '-q', 'origin', 'main']);

    git(repoPath, ['checkout', '-qb', 'feature']);
    fs.writeFileSync(path.join(repoPath, 'a.php'), 'a1 BRANCH\na2\na3\n');
    fs.writeFileSync(path.join(repoPath, 'c.php'), 'intended change\n');
    git(repoPath, ['add', '.']);
    git(repoPath, ['commit', '-qm', 'feature: change a.php, add c.php']);
    git(repoPath, ['push', '-q', 'origin', 'feature']);

    git(repoPath, ['checkout', '-q', 'main']);
    fs.writeFileSync(path.join(repoPath, 'a.php'), 'a1 MAIN-FIX\na2\na3\n');
    git(repoPath, ['commit', '-qam', 'fix: keep the db fix in a.php']);
    fs.writeFileSync(path.join(repoPath, 'b.php'), 'b1\nb2 MAIN-FIX\nb3\n');
    git(repoPath, ['commit', '-qam', 'fix: keep b.php change']);
    git(repoPath, ['push', '-q', 'origin', 'main']);

    git(repoPath, ['checkout', '-q', 'feature']);
    tryGit(repoPath, ['rebase', 'main']);
    fs.writeFileSync(path.join(repoPath, 'a.php'), git(repoPath, ['show', `${fork}:a.php`]));
    git(repoPath, ['add', 'a.php']);
    git(repoPath, ['-c', 'core.editor=true', 'rebase', '--continue']);
    git(repoPath, ['push', '-q', '--force', 'origin', 'feature']);
    // a lagging remote-tracking ref must not hide the revert: the guard fetches
    git(repoPath, ['update-ref', 'refs/remotes/origin/feature', git(repoPath, ['rev-parse', 'main']).trim()]);
  });

  after(() => cleanup(tmpDir));

  it('rejects a rebased conflict resolution that restored the pre-fix file', async () => {
    const { findStaleBaseReverts, formatStaleBaseMessage, staleBaseGate } = await import('../lib/git/stale-base.mjs');
    const res = await findStaleBaseReverts({ repoPath, base: 'main', head: 'feature' });
    assert.equal(res.ok, false);
    assert.deepEqual(res.flagged.map(f => f.file), ['a.php']);
    assert.deepEqual(res.flagged[0].discarded.commits.map(c => c.subject), ['fix: keep the db fix in a.php']);

    const msg = formatStaleBaseMessage({ repo: 'o/r', pr: 756, base: 'main', flagged: res.flagged });
    assert.match(msg, /a\.php/);
    assert.match(msg, /fix: keep the db fix in a\.php/);
    assert.doesNotMatch(msg, /c\.php/);

    // the resolution path refuses before pushing
    const resolve = await staleBaseGate({ repo: 'o/r', pr: 756, base: 'main', baseLabel: 'origin/main', head: 'HEAD', repoPath, mode: 'resolve', fetch: false });
    assert.equal(resolve.code, 'STALE_BASE');
    assert.match(resolve.error, /not pushing/);

    // the repair agent gets the same facts: which files, which commits, and the
    // one command that restores the target's side
    const { buildStaleBasePrompt } = await import('../lib/autofix.mjs');
    const prompt = buildStaleBasePrompt({ pr: 756, repoFullName: 'o/r', baseRef: 'main', headRef: 'feature', resolvedBugId: 'x', worktreePath: '/tmp/wt', files: ['a.php'], detail: res.flagged });
    assert.match(prompt, /git checkout origin\/main -- a\.php/);
    assert.match(prompt, /fix: keep the db fix in a\.php/);
    assert.match(prompt, /force-with-lease/);
    assert.match(prompt, /Do not merge/);

    // no checkout: skipped, never blocked
    const none = await staleBaseGate({ repo: 'nobody/nope', pr: 1, base: 'main', head: 'feat', config: { repos: {} } });
    assert.equal(none.ok, true);
    assert.equal(none.skipped, 'no-checkout');
  });

  it('refuses the merge, needs a written reason to force, and lets force override it', async () => {
    const { attemptSingleMerge } = await import('../lib/tasks/handlers/merge.mjs');
    writeConfig(tmpDir);
    let merged = 0;
    const provider = {
      name: 'github',
      getPR: async () => VIEW,
      mergePR: async () => { merged += 1; return { stdout: 'merged' }; },
    };
    const blocked = await attemptSingleMerge({ repo: 'o/r', pr: 756 }, { provider });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.code, 'STALE_BASE');
    assert.deepEqual(blocked.staleBase.files, ['a.php']);
    assert.deepEqual(blocked.staleBase.detail[0].discarded.commits.map(c => c.subject), ['fix: keep the db fix in a.php']);
    assert.match(blocked.error, /fix: keep the db fix in a\.php/);
    assert.equal(merged, 0);
    const { mergeFailureItem } = await import('../lib/tasks/handlers/merge.mjs');
    const fi = mergeFailureItem(blocked, 'o/r', 756);
    assert.equal(fi.status, 'failed'); assert.equal(fi.code, 'STALE_BASE'); assert.equal(fi.retryable, false); assert.deepEqual(fi.staleBase.files, ['a.php']);

    // force alone is not the override — dropping landed commits needs a reason
    const noReason = await attemptSingleMerge({ repo: 'o/r', pr: 756, force: true }, { provider });
    assert.equal(noReason.ok, false);
    assert.equal(noReason.code, 'STALE_BASE_REASON_REQUIRED');
    assert.match(noReason.error, /at least 10 characters/);
    assert.equal(merged, 0);

    const forced = await attemptSingleMerge({ repo: 'o/r', pr: 756, force: true, staleBaseReason: 'deliberate revert, tracked in #812' }, { provider });
    assert.equal(forced.ok, true);
    assert.equal(forced.staleBaseOverride.reason, 'deliberate revert, tracked in #812');
    assert.equal(merged, 1);
  });

  it('does not flag a branch that simply has not caught up with the target', async () => {
    const { findStaleBaseReverts } = await import('../lib/git/stale-base.mjs');

    // the branch never touched a.php, so the 3-way merge keeps main's version —
    // flagging this would block every ordinary PR whose base moved.
    const { repoPath: mini, tmpDir: miniTmp } = initRepo();
    try {
      fs.writeFileSync(path.join(mini, 'a.php'), 'old\n');
      git(mini, ['add', '.']);
      git(mini, ['commit', '-qm', 'base']);
      git(mini, ['checkout', '-qb', 'feature']);
      fs.writeFileSync(path.join(mini, 'c.php'), 'intended\n');
      git(mini, ['add', '.']);
      git(mini, ['commit', '-qm', 'feature']);
      git(mini, ['checkout', '-q', 'main']);
      fs.writeFileSync(path.join(mini, 'a.php'), 'fixed\n');
      git(mini, ['commit', '-qam', 'fix: a.php']);
      git(mini, ['push', '-q', 'origin', 'main', 'feature']);
      const behind = await findStaleBaseReverts({ repoPath: mini, base: 'main', head: 'feature' });
      assert.equal(behind.ok, true);
      assert.deepEqual(behind.flagged, []);

      // and a branch rebased properly onto the fix passes too
      git(mini, ['checkout', '-q', 'feature']);
      git(mini, ['rebase', '-q', 'main']);
      git(mini, ['push', '-q', '--force', 'origin', 'feature']);
      const healthy = await findStaleBaseReverts({ repoPath: mini, base: 'main', head: 'feature' });
      assert.equal(healthy.ok, true);
      assert.deepEqual(healthy.flagged, []);
    } finally {
      cleanup(miniTmp);
    }
  });
});
