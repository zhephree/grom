import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GH #125: the PR list kept showing the old row status after an autofix
// completed in the background. load() early-returns for view='prs'
// (updateChrome only, no render), so the fresh overview never painted, and
// nothing re-polled while the autofix was running (PR detail has 7s/10s
// polls; the list only had the 60s global tick). Static contract for the
// list-level follow-up poll in refreshAutofixRunning().
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const JS = fs
	.readdirSync(JS_DIR)
	.filter((f) => f.endsWith('.js'))
	.sort()
	.map((f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8'))
	.join('\n');

describe('dashboard PR-list autofix refresh', () => {
  it('re-renders the PR list after the post-autofix overview reload', () => {
    // load() skips render for view=prs, so the completion path must chain one.
    assert.ok(JS.includes('if (prevSize !== next.size)'));
    assert.ok(JS.includes("if (S.view === 'prs' || S.view === 'queue') render();"));
  });

  it('ramps up polling only while an autofix is active on the PR list', () => {
    assert.match(JS, /function ensurePrsAutofixPoll\(\)/);
    assert.match(JS, /if \(S\.view !== 'prs'\) return;/);
    assert.match(JS, /if \(!\(S\.autofixRunning\.size > 0 \|\| S\.autofixPrKeys\.size > 0\)\) return;/);
  });

  it('refreshes overview on a 10s interval while polling', () => {
    assert.ok(JS.includes('window._prsAutofixPoll = setInterval(async () => {'));
    assert.ok(JS.includes('await load({ isAuto: true });'));
    assert.ok(JS.includes("if (S.view === 'prs') render();"));
    assert.match(JS, /window\._prsAutofixPoll = setInterval\(async \(\) => \{[\s\S]{0,1200}?\}, 10000\)/);
  });

  it('stops polling when the autofix set empties or the view changes', () => {
    assert.match(JS, /if \(S\.view !== 'prs'\) \{\s*if \(window\._prsAutofixPoll\)/);
  });

  it('caps the poll so a backgrounded tab falls back to the 60s tick', () => {
    assert.ok(JS.includes('ensurePrsAutofixPoll'));
    assert.match(
      JS,
      /setTimeout\(\(\) => \{\s*if \(window\._prsAutofixPoll\) \{\s*clearInterval\(window\._prsAutofixPoll\);\s*window\._prsAutofixPoll = null;\s*\}\s*\}, 600000\);/,
    );
  });
});
