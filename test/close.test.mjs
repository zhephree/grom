import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatCloseResult } from '../lib/close.mjs';

describe('formatCloseResult branches on result.source', () => {
  it('github close reports GitHub outcome, no Detail line', () => {
    const { out, err } = formatCloseResult({
      ok: true, bugId: 'gh-5', state: 'resolved', source: 'github',
      githubResult: { closed: true }, bugRepo: 'acme/repo', issueIds: [],
    }, 'resolved');
    assert.deepEqual(out, ['GitHub: closed gh-5 in acme/repo']);
    assert.deepEqual(err, []);
  });

  it('github already-closed is reported', () => {
    const { out } = formatCloseResult({
      ok: true, bugId: 'gh-5', state: 'resolved', source: 'github',
      githubResult: { alreadyClosed: true }, bugRepo: 'acme/repo', issueIds: [],
    }, 'resolved');
    assert.deepEqual(out, ['GitHub: gh-5 already closed']);
  });

  it('scan close reports scan status, no Detail line', () => {
    const { out, err } = formatCloseResult({
      ok: true, bugId: 'scan-abc', state: 'resolved', source: 'scan',
      scanResult: { status: 'fixed' }, bugRepo: 'acme/repo', issueIds: [],
    }, 'resolved');
    assert.deepEqual(out, ['Scan: scan-abc → fixed']);
    assert.deepEqual(err, []);
  });

  it('detail close keeps Detail line plus per-issue GitHub outcomes', () => {
    const { out, err } = formatCloseResult({
      ok: true, bugId: 'bug_123', state: 'resolved', source: 'detail',
      detailResult: {}, bugRepo: 'acme/repo', issueIds: ['7', '8', '9'],
      githubResults: [
        { iid: '7', ok: true },
        { iid: '8', ok: true, alreadyClosed: true },
        { iid: '9', ok: false, error: 'boom' },
      ],
    }, 'resolved');
    assert.deepEqual(out, [
      'Detail: closed bug_123 → resolved',
      'GitHub: closed #7 in acme/repo',
      'GitHub: #8 already closed',
    ]);
    assert.deepEqual(err, ['GitHub close #9 failed: boom']);
  });

  it('detail already-closed is reported', () => {
    const { out } = formatCloseResult({
      ok: true, bugId: 'bug_123', state: 'resolved', source: 'detail',
      detailResult: { alreadyClosed: true }, githubResults: [], bugRepo: 'acme/repo', issueIds: [],
    }, 'resolved');
    assert.deepEqual(out, ['Detail: bug_123 already resolved']);
  });
});
