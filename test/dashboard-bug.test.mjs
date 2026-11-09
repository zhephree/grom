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
