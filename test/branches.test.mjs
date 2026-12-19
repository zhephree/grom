import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultBranch, listLocalBranches, listWorktrees, listBranchesNotMerged, branchNetEmpty, branchPatchMerged, gitFetch, pushBranch, assertPushableBranch, isAheadOfBase, getBranchCommits, getBranchCommitMessages, getBranchStat, getBranchDiff } from '../lib/git/branches.mjs';

describe('git branches helper', () => {
	it('getDefaultBranch parses symref, falls back, never throws', async () => {
		assert.deepEqual(await getDefaultBranch('/tmp/x', { execFn: async () => ({ stdout: 'refs/remotes/origin/main\n' }) }), { name: 'main', source: 'symref' });
		const ls = async (args) => {
			if (args.includes('symbolic-ref')) throw new Error('nope');
			return { stdout: 'ref: refs/heads/master\tHEAD\n' };
		};
		assert.deepEqual(await getDefaultBranch('/tmp/x', { execFn: ls }), { name: 'master', source: 'ls-remote' });
		assert.deepEqual(await getDefaultBranch('/tmp/x', { execFn: async () => { throw new Error('down'); } }), { name: 'main', source: 'fallback' });
		assert.deepEqual(await getDefaultBranch('/tmp/x', { execFn: async () => { throw new Error('down'); }, apiFallback: async () => 'develop' }), { name: 'develop', source: 'api' });
	});

	it('listLocalBranches strips origin, dedups, marks pushed, caps 50', async () => {
		const lines = [
			'feat-b|1700000002|abc1234|refs/heads/feat-b',
			'feat-a|1700000001|def5678|refs/remotes/origin/feat-a',
			'feat-a|1700000000|aaa1111|refs/heads/feat-a',
			'main|1699999999|mmm0000|refs/heads/main',
			'origin/HEAD|1699999998|x|refs/remotes/origin/HEAD',
		];
		const out = await listLocalBranches('/tmp/x', { execFn: async () => ({ stdout: lines.join('\n') + '\n' }) });
		assert.equal(out.length, 3);
		assert.equal(out[1].source, 'local');
		assert.equal(out[1].pushed, true);
		assert.equal(out[0].pushed, false);
		const many = Array.from({ length: 60 }, (_, i) => `b${i}|${1700000000 - i}|sha${i}|refs/heads/b${i}`);
		assert.equal((await listLocalBranches('/tmp/x', { execFn: async () => ({ stdout: many.join('\n') }) })).length, 50);
		const p = 'worktree /r\nHEAD a\nbranch refs/heads/main\n\nworktree /w\nHEAD b\nbranch refs/heads/f\nlocked\n\nworktree /d\nHEAD a\ndetached\n';
		const o = await listWorktrees('/r', { execFn: async () => ({ stdout: p }) });
		assert.equal(o.length, 3);
		assert.equal(o[1].branch, 'f');
		assert.deepEqual(await listWorktrees('/r', { execFn: async () => { throw new Error('x'); } }), []);
	});

	it('merged-check helpers: notMerged set, empty diff, all-minus cherry', async () => {
		assert.deepEqual([...await listBranchesNotMerged('/r', 'main', { execFn: async () => ({ stdout: 'a\nb\n' }) })], ['a', 'b']);
		assert.equal(await listBranchesNotMerged('/r', 'main', { execFn: async () => { throw new Error('x'); } }), null);
		assert.equal(await branchNetEmpty('/r', 'main', 'feat', { execFn: async () => ({ stdout: '' }) }), true);
		assert.equal(await branchNetEmpty('/r', 'main', 'feat', { execFn: async () => ({ stdout: 'a.js\n' }) }), false);
		assert.equal(await branchPatchMerged('/r', 'main', 'feat', { execFn: async () => ({ stdout: '- abc\n- def\n' }) }), true);
		assert.equal(await branchPatchMerged('/r', 'main', 'feat', { execFn: async () => ({ stdout: '- abc\n+ ghi\n' }) }), false);
	});

	it('gitFetch swallows failure, push validates and surfaces stderr', async () => {
		assert.equal((await gitFetch('/tmp/x', { execFn: async () => ({ stdout: '' }) })).ok, true);
		assert.equal((await gitFetch('/tmp/x', { execFn: async () => { throw new Error('offline'); } })).ok, false);
		assert.equal(assertPushableBranch('bugs/display-issues'), 'bugs/display-issues');
		for (const bad of ['', '--force', 'a..b', 'bad branch']) {
			assert.throws(() => assertPushableBranch(bad), (e) => e.code === 'BAD_BRANCH');
		}
		const calls = [];
		const ok = await pushBranch('/repo', 'feat', { execFn: async (args) => { calls.push(args); return { stdout: 'new branch\n' }; } });
		assert.deepEqual(ok, { ok: true, stdout: 'new branch' });
		await assert.rejects(
			pushBranch('/repo', 'feat', { execFn: async () => { throw Object.assign(new Error('nope'), { stderr: 'Permission denied (publickey)' }); } }),
			(e) => e.code === 'PUSH_FAILED',
		);
	});

	it('isAheadOfBase counts rev-list and prefers origin/main', async () => {
		const mk = (n) => async (args) => {
			if (args.includes('rev-parse')) return { stdout: 'abc\n' };
			if (args.includes('rev-list')) return { stdout: String(n) + '\n' };
			throw new Error('unexpected');
		};
		assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn: mk(3) }), true);
		assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn: mk(0) }), false);
		assert.equal(await isAheadOfBase('/tmp/x', 'main', 'main', {}), false);
		const calls = [];
		const spent = async (args) => {
			calls.push(args.join(' '));
			if (args.includes('rev-parse') && args.includes('origin/main')) return { stdout: 'abc\n' };
			if (args.includes('rev-list')) return { stdout: '0\n' };
			throw new Error('unexpected');
		};
		assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn: spent }), false);
		assert.ok(calls.some((c) => c.includes('origin/main')));
	});

	it('commits/stat/diff fall back and truncate, never throw', async () => {
		const calls = [];
		const execFn = async (args) => {
			calls.push(args.join(' '));
			if (args.includes('origin/main..feat')) throw new Error('no origin');
			if (args.includes('main..feat')) return { stdout: 'abc feat\n' };
			throw new Error('unexpected');
		};
		assert.equal(await getBranchCommits('/tmp/x', 'main', 'feat', { execFn }), 'abc feat');
		assert.equal(await getBranchCommits('/tmp/x', 'main', 'main', {}), '');
		assert.equal(await getBranchCommitMessages('/tmp/x', 'main', 'feat', { execFn: async () => ({ stdout: 'fix: a\n\nbody a\x1efix: b\x1e' }) }), 'fix: a\n\nbody a\n---\nfix: b');
		assert.equal(await getBranchCommitMessages('/tmp/x', 'main', 'main', {}), '');
		assert.equal(await getBranchStat('/tmp/x', 'main', 'feat', { execFn: async () => ({ stdout: ' a.txt | 2 ++\n' }) }), 'a.txt | 2 ++');
		const big = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
		const out = await getBranchDiff('/tmp/x', 'main', 'feat', { execFn: async () => ({ stdout: big }) });
		assert.equal(out.truncated, true);
		assert.ok(out.diff.split('\n').length <= 400);
		assert.deepEqual(await getBranchDiff('/tmp/x', 'main', 'feat', { execFn: async () => { throw new Error('down'); } }), { diff: '', truncated: false });
	});
});
