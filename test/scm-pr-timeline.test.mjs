import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getScmProvider } from '../lib/scm/base.mjs';
import { normalizeGhComments } from '../lib/scm/github.mjs';
import { normalizeGlabNotes } from '../lib/scm/gitlab.mjs';
import { normalizeBbActivities } from '../lib/scm/bitbucket.mjs';
import { normalizeForgejoComments } from '../lib/scm/forgejo.mjs';

// Timeline is read-only: listComments returns normalized comment[],
// the server caps at 100 and degrades to [] + note. Providers stay
// dry-runnable (no exec/fetch) so this suite needs no CLIs or network.
describe('timeline provider contract', () => {
  for (const name of ['github', 'gitlab', 'bitbucket', 'forgejo']) {
    it(`${name} exposes listComments`, () => {
      const p = getScmProvider(name);
      assert.equal(typeof p.listComments, 'function', `${name}.listComments must be a function`);
    });
  }

  it('github dry-run shows pr view comments fetch', async () => {
    const r = await getScmProvider('github').listComments('o/r', 5, { dryRun: true });
    assert.ok(r.dryRun);
    assert.ok(r.cmd.includes('--json') && r.cmd.includes('comments'), r.cmd);
  });

  it('gitlab dry-run hits the notes API', async () => {
    const r = await getScmProvider('gitlab').listComments('o/r', 5, { dryRun: true });
    assert.ok(r.dryRun);
    assert.ok(r.cmd.includes('notes'), r.cmd);
  });

  it('bitbucket dry-run probes activities', async () => {
    const r = await getScmProvider('bitbucket').listComments('o/r', 5, { dryRun: true });
    assert.ok(r.dryRun);
    assert.ok(r.cmd.includes('activities'), r.cmd);
  });

  it('forgejo dry-run hits the issue comments endpoint', async () => {
    const r = await getScmProvider('forgejo').listComments('o/r', 5, { dryRun: true });
    assert.ok(r.dryRun);
    assert.ok(r.cmd.includes('/issues/5/comments'), r.cmd);
  });
});

describe('timeline normalization (fixtures)', () => {
  it('github maps author login + body', () => {
    const out = normalizeGhComments([{ id: 1, author: { login: 'amy' }, body: 'lgtm', createdAt: '2026-01-01T00:00:00Z', url: 'http://x/1' }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].author, 'amy');
    assert.equal(out[0].body, 'lgtm');
    assert.equal(out[0].createdAt, '2026-01-01T00:00:00Z');
  });

  it('github falls back to unknown author', () => {
    const out = normalizeGhComments([{ body: 'x' }]);
    assert.equal(out[0].author, 'unknown');
  });

  it('gitlab maps username + created_at', () => {
    const out = normalizeGlabNotes([{ id: 2, author: { username: 'bob' }, body: 'note', created_at: '2026-02-02T00:00:00Z' }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].author, 'bob');
    assert.equal(out[0].createdAt, '2026-02-02T00:00:00Z');
  });

  it('bitbucket filters to comment activities and strips html', () => {
    const out = normalizeBbActivities({ values: [
      { update: { state: 'approved' } },
      { comment: { id: 3, user: { display_name: 'cara' }, content: { raw: '<p>hi</p>' }, created_on: '2026-03-03T00:00:00Z', links: { html: { href: 'http://y' } } } },
    ] });
    assert.equal(out.length, 1);
    assert.equal(out[0].author, 'cara');
    assert.equal(out[0].body, 'hi');
    assert.equal(out[0].url, 'http://y');
  });

  it('forgejo maps login + falls back url to the PR thread', () => {
    const out = normalizeForgejoComments([{ id: 4, user: { login: 'dan' }, body: 'ok', created_at: '2026-04-04T00:00:00Z' }], 'https://codeberg.org', 'o/r', 5);
    assert.equal(out.length, 1);
    assert.equal(out[0].author, 'dan');
    assert.ok(out[0].url.includes('/o/r/pulls/5'), out[0].url);
  });

  it('normalizers tolerate empty input', () => {
    assert.deepEqual(normalizeGhComments(null), []);
    assert.deepEqual(normalizeGlabNotes(null), []);
    assert.deepEqual(normalizeBbActivities(null), []);
    assert.deepEqual(normalizeForgejoComments(null, 'https://codeberg.org', 'o/r', 5), []);
  });
});
