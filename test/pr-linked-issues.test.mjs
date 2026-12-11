import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// GH #130: "Closes #123" in a PR body is a linked bug — it renders as a link,
// shows in the header, and is what the close flows close. These pin the
// backend half: keyword extraction plus the detail-first/closes-fallback
// resolution every close path (attemptPrAction, CLI, ship, server view) uses.
describe('PR closes-links are linked bugs', () => {
  it('extractClosesIssueIds covers Fixes/Resolves variants', async () => {
    const { extractClosesIssueIds } = await import('../lib/scm/github.mjs');
    assert.deepEqual(extractClosesIssueIds('Fixes #12, Resolves #34'), ['12', '34']);
    assert.deepEqual(extractClosesIssueIds('Closed #56 and fix: #78'), ['56', '78']);
    assert.deepEqual(extractClosesIssueIds('Fix bug_72f0e824-6f89-43f6-ad63-fe35a7c46219 and Closes #102'), ['102']);
    assert.deepEqual(extractClosesIssueIds('prefix #99 has no keyword'), []);
    assert.deepEqual(extractClosesIssueIds(null), []);
  });

  it('prLinkedBugId prefers detail id, falls back to first closes id', async () => {
    const base = await import('../lib/scm/base.mjs');
    const gh = { name: 'github', extractBugId: () => null, extractLinkedIssueIds: base.extractLinkedIssueIdsFromBody };
    assert.equal(base.prLinkedBugId({ body: 'Closes #123' }, gh), 'gh-123');
    assert.equal(base.prLinkedBugId({ body: 'fixes #1 and Resolves #2' }, gh), 'gh-1');
    assert.equal(base.prLinkedBugId({ body: 'no link here' }, gh), null);
    assert.equal(base.prLinkedBugId({ body: 'bare #99 is not a close' }, gh), null);
    // explicit bug id wins over closes
    assert.equal(
      base.prLinkedBugId({ body: 'bug_abc Closes #9', detailBugId: 'bug_abc' }, gh),
      'bug_abc'
    );
    // forgejo prefix follows the provider
    const fj = { name: 'forgejo', extractBugId: () => null, extractLinkedIssueIds: base.extractLinkedIssueIdsFromBody };
    assert.equal(base.prLinkedBugId({ body: 'Closes #7' }, fj), 'forgejo-7');
    // gitlab MRs map to gl-N (149)
    const gl = { name: 'gitlab', extractBugId: () => null, extractLinkedIssueIds: base.extractLinkedIssueIdsFromBody };
    assert.equal(base.prLinkedBugId({ body: 'Closes #9' }, gl), 'gl-9');
    assert.deepEqual(base.prLinkedIssueIds({ body: 'Fixes #11, Fixes #12' }, gh), ['11', '12']);
  });

  it('ghPrList attaches linkedIssueIds alongside detailBugId', async () => {
    const { ghPrList } = await import('../lib/scm/github.mjs');
    const execFn = async (args) => {
      const isOpen = args.includes('open');
      const prs = isOpen
        ? [{ number: 10, title: 'with closes', headRefName: 'fix-thing', body: 'Closes #123', statusCheckRollup: [], state: 'OPEN', url: 'https://x/10', mergeCommit: { oid: 'abc1234' } }]
        : [];
      return { stdout: JSON.stringify(prs) };
    };
    const prs = await ghPrList('acme/repo', { execFn });
    assert.equal(prs.length, 1);
    assert.deepEqual(prs[0].linkedIssueIds, ['123']);
    assert.deepEqual([prs[0].detailBugId, prs[0].mergeSha], [null, 'abc1234']);
  });

  it('closesToBugId maps the first closes id to a bug id', async () => {
    const closesToBugId = (await import('../lib/scm/base.mjs')).closesToBugId;
    assert.equal(closesToBugId(['123'], 'github'), 'gh-123');
    assert.equal(closesToBugId(['7'], 'forgejo'), 'forgejo-7');
    assert.equal(closesToBugId(['42'], 'gitlab'), 'gl-42');
    assert.equal(closesToBugId([], 'github'), null);
  });

  it('prLinkedBugId resolves grom ids verbatim on every SCM (GROM-21)', async () => {
    const base = await import('../lib/scm/base.mjs');
    const gh = { name: 'github', extractBugId: () => null, extractLinkedIssueIds: base.extractLinkedIssueIdsFromBody };
    const fj = { name: 'forgejo', extractBugId: () => null, extractLinkedIssueIds: base.extractLinkedIssueIdsFromBody };
    assert.equal(base.prLinkedBugId({ body: 'Closes grom-21' }, gh), 'grom-21');
    assert.equal(base.prLinkedBugId({ body: 'fixes GROM-21 and Resolves: Grom-22' }, fj), 'grom-21');
    assert.equal(base.prLinkedBugId({ body: 'bare grom-21 is not a close' }, gh), null);
    // first-id order preserved: gh still wins when it comes first
    assert.equal(base.prLinkedBugId({ body: 'Closes #7 and grom-21' }, gh), 'gh-7');
    assert.deepEqual(base.prLinkedIssueIds({ body: 'Closes grom-21, Fixes #12' }, gh), ['12', 'grom-21']);
  });

  it('closesToBugId passes grom ids through (GROM-21)', async () => {
    const closesToBugId = (await import('../lib/scm/base.mjs')).closesToBugId;
    assert.equal(closesToBugId(['grom-21'], 'github'), 'grom-21');
    assert.equal(closesToBugId(['GROM-21'], 'forgejo'), 'grom-21');
  });

  it('code spans are not linked bugs on any provider (GH #145 phantom gh-123)', async () => {
    const gh = await import('../lib/scm/github.mjs');
    const gl = await import('../lib/scm/gitlab.mjs');
    const bb = await import('../lib/scm/bitbucket.mjs');
    const fj = await import('../lib/scm/forgejo.mjs');
    const fns = {
      github: gh.extractClosesIssueIds,
      gitlab: gl.extractLinkedIssueIds,
      bitbucket: bb.extractLinkedIssueIds,
      forgejo: fj.extractLinkedIssueIds,
    };
    // PR #145's Testing section discussed `Closes #123` / `Fixes#5` in
    // backticks — those phantom refs became linkedIssueIds ["123","5","142"]
    // and the header rendered gh-123.
    const body = [
      'cover linkify cases (`Closes #123` single link, `Fixes#5`, untouched)',
      '```',
      'Closes #999',
      '```',
      'Closes #142, #143',
    ].join('\n');
    for (const [name, fn] of Object.entries(fns)) {
      assert.deepEqual(fn(body), ['142'], name);
    }
  });

  it('code spans are not bug ids on any provider', async () => {
    const { extractBugId: gh } = await import('../lib/scm/github.mjs');
    const { extractBugId: gl } = await import('../lib/scm/gitlab.mjs');
    const { extractBugId: bb } = await import('../lib/scm/bitbucket.mjs');
    const { extractBugId: fj } = await import('../lib/scm/forgejo.mjs');
    for (const [name, fn] of Object.entries({ github: gh, gitlab: gl, bitbucket: bb, forgejo: fj })) {
      assert.equal(fn('discusses `bug_deadbeef` in code, real scan-abc-123'), 'scan-abc-123', name);
      assert.equal(fn('only `gh-123` in ticks'), null, name);
    }
  });
});
