import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Post-create navigation must paint the PR detail instantly from the
// POST /api/prs/create response instead of waiting on the slow full
// overview reload. seedCreatedPr inserts the optimistic entry,
// patchPrInOverview merges the full single-PR view over it.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STORE_JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/overview-store.js'),
	'utf8',
);

function extractFn(name) {
	const m = STORE_JS.match(
		new RegExp(`function ${name}\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n\\}`),
	);
	assert.ok(m, `expected function ${name} in dashboard/js/overview-store.js`);
	return { params: m[1].split(',').map((s) => s.trim()), body: m[2] };
}

const seedSrc = extractFn('seedCreatedPr');
const patchSrc = extractFn('patchPrInOverview');
const seedCreatedPr = new Function(...seedSrc.params, 'S', seedSrc.body);
const patchPrInOverview = new Function(...patchSrc.params, 'S', patchSrc.body);

const overviewWith = (openPRs) => ({
	overview: { repos: [{ repo: 'o/r', openPRs }] },
});
const created = {
	number: 42,
	title: 'feat: x',
	headRefName: 'feat-x',
	baseRefName: 'main',
	url: 'https://github.com/o/r/pull/42',
	isDraft: false,
};

describe('dashboard optimistic seed for created PRs', () => {
	it('seeds the entry so the detail view paints without a reload', () => {
		const S = overviewWith([]);
		assert.equal(
			seedCreatedPr(
				'o/r',
				created,
				{
					title: 'feat: x',
					body: 'hello',
					head: 'feat-x',
					base: 'main',
				},
				S,
			),
			true,
		);
		const pr = S.overview.repos[0].openPRs[0];
		assert.equal(pr.number, 42);
		assert.equal(pr.title, 'feat: x');
		assert.equal(pr.body, 'hello');
		assert.equal(pr.state, 'OPEN');
		assert.equal(pr.headRefName, 'feat-x');
		assert.equal(pr.ci, 'pending');
	});

	it('does not duplicate a PR that is already listed', () => {
		const S = overviewWith([{ number: 42, title: 'feat: x' }]);
		assert.equal(seedCreatedPr('o/r', created, {}, S), false);
		assert.equal(S.overview.repos[0].openPRs.length, 1);
	});

	it('returns false when the repo is not in the overview', () => {
		assert.equal(
			seedCreatedPr('o/other', created, {}, overviewWith([])),
			false,
		);
		assert.equal(seedCreatedPr('o/r', created, {}, {}), false);
		assert.equal(seedCreatedPr('o/r', {}, {}, overviewWith([])), false);
	});

	it('patch merges the full view over the seed and keeps the number', () => {
		const S = overviewWith([]);
		seedCreatedPr('o/r', created, { title: 'feat: x', body: 'hello' }, S);
		assert.equal(
			patchPrInOverview(
				'o/r',
				42,
				{
					number: 42,
					ci: 'pass',
					mergeable: 'MERGEABLE',
					additions: 10,
				},
				S,
			),
			true,
		);
		const pr = S.overview.repos[0].openPRs[0];
		assert.equal(pr.number, 42);
		assert.equal(pr.ci, 'pass');
		assert.equal(pr.mergeable, 'MERGEABLE');
		assert.equal(pr.body, 'hello');
	});

	it('patch returns false for unknown repo or PR', () => {
		const S = overviewWith([]);
		assert.equal(
			patchPrInOverview('o/other', 42, { ci: 'pass' }, S),
			false,
		);
		assert.equal(patchPrInOverview('o/r', 99, { ci: 'pass' }, S), false);
		assert.equal(patchPrInOverview('o/r', 42, null, S), false);
	});
});
