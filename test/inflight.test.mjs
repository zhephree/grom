import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { collectSignals, partitionQueue } from '../lib/inflight.mjs';

describe('partitionQueue', () => {
  it('empty signals passthrough (queue unchanged)', () => {
    const bugs = [{ id: 'bug_1', repo: 'a/b' }, { id: 'bug_2', repo: 'a/b' }];
    const signals = { prOpen: new Map(), prMerged: new Map(), worktrees: new Set(), autofix: new Set() };
    const { actionable, skipped } = partitionQueue(bugs, signals);
    assert.equal(actionable.length, 2);
    assert.equal(skipped.length, 0);
    assert.deepEqual(actionable, bugs);
  });

  it('each reason - PR open', () => {
    const bugs = [{ id: 'bug_a', repo: 'org/repo' }];
    const signals = { prOpen: new Map([['bug_a', { number: 12, repo: 'org/repo', state: 'OPEN' }]]), prMerged: new Map(), worktrees: new Set(), autofix: new Set() };
    const { actionable, skipped } = partitionQueue(bugs, signals);
    assert.equal(actionable.length, 0);
    assert.equal(skipped[0].reason, 'PR #12 open');
    assert.equal(skipped[0].id, 'bug_a');
    assert.ok(skipped[0].pr);
  });

  it('worktree exists', () => {
    const bugs = [{ id: 'bug_b', repo: 'org/repo' }];
    const signals = { prOpen: new Map(), prMerged: new Map(), worktrees: new Set(['bug_b']), autofix: new Set() };
    const { skipped } = partitionQueue(bugs, signals);
    assert.equal(skipped[0].reason, 'worktree exists');
  });

  it('autofix running', () => {
    const bugs = [{ id: 'bug_c', repo: 'org/repo' }];
    const signals = { prOpen: new Map(), prMerged: new Map(), worktrees: new Set(), autofix: new Set(['bug_c']) };
    const { skipped } = partitionQueue(bugs, signals);
    assert.equal(skipped[0].reason, 'autofix running');
  });

  it('merged PR skip with ship hint', () => {
    const bugs = [{ id: 'bug_d', repo: 'zhephree/repo' }];
    const signals = { prOpen: new Map(), prMerged: new Map([['bug_d', { number: 15, repo: 'zhephree/repo', state: 'MERGED' }]]), worktrees: new Set(), autofix: new Set() };
    const { skipped } = partitionQueue(bugs, signals);
    assert.ok(skipped[0].reason.includes('PR #15 merged'));
    assert.ok(skipped[0].reason.includes('devflow ship zhephree/repo 15'));
  });

  it('all skipped -> actionable empty', () => {
    const bugs = [{ id: 'bug_a', repo: 'org/repo' }, { id: 'bug_b', repo: 'org/repo' }];
    const signals = { prOpen: new Map([['bug_a', { number: 1, repo: 'org/repo', state: 'OPEN' }]]), prMerged: new Map([['bug_b', { number: 2, repo: 'org/repo', state: 'MERGED' }]]), worktrees: new Set(), autofix: new Set() };
    const { actionable, skipped } = partitionQueue(bugs, signals);
    assert.equal(actionable.length, 0);
    assert.equal(skipped.length, 2);
  });

  it('never mutates input order (already sorted)', () => {
    const bugs = [{ id: 'bug_1', repo: 'a/b' }, { id: 'bug_2', repo: 'a/b' }, { id: 'bug_3', repo: 'a/b' }];
    const copy = [...bugs];
    const signals = { prOpen: new Map(), prMerged: new Map(), worktrees: new Set(), autofix: new Set() };
    partitionQueue(bugs, signals);
    assert.deepEqual(bugs, copy);
  });
});

describe('collectSignals', () => {
  it('stale worktree dir ignored, live PID counted', async () => {
    const tmpWT = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-test-'));
    const tmpAF = fs.mkdtempSync(path.join(os.tmpdir(), 'af-test-'));
    try {
      const valid = path.join(tmpWT, 'org__repo', 'bug_valid');
      fs.mkdirSync(valid, { recursive: true });
      fs.writeFileSync(path.join(valid, '.git'), 'gitdir: /tmp/foo');
      const stale = path.join(tmpWT, 'org__repo', 'bug_stale');
      fs.mkdirSync(stale, { recursive: true });
      // no .git

      const liveDir = path.join(tmpAF, 'bug_live');
      fs.mkdirSync(liveDir, { recursive: true });
      fs.writeFileSync(path.join(liveDir, 'job.json'), JSON.stringify({ status: 'running', pid: process.pid }));
      const deadDir = path.join(tmpAF, 'bug_dead');
      fs.mkdirSync(deadDir, { recursive: true });
      fs.writeFileSync(path.join(deadDir, 'job.json'), JSON.stringify({ status: 'running', pid: 999999 }));

      const sig = collectSignals({
        openPRs: [
          { detailBugId: 'bug_a', state: 'OPEN', number: 12, repo: 'org/repo' },
          { detailBugId: 'bug_b', state: 'MERGED', number: 15, repo: 'org/repo' },
        ],
        worktreeBase: tmpWT,
        autofixBase: tmpAF,
      });
      assert.ok(sig.prOpen.has('bug_a'));
      assert.ok(sig.prMerged.has('bug_b'));
      assert.ok(sig.worktrees.has('bug_valid'));
      assert.ok(!sig.worktrees.has('bug_stale'));
      assert.ok(sig.autofix.has('bug_live'));
      assert.ok(!sig.autofix.has('bug_dead'));
    } finally {
      fs.rmSync(tmpWT, { recursive: true, force: true });
      fs.rmSync(tmpAF, { recursive: true, force: true });
    }
  });
});
