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
const HTML = fs.readFileSync(path.join(__dirname, '..', 'dashboard/index.html'), 'utf8');

describe('dashboard PR-list autofix refresh', () => {
  it('re-renders the PR list after the post-autofix overview reload', () => {
    // load() skips render for view=prs, so the completion path must chain one.
    assert.match(HTML, /if\(prevSize !== next\.size\) load\(\{isAuto:true\}\)\.then\(\(\)=>\{ try\{ updateChrome\(\); if\(view==='prs'\|\|view==='queue'\) render\(\); \}catch\{\} \}\);/);
  });

  it('ramps up polling only while an autofix is active on the PR list', () => {
    assert.match(HTML, /function ensurePrsAutofixPoll\(\)/);
    assert.match(HTML, /if\(view!=='prs'\) return;/);
    assert.match(HTML, /if\(!\(autofixRunning\.size>0 \|\| autofixPrKeys\.size>0\)\) return;/);
  });

  it('refreshes overview on a 10s interval while polling', () => {
    assert.ok(HTML.includes('_prsAutofixPoll=setInterval(async()=>{'));
    assert.ok(HTML.includes('await load({isAuto:true}); updateChrome(); if(view===\'prs\') render();'));
    assert.match(HTML, /_prsAutofixPoll=setInterval\(async\(\)=>\{[\s\S]{0,800}?\}, 10000\)/);
  });

  it('stops polling when the autofix set empties or the view changes', () => {
    assert.match(HTML, /if\(view!=='prs'\)\{\s*if\(window\._prsAutofixPoll\)\{ clearInterval\(window\._prsAutofixPoll\); window\._prsAutofixPoll=null; \}\s*\}/);
  });

  it('caps the poll so a backgrounded tab falls back to the 60s tick', () => {
    assert.ok(HTML.includes('ensurePrsAutofixPoll'));
    assert.match(HTML, /window\._prsAutofixPoll=setInterval\(async\(\)=>\{[\s\S]*?\}, 10000\);\s*setTimeout\(\(\)=>\{ if\(window\._prsAutofixPoll\)\{ clearInterval\(window\._prsAutofixPoll\); window\._prsAutofixPoll=null; \} \}, 600000\);/);
  });
});
