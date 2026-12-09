import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  derivePriorityForFinding,
  priorityLabelFor,
  labelsForFinding,
  buildPromoteBody,
  readSnippet,
  inferLang,
  promoteTitle,
} from '../lib/scan/promote.mjs';

describe('derivePriorityForFinding', () => {
  it('leads with severity, falling back to the category baseline', () => {
    assert.equal(derivePriorityForFinding({ category: 'dead-code', severity: 'critical' }), 'P1');
    assert.equal(derivePriorityForFinding({ category: 'dead-code', severity: 'high' }), 'P1');
    assert.equal(derivePriorityForFinding({ category: 'dead-code', severity: 'medium' }), 'P2');
    assert.equal(derivePriorityForFinding({ category: 'dead-code', severity: 'info' }), 'P3');
    assert.equal(derivePriorityForFinding({ category: 'security', file: 'lib/x.mjs' }), 'P1');
    assert.equal(derivePriorityForFinding({ category: 'defects', file: 'lib/x.mjs' }), 'P2');
    assert.equal(derivePriorityForFinding({ category: 'dead-code', file: 'lib/x.mjs' }), 'P3');
  });

  it('refines by risk, floors hot paths at P2, demotes low confidence', () => {
    assert.equal(derivePriorityForFinding({ category: 'dead-code', file: 'lib/x.mjs', risk: 'high' }), 'P2');
    assert.equal(derivePriorityForFinding({ category: 'defects', file: 'lib/x.mjs', risk: 'low' }), 'P3');
    assert.equal(derivePriorityForFinding({ category: 'dead-code', file: 'src/auth/login.js' }), 'P2');
    assert.equal(derivePriorityForFinding({ category: 'dead-code', file: 'lib/x.mjs', confidence: 'low' }), 'P3');
    assert.equal(derivePriorityForFinding({ category: 'defects', file: 'lib/x.mjs', confidence: 'low' }), 'P3');
  });

  it('maps priorities to the labels every provider reads back', () => {
    assert.equal(priorityLabelFor('P1'), 'priority:high');
    assert.equal(priorityLabelFor('none'), null);
    assert.deepEqual(labelsForFinding({ category: 'dead-code', severity: 'medium' }), ['scan:dead-code', 'priority:medium']);
    assert.deepEqual(labelsForFinding({ category: 'security', severity: 'high' }), ['scan:security', 'priority:high', 'security']);
  });
});

