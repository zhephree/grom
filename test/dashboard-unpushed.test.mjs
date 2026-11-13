import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// A branch that only exists locally can't be PR'd: gh pr create is always
// called with --head, which skips gh's push/fork prompt, so GitHub is handed
// a ref it has never seen and answers with a four-line GraphQL wall. The
// modal has to say so on select — and offer the push rather than make the
// user leave and run it by hand.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/branches.js'), 'utf8');

function extractFn(name) {
  const m = SRC.match(new RegExp(`function ${name}\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `expected function ${name} in dashboard/js/branches.js`);
  return { params: m[1].split(',').map((s) => s.trim()), body: m[2] };
}

const pickerSrc = extractFn('pickBannerCandidate');
const pickerFn = new Function(...pickerSrc.params, 'branchHasMergedPr', 'S', pickerSrc.body);
const pick = (data) => pickerFn(data, () => false, { overview: null });

const nowSec = () => Math.floor(Date.now() / 1000);
const branch = (name, extra = {}) => ({
  name, hasOpenPr: false, lastCommitAt: nowSec() - 3600, aheadOfBase: true, ...extra,
});
const data = (branches, fetchOk) => ({ repo: 'o/r', defaultBranch: 'main', branches, fetchOk });

describe('nudge banner skips heads that are not on the remote', () => {
  it('suppresses a local-only branch', () => {
    assert.equal(pick(data([branch('feat-l', { pushed: false })], true)), null);
  });

  it('still nudges when the fetch failed (flag computed from stale refs)', () => {
    assert.equal(pick(data([branch('feat-l', { pushed: false })], false))?.name, 'feat-l');
  });

  it('still nudges when pushed is unknown (API branch lists carry no flag)', () => {
    assert.equal(pick(data([branch('feat-l')], undefined))?.name, 'feat-l');
  });

  it('nudges a pushed branch as before', () => {
    assert.equal(pick(data([branch('feat-l', { pushed: true })], true))?.name, 'feat-l');
  });

  it('skips only the unpushed one, not its pushed sibling', () => {
    const out = pick(data([branch('local-only', { pushed: false }), branch('pushed-ok', { pushed: true })], true));
    assert.equal(out?.name, 'pushed-ok');
  });
});

describe('create-PR modal warns on select and pushes from there', () => {
  it('reads fetchOk off the branch list response', () => {
    assert.match(SRC, /fetchOk: j\.fetchOk === true/);
  });

  it('gates the banner on fetchOk and the pushed flag', () => {
    assert.match(SRC, /data\.fetchOk && meta && meta\.pushed === false/);
  });

  it('offers an inline push button carrying the branch name', () => {
    assert.match(SRC, /data-push-branch="\$\{esc\(h\)\}"/);
    assert.match(SRC, /data-push-branch\]/);
  });

  it('posts to the push endpoint and patches both the modal and the cache', () => {
    assert.match(SRC, /\/api\/repos\/\$\{repo\}\/push/);
    assert.match(SRC, /mark\(data\)/);
    assert.match(SRC, /mark\(window\._branchesCache\?\.get\(repo\)\?\.data\)/);
  });

  it('binds the handler once per rendered modal, not per warning refresh', () => {
    assert.match(SRC, /warnBox\.dataset\.pushBound/);
  });
});
