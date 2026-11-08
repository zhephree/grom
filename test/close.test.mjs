import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

describe('pruneClosedBugFromCache drops the bug from cached queue instantly', () => {
  let tmpCache;
  let origCache;
  before(() => {
    origCache = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-close-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });
  after(() => {
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    fs.rmSync(tmpCache, { recursive: true, force: true });
  });

  it('removes bug from repos + queue without shrinking repo list', async () => {
    const { saveOverview, loadOverview } = await import('../lib/state.mjs');
    const { pruneClosedBugFromCache } = await import('../lib/close.mjs');
    saveOverview({
      repos: [
        { repo: 'acme/a', pendingBugs: [{ id: 'gh-1' }, { id: 'gh-2' }], openPRs: [] },
        { repo: 'acme/b', pendingBugs: [{ id: 'gh-3' }], openPRs: [] },
      ],
      queue: [{ id: 'gh-1', repo: 'acme/a' }, { id: 'gh-2', repo: 'acme/a' }, { id: 'gh-3', repo: 'acme/b' }],
      generatedAt: new Date().toISOString(),
      baseline: { detailMode: false },
    }, { baseline: { detailMode: false } });
    const changed = await pruneClosedBugFromCache('gh-2');
    assert.equal(changed, true);
    const ov = loadOverview();
    assert.equal(ov.repos.length, 2);
    assert.deepEqual(ov.repos[0].pendingBugs.map(b => b.id), ['gh-1']);
    assert.deepEqual(ov.queue.map(b => b.id), ['gh-1', 'gh-3']);
  });

  it('returns false when bug is not cached', async () => {
    const { pruneClosedBugFromCache } = await import('../lib/close.mjs');
    assert.equal(await pruneClosedBugFromCache('gh-nope'), false);
  });
});
