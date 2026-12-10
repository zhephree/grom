import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// Regression tests for the scan PR visibility + pr-open orphan fix:
// 1. ghPrList fetches --state open (limit 100) plus recent --state all and
//    merges dedup by number, so older OPEN PRs aren't paged out.
// 2. maybeAutoPR flags number-less spawns as prPending and never marks or
//    burns cap for already-running jobs.
// 3. reconcilePrOpenOrphans demotes stale pr-open:null findings with no
//    matching open head back to staged.
describe('scan pr visibility + orphans', () => {
  let tmpCache;
  let savedXdg;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-scan-prvis-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });

  after(() => {
    if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedXdg;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
  });

  it('ghPrList merges open 100 + recent 30 deduped by number', async () => {
    const { ghPrList } = await import('../lib/scm/github.mjs');
    const seenArgs = [];
    const openPrs = Array.from({ length: 3 }, (_, i) => ({
      number: 657 + i, title: `scan ${i}`, headRefName: `fix/scan-x-${i}`,
      body: '', statusCheckRollup: [], state: 'OPEN', url: `https://x/${657 + i}`,
    }));
    const recentPrs = [
      { ...openPrs[2] }, // dup of an open one
      { number: 699, title: 'merged', headRefName: 'fix/scan-old', body: '', statusCheckRollup: [], state: 'MERGED', url: 'https://x/699' },
    ];
    const execFn = async (args) => {
      seenArgs.push(args);
      const isOpen = args.includes('open');
      return { stdout: JSON.stringify(isOpen ? openPrs : recentPrs) };
    };
    const prs = await ghPrList('acme/repo', { execFn });
    assert.equal(seenArgs.length, 2, 'two gh calls: open + recent');
    const openCall = seenArgs.find(a => a.includes('open'));
    assert.ok(openCall.includes('100'), 'open fetch uses limit 100');
    assert.ok(seenArgs.find(a => a.includes('all')), 'recent fetch uses --state all');
    assert.equal(prs.length, 4, 'dedupes the overlapping PR');
    const nums = prs.map(p => p.number).sort((a, b) => a - b);
    assert.deepEqual(nums, [657, 658, 659, 699]);
    // normalized shape preserved
    assert.equal(prs[0].branch, prs[0].headRefName);
    assert.ok(prs[0].ci, 'ci derived');
  });

  it('ghPrList falls back to recent when the open fetch fails', async () => {
    const { ghPrList } = await import('../lib/scm/github.mjs');
    const recent = [{ number: 1, title: 't', headRefName: 'fix/x', body: '', statusCheckRollup: [], state: 'OPEN', url: 'u' }];
    const execFn = async (args) => {
      if (args.includes('open')) throw new Error('gh boom');
      return { stdout: JSON.stringify(recent) };
    };
    const prs = await ghPrList('acme/repo', { execFn });
    assert.equal(prs.length, 1);
  });

  it('maybeAutoPR marks number-less spawns pending, skips already-running without cap burn', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings, readFindings, readPrState } = await import('../lib/scan/store.mjs');
    const { maybeAutoPR } = await import('../lib/scan/daemon.mjs');
    const repo = 'test/prvis-pending';
    const mk = (file, summary) => enrichFindings(
      [{ file, line: 1, summary, evidence: 'e', confidence: 'high' }], { repo, category: 'dead-code' });
    const { staged } = stageFindings(repo, mk('p.js', "Unused export 'p' in p.js"));
    assert.equal(staged.length, 1);
    const res = await maybeAutoPR(repo, staged, {
      scm: 'github',
      fetchPrFilesFn: async () => ({ fileSet: new Set(), prFiles: new Map(), skippedDueToError: false }),
      startAutofixFn: async () => ({ ok: true, pid: 99999 }),
    });
    assert.equal(res.opened.length, 1);
    assert.equal(res.opened[0].pending, true, 'flagged pending without a PR number');
    const after = readFindings(repo).find(f => f.id === staged[0].id);
    assert.equal(after.status, 'pr-open');
    assert.equal(after.prNumber, null);
    assert.equal(after.prPending, true);
    assert.equal(readPrState(repo).count, 1, 'cap bumped once for the attempt');

    // already-running: no status churn, no extra cap burn
    const { staged: staged2 } = stageFindings(repo, mk('q.js', "Unused export 'q' in q.js"));
    assert.equal(staged2.length, 1);
    const res2 = await maybeAutoPR(repo, staged2, {
      scm: 'github',
      fetchPrFilesFn: async () => ({ fileSet: new Set(), prFiles: new Map(), skippedDueToError: false }),
      startAutofixFn: async () => ({ ok: true, alreadyRunning: true, pid: 99999 }),
    });
    assert.equal(res2.opened.length, 0);
    assert.ok(res2.skipped.some(s => s.reason === 'already-running'));
    const still = readFindings(repo).find(f => f.id === staged2[0].id);
    assert.equal(still.status, 'staged', 'already-running leaves the finding staged');
    assert.equal(readPrState(repo).count, 1, 'no cap burn for already-running');
  });

  it('reconcilePrOpenOrphans demotes only stale null-number findings without a matching head', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings, updateFindingStatus, readFindings, reconcilePrOpenOrphans } = await import('../lib/scan/store.mjs');
    const repo = 'test/prvis-reconcile';
    const old = new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString(); // 8h ago
    const fresh = new Date().toISOString();

    const mkStaged = (file, summary) => {
      const { staged } = stageFindings(repo, enrichFindings(
        [{ file, line: 1, summary, evidence: 'e', confidence: 'high' }], { repo, category: 'dead-code' }));
      return staged[0];
    };
    const orphan = mkStaged('o.js', "Unused export 'o' in o.js");
    const recent = mkStaged('r.js', "Unused export 'r' in r.js");
    const liveHead = mkStaged('l.js', "Unused export 'l' in l.js");
    const numbered = mkStaged('n.js', "Unused export 'n' in n.js");
    updateFindingStatus(repo, orphan.id, 'pr-open', { prOpenedAt: old, prNumber: null, prPending: true });
    updateFindingStatus(repo, recent.id, 'pr-open', { prOpenedAt: fresh, prNumber: null, prPending: true });
    updateFindingStatus(repo, liveHead.id, 'pr-open', { prOpenedAt: old, prNumber: null, prPending: true });
    updateFindingStatus(repo, numbered.id, 'pr-open', { prOpenedAt: old, prNumber: 123 });

    const openPRs = [{ number: 700, headRefName: `fix/${liveHead.id}`, state: 'OPEN' }];
    const demoted = reconcilePrOpenOrphans(repo, openPRs);
    assert.deepEqual(demoted, [orphan.id], 'only the stale headless orphan demotes');
    const byId = Object.fromEntries(readFindings(repo).map(f => [f.id, f]));
    assert.equal(byId[orphan.id].status, 'staged');
    assert.equal(byId[orphan.id].reason, 'pr-missing-reconciled');
    assert.equal(byId[recent.id].status, 'pr-open', 'fresh pending stays');
    assert.equal(byId[liveHead.id].status, 'pr-open', 'matching open head stays');
    assert.equal(byId[numbered.id].status, 'pr-open', 'numbered PRs are overview auto-close territory');
  });

  it('reconcileRepoScans backfills numbers, closes merged, demotes orphans', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings, updateFindingStatus, readFindings } = await import('../lib/scan/store.mjs');
    const { reconcileRepoScans } = await import('../lib/overview.mjs');
    const repo = 'test/prvis-backfill';
    const old = new Date(Date.now() - 8 * 60 * 60 * 1000).toISOString(); // 8h ago
    const mk = (file, summary) => {
      const { staged } = stageFindings(repo, enrichFindings(
        [{ file, line: 1, summary, evidence: 'e', confidence: 'high' }], { repo, category: 'dead-code' }));
      return staged[0];
    };
    const pending = mk('b.js', "Unused export 'b' in b.js");
    const orphan = mk('o.js', "Unused export 'o' in o.js");
    const merged = mk('m.js', "Unused export 'm' in m.js");
    updateFindingStatus(repo, pending.id, 'pr-open', { prOpenedAt: old, prNumber: null, prPending: true });
    updateFindingStatus(repo, orphan.id, 'pr-open', { prOpenedAt: old, prNumber: null, prPending: true });
    updateFindingStatus(repo, merged.id, 'pr-open', { prOpenedAt: old, prNumber: 77, prPending: false });

    const openPRs = [
      { number: 42, headRefName: `fix/${pending.id}`, state: 'OPEN', url: 'https://x/42' },
      { number: 77, headRefName: `fix/${merged.id}`, state: 'MERGED', url: 'https://x/77' },
    ];
    const stagedScans = [];
    const prOpenScans = readFindings(repo).filter(f => f.status === 'pr-open');
    assert.equal(prOpenScans.length, 3);
    const r = await reconcileRepoScans(repo, { stagedScans, prOpenScans, openPRs });
    assert.deepEqual(r.backfilledIds, [pending.id]);
    assert.deepEqual(r.fixedIds, [merged.id]);
    assert.deepEqual(r.demotedIds, [orphan.id]);
    const byId = Object.fromEntries(readFindings(repo).map(f => [f.id, f]));
    assert.equal(byId[pending.id].prNumber, 42);
    assert.equal(byId[pending.id].prPending, false);
    assert.equal(byId[pending.id].status, 'pr-open');
    assert.equal(byId[merged.id].status, 'fixed');
    assert.equal(byId[orphan.id].status, 'staged');
  });

  it('reconcileRepoScans retires promoted findings when the linked issue is fixed', async () => {
    const { enrichFindings } = await import('../lib/scan/runner.mjs');
    const { stageFindings, updateFindingStatus, readFindings } = await import('../lib/scan/store.mjs');
    const { reconcileRepoScans } = await import('../lib/overview.mjs');
    const repo = 'test/prvis-promoted';
    const mk = (file, summary) => {
      const { staged } = stageFindings(repo, enrichFindings(
        [{ file, line: 1, summary, evidence: 'e', confidence: 'high' }], { repo, category: 'dead-code' }));
      return staged[0];
    };
    const byBranch = mk('b.js', "Unused export 'b' in b.js");
    const byCloses = mk('c.js', "Unused export 'c' in c.js");
    const stillOpen = mk('o.js', "Unused export 'o' in o.js");
    const rejected = mk('r.js', "Unused export 'r' in r.js");
    const noPr = mk('n.js', "Unused export 'n' in n.js");
    const toPromoted = (f, n) => updateFindingStatus(repo, f.id, 'promoted', {
      promotedAt: new Date().toISOString(),
      promotedUrl: `https://example.com/o/r/issues/${n}`,
      promotedIssueId: `gh-${n}`,
    });
    toPromoted(byBranch, 101);
    toPromoted(byCloses, 102);
    toPromoted(stillOpen, 103);
    toPromoted(rejected, 104);
    toPromoted(noPr, 105);

    const openPRs = [
      // autofix branch convention: fix/<promotedIssueId>
      { number: 201, headRefName: 'fix/gh-101', state: 'MERGED' },
      // closes-link path (attached by buildOverview in prod)
      { number: 202, headRefName: 'other-branch', state: 'MERGED', linkedBugId: 'gh-102' },
      { number: 203, headRefName: 'fix/gh-103', state: 'OPEN' },
      // closed without merge leaves the issue open — must not retire
      { number: 204, headRefName: 'fix/gh-104', state: 'CLOSED' },
    ];
    const promotedScans = readFindings(repo).filter(f => f.status === 'promoted');
    assert.equal(promotedScans.length, 5);
    const r = await reconcileRepoScans(repo, { stagedScans: [], prOpenScans: [], promotedScans, openPRs });
    assert.deepEqual([...r.fixedIds].sort(), [byBranch.id, byCloses.id].sort());
    const byId = Object.fromEntries(readFindings(repo).map(f => [f.id, f]));
    assert.equal(byId[byBranch.id].status, 'fixed');
    assert.equal(byId[byBranch.id].fixedByPR, 201);
    assert.equal(byId[byCloses.id].status, 'fixed');
    assert.equal(byId[stillOpen.id].status, 'promoted', 'open PR keeps the finding');
    assert.equal(byId[rejected.id].status, 'promoted', 'closed-unmerged PR keeps the finding');
    assert.equal(byId[noPr.id].status, 'promoted', 'no PR keeps the finding');
  });
});
