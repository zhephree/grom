import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getScmProvider, normalizePrState } from '../lib/scm/base.mjs';

const providers = ['github', 'gitlab', 'bitbucket', 'forgejo'];

describe('scm pr lifecycle contract', () => {
  for (const name of providers) {
    it(`${name} exposes closePR/reopenPR/reviewPR`, async () => {
      const p = getScmProvider(name);
      assert.equal(p.name, name);
      for (const fn of ['listPRs', 'getPR', 'mergePR', 'closePR', 'reopenPR', 'reviewPR']) {
        assert.equal(typeof p[fn], 'function', `${name}.${fn} must be a function`);
      }
    });
  }

  it('normalizePrState maps DECLINED to CLOSED', () => {
    assert.equal(normalizePrState('declined'), 'CLOSED');
    assert.equal(normalizePrState('DECLINED'), 'CLOSED');
  });

  it('normalizePrState keeps MERGED/OPEN/CLOSED', () => {
    assert.equal(normalizePrState('merged'), 'MERGED');
    assert.equal(normalizePrState('open'), 'OPEN');
    assert.equal(normalizePrState('closed'), 'CLOSED');
  });
});

describe('scm pr review validation (no exec — dry-run)', () => {
  for (const name of providers) {
    it(`${name} rejects unknown review event`, async () => {
      const p = getScmProvider(name);
      await assert.rejects(() => p.reviewPR('o/r', 1, { event: 'BOGUS', body: 'x', dryRun: true }), /REQUEST_CHANGES\|APPROVE\|COMMENT/);
    });

    it(`${name} requires body for REQUEST_CHANGES`, async () => {
      const p = getScmProvider(name);
      const e = await p.reviewPR('o/r', 1, { event: 'REQUEST_CHANGES', body: '   ', dryRun: true }).catch(e => e);
      assert.equal(e.code, 'EMPTY_BODY');
    });
  }
});

describe('dashboard review filter contract (mirrors index.html)', () => {
  const canonical = ['NO_REVIEW', 'CHANGES_REQUESTED', 'APPROVED', 'COMMENTED'];
  function normalizeReview(v) { const s = String(v || '').toUpperCase(); if (!s) return 'NO_REVIEW'; return s; }

  it('canonical filter values cover badge states', () => {
    assert.deepEqual([...canonical].sort(), ['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'NO_REVIEW']);
  });

  it('normalizeReview maps empty to NO_REVIEW and uppercases', () => {
    assert.equal(normalizeReview(''), 'NO_REVIEW');
    assert.equal(normalizeReview(null), 'NO_REVIEW');
    assert.equal(normalizeReview('changes_requested'), 'CHANGES_REQUESTED');
    assert.equal(normalizeReview('approved'), 'APPROVED');
    assert.equal(normalizeReview('commented'), 'COMMENTED');
  });
});

describe('scm pr close/reopen/review dry-run commands', () => {
  it('github close posts comment then closes', async () => {
    const p = getScmProvider('github');
    const r = await p.closePR('o/r', 7, { comment: 'nope', deleteBranch: true, dryRun: true });
    assert.ok(r.dryRun);
    assert.ok(r.cmd.includes('gh pr comment 7'), `missing comment: ${r.cmd}`);
    assert.ok(r.cmd.includes('gh pr close 7'), `missing close: ${r.cmd}`);
  });

  it('gitlab close uses glab mr close', async () => {
    const p = getScmProvider('gitlab');
    const r = await p.closePR('o/r', 7, { comment: 'nope', dryRun: true });
    assert.ok(r.cmd.includes('glab mr close 7'), r.cmd);
    assert.ok(r.cmd.includes('glab mr note 7'), r.cmd);
  });

  it('bitbucket close declines (terminology preserved)', async () => {
    const p = getScmProvider('bitbucket');
    const r = await p.closePR('o/r', 7, { dryRun: true });
    assert.ok(r.cmd.includes('bb pr decline 7'), r.cmd);
  });

  it('forgejo close probes close endpoint then PATCH shim', async () => {
    const p = getScmProvider('forgejo');
    const r = await p.closePR('o/r', 7, { comment: 'nope', dryRun: true });
    assert.ok(r.cmd.includes('/pulls/7/close'), r.cmd);
    assert.ok(r.cmd.includes('PATCH'), r.cmd);
  });

  it('github review maps to gh pr review flags', async () => {
    const p = getScmProvider('github');
    const rc = await p.reviewPR('o/r', 5, { event: 'REQUEST_CHANGES', body: 'fix this', dryRun: true });
    assert.ok(rc.cmd.includes('--request-changes'), rc.cmd);
    const ap = await p.reviewPR('o/r', 5, { event: 'APPROVE', body: '', dryRun: true });
    assert.ok(ap.cmd.includes('--approve'), ap.cmd);
  });

  it('reopen dry-run per provider', async () => {
    assert.ok((await getScmProvider('github').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('gh pr reopen 3'));
    assert.ok((await getScmProvider('gitlab').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('glab mr reopen 3'));
    assert.ok((await getScmProvider('bitbucket').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('bb pr reopen 3'));
    assert.ok((await getScmProvider('forgejo').reopenPR('o/r', 3, { dryRun: true })).cmd.includes('/pulls/3/reopen'));
  });

  it('forgejo review falls back to comment phrasing in dry-run', async () => {
    const p = getScmProvider('forgejo');
    const r = await p.reviewPR('o/r', 5, { event: 'REQUEST_CHANGES', body: 'fix this', dryRun: true });
    assert.ok(r.cmd.includes('/pulls/5/reviews'), r.cmd);
    assert.ok(r.cmd.includes('REQUEST_CHANGES'), r.cmd);
  });
});
