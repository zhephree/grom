import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	staleViewSig,
	staleIsStale,
	diffOverview,
} from '../dashboard/js/stale-sig.js';
import { buildOverviewEvents } from '../dashboard/js/overview-notice.js';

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

	it('a new deploy env stales repo + pr views as hot', () => {
		const base = repo({ deployEnvironments: ['production'] });
		const two = repo({ deployEnvironments: ['production', 'staging'] });
		const a = ov([base]);
		const b = ov([two]);
		const sel = { repo: 'o/r', pr: '7', bug: 'gh-1' };
		assert.ok(staleIsStale(staleViewSig(a, 'repo', sel), staleViewSig(b, 'repo', sel)));
		assert.ok(staleIsStale(staleViewSig(a, 'pr', sel), staleViewSig(b, 'pr', sel)));
		assert.equal(diffOverview(a, b, 'repo', sel).hotChanged, true);
	});

	it('null/empty overviews never throw and never read stale', () => {
		assert.equal(typeof staleViewSig(null, 'queue'), 'string');
		assert.equal(typeof staleViewSig({}, 'pr', {}), 'string');
		assert.ok(!staleIsStale(null, 'x'));
		assert.ok(!staleIsStale('x', 'x'));
		assert.ok(staleIsStale('x', 'y'));
	});
});

// GROM-GR-111: the quiet tick — what the coordinator patches, and what it says.
describe('overview diff + change toasts (GROM-GR-111)', () => {
	const sel = { repo: 'o/r', pr: '7', bug: 'gh-1' };
	const d = (a, b, view = 'queue', s = sel) => diffOverview(a, b, view, s);
	const bugs = [bug({ id: 'gh-1' }), bug({ id: 'gh-2' })];

	it('reports arrivals, departures and reorders by id', () => {
		const one = ov([repo()]);
		assert.deepEqual(d(one, ov([repo({ pendingBugs: [...bugs] })])).added, ['gh-2']);
		assert.deepEqual(d(one, ov([repo({ pendingBugs: [] })], [])).removed, ['gh-1']);
		const a = ov([repo({ pendingBugs: bugs })], bugs);
		const b = ov([repo({ pendingBugs: bugs })], [...bugs].reverse());
		assert.equal(d(a, b).moved, true);
		const pa = ov([repo({ openPRs: [pr(), pr({ number: 8 })] })]);
		const pb = ov([repo({ openPRs: [pr({ number: 8 }), pr()] })]);
		assert.equal(d(pa, pb, 'prs').moved, false);
	});

	it('splits hot from cosmetic, scopes to the subject, degrades quietly', () => {
		const one = ov([repo()]);
		const hot = d(one, ov([repo({ pendingBugs: [bug({ status: 'resolved' })] })]));
		assert.deepEqual(hot.updated, ['gh-1']);
		assert.equal(hot.hotChanged, true);
		assert.equal(hot.cosmeticOnly, false);
		const cos = d(one, ov([repo({ pendingBugs: [bug({ title: 'crash!!' })] })]));
		assert.equal(cos.hotChanged, false);
		assert.equal(cos.cosmeticOnly, true);
		const other = ov([repo(), repo({ repo: 'o/other', pendingBugs: [bug({ id: 'gh-9' })] })]);
		assert.deepEqual(d(one, other, 'pr').updated, []);
		for (const [x, y] of [[null, one], [one, null], [{}, {}]])
			assert.deepEqual(d(x, y).added.concat(d(x, y).updated), []);
	});

	it('toasts departures everywhere, arrivals only off-list, drops scan churn', () => {
		const b = (id) => ({ id, repo: 'o/r' });
		const prev = ov([repo({ pendingBugs: [b('grom-1')] })]);
		const live = ov([repo({ pendingBugs: [b('grom-2')] })]);
		const bugDiff = { added: ['grom-2', 'scan-abc1'], removed: ['grom-1'] };
		const prDiff = { added: ['o/r:10'], removed: ['o/r:9'] };
		const at = (view) => buildOverviewEvents({ prev, live, view, bugDiff, prDiff });
		const closed = 'o/r#grom-1 closed';
		const merged = 'o/r#9 merged or closed';
		assert.deepEqual(at('queue'), [closed, merged, 'o/r#10 opened']);
		assert.deepEqual(at('prs'), [closed, merged, 'o/r#grom-2 opened']);
	});
});
