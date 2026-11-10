import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { staleViewSig, staleIsStale } from '../dashboard/js/stale-sig.js';

// GH #113: "new version of this page" banner. The auto-refresh swaps data
// but never re-renders — per-view signatures decide whether the banner goes
// up, so unrelated changes must not nag the user.
const pr = (over = {}) => ({
	number: 7,
	title: 'fix thing',
	body: 'details',
	state: 'OPEN',
	ci: 'pass',
	mergeable: 'MERGEABLE',
	isDraft: false,
	reviewDecision: '',
	headRefName: 'fix/x',
	baseRefName: 'main',
	statusCheckRollup: [{ name: 'tests', conclusion: 'SUCCESS' }],
	...over,
});
const bug = (over = {}) => ({
	id: 'gh-1',
	title: 'crash',
	status: 'open',
	priority: 'P1',
	summary: 'stack trace',
	filePath: 'a.js',
	...over,
});
const ov = (repos, queue) => ({
	generatedAt: '2026-11-10T00:00:00Z',
	repos,
	queue: queue ?? repos.flatMap((r) => r.pendingBugs || []),
});
const repo = (over = {}) => ({
	repo: 'o/r',
	pendingBugs: [bug()],
	openPRs: [pr()],
	deployedSha: 'abc',
	...over,
});

describe('stale view signatures (GH #113)', () => {
	it('identical overviews produce identical signatures for every view', () => {
		const a = ov([repo()]);
		const b = ov([repo()]);
		for (const view of ['queue', 'prs', 'pr', 'bug', 'repo', 'repos']) {
			const sel = { repo: 'o/r', pr: '7', bug: 'gh-1' };
			assert.equal(
				staleViewSig(a, view, sel),
				staleViewSig(b, view, sel),
			);
		}
	});

	it('queue goes stale on a new bug, prs does not', () => {
		const a = ov([repo()]);
		const r2 = repo({ pendingBugs: [bug(), bug({ id: 'gh-2' })] });
		const b = ov([r2]);
		assert.ok(
			staleIsStale(staleViewSig(a, 'queue'), staleViewSig(b, 'queue')),
		);
		assert.ok(
			!staleIsStale(staleViewSig(a, 'prs'), staleViewSig(b, 'prs')),
		);
	});

	it('queue goes stale on reorder even with the same bugs', () => {
		const bugs = [bug({ id: 'gh-1' }), bug({ id: 'gh-2' })];
		const a = ov([repo({ pendingBugs: bugs })], bugs);
		const b = ov([repo({ pendingBugs: bugs })], [...bugs].reverse());
		assert.ok(
			staleIsStale(staleViewSig(a, 'queue'), staleViewSig(b, 'queue')),
		);
	});

	it('a CI flip stales prs + pr detail but not queue', () => {
		const a = ov([repo()]);
		const b = ov([repo({ openPRs: [pr({ ci: 'fail' })] })]);
		const sel = { repo: 'o/r', pr: '7', bug: 'gh-1' };
		assert.ok(staleIsStale(staleViewSig(a, 'prs'), staleViewSig(b, 'prs')));
		assert.ok(
			staleIsStale(
				staleViewSig(a, 'pr', sel),
				staleViewSig(b, 'pr', sel),
			),
		);
		assert.ok(
			!staleIsStale(staleViewSig(a, 'queue'), staleViewSig(b, 'queue')),
		);
	});

	it('a new PR stales prs but not queue or an unrelated pr detail', () => {
		const a = ov([repo()]);
		const b = ov([repo({ openPRs: [pr(), pr({ number: 8 })] })]);
		assert.ok(staleIsStale(staleViewSig(a, 'prs'), staleViewSig(b, 'prs')));
		assert.ok(
			!staleIsStale(
				staleViewSig(a, 'pr', { repo: 'o/r', pr: '7' }),
				staleViewSig(b, 'pr', { repo: 'o/r', pr: '7' }),
			),
		);
		assert.ok(
			!staleIsStale(staleViewSig(a, 'queue'), staleViewSig(b, 'queue')),
		);
	});

	it('closing a bug stales queue + bug detail', () => {
		const a = ov([repo()]);
		const b = ov([repo({ pendingBugs: [] })], []);
		assert.ok(
			staleIsStale(staleViewSig(a, 'queue'), staleViewSig(b, 'queue')),
		);
		assert.ok(
			staleIsStale(
				staleViewSig(a, 'bug', { bug: 'gh-1' }),
				staleViewSig(b, 'bug', { bug: 'gh-1' }),
			),
		);
	});

	it('a bug title change stales bug detail and queue', () => {
		const a = ov([repo()]);
		const b = ov([repo({ pendingBugs: [bug({ title: 'crash!!' })] })]);
		assert.ok(
			staleIsStale(
				staleViewSig(a, 'bug', { bug: 'gh-1' }),
				staleViewSig(b, 'bug', { bug: 'gh-1' }),
			),
		);
		assert.ok(
			staleIsStale(staleViewSig(a, 'queue'), staleViewSig(b, 'queue')),
		);
	});

	it('repo view ignores changes in other repos', () => {
		const a = ov([repo(), repo({ repo: 'o/other' })]);
		const b = ov([
			repo(),
			repo({ repo: 'o/other', openPRs: [pr({ ci: 'fail' })] }),
		]);
		assert.ok(
			!staleIsStale(
				staleViewSig(a, 'repo', { repo: 'o/r' }),
				staleViewSig(b, 'repo', { repo: 'o/r' }),
			),
		);
		assert.ok(
			staleIsStale(
				staleViewSig(a, 'repo', { repo: 'o/other' }),
				staleViewSig(b, 'repo', { repo: 'o/other' }),
			),
		);
	});

	it('null/empty overviews never throw and never read stale', () => {
		assert.equal(typeof staleViewSig(null, 'queue'), 'string');
		assert.equal(typeof staleViewSig({}, 'pr', {}), 'string');
		assert.ok(!staleIsStale(null, 'x'));
		assert.ok(!staleIsStale('x', 'x'));
		assert.ok(staleIsStale('x', 'y'));
	});
});
