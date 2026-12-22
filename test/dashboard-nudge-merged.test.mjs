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
const BRANCHES_JS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/branches.js'), 'utf8');

function extractFn(name) {
  const m = BRANCHES_JS.match(new RegExp(`function ${name}\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n\\}`));
  assert.ok(m, `expected function ${name} in dashboard/js/branches.js`);
  return { params: m[1].split(',').map((s) => s.trim()), body: m[2] };
}

const mergedSrc = extractFn('branchHasMergedPr');
const pickerSrc = extractFn('pickBannerCandidate');
// module bodies read shared state via S — inject a minimal { overview } stand-in
const hasMergedPr = new Function(...mergedSrc.params, 'S', mergedSrc.body);
const pickerFn = new Function(...pickerSrc.params, 'branchHasMergedPr', 'S', pickerSrc.body);
const pick = (data, overview) =>
  pickerFn(
    data,
    (repo, branchName, branch) => hasMergedPr(repo, branchName, branch, { overview }),
    { overview },
  );

const nowSec = () => Math.floor(Date.now() / 1000);
const freshBranch = (name, extra = {}) => ({
  name, hasOpenPr: false, lastCommitAt: nowSec() - 3600, aheadOfBase: true, ...extra,
});
const baseData = (branches) => ({ repo: 'o/r', defaultBranch: 'main', branches });

describe('dashboard nudge banner ignores merged branches (GH #128)', () => {
	it('suppresses merged, open-PR and unknown-PR-state branches', () => {
		const merged = { repos: [{ repo: 'o/r', openPRs: [{ headRefName: 'feat-x', state: 'MERGED' }] }] };
		assert.equal(pick(baseData([freshBranch('feat-x')]), merged), null); assert.equal(pick(baseData([freshBranch('feat-flag', { hasMergedPr: true })]), { repos: [{ repo: 'o/r', openPRs: [] }] }), null);
		const open = { repos: [{ repo: 'o/r', openPRs: [] }] };
		assert.equal(pick(baseData([freshBranch('feat-z', { hasOpenPr: true })]), open), null);
		const unknown = { repos: [{ repo: 'o/r', openPRs: [] }] };
		assert.equal(pick({ ...baseData([freshBranch('feat-y')]), prsIncomplete: true }, unknown), null);
	});

	it('nudges unmerged branches and prefers them over merged ones', () => {
		const overview = { repos: [{ repo: 'o/r', openPRs: [{ headRefName: 'feat-old', state: 'MERGED' }] }] };
		assert.equal(pick(baseData([freshBranch('feat-y')]), { repos: [{ repo: 'o/r', openPRs: [] }] })?.name, 'feat-y');
		assert.equal(pick(baseData([freshBranch('feat-old'), freshBranch('feat-new')]), overview)?.name, 'feat-new');
	});

	it('never nudges scan/autofix branches (fix/scan-*)', () => {
		const overview = { repos: [{ repo: 'o/r', openPRs: [] }] };
		assert.equal(pick(baseData([freshBranch('fix/scan-dead-code-ca86f0')]), overview), null);
		// a human branch alongside is still picked
		assert.equal(pick(baseData([freshBranch('fix/scan-dead-code-ca86f0'), freshBranch('feat-y')]), overview)?.name, 'feat-y');
	});
});
