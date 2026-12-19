import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getScmProvider } from '../lib/scm/base.mjs';
import { normalizeGhComments, normalizeGhReviews, normalizeGhFiles } from '../lib/scm/github.mjs';
import { normalizeGlabNotes, normalizeGlabApprovals, normalizeGlabChanges } from '../lib/scm/gitlab.mjs';
import { normalizeBktComments, normalizeBktReviews, normalizeBktFiles } from '../lib/scm/bitbucket.mjs';
import { normalizeForgejoComments, normalizeForgejoReviews, normalizeForgejoFiles } from '../lib/scm/forgejo.mjs';

// Timeline is read-only: listComments returns normalized comment[],
// the server caps at 100 and degrades to [] + note. Providers stay
// dry-runnable (no exec/fetch) so this suite needs no CLIs or network.
describe('timeline provider contract', () => {
  it('all providers expose comments/reviews/files with per-forge dry-run shapes', async () => {
    for (const name of ['github', 'gitlab', 'bitbucket', 'forgejo']) {
      const p = getScmProvider(name);
      for (const fn of ['listComments', 'listReviews', 'listChangedFiles']) {
        assert.equal(typeof p[fn], 'function', `${name}.${fn} must be a function`);
        assert.ok((await p[fn]('o/r', 5, { dryRun: true })).cmd, `${name}.${fn} dry-run should print a command`);
      }
    }
    const gh = await getScmProvider('github').listComments('o/r', 5, { dryRun: true });
    assert.ok(gh.cmd.includes('--json') && gh.cmd.includes('comments'), gh.cmd);
    assert.ok((await getScmProvider('gitlab').listComments('o/r', 5, { dryRun: true })).cmd.includes('notes'));
    assert.ok((await getScmProvider('gitlab').diffPR('o/r', 5, { dryRun: true })).cmd.includes('mr diff 5 --repo o/r --raw'));
    assert.match(await getScmProvider('gitlab').diffPR('o/r', 5, { execFn: async () => ({ stdout: 'diff --git a/f b/f\n' }) }), /diff --git/);
    assert.match(await getScmProvider('bitbucket').diffPR('o/r', 5, { execFn: async () => ({ stdout: 'diff --git a/g b/g\n' }) }), /diff --git/);
    assert.ok((await getScmProvider('bitbucket').listComments('o/r', 5, { dryRun: true })).cmd.includes('pr comments 5'));
    assert.ok((await getScmProvider('forgejo').listComments('o/r', 5, { dryRun: true })).cmd.includes('/issues/5/comments'));
  });
});

describe('timeline normalization (fixtures)', () => {
  it('maps authors/bodies per forge with fallbacks, tolerates empty', () => {
    const gh = normalizeGhComments([{ id: 1, author: { login: 'amy' }, body: 'lgtm', createdAt: '2026-01-01T00:00:00Z', url: 'http://x/1' }]);
    assert.equal(gh[0].author, 'amy');
    assert.equal(normalizeGhComments([{ body: 'x' }])[0].author, 'unknown');
    const gl = normalizeGlabNotes([{ id: 2, author: { username: 'bob' }, body: 'note', created_at: '2026-02-02T00:00:00Z' }]);
    assert.equal(gl[0].author, 'bob');
    const bb = normalizeBktComments({ comments: [
      { id: 3, user: { display_name: 'cara' }, content: { raw: '<p>hi</p>' }, created_on: '2026-03-03T00:00:00Z', links: { html: { href: 'http://y' } } },
      { id: 4, deleted: true, content: { raw: 'gone' } },
    ] });
    assert.equal(bb.length, 1);
    assert.equal(bb[0].body, 'hi');
    const fj = normalizeForgejoComments([{ id: 4, user: { login: 'dan' }, body: 'ok', created_at: '2026-04-04T00:00:00Z' }], 'https://codeberg.org', 'o/r', 5);
    assert.ok(fj[0].url.includes('/o/r/pulls/5'), fj[0].url);
    assert.deepEqual([normalizeGhComments(null), normalizeGlabNotes(null), normalizeBktComments(null), normalizeForgejoComments(null, 'https://codeberg.org', 'o/r', 5)], [[], [], [], []]);
  });

  it('normalizes reviews and changed files per forge', () => {
    const rv = (x) => x[0];
    const ghR = rv(normalizeGhReviews([{ author: { login: 'amy' }, state: 'approved' }])); assert.deepEqual([ghR.author, ghR.state], ['amy', 'APPROVED']);
    const ghF = rv(normalizeGhFiles([{ filename: 'a.js', additions: 2 }])); assert.deepEqual([ghF.path, ghF.additions], ['a.js', 2]);
    assert.equal(rv(normalizeGlabApprovals({ approved_by: [{ user: { username: 'bob' } }] })).author, 'bob');
    const gl = rv(normalizeGlabChanges({ changes: [{ new_path: 'b.js', diff: '@@\n+x\n-y' }] })); assert.deepEqual([gl.path, gl.additions, gl.deletions], ['b.js', 1, 1]);
    const br = rv(normalizeBktReviews({ values: [{ user: { display_name: 'cara' } }] })); assert.deepEqual([br.author, br.state], ['cara', 'APPROVED']);
    assert.equal(rv(normalizeBktFiles({ values: [{ new: { path: 'c.js' }, lines_added: 3 }] })).path, 'c.js');
    const fj = rv(normalizeForgejoReviews([{ user: { login: 'dan' }, state: 'REQUEST_CHANGES' }])); assert.deepEqual([fj.author, fj.state], ['dan', 'CHANGES_REQUESTED']);
    assert.equal(rv(normalizeForgejoFiles([{ filename: 'd.js' }])).path, 'd.js');
  });
});
