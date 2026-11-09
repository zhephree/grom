import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Regression tests for the duplicate-scan-PR fix (scan-dedup plan):
// fingerprints key on category + file + normalized summary (plus dead-code
// symbol), not evidence wording, and maybeAutoPR skips twins of pr-open
// findings instead of opening a second PR.
describe('scan canonical dedup', () => {
  let tmpCache;
  let savedXdg;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-dedup-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });

  after(() => {
    if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedXdg;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
  });

  it('collapses dead-code twins that differ only in evidence wording', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings } = await import('../lib/scan/store.mjs');
    const repo = 'test/dedup-twins';
    const twins = enrichFindings([
      { file: '_tests/color_thief_test.html', line: 41, summary: "Unused export '$' in _tests/color_thief_test.html", evidence: '$', confidence: 'high' },
      { file: '_tests/color_thief_test.html', line: 41, summary: "Unused export '$' in _tests/color_thief_test.html", evidence: '$ — defined as s => document.querySelectorAll(s) with no references', confidence: 'high' },
    ], { repo, category: 'dead-code' });
    assert.equal(twins[0].fingerprint, twins[1].fingerprint, 'same symbol should hash alike');
    const { staged, skipped } = stageFindings(repo, twins);
    assert.equal(staged.length, 1);
    assert.ok(skipped.some(s => s.reason === 'duplicate-canonical'));
  });

  it('keeps two dead symbols in one file distinct', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings } = await import('../lib/scan/store.mjs');
    const repo = 'test/dedup-distinct';
    const two = enrichFindings([
      { file: 'a.js', line: 1, summary: "Unused export 'foo' in a.js", evidence: 'e1', confidence: 'high' },
      { file: 'a.js', line: 5, summary: "Unused export 'bar' in a.js", evidence: 'e2', confidence: 'high' },
    ], { repo, category: 'dead-code' });
    assert.notEqual(two[0].fingerprint, two[1].fingerprint);
    const { staged } = stageFindings(repo, two);
    assert.equal(staged.length, 2);
  });

  it('maybeAutoPR skips a candidate whose canonical twin is pr-open', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings, updateFindingStatus } = await import('../lib/scan/store.mjs');
    const { maybeAutoPR } = await import('../lib/scan/daemon.mjs');
    const repo = 'test/dedup-gate';
    const first = enrichFindings([
      { file: 'b.js', line: 2, summary: "Unused export 'baz' in b.js", evidence: 'orig wording', confidence: 'high' },
    ], { repo, category: 'dead-code' });
    const { staged } = stageFindings(repo, first);
    assert.equal(staged.length, 1);
    updateFindingStatus(repo, staged[0].id, 'pr-open');
    const twin = enrichFindings([
      { file: 'b.js', line: 2, summary: "Unused export 'baz' in b.js", evidence: 'reworded evidence variant', confidence: 'high' },
    ], { repo, category: 'dead-code' });
    let opened = 0;
    const res = await maybeAutoPR(repo, twin, {
      scm: 'github',
      fetchPrFilesFn: async () => ({ fileSet: new Set(), prFiles: new Map(), skippedDueToError: false }),
      startAutofixFn: async () => { opened++; return { ok: true }; },
    });
    assert.equal(opened, 0, 'no PR should open for a pr-open twin');
    assert.equal(res.opened.length, 0);
    assert.ok(res.skipped.length >= 1);
  });

  it('maybeAutoPR opens only one PR for same-tick file+category twins', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings } = await import('../lib/scan/store.mjs');
    const { maybeAutoPR } = await import('../lib/scan/daemon.mjs');
    const repo = 'test/dedup-sametick';
    const both = enrichFindings([
      { file: 'c.js', line: 1, summary: "Unused export 'foo' in c.js", evidence: 'e1', confidence: 'high' },
      { file: 'c.js', line: 5, summary: "Unused export 'bar' in c.js", evidence: 'e2', confidence: 'high' },
    ], { repo, category: 'dead-code' });
    const { staged } = stageFindings(repo, both);
    assert.equal(staged.length, 2, 'distinct symbols stage separately');
    let opened = 0;
    const res = await maybeAutoPR(repo, staged, {
      scm: 'github',
      fetchPrFilesFn: async () => ({ fileSet: new Set(), prFiles: new Map(), skippedDueToError: false }),
      startAutofixFn: async () => { opened++; return { ok: true, pid: 99999 }; },
    });
    assert.equal(opened, 1, 'only one autofix should start in a single tick');
    assert.equal(res.opened.length, 1);
    assert.ok(res.skipped.some(s => s.reason === 'scan-pr-overlap'), 'twin skipped via scan-pr-overlap');
  });

  it('closed-without-merge dismisses so the same issue never re-opens, but a genuinely new finding can', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings, readFindings, isCanonicalBlocked } = await import('../lib/scan/store.mjs');
    const { reconcileRepoScans } = await import('../lib/overview.mjs');
    const repo = 'test/dedup-closed';
    const mk = (file, summary) => enrichFindings(
      [{ file, line: 1, summary, evidence: 'e', confidence: 'high' }], { repo, category: 'dead-code' });
    const { staged } = stageFindings(repo, mk('d.js', "Unused export 'qux' in d.js"));
    assert.equal(staged.length, 1);
    const { updateFindingStatus } = await import('../lib/scan/store.mjs');
    updateFindingStatus(repo, staged[0].id, 'pr-open', { prOpenedAt: new Date().toISOString(), prNumber: 663 });
    const prOpenScans = readFindings(repo).filter(f => f.status === 'pr-open');
    const openPRs = [{ number: 663, headRefName: `fix/${staged[0].id}`, state: 'CLOSED' }];
    const r = await reconcileRepoScans(repo, { stagedScans: [], prOpenScans, openPRs });
    assert.deepEqual(r.closedIds, [staged[0].id]);
    const byId = Object.fromEntries(readFindings(repo).map(f => [f.id, f]));
    assert.equal(byId[staged[0].id].status, 'dismissed', 'closed PR dismisses, not restages');
    // same issue restaged -> blocked
    const blocked = isCanonicalBlocked(repo, mk('d.js', "Unused export 'qux' in d.js")[0]);
    assert.equal(blocked.blocked, true, 'same canonical issue stays blocked');
    const { skipped } = stageFindings(repo, mk('d.js', "Unused export 'qux' in d.js"));
    assert.ok(skipped.some(s => s.reason === 'dismissed'), 'restage of the same summary is skipped');
    // genuinely new finding (different symbol) -> allowed
    const fresh = stageFindings(repo, mk('d.js', "Unused export 'fresh' in d.js"));
    assert.equal(fresh.staged.length, 1, 'a genuinely new finding still stages');
  });
});
