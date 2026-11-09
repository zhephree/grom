import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// GH #128 follow-up: a branch whose PR was created AND merged must never be
// nudged again. Squash merges leave the branch tip intact, so git
// ahead/behind checks still read the branch as "ahead" — only PR state knows
// it merged. The picker consults overview's openPRs ("all open + recent 30").
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(__dirname, '..', 'dashboard/index.html'), 'utf8');

function extractFn(name) {
  const m = HTML.match(new RegExp(`function ${name}\\(([^)]*)\\)\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `expected function ${name} in dashboard/index.html`);
  return { params: m[1].split(',').map((s) => s.trim()), body: m[2] };
}

const mergedSrc = extractFn('branchHasMergedPr');
const pickerSrc = extractFn('pickBannerCandidate');
const hasMergedPr = new Function(...mergedSrc.params, 'overview', mergedSrc.body);
const pickerFn = new Function(...pickerSrc.params, 'branchHasMergedPr', pickerSrc.body);
const pick = (data, overview) =>
  pickerFn(data, (repo, branchName) => hasMergedPr(repo, branchName, overview));

const nowSec = () => Math.floor(Date.now() / 1000);
const freshBranch = (name, extra = {}) => ({
  name, hasOpenPr: false, lastCommitAt: nowSec() - 3600, aheadOfBase: true, ...extra,
});
const baseData = (branches) => ({ repo: 'o/r', defaultBranch: 'main', branches });

describe('dashboard nudge banner ignores merged branches (GH #128)', () => {
  it('suppresses a branch whose PR merged (squash leaves the tip ahead)', () => {
    const overview = { repos: [{ repo: 'o/r', openPRs: [{ headRefName: 'feat-x', state: 'MERGED' }] }] };
    const data = baseData([freshBranch('feat-x')]);
    assert.equal(pick(data, overview), null);
  });

  it('still nudges a recent branch with no PR at all', () => {
    const overview = { repos: [{ repo: 'o/r', openPRs: [] }] };
    const data = baseData([freshBranch('feat-y')]);
    assert.equal(pick(data, overview)?.name, 'feat-y');
  });

  it('still suppresses branches with an open PR', () => {
    const overview = { repos: [{ repo: 'o/r', openPRs: [] }] };
    const data = baseData([freshBranch('feat-z', { hasOpenPr: true })]);
    assert.equal(pick(data, overview), null);
  });

  it('still suppresses the nudge when PR state is unknown', () => {
    const overview = { repos: [{ repo: 'o/r', openPRs: [] }] };
    const data = { ...baseData([freshBranch('feat-y')]), prsIncomplete: true };
    assert.equal(pick(data, overview), null);
  });

  it('prefers an unmerged branch over a merged one', () => {
    const overview = { repos: [{ repo: 'o/r', openPRs: [{ headRefName: 'feat-old', state: 'MERGED' }] }] };
    const data = baseData([freshBranch('feat-old'), freshBranch('feat-new')]);
    assert.equal(pick(data, overview)?.name, 'feat-new');
  });
});
