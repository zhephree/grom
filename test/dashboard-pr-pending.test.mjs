import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GH #123: staring at a PR with running tests must refresh faster than the
// 60s global overview poll. Static contract for the live CI poll in renderPR().
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const JS = fs
	.readdirSync(JS_DIR)
	.filter((f) => f.endsWith('.js'))
	.sort()
	.map((f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8'))
	.join('\n');

describe('dashboard PR pending-CI live poll', () => {
  it('clears the previous CI poll on re-render (no stale overwrite)', () => {
    assert.match(JS, /if \(window\._prCiPoll\) \{\s*clearInterval\(window\._prCiPoll\);\s*window\._prCiPoll = null;\s*\}/);
  });

  it('polls while the PR is open — fast when pending, slow otherwise', () => {
    assert.match(JS, /function refreshCiState\(\)/);
    assert.ok(JS.includes("pr.ci === 'pending'"));
    assert.ok(JS.includes("String(pr.state || 'OPEN').toUpperCase() === 'OPEN'"));
    // slow poll catches a push that restarts checks after green
    assert.ok(JS.includes('10000 : 30000') || JS.includes('? 10000 : 30000'));
  });

  it('hits the single-PR endpoint on an interval', () => {
    assert.ok(JS.includes('setInterval(refreshCiState, ciPollFast'));
    assert.ok(JS.includes('/api/prs/${repo}/${prNum}'));
    assert.ok(JS.includes('refreshCiState'));
  });

  it('re-renders on checks/state change and stops when settled', () => {
    assert.match(JS, /await load\(\);\s*await renderPR\(\);\s*updateChrome\(\);/);
    assert.match(JS, /function ciRollupSig\(rollup\)/);
  });
});
