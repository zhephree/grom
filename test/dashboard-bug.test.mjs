import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Regression tests for the stuck bug-detail page (2026-11-09): renderBug()
// read `_isClosedBug` before its `const` declaration (temporal dead zone
// ReferenceError), so every bug page died after "Loading bug…" and never
// rendered. Static order pins — dashboard JS has no DOM here (GH #115: modules).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/bug-detail.js'), 'utf8');

describe('dashboard bug view init order', () => {
  it('_isClosedBug is initialized before _splitHtml reads it', () => {
    const decl = JS.indexOf('const _isClosedBug');
    const use = JS.indexOf('const _splitHtml = _isClosedBug');
    assert.ok(decl !== -1, 'expected a const _isClosedBug declaration');
    assert.ok(use !== -1, 'expected _splitHtml to branch on _isClosedBug');
    assert.ok(decl < use, 'declaration must precede first read (TDZ ReferenceError otherwise)');
  });

  it('unknown bug ids render a not-found card instead of hanging on Loading', () => {
    assert.match(JS, /Bug \$\{esc\(bugId\)\} not found/);
  });
});

// Scan lifecycle (2026-11-20): staged findings showed "Lifecycle · Closed"
// with a Reopen button, and reopen wrote status 'open' — a state the queue
// never lists — so the bug vanished from the queue and direct URLs 404d.
// Static pins: scan-closed must be the fixed/dismissed set, and reopen must
// restore the queue-visible 'staged' state (covered live in
// test/bug-close-reopen.test.mjs).
describe('dashboard scan lifecycle states', () => {
  it('staged scan findings are not closed', () => {
    assert.match(JS, /\['fixed', 'dismissed', 'closed', 'resolved'\]\.includes\(_bugStatus\)/);
    assert.ok(!JS.includes("_bugStatus !== 'open' && _bugStatus !== 'pending'"), 'old inverted scan check must stay gone');
  });
});