describe('readSnippet', () => {
  let repoPath;

  before(() => {
    repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-promote-body-'));
    fs.mkdirSync(path.join(repoPath, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(repoPath, 'lib/a.mjs'), 'export const a = 1;\nexport function unused() {}\nexport const b = 2;\n');
    fs.writeFileSync(path.join(repoPath, 'lib/long.mjs'), `export const huge = '${'x'.repeat(1000)}';\n`);
  });

  after(() => {
    try { fs.rmSync(repoPath, { recursive: true, force: true }); } catch {}
  });

  it('returns annotated context for a real checkout and null everywhere else', () => {
    const snippet = readSnippet(repoPath, { file: 'lib/a.mjs', line: 2 });
    assert.equal(snippet.lang, 'js');
    assert.match(snippet.code, /export function unused\(\) \{\} {2}\/\/ <-- BUG/);
    assert.equal(readSnippet(repoPath, { file: '../escape.mjs', line: 1 }), null);
    assert.equal(readSnippet(repoPath, { file: 'lib/missing.mjs', line: 1 }), null);
    assert.equal(readSnippet(null, { file: 'lib/a.mjs', line: 2 }), null);
    const long = readSnippet(repoPath, { file: 'lib/long.mjs', line: 1 });
    const longest = Math.max(...long.code.split('\n').map(l => l.length));
    assert.ok(longest < 430, `snippet lines must be clipped, got ${longest}`);
  });

  it('infers fence languages and builds the scan title', () => {
    assert.equal(inferLang('a.py'), 'python');
    assert.equal(inferLang('styles/x.css'), 'css');
    assert.equal(inferLang('README'), '');
    assert.equal(promoteTitle({ category: 'dead-code', summary: 'Unused export foo' }), '[scan:dead-code] Unused export foo');
  });
});

describe('buildPromoteBody', () => {
  it('renders the Detail-style sections with snippet and fix hints', () => {
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-promote-sec-'));
    try {
      fs.mkdirSync(path.join(repoPath, 'lib'), { recursive: true });
      fs.writeFileSync(path.join(repoPath, 'lib/a.mjs'), 'one\ntwo\nthree\n');
      const body = buildPromoteBody({
        id: 'scan-dead-code-abc123',
        category: 'dead-code',
        file: 'lib/a.mjs',
        line: 2,
        summary: 'Unused export foo',
        evidence: 'lib/a.mjs:2 export foo — no imports/refs found',
        confidence: 'high',
        severity: 'medium',
        risk: 'medium',
        riskFactors: ['dead-code baseline medium'],
        fingerprint: 'sha256:abc',
        fixHint: 'Delete the unused export foo.',
        testHint: 'node --test test/foo.test.mjs',
      }, { repoPath });
      assert.match(body, /^# Summary/);
      for (const heading of ['# Code with Bug', '# Explanation', '# Recommended Fix']) {
        assert.ok(body.includes(heading), `missing ${heading}`);
      }
      assert.match(body, /```js\n/);
      assert.match(body, /BUG 🔴/);
      assert.match(body, /\*\*Verify\*\*: `node --test test\/foo\.test\.mjs`/);
      assert.match(body, /priority `P2`/);
    } finally {
      try { fs.rmSync(repoPath, { recursive: true, force: true }); } catch {}
    }
  });

  it('falls back to evidence when there is no checkout and escapes HTML', () => {
    const body = buildPromoteBody({
      category: 'security',
      file: 'db/q.mjs',
      line: 12,
      summary: '<script>alert(1)</script>',
      evidence: 'query built by concatenation',
      confidence: 'high',
    });
    assert.ok(!body.includes('<script>'), 'summary must be escaped');
    assert.ok(body.includes('&lt;script&gt;'));
    assert.match(body, /No source snippet available/);
    assert.match(body, /scan:security/);
  });

  it('explains a11y impact + fix even without explicit hints', () => {
    const body = buildPromoteBody({
      category: 'a11y',
      file: 'p.html',
      line: 3,
      summary: 'Heading level jumps from h2 to h4 in p.html',
      evidence: 'p.html:3 h2 → h4 skip',
      confidence: 'low',
      severity: 'low',
    });
    assert.match(body, /Why this matters/);
    assert.match(body, /Screen reader/);
    assert.match(body, /do not skip levels/);
  });
});

describe('queue mapping for staged findings', () => {
  it('derives the queue priority from the finding instead of hardcoding none', async () => {
    const { mapScanFindingToBug } = await import('../lib/overview.mjs');
    assert.equal(mapScanFindingToBug({ id: 's1', category: 'dead-code', summary: 'x', evidence: 'e' }).priority, 'P3');
    assert.equal(mapScanFindingToBug({ id: 's2', category: 'security', summary: 'x', evidence: 'e', severity: 'high' }).priority, 'P1');
    assert.equal(mapScanFindingToBug({ id: 's3', category: 'security', summary: 'x', evidence: 'e' }).isSecurityVulnerability, true);
  });

  it('drops accepted rows whose filed issue is queued, keeps the rest', async () => {
    const { dropAcceptedScanDupes } = await import('../lib/overview.mjs');
    const queued = [{ id: 'gh-423', repo: 'o/r' }];
    const staged = [
      { id: 'scan-a11y-1', repo: 'o/r', status: 'promoted', promotedIssueId: 'gh-423' },
      { id: 'scan-a11y-2', repo: 'o/r', status: 'promoted', promotedIssueId: 'gh-999' },
      { id: 'scan-a11y-3', repo: 'o/r', status: 'staged' },
    ];
    assert.deepEqual(dropAcceptedScanDupes(queued, staged).map(f => f.id), ['scan-a11y-2', 'scan-a11y-3']);
  });

  it('resolves triage hints for old a11y findings missing stored guidance', async () => {
    const { mapScanFindingToBug } = await import('../lib/overview.mjs');
    const b = mapScanFindingToBug({ id: 's9', repo: 'o/r', category: 'a11y', summary: 'Heading level jumps from h2 to h4 in p.html', evidence: 'e', status: 'staged' });
    assert.match(b.why, /Screen reader/);
    assert.match(b.fixHint, /do not skip levels/);
    assert.ok(!('why' in mapScanFindingToBug({ id: 's8', repo: 'o/r', category: 'security', summary: 'x', evidence: 'e' })));
  });
});

describe('promote to the local grom store', () => {
  let tmpCache;
  let tmpData;
  let savedCache;
  let savedData;

  before(() => {
    savedCache = process.env.XDG_CACHE_HOME;
    savedData = process.env.XDG_DATA_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-promote-cache-'));
    tmpData = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-promote-data-'));
    process.env.XDG_CACHE_HOME = tmpCache;
    process.env.XDG_DATA_HOME = tmpData;
  });

  after(() => {
    for (const [key, val] of [['XDG_CACHE_HOME', savedCache], ['XDG_DATA_HOME', savedData]]) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
    try { fs.rmSync(tmpData, { recursive: true, force: true }); } catch {}
  });

  it('creates a grom issue carrying the derived priority and labels', async () => {
    const { stageFindings } = await import('../lib/scan/store.mjs');
    const { promoteFinding } = await import('../lib/scan/promote.mjs');
    const { getIssueStore } = await import('../lib/issues/store.mjs');
    const repo = 'zhephree/gadget';
    const staged = stageFindings(repo, [{
      category: 'security',
      summary: 'Query built by string concatenation',
      file: 'db/q.mjs',
      line: 12,
      confidence: 'high',
      severity: 'high',
      evidence: 'db/q.mjs:12 concatenated SQL',
      fingerprint: 'fp-sec-1',
    }]);
    const config = { hosts: {}, defaults: { bugs: 'grom', scm: 'github' }, repos: {} };
    const res = await promoteFinding(repo, staged.staged[0].id, { config });
    assert.equal(res.target, 'grom');
    assert.equal(res.priority, 'P1');
    assert.ok(res.labels.includes('security'));
    const issue = getIssueStore(repo).listIssues()[0];
    assert.equal(issue.priority, 'P1');
    assert.ok(issue.labels.includes('priority:high'));
    assert.ok(issue.labels.includes('scan:security'));
    assert.match(issue.body, /# Summary/);
  });
});
