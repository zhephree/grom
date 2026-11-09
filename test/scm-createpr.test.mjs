import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getScmProvider } from '../lib/scm/base.mjs';

describe('scm createPR parity', () => {
  it('all four expose createPR + listBranches', () => {
    for (const name of ['github', 'gitlab', 'bitbucket', 'forgejo']) {
      const p = getScmProvider(name);
      assert.equal(typeof p.createPR, 'function', `${name}.createPR`);
      assert.equal(typeof p.listBranches, 'function', `${name}.listBranches`);
    }
  });

  it('github happy path parses url/number', async () => {
    const p = getScmProvider('github');
    const r = await p.createPR('o/r', { head: 'feat', base: 'main', title: 'hi' }, { execFn: async () => ({ stdout: 'https://github.com/o/r/pull/12\n' }) });
    assert.equal(r.number, 12);
    assert.equal(r.url, 'https://github.com/o/r/pull/12');
    assert.equal(r.headRefName, 'feat');
  });

  it('github ALREADY_EXISTS maps with url', async () => {
    const p = getScmProvider('github');
    const err = await p.createPR('o/r', { head: 'feat', base: 'main', title: 'hi' }, { execFn: async () => { const e = new Error('a pull request for feat already exists: https://github.com/o/r/pull/9'); e.stderr = e.message; throw e; } }).catch((e) => e);
    assert.equal(err.code, 'ALREADY_EXISTS');
    assert.equal(err.existingNumber, 9);
  });

  it('github ENOENT maps to PROVIDER_MISSING', async () => {
    const p = getScmProvider('github');
    const err = await p.createPR('o/r', { head: 'a', base: 'main', title: 't' }, { execFn: async () => { const e = new Error('spawn gh ENOENT'); e.code = 'ENOENT'; throw e; } }).catch((e) => e);
    assert.equal(err.code, 'PROVIDER_MISSING');
  });

  it('gitlab happy path + draft passthrough', async () => {
    const p = getScmProvider('gitlab');
    const r = await p.createPR('g/p', { head: 'feat', base: 'main', title: 't', draft: true }, { execFn: async () => ({ stdout: 'https://gitlab.com/g/p/-/merge_requests/7\n' }) });
    assert.equal(r.number, 7);
    assert.equal(r.isDraft, true);
  });

  it('gitlab ENOENT maps to PROVIDER_MISSING', async () => {
    const p = getScmProvider('gitlab');
    const err = await p.createPR('g/p', { head: 'a', base: 'main', title: 't' }, { execFn: async () => { const e = new Error('spawn glab ENOENT'); e.code = 'ENOENT'; throw e; } }).catch((e) => e);
    assert.equal(err.code, 'PROVIDER_MISSING');
  });

  it('bitbucket draft warns not fails', async () => {
    const p = getScmProvider('bitbucket');
    const r = await p.createPR('o/r', { head: 'feat', base: 'main', title: 't', draft: true }, { execFn: async () => ({ stdout: JSON.stringify({ id: 3, links: { html: { href: 'https://bitbucket.org/o/r/pull-requests/3' } } }) }) });
    assert.equal(r.number, 3);
    assert.equal(r.isDraft, false);
    assert.match(r.warning || '', /draft not supported/);
  });

  it('bitbucket missing bb maps to PROVIDER_MISSING', async () => {
    const p = getScmProvider('bitbucket');
    const err = await p.createPR('o/r', { head: 'a', base: 'main', title: 't' }, { execFn: async () => { const e = new Error('spawn bb ENOENT'); e.code = 'ENOENT'; throw e; } }).catch((e) => e);
    assert.equal(err.code, 'PROVIDER_MISSING');
  });

  it('forgejo happy path + ALREADY_EXISTS', async () => {
    const p = getScmProvider('forgejo');
    const payload = { number: 5, html_url: 'https://codeberg.org/o/r/pulls/5', head: { ref: 'feat' }, base: { ref: 'main' } };
    const okFetch = async () => ({ ok: true, json: async () => payload, text: async () => JSON.stringify(payload) });
    const r = await p.createPR('o/r', { head: 'feat', base: 'main', title: 't' }, { fetchFn: okFetch, config: { hosts: {} } });
    assert.equal(r.number, 5);
    const dupFetch = async () => ({ ok: false, status: 409, text: async () => 'already exists' });
    const err = await p.createPR('o/r', { head: 'feat', base: 'main', title: 't' }, { fetchFn: dupFetch, config: { hosts: {} } }).catch((e) => e);
    assert.equal(err.code, 'ALREADY_EXISTS');
  });

  it('branch mappers sort missing dates last', async () => {
    const gh = getScmProvider('github');
    const out = await gh.listBranches('o/r', { execFn: async () => ({ stdout: JSON.stringify([{ name: 'b', commit: { sha: 'abc', commit: { committer: { date: '2026-01-01T00:00:00Z' } } } }, { name: 'nodate', commit: {} }]) }) });
    assert.equal(out.find((b) => b.name === 'nodate').lastCommitAt, 0);
    assert.equal(out.length, 2);
  });
});

describe('ghPrList openOnly', () => {
  it('skips the recent call when openOnly is set', async () => {
    const { ghPrList } = await import('../lib/scm/github.mjs');
    const prs = [{ number: 1, title: 'a', headRefName: 'feat', state: 'OPEN' }];
    let calls = 0;
    const execFn = async () => { calls++; return { stdout: JSON.stringify(prs) }; };
    const out = await ghPrList('o/r', { execFn, openOnly: true });
    assert.equal(calls, 1);
    assert.equal(out.length, 1);
  });

  it('still fetches both without openOnly', async () => {
    const { ghPrList } = await import('../lib/scm/github.mjs');
    const prs = [{ number: 1, title: 'a', headRefName: 'feat', state: 'OPEN' }];
    let calls = 0;
    const execFn = async () => { calls++; return { stdout: JSON.stringify(prs) }; };
    await ghPrList('o/r', { execFn });
    assert.equal(calls, 2);
  });
});
