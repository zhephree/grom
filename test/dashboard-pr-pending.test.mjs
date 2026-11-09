import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GH #123: staring at a PR with running tests must refresh faster than the
// 60s global overview poll. Static contract for the live CI poll in renderPR().
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(__dirname, '..', 'dashboard/index.html'), 'utf8');

describe('dashboard PR pending-CI live poll', () => {
  it('clears the previous CI poll on re-render (no stale overwrite)', () => {
    assert.match(HTML, /if\(window\._prCiPoll\)\{ clearInterval\(window\._prCiPoll\); window\._prCiPoll=null; \}/);
  });

  it('polls only while checks are pending on an open PR', () => {
    assert.match(HTML, /function refreshCiState\(\)/);
    assert.match(HTML, /if\(pr\.ci==='pending' && String\(pr\.state\|\|'OPEN'\)\.toUpperCase\(\)==='OPEN'\)/);
  });

  it('hits the single-PR endpoint on a 10s interval', () => {
    assert.ok(HTML.includes('ciPoll=setInterval(refreshCiState, 10000)'));
    assert.ok(HTML.includes('/api/prs/${repo}/${prNum}'));
    assert.ok(HTML.includes('refreshCiState'));
  });

  it('re-renders on checks/state change and stops when settled', () => {
    assert.match(HTML, /await load\(\); await renderPR\(\); updateChrome\(\);/);
    assert.match(HTML, /function ciRollupSig\(rollup\)/);
  });
});
