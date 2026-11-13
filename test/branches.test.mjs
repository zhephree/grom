import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getDefaultBranch, listLocalBranches, gitFetch, pushBranch, assertPushableBranch, isAheadOfBase, getBranchCommits, getBranchStat, getBranchDiff } from '../lib/git/branches.mjs';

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
    // local-only branches are the ones gh pr create --head can't use
    assert.equal(out[0].pushed, false, 'feat-b has no origin ref');
    assert.equal(out[1].pushed, true, 'local wins source but the origin ref still counts');
    assert.equal(out[2].pushed, false, 'main has no origin ref');
  });

  it('listLocalBranches marks pushed when the remote ref is listed after the local one', async () => {
    const lines = [
      'feat|1700000001|aaa1111|refs/heads/feat',
      'feat|1700000000|bbb2222|refs/remotes/origin/feat',
      'solo|1699999999|ccc3333|refs/heads/solo',
    ];
    const execFn = async () => ({ stdout: lines.join('\n') });
    const out = await listLocalBranches('/tmp/x', { execFn });
    const feat = out.find((b) => b.name === 'feat');
    assert.equal(feat.source, 'local');
    assert.equal(feat.pushed, true);
    assert.equal(out.find((b) => b.name === 'solo').pushed, false);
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

  it('assertPushableBranch accepts real refs, rejects option-shaped names', () => {
    assert.equal(assertPushableBranch('bugs/display-issues'), 'bugs/display-issues');
    assert.equal(assertPushableBranch('  feat-a  '), 'feat-a');
    for (const bad of ['', '--force', '-b', 'a..b', 'a//b', 'bad branch', 'x.lock', 'trail.', 'trail/', '.hidden']) {
      assert.throws(() => assertPushableBranch(bad), (e) => e.code === 'BAD_BRANCH', `expected BAD_BRANCH for ${JSON.stringify(bad)}`);
    }
  });

  it('pushBranch pushes to origin and surfaces git stderr', async () => {
    const calls = [];
    const ok = await pushBranch('/repo', 'feat', { execFn: async (args) => { calls.push(args); return { stdout: 'new branch\n' }; } });
    assert.deepEqual(ok, { ok: true, stdout: 'new branch' });
    assert.deepEqual(calls[0], ['-C', '/repo', 'push', 'origin', 'feat']);
    await assert.rejects(
      pushBranch('/repo', 'feat', { execFn: async () => { throw Object.assign(new Error('nope'), { stderr: 'Permission denied (publickey)' }); } }),
      (e) => e.code === 'PUSH_FAILED' && /Permission denied/.test(e.message),
    );
    await assert.rejects(pushBranch('', 'feat', {}), (e) => e.code === 'BAD_BRANCH');
  });

  it('isAheadOfBase true when rev-list count > 0', async () => {
    const execFn = async (args) => {
      if (args.includes('rev-parse')) return { stdout: 'abc\n' };
      if (args.includes('rev-list')) return { stdout: '3\n' };
      throw new Error('unexpected ' + args.join(' '));
    };
    assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn }), true);
  });

  it('isAheadOfBase false when same or not ahead', async () => {
    const execFn = async (args) => {
      if (args.includes('rev-parse')) return { stdout: 'abc\n' };
      if (args.includes('rev-list')) return { stdout: '0\n' };
      throw new Error('unexpected ' + args.join(' '));
    };
    assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn }), false);
    assert.equal(await isAheadOfBase('/tmp/x', 'main', 'main', {}), false);
  });

  it('isAheadOfBase true for a diverged branch (both sides moved)', async () => {
    const execFn = async (args) => {
      if (args.includes('rev-parse')) return { stdout: 'abc\n' };
      if (args.includes('rev-list')) return { stdout: '2\n' };
      throw new Error('unexpected ' + args.join(' '));
    };
    assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn }), true);
  });

  it('isAheadOfBase false for a spent branch whose tip is behind origin/main', async () => {
    const calls = [];
    const execFn = async (args) => {
      calls.push(args.join(' '));
      if (args.includes('rev-parse') && args.includes('origin/main')) return { stdout: 'abc\n' };
      if (args.includes('rev-list') && args.includes('origin/main')) return { stdout: '0\n' };
      throw new Error('unexpected ' + args.join(' '));
    };
    assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn }), false);
    assert.ok(calls.some((c) => c.includes('rev-list') && c.includes('origin/main')), 'must check remote rev-list');
    assert.ok(!calls.some((c) => c.includes(' rev-parse') && c.includes(' main') && !c.includes('origin/main')), 'must not fall back to local main when the remote exists');
  });

  it('isAheadOfBase falls back to local main only when origin is absent', async () => {
    const execFn = async (args) => {
      if (args.includes('rev-parse') && args.includes('origin/main')) throw new Error('no origin');
      if (args.includes('rev-parse') && !args.includes('origin/')) return { stdout: 'abc\n' };
      if (args.includes('rev-list')) return { stdout: '1\n' };
      throw new Error('unexpected ' + args.join(' '));
    };
    assert.equal(await isAheadOfBase('/tmp/x', 'feat', 'main', { execFn }), true);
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
