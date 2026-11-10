import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultBranch, listLocalBranches, gitFetch, isAheadOfBase, getBranchCommits, getBranchStat, getBranchDiff } from '../lib/git/branches.mjs';

describe('git branches helper', () => {
  it('getDefaultBranch parses symbolic-ref', async () => {
    const execFn = async () => ({ stdout: 'refs/remotes/origin/main\n' });
    const r = await getDefaultBranch('/tmp/x', { execFn });
    assert.deepEqual(r, { name: 'main', source: 'symref' });
  });

  it('getDefaultBranch falls back to ls-remote then main', async () => {
    const execFn = async (args) => {
      if (args.includes('symbolic-ref')) throw new Error('nope');
      return { stdout: 'ref: refs/heads/master\tHEAD\n' };
    };
    const r = await getDefaultBranch('/tmp/x', { execFn });
    assert.deepEqual(r, { name: 'master', source: 'ls-remote' });
    const r2 = await getDefaultBranch('/tmp/x', { execFn: async () => { throw new Error('down'); } });
    assert.deepEqual(r2, { name: 'main', source: 'fallback' });
  });

  it('getDefaultBranch never throws, uses apiFallback hook', async () => {
    const r = await getDefaultBranch('/tmp/x', { execFn: async () => { throw new Error('down'); }, apiFallback: async () => 'develop' });
    assert.deepEqual(r, { name: 'develop', source: 'api' });
  });

  it('listLocalBranches strips origin/, dedups local-wins, caps 50, keeps sort', async () => {
    const lines = [
      'feat-b|1700000002|abc1234|refs/heads/feat-b',
      'feat-a|1700000001|def5678|refs/remotes/origin/feat-a',
      'feat-a|1700000000|aaa1111|refs/heads/feat-a',
      'main|1699999999|mmm0000|refs/heads/main',
      'origin/HEAD|1699999998|x|refs/remotes/origin/HEAD',
    ];
    const execFn = async () => ({ stdout: lines.join('\n') + '\n' });
    const out = await listLocalBranches('/tmp/x', { execFn });
    assert.equal(out.length, 3);
    assert.equal(out[0].name, 'feat-b');
    assert.equal(out[1].name, 'feat-a');
    assert.equal(out[1].source, 'local');
    assert.equal(out[2].name, 'main');
  });

  it('listLocalBranches caps at 50', async () => {
    const lines = Array.from({ length: 60 }, (_, i) => `b${i}|${1700000000 - i}|sha${i}|refs/heads/b${i}`);
    const execFn = async () => ({ stdout: lines.join('\n') });
    const out = await listLocalBranches('/tmp/x', { execFn });
    assert.equal(out.length, 50);
    assert.equal(out[0].name, 'b0');
  });

  it('gitFetch swallows failure', async () => {
    const ok = await gitFetch('/tmp/x', { execFn: async () => ({ stdout: '' }) });
    assert.equal(ok.ok, true);
    const bad = await gitFetch('/tmp/x', { execFn: async () => { throw new Error('offline'); } });
    assert.equal(bad.ok, false);
    assert.match(bad.warning || '', /offline/);
  });

  it('isAheadOfBase true when rev-list count > 0', async () => {
    const execFn = async (args) => {
      if (args.includes('merge-base')) return { stdout: '' };
      if (args.includes('rev-list')) return { stdout: '3\n' };
      throw new Error('unexpected');
    };
    assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn }), true);
  });

  it('isAheadOfBase false when same or not ancestor', async () => {
    const execFn = async (args) => {
      if (args.includes('merge-base')) throw Object.assign(new Error('not ancestor'), { code: 1 });
      throw new Error('unexpected');
    };
    assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn }), false);
    assert.equal(await isAheadOfBase('/tmp/x', 'main', 'main', {}), false);
  });

  it('getBranchCommits returns oneline log, falls back to local base', async () => {
    const calls = [];
    const execFn = async (args) => {
      calls.push(args.join(' '));
      if (args.includes('origin/main..feat')) throw new Error('no origin');
      if (args.includes('main..feat')) return { stdout: 'abc feat\n' };
      throw new Error('unexpected ' + args.join(' '));
    };
    assert.equal(await getBranchCommits('/tmp/x', 'main', 'feat', { execFn }), 'abc feat');
    assert.ok(calls[0].includes('origin/main..feat'));
  });

  it('getBranchCommits never throws, empty on same or error', async () => {
    assert.equal(await getBranchCommits('/tmp/x', 'main', 'main', {}), '');
    assert.equal(await getBranchCommits('/tmp/x', 'main', 'feat', { execFn: async () => { throw new Error('down'); } }), '');
  });

  it('getBranchStat returns stat text', async () => {
    const execFn = async () => ({ stdout: ' a.txt | 2 ++\n' });
    assert.equal(await getBranchStat('/tmp/x', 'main', 'feat', { execFn }), 'a.txt | 2 ++');
  });

  it('getBranchDiff truncates lines and chars, never throws', async () => {
    const big = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n');
    const execFn = async () => ({ stdout: big });
    const out = await getBranchDiff('/tmp/x', 'main', 'feat', { execFn });
    assert.equal(out.truncated, true);
    assert.ok(out.diff.split('\n').length <= 400);
    const out2 = await getBranchDiff('/tmp/x', 'main', 'feat', { execFn, maxChars: 100 });
    assert.ok(out2.diff.length <= 100);
    assert.equal(out2.truncated, true);
    const empty = await getBranchDiff('/tmp/x', 'main', 'feat', { execFn: async () => { throw new Error('down'); } });
    assert.deepEqual(empty, { diff: '', truncated: false });
  });
});
