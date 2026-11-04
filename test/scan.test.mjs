import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { advanceCursor } from '../lib/scan/chunker.mjs';
import { tick, isTickInFlight } from '../lib/scan/daemon.mjs';

describe('advanceCursor', () => {
  it('returns cursor with chunkIndex, totalChunks and ISO updatedAt', () => {
    const c = advanceCursor(3, 12);
    assert.equal(c.chunkIndex, 3);
    assert.equal(c.totalChunks, 12);
    assert.ok(!Number.isNaN(Date.parse(c.updatedAt)), 'updatedAt should be a parseable ISO timestamp');
  });

  it('returns a fresh object each call', () => {
    const a = advanceCursor(0, 1);
    const b = advanceCursor(1, 1);
    a.chunkIndex = 99;
    assert.equal(b.chunkIndex, 1);
  });
});

describe('daemon tick advances cursor', () => {
  let tmpCache;
  let savedXdg;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });

  after(() => {
    if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedXdg;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
  });

  it('writes advanced cursor to history.json after a full tick', async () => {
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-repo-'));
    try {
      const config = {
        scanRoots: [],
        repos: { 'owner/repo': { path: repoPath } },
        scan: {
          enabled: true,
          daemon: { intervalMinutes: 60, chunkSize: 50 },
          categories: { 'dead-code': { enabled: true, schedule: 'full-only' } },
        },
      };
      const results = await tick(config, {
        repoPath,
        listFilesFn: async () => ['a.js', 'b.js'],
        runScanFn: async () => ({ findings: [] }),
      });
      assert.equal(results.length, 1);
      assert.equal(results[0].chunkIndex, 0);
      const historyPath = path.join(tmpCache, 'devflow/scan/owner__repo/history.json');
      const history = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
      assert.equal(history.cursor.chunkIndex, 0);
      assert.equal(history.cursor.totalChunks, 1);
      assert.ok(!Number.isNaN(Date.parse(history.cursor.updatedAt)), 'cursor.updatedAt should be a parseable ISO timestamp');
    } finally {
      try { fs.rmSync(repoPath, { recursive: true, force: true }); } catch {}
    }
  });

});

describe('daemon tick reentrancy guard', () => {
  let tmpCache;
  let savedXdg;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-guard-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });

  after(() => {
    if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedXdg;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
  });

  it('skips an overlapping tick instead of running a duplicate scan', async () => {
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-repo-'));
    try {
      const config = {
        scanRoots: [],
        repos: { 'owner/overlap': { path: repoPath } },
        scan: {
          enabled: true,
          daemon: { intervalMinutes: 60, chunkSize: 50 },
          // non-detector category so the injected runScanFn is actually used
          categories: { 'test-cat': { enabled: true, schedule: 'full-only' } },
        },
      };
      let release;
      const gate = new Promise(r => { release = r; });
      let scanCalls = 0;
      const blockingScan = async () => { scanCalls++; await gate; return { findings: [] }; };
      // first tick blocks mid-scan; the guard flag is set synchronously on
      // call so the second tick deterministically sees it
      const first = tick(config, {
        repoPath,
        listFilesFn: async () => ['a.js'],
        runScanFn: blockingScan,
      });
      const second = await tick(config, {
        repoPath,
        listFilesFn: async () => ['a.js'],
        runScanFn: async () => { scanCalls++; return { findings: [] }; },
      });
      assert.deepStrictEqual(second, [{ skipped: 'in-flight' }]);
      release();
      const firstRes = await first;
      assert.equal(firstRes.length, 1);
      assert.equal(firstRes[0].repo, 'owner/overlap');
      assert.equal(scanCalls, 1, 'only one scan should have run');
      // guard released after the tick finishes
      assert.equal(isTickInFlight(), false);
    } finally {
      try { fs.rmSync(repoPath, { recursive: true, force: true }); } catch {}
    }
  });

  it('records daemon tick and advances cursor through locked writers', async () => {
    const { recordDaemonTick, advanceHistoryCursor, readHistory } = await import('../lib/scan/store.mjs');
    const daemon = recordDaemonTick('owner/overlap2', 3);
    assert.equal(daemon.lastChunk, 3);
    assert.ok(!Number.isNaN(Date.parse(daemon.lastTickAt)), 'lastTickAt should be a parseable ISO timestamp');
    const cursor = advanceHistoryCursor('owner/overlap2', 3, 5);
    assert.equal(cursor.chunkIndex, 3);
    assert.equal(cursor.totalChunks, 5);
    const history = readHistory('owner/overlap2');
    assert.equal(history.cursor.chunkIndex, 3);
  });
});

describe('daemon tick empty chunk', () => {
  let tmpCache;
  let savedXdg;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });

  after(() => {
    if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedXdg;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
  });

  it('advances cursor on empty file list too', async () => {
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-repo-'));
    try {
      const config = {
        scanRoots: [],
        repos: { 'owner/repo2': { path: repoPath } },
        scan: {
          enabled: true,
          daemon: { intervalMinutes: 60, chunkSize: 50 },
          categories: { 'dead-code': { enabled: true, schedule: 'full-only' } },
        },
      };
      const results = await tick(config, {
        repoPath,
        listFilesFn: async () => [],
        runScanFn: async () => { throw new Error('should not scan on empty chunk'); },
      });
      assert.equal(results[0].skipped, 'empty');
      const historyPath = path.join(tmpCache, 'devflow/scan/owner__repo2/history.json');
      const history = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
      assert.equal(history.cursor.totalChunks, 0);
      assert.ok(!Number.isNaN(Date.parse(history.cursor.updatedAt)), 'cursor.updatedAt should be a parseable ISO timestamp');
    } finally {
      try { fs.rmSync(repoPath, { recursive: true, force: true }); } catch {}
    }
  });

  it('forwards discovered checkout path to runScan for pathless repos', async () => {
    const discovered = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-scan-discovered-'));
    try {
      const config = {
        scanRoots: [],
        repos: { 'owner/nopath': {} },
        scan: {
          enabled: true,
          daemon: { intervalMinutes: 60, chunkSize: 50 },
          categories: {
            'security': { enabled: true, schedule: 'full-only' },
            'doc-drift': { enabled: false },
            'dead-code': { enabled: false },
          },
        },
      };
      let got = null;
      const results = await tick(config, {
        localByName: new Map([['owner/nopath', discovered]]),
        listFilesFn: async () => ['a.js'],
        runScanFn: async (args) => { got = args; return { findings: [] }; },
      });
      assert.ok(got, 'runScan should be called for LLM category');
      assert.equal(got.repo, 'owner/nopath');
      assert.equal(got.repoPath, discovered);
      assert.equal(results[0].repo, 'owner/nopath');
    } finally {
      try { fs.rmSync(discovered, { recursive: true, force: true }); } catch {}
    }
  });
});
