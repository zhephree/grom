import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Regression: PR zhephree/devflow#120 italicized the entire right rail.
// Its body ends with `_Doc Drift PRs can be [configured here](https://app.detail.dev/org_72f0ad82-…)._`
// and mdToHtml's italic regex paired the prose `_` with an underscore inside
// the URL, emitting `</em>` inside the broken href — an unclosed <em> that
// swallowed the rest of the page. Generated <a>/<code> tags are now stashed
// before emphasis parsing, so URL underscores can't pair with prose markers.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UTILS_JS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/utils.js'), 'utf8');

function loadMd() {
  const start = UTILS_JS.indexOf('function esc(s)');
  const anchor = '\n\treturn text;\n}';
  const end = UTILS_JS.indexOf(anchor, UTILS_JS.indexOf('function mdToHtml(md)')) + anchor.length;
  assert.ok(start !== -1 && end > start, 'esc/mdToHtml must be extractable from dashboard/js/utils.js');
  const src = UTILS_JS.slice(start, end).replace(/^export /gm, '');
  return new Function(`${src}; return { esc, mdToHtml };`)();
}

describe('dashboard mdToHtml emphasis vs URLs', () => {
  it('emphasis wrapping a link with underscores stays balanced with href intact', () => {
    const { mdToHtml } = loadMd();
    const out = mdToHtml('_Doc Drift PRs can be [configured here](https://app.detail.dev/org_72f0ad82-565d-4fd5-9694-27e5ca00187a/settings/repos/repo_eafc6d8a-4d8a-402c-83f5-e4b751dff4fd/doc-drift)._');
    const opens = (out.match(/<em>/g) || []).length;
    const closes = (out.match(/<\/em>/g) || []).length;
    assert.equal(opens, closes, `unbalanced <em>: ${out}`);
    assert.ok(
      out.includes('<a href="https://app.detail.dev/org_72f0ad82-565d-4fd5-9694-27e5ca00187a/settings/repos/repo_eafc6d8a-4d8a-402c-83f5-e4b751dff4fd/doc-drift"'),
      `href broken: ${out}`,
    );
  });

  it('plain *italic*, _italic_ and **bold** still render', () => {
    const { mdToHtml } = loadMd();
    const out = mdToHtml('this is *italic* and _also italic_ and **bold** done');
    assert.ok(out.includes('<em>italic</em>'), out);
    assert.ok(out.includes('<em>also italic</em>'), out);
    assert.ok(out.includes('<strong>bold</strong>'), out);
  });

  it('non-http(s) link schemes render as plain text, never a clickable href', () => {
    const { mdToHtml } = loadMd();
    for (const md of [
      '[x](javascript:alert(document.domain))',
      '[x](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg)',
      '[x](vbscript:msgbox(1))',
    ]) {
      const out = mdToHtml(md);
      assert.ok(!/<a\s/i.test(out), `clickable link from ${md}: ${out}`);
    }
    const ok = mdToHtml('[t](https://x.com/?a=1&b=2)');
    assert.ok(ok.includes('<a href="https://x.com/?a=1&amp;b=2"'), ok);
  });
});
