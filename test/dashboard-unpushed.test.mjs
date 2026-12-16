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
const APP = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/app.js'), 'utf8');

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
	it('suppresses local-only, nudges otherwise', () => {
		assert.equal(pick(data([branch('feat-l', { pushed: false })], true)), null);
		const out = pick(data([branch('local-only', { pushed: false }), branch('pushed-ok', { pushed: true })], true));
		assert.equal(out?.name, 'pushed-ok');
		assert.equal(pick(data([branch('feat-l', { pushed: false })], false))?.name, 'feat-l');
		assert.equal(pick(data([branch('feat-l')], undefined))?.name, 'feat-l');
		assert.equal(pick(data([branch('feat-l', { pushed: true })], true))?.name, 'feat-l');
	});
});

describe('create-PR modal warns on select and pushes from there', () => {
	it('gates the banner on fetchOk + pushed and offers a push in the action row', () => {
		assert.match(SRC, /fetchOk: j\.fetchOk === true/);
		assert.match(SRC, /data\.fetchOk && meta && meta\.pushed === false/);
		assert.match(SRC, /id="createPrPush"/);
		assert.match(SRC, /pushBranchName/);
	});

	it('posts to the push endpoint, patches caches and binds once', () => {
		assert.match(SRC, /\/api\/repos\/\$\{repo\}\/push/);
		assert.match(SRC, /mark\(data\)/);
		assert.match(SRC, /mark\(window\._branchesCache\?\.get\(repo\)\?\.data\)/);
		assert.match(
			SRC,
			/getElementById\('createPrPush'\)\?\.addEventListener\('click'/,
		);
	});

	it('only links server-supplied existingUrl for http(s) schemes', () => {
		assert.match(SRC, /\^https\?:\\\/\\\//);
		assert.match(SRC, /safeExistingUrl \? `<a href="\$\{esc\(safeExistingUrl\)\}"/);
	});
});

describe('branch bar refreshes when the window comes back', () => {
	it('force-fetches on focus/visibility/tick and repaints only the slot', () => {
		assert.match(SRC, /export async function refreshCreatePrBanner/);
		assert.match(SRC, /ensureBranches\(repo, \{ force: true \}\)/);
		assert.match(APP, /window\.addEventListener\('focus', refreshBranchBarOnReturn\)/);
		assert.match(APP, /refreshBranchBarOnReturn\(\)/);
		assert.match(APP, /visibilitychange/);
	});
});