// Split close button (2026-11-09 cleanup): one continuous outer ring like
// every other .btn.primary, halves meeting at a single dimensional groove
// (engraved rule + highlight) instead of overlapped double borders.
describe('dashboard bug close split button', () => {
  const __dirname2 = path.dirname(fileURLToPath(import.meta.url));
  const COMPONENTS_DIR = path.join(__dirname2, '..', 'dashboard/styles/components');
  const COMPONENTS = fs.readdirSync(COMPONENTS_DIR).filter(f => f.endsWith('.css')).sort().map(f => fs.readFileSync(path.join(COMPONENTS_DIR, f), 'utf8')).join('\n');
  const TOKENS = fs.readFileSync(path.join(__dirname2, '..', 'dashboard/styles/tokens.css'), 'utf8');
  const splitCss = COMPONENTS.slice(COMPONENTS.indexOf('/* Split button'));

  it('halves share one outer ring with no doubled seam border', () => {
    assert.match(splitCss, /\.btn-group--split\s+\.btn\.primary:first-child\s*\{[^}]*border-right:\s*none/);
    // chained selector (0,3,0) so the caret-half radius override beats the
    // base .btn.primary CTA rule (0,2,0) — a lone .btn--split-arrow (0,1,0)
    // silently loses and the seam notches open (2026-11-09 regression)
    assert.match(splitCss, /\.btn-group--split\s+\.btn\.primary\.btn--split-arrow\s*\{[^}]*border-top-left-radius:\s*0/);
    assert.match(splitCss, /\.btn-group--split\s+\.btn\.primary\.btn--split-arrow\s*\{[^}]*border-left:\s*none/);
    assert.ok(!/margin-left:-1px/.test(splitCss), 'no border-overlap hack');
  });

  it('divider is a dimensional groove via semantic tokens', () => {
    assert.match(splitCss, /\.btn--split-arrow::before/);
    assert.match(splitCss, /background:\s*var\(--button-split-divider-shadow\)/);
    assert.match(splitCss, /box-shadow:\s*1px\s+0\s+0\s+var\(--button-split-divider-highlight\)/);
    assert.match(TOKENS, /--button-split-divider-shadow:\s*var\(--black-fade-12\)/);
    assert.match(TOKENS, /--black-fade-12:\s*rgba\(0,\s*0,\s*0,\s*0\.12\)/);
    assert.match(TOKENS, /--button-split-divider-highlight:\s*var\(--white-fade-14\)/);
  });

  it('caret is the select chevron SVG on ::after, not a text glyph', () => {
    // same stroked path the selects use (M2.5 4.5 6 8l3.5-3.5); ::after keeps
    // the primary hover/active background layers untouched
    assert.match(splitCss, /\.btn--split-arrow::after\s*\{[^}]*M2\.5\s+4\.5\s+6\s+8l3\.5-3\.5/);
    assert.match(splitCss, /stroke='%23FFFFFF'/, 'white chevron for the black light-theme primary');
    assert.match(splitCss, /:root\[data-theme=['"]dark['"]\][^{]*\.btn--split-arrow::after\s*\{[^}]*stroke='%236B7280'/, 'select-gray chevron for the white dark-theme primary');
    assert.ok(!/>▾<\/button><div class="dropdown/.test(JS), 'no triangle glyph in the split arrow markup');
  });

  it('no raw hex in the split rules', () => {
    const rules = splitCss.slice(0, splitCss.indexOf('.dropdown'));
    assert.ok(!/#[0-9a-fA-F]{3,6}/.test(rules), 'semantic vars only');
  });
});

// Autofix grace period: opening bug B within 30s of starting autofix on bug
// A rendered B as running — both no-job grace branches (fetch 404, job with
// no pid/log yet) consulted a global timestamp with no bug scoping. The
// grace must only apply to the bug that started it.
describe('dashboard autofix grace is per-bug', () => {
  it('records which bug started the grace window', () => {
    assert.match(JS, /window\._autoFixStartedBugId = bug\.id;/);
  });

  it('both grace branches require the started bug to match', () => {
    const gates = JS.match(
      /window\._autoFixStartedBugId === expectedBugId \? window\._autoFixStartedAt \|\| 0 : 0;/g,
    ) || [];
    assert.equal(gates.length, 2);
  });
});

// Detail action contract (2026-11-29 critique): bug-detail used native
// dialogs where queue/PR use drawer + toast, and the repo pill was a
// click-only span. Static pins — native dialogs only fire on click
// paths no node test can drive, so source pins are the only guard.
// backBtn keeps its shared id on purpose: app.js:480 clicks it as the
// cross-view back contract (every view renders exactly one).
describe('dashboard bug view action contract', () => {
  it('uses drawer + toast, never native dialogs', () => {
    assert.ok(!/[^a-zA-Z]alert\(/.test(JS), 'no native alert()');
    assert.ok(!/[^a-zA-Z]confirm\(/.test(JS), 'no native confirm()');
    assert.ok(!/[^a-zA-Z]prompt\(/.test(JS), 'no native prompt()');
    assert.ok(
      JS.includes('Retry promote'),
      'failed promote must offer an inline retry',
    );
    assert.ok(
      JS.includes('autoFixKillDo'),
      'kill must confirm through the drawer, not confirm()',
    );
  });

  it('repo pill is a real button', () => {
    assert.ok(
      JS.includes('<button type="button" class="bug-detail__repo-pill"'),
      'repo pill must be natively focusable',
    );
    assert.ok(
      JS.includes('aria-label="Open repo '),
      'repo pill must name its target',
    );
  });

  it('close menu flips inside the viewport instead of clipping', () => {
    // right-aligned .dropdown opened from a wrap-row start overhangs
    // the viewport's left edge on phones. measured on every open,
    // class only — same pattern as the sort-menu card flip.
    assert.ok(
      JS.includes("classList.toggle('is-flip'"),
      'close menu must flip against the viewport on open',
    );
    const splitsCss = fs.readFileSync(
      path.join(
        __dirname,
        '..',
        'dashboard/styles/components/splits.css',
      ),
      'utf8',
    );
    assert.ok(
      splitsCss.includes('.dropdown.is-flip'),
      'flipped alignment must be class-driven in CSS',
    );
    assert.ok(
      splitsCss.includes('max-width: calc(100vw - 32px)'),
      'menus must be capped to the viewport so a flip never trades a left cut for a right one',
    );
  });
});

// Toolbar weighting + touch + rail gate (2026-11-29 rescore follow-up):
// Auto-fix (CTA chain) is the single primary; scan Promote keeps its
// own promote skin without `primary` (queue parity); micro-controls
// clear 44px on coarse pointers; the rail gate lives at the 980px
// system gate in this file because it loads after utilities.css.
describe('dashboard bug toolbar weighting', () => {
  const bugCss = fs.readFileSync(
    path.join(__dirname, '..', 'dashboard/styles/views/bug.css'),
    'utf8',
  );

  it('scan Promote is not a second primary next to Auto-fix', () => {
    assert.ok(
      !JS.includes('btn primary btn--promote'),
      'Promote must not compete with the Auto-fix CTA',
    );
    assert.ok(
      JS.includes('btn btn--promote'),
      'Promote keeps its own skin, minus primary weight',
    );
  });

  it('copy/kill/collapse clear 44px on touch', () => {
    assert.ok(
      bugCss.includes('.bug-detail__autofix-kill,\n\t.bug-detail__autofix-toggle'),
      'kill and collapse must share the coarse 44px rule',
    );
    assert.ok(
      bugCss.includes('.bug-detail__copy-btn'),
      'copy button must be covered by the coarse rule',
    );
  });

  it('rail stacks at the 980px system gate', () => {
    assert.ok(
      bugCss.includes('@media (max-width: 980px)'),
      'rail gate must match the system gate, not sit at 640',
    );
  });
});

// Close/status split + consistency trio (2026-11-29 rescore follow-up):
// the toolbar answers "is it over" (fixed Close verb, terminal-only
// menu); workflow statuses live in the rail as a segmented control.
// Trio: no inline handlers, no raw-hex token fallback, SHA in mono.
describe('dashboard bug close/status split', () => {
  it('close menu carries terminal states only', () => {
    assert.ok(
      !JS.includes('data-status="'),
      'statuses must not share the close menu',
    );
    assert.ok(
      JS.includes('data-state="resolved"') &&
        JS.includes('data-state="dismissed"'),
      'menu keeps exactly Resolved + Dismissed',
    );
    assert.ok(
      !JS.includes('Close · '),
      'primary is a fixed verb, never last-used state',
    );
  });

  it('workflow statuses live in the rail as a segmented group', () => {
    assert.ok(
      JS.includes('data-rail-status="${v}"') &&
        JS.includes("'in_progress'") &&
        JS.includes("'blocked'") &&
        JS.includes("'in_review'") &&
        JS.includes("'open'"),
      'rail must offer all four workflow statuses',
    );
    assert.ok(
      JS.includes('role="group" aria-label="Workflow status"'),
      'segmented control must announce itself as a group',
    );
    assert.ok(
      JS.includes('applyWorkflowStatus(item.dataset.railStatus'),
      'rail and the old menu path must share one applier',
    );
  });

  it('consistency trio holds', () => {
    // .onclick property assignment is the file's drawer pattern —
    // the finding was inline onclick="..." HTML attributes.
    assert.ok(!/onclick="/.test(JS), 'no inline handlers');
    const bugCss = fs.readFileSync(
      path.join(__dirname, '..', 'dashboard/styles/views/bug.css'),
      'utf8',
    );
    assert.ok(
      !bugCss.includes('--border, #333'),
      'no raw-hex token fallback',
    );
    assert.ok(
      JS.includes('<span class="mono">${esc(bug.introducedIn.sha'),
      'SHA renders in mono per the Mono Rule',
    );
  });
});
