import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// Regression tests for the stuck bug-detail page (2026-11-09): renderBug()
// read `_isClosedBug` before its `const` declaration (temporal dead zone
// ReferenceError), so every bug page died after "Loading bug…" and never
// rendered. Static order pins — the dashboard is inline JS with no DOM here.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(__dirname, '..', 'dashboard/index.html'), 'utf8');

describe('dashboard bug view init order', () => {
  it('_isClosedBug is initialized before _splitHtml reads it', () => {
    const decl = HTML.indexOf('const _isClosedBug');
    const use = HTML.indexOf('const _splitHtml = _isClosedBug');
    assert.ok(decl !== -1, 'expected a const _isClosedBug declaration');
    assert.ok(use !== -1, 'expected _splitHtml to branch on _isClosedBug');
    assert.ok(decl < use, 'declaration must precede first read (TDZ ReferenceError otherwise)');
  });

  it('unknown bug ids render a not-found card instead of hanging on Loading', () => {
    assert.match(HTML, /Bug \$\{esc\(bugId\)\} not found/);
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
    assert.ok(!/>▾<\/button><div class="dropdown/.test(HTML), 'no triangle glyph in the split arrow markup');
  });

  it('no raw hex in the split rules', () => {
    const rules = splitCss.slice(0, splitCss.indexOf('.dropdown'));
    assert.ok(!/#[0-9a-fA-F]{3,6}/.test(rules), 'semantic vars only');
  });
});
