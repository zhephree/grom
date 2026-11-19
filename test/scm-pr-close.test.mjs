import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getScmProvider, normalizePrState } from '../lib/scm/base.mjs';

const providers = ['github', 'gitlab', 'bitbucket', 'forgejo'];

describe('scm pr lifecycle contract', () => {
  it('every provider exposes the lifecycle fns', async () => {
    for (const name of providers) {
      const p = getScmProvider(name);
      assert.equal(p.name, name);
      for (const fn of ['listPRs', 'getPR', 'mergePR', 'closePR', 'reopenPR', 'reviewPR']) {
        assert.equal(typeof p[fn], 'function', `${name}.${fn} must be a function`);
      }
    }
  });

  it('normalizePrState maps states case-insensitively', () => {
    assert.equal(normalizePrState('declined'), 'CLOSED');
    assert.equal(normalizePrState('DECLINED'), 'CLOSED');
    assert.equal(normalizePrState('merged'), 'MERGED');
    assert.equal(normalizePrState('open'), 'OPEN');
    assert.equal(normalizePrState('closed'), 'CLOSED');
  });
});

describe('scm pr review validation (no exec — dry-run)', () => {
  it('all providers reject unknown events and empty REQUEST_CHANGES bodies', async () => {
    for (const name of providers) {
      const p = getScmProvider(name);
      await assert.rejects(() => p.reviewPR('o/r', 1, { event: 'BOGUS', body: 'x', dryRun: true }), /REQUEST_CHANGES\|APPROVE\|COMMENT/, name);
      const e = await p.reviewPR('o/r', 1, { event: 'REQUEST_CHANGES', body: '   ', dryRun: true }).catch(e => e);
      assert.equal(e.code, 'EMPTY_BODY', name);
    }
  });
});

describe('dashboard review filter contract (mirrors index.html)', () => {
  it('canonical values cover badge states and normalize empty/unknown', () => {
    const canonical = ['NO_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'COMMENTED'];
    function normalizeReview(v) { const s = String(v || '').toUpperCase(); if (!s) return 'NO_REVIEW'; return s; }
    assert.deepEqual([...canonical].sort(), ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'NO_REVIEW']);
    assert.equal(normalizeReview(''), 'NO_REVIEW');
    assert.equal(normalizeReview('changes_requested'), 'CHANGES_REQUESTED');
    assert.equal(normalizeReview('approved'), 'APPROVED');
  });
});

describe('scm pr close/reopen/review dry-run commands', () => {
  it('close dry-run per provider (comment-then-close, glab note, decline, PATCH shim)', async () => {
    const gh = await getScmProvider('github').closePR('o/r', 7, { comment: 'nope', deleteBranch: true, dryRun: true });
    assert.ok(gh.cmd.includes('gh pr comment 7') && gh.cmd.includes('gh pr close 7'), gh.cmd);
    const gl = await getScmProvider('gitlab').closePR('o/r', 7, { comment: 'nope', dryRun: true });
    assert.ok(gl.cmd.includes('glab mr close 7') && gl.cmd.includes('glab mr note 7'), gl.cmd);
    assert.ok((await getScmProvider('bitbucket').closePR('o/r', 7, { dryRun: true })).cmd.includes('bb pr decline 7'));
    const fj = await getScmProvider('forgejo').closePR('o/r', 7, { comment: 'nope', dryRun: true });
    assert.ok(fj.cmd.includes('/pulls/7/close') && fj.cmd.includes('PATCH'), fj.cmd);
  });

  it('github review maps flags, forgejo falls back to comment phrasing', async () => {
    const p = getScmProvider('github');
    const rc = await p.reviewPR('o/r', 5, { event: 'REQUEST_CHANGES', body: 'fix this', dryRun: true });
    assert.ok(rc.cmd.includes('--request-changes'), rc.cmd);
    const ap = await p.reviewPR('o/r', 5, { event: 'APPROVE', body: '', dryRun: true });
    assert.ok(ap.cmd.includes('--approve'), ap.cmd);
    const fj = await getScmProvider('forgejo').reviewPR('o/r', 5, { event: 'REQUEST_CHANGES', body: 'fix this', dryRun: true });
    assert.ok(fj.cmd.includes('/pulls/5/reviews') && fj.cmd.includes('REQUEST_CHANGES'), fj.cmd);
  });

  it('reopen dry-run per provider', async () => {
    assert.ok((await getScmProvider('github').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('gh pr reopen 3'));
    assert.ok((await getScmProvider('gitlab').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('glab mr reopen 3'));
    assert.ok((await getScmProvider('bitbucket').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('bb pr reopen 3'));
    assert.ok((await getScmProvider('forgejo').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('/pulls/3/reopen'));
  });

});
