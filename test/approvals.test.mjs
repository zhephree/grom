import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { approvalPathMatches, normalizeApprovalsPolicy, evaluateApprovals, isApprovalDecisionStale } from '../lib/approvals.mjs';
describe('approvals policy', () => {
  it('matches path globs and validates policy', () => {
    for (const [p, f, want] of [['docs/**', 'docs/a/b.md', true], ['**/*.md', 'README.md', true], ['*.md', 'docs/a.md', false], ['payments/', 'payments/x.js', true]]) assert.equal(approvalPathMatches(p, f), want);
    const bad = normalizeApprovalsPolicy({ mode: 'nope', minSeats: -1, rules: [{ name: 'x', paths: [], action: 'approve', seats: 2, override: { when: 'bogus', seats: 1 } }] });
    assert.ok(bad.errors.length >= 4); assert.equal(bad.policy.mode, 'shadow');
  });
  it('evaluates coverage, strictest rule, seats, author, override and block', () => {
    const policy = normalizeApprovalsPolicy({ mode: 'enforce', minSeats: 1, rules: [
      { name: 'docs', paths: ['docs/**'], action: 'approve', seats: 1 },
      { name: 'payments', paths: ['payments/**'], action: 'approve', seats: 2, override: { seats: 1, when: 'review-clean' } },
      { name: 'secret', paths: ['secrets/**'], action: 'block', seats: 0 },
    ] }).policy;
    const ev = (files, reviews = [], extra = {}) => evaluateApprovals({ policy, files, reviews, author: 'amy', ...extra });
    assert.equal(ev(['docs/a.md']).code, 'APPROVED'); assert.equal(ev(['docs/a.md', 'payments/x.js']).code, 'NEED_SEATS');
    assert.equal(ev(['docs/a.md', 'payments/x.js'], [{ state: 'APPROVED', author: 'bob' }]).ok, true); assert.equal(ev(['payments/x.js'], [], { reviewClean: true }).ok, true);
    assert.equal(ev(['secrets/k.txt']).code, 'BLOCKED'); const blk = ev(['secrets/k.txt'], [{ state: 'APPROVED', author: 'bob' }]); assert.equal(blk.ok, false); assert.equal(blk.canApprove, false); assert.match(blk.reason, /force required/); assert.equal(ev(['other.txt']).code, 'UNCOVERED'); assert.equal(ev([]).code, 'NO_FILES'); assert.equal(evaluateApprovals({}).code, 'NO_POLICY');
  });
  it('flags stale approval decisions when the PR updatedAt moved', () => {
    assert.equal(isApprovalDecisionStale({ prUpdatedAt: 't1' }, { updatedAt: 't2' }), true); assert.equal(isApprovalDecisionStale({ prUpdatedAt: 't1' }, { updatedAt: 't1' }), false); assert.equal(isApprovalDecisionStale({}, { updatedAt: '2026-01-01T00:00:00Z' }), false); assert.equal(isApprovalDecisionStale({ at: '2026-01-01T00:00:00Z' }, { updatedAt: '2026-01-02T00:00:00Z' }), true);
  });
});
