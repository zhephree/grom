import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRemote, getScmForHost } from '../lib/discover.mjs';
import { getScmProvider } from '../lib/scm/base.mjs';
import { getBugSource } from '../lib/bugs/base.mjs';

describe('forgejo host mapping', () => {
  it('getScmForHost maps forgejo', () => {
    const cfg = { hosts: { 'git.myco.com': 'forgejo' }, defaults: { scm: 'github' } };
    assert.equal(getScmForHost('git.myco.com', cfg), 'forgejo');
  });

  it('getScmForHost normalizes gitea alias', () => {
    const cfg = { hosts: { 'gitea.example.com': 'gitea' }, defaults: { scm: 'github' } };
    assert.equal(getScmForHost('gitea.example.com', cfg), 'forgejo');
  });

  it('getScmForHost case-insensitive', () => {
    const cfg = { hosts: { 'GIT.MYCO.COM': 'ForgeJo' }, defaults: { scm: 'github' } };
    assert.equal(getScmForHost('git.myco.com', cfg), 'forgejo');
  });

  it('getScmProvider returns forgejo', () => {
    const p = getScmProvider('forgejo');
    assert.equal(p.name, 'forgejo');
    assert.ok(typeof p.listPRs === 'function');
  });

  it('getScmProvider gitea alias', () => {
    const p = getScmProvider('gitea');
    assert.equal(p.name, 'forgejo');
  });

  it('getBugSource returns forgejo', () => {
    const p = getBugSource('forgejo');
    assert.equal(p.name, 'forgejo');
  });

  it('getBugSource gitea alias', () => {
    const p = getBugSource('gitea');
    assert.equal(p.name, 'forgejo');
  });
});

describe('parseRemote with forgejo N-part', () => {
  it('keeps 3-part for forgejo', () => {
    const cfg = { hosts: { 'git.myco.com': 'forgejo' }, defaults: { scm: 'github' } };
    const r = parseRemote('git@git.myco.com:group/subgroup/repo.git', cfg);
    assert.ok(r);
    assert.equal(r.host, 'git.myco.com');
    assert.equal(r.fullName, 'group/subgroup/repo');
  });

  it('keeps 2-part for forgejo', () => {
    const cfg = { hosts: { 'codeberg.org': 'forgejo' }, defaults: { scm: 'github' } };
    const r = parseRemote('https://codeberg.org/owner/repo.git', cfg);
    assert.ok(r);
    assert.equal(r.fullName, 'owner/repo');
  });

  it('forgejo https with subgroup', () => {
    const cfg = { hosts: { 'git.myco.com': 'forgejo' }, defaults: { scm: 'github' } };
    const r = parseRemote('https://git.myco.com/team/group/project', cfg);
    assert.ok(r);
    assert.equal(r.fullName, 'team/group/project');
  });

  it('github still rejects 3-part', () => {
    const cfg = { hosts: {}, defaults: { scm: 'github' } };
    const r = parseRemote('git@github.com:org/team/repo.git', cfg);
    assert.equal(r, null);
  });
});

describe('forgejo providers mocked fetch', () => {
  it('listPRs shape with mocked fetch', async () => {
    const origFetch = global.fetch;
    const fakePrs = [{ number: 1, title: 'hello', head: { ref: 'feat/x' }, base: { ref: 'trunk' }, body: 'bug_abc', state: 'open', mergeable: true, html_url: 'https://codeberg.org/o/r/pulls/1' }];
    global.fetch = async () => ({ ok: true, json: async () => fakePrs });
    const { forgejoProvider } = await import('../lib/scm/forgejo.mjs');
    const prs = await forgejoProvider.listPRs('o/r');
    assert.equal(prs.length, 1);
    assert.equal(prs[0].number, 1);
    assert.equal(prs[0].branch, 'feat/x');
    assert.equal(prs[0].headRefName, 'feat/x');
    assert.equal(prs[0].baseRefName, 'trunk');
    global.fetch = origFetch;
  });

  it('listPRs falls back to flat fields', async () => {
    const origFetch = global.fetch;
    const fakePrs = [{ number: 2, title: 'legacy', head_branch: 'feat/legacy', base_branch: 'main', body: '', state: 'open', mergeable: true, html_url: 'https://codeberg.org/o/r/pulls/2' }];
    global.fetch = async () => ({ ok: true, json: async () => fakePrs });
    const { forgejoProvider } = await import('../lib/scm/forgejo.mjs');
    const prs = await forgejoProvider.listPRs('o/r');
    assert.equal(prs[0].headRefName, 'feat/legacy');
    assert.equal(prs[0].baseRefName, 'main');
    assert.equal(prs[0].branch, 'feat/legacy');
    global.fetch = origFetch;
  });

  it('getPR reads nested head/base refs', async () => {
    const origFetch = global.fetch;
    const fakePr = { number: 3, title: 'view', head: { ref: 'fix/bug_abc123' }, base: { ref: 'trunk' }, body: '', state: 'open', mergeable: true, html_url: 'https://codeberg.org/o/r/pulls/3' };
    global.fetch = async () => ({ ok: true, json: async () => fakePr });
    const { forgejoProvider } = await import('../lib/scm/forgejo.mjs');
    const pr = await forgejoProvider.getPR('o/r', 3);
    assert.equal(pr.headRefName, 'fix/bug_abc123');
    assert.equal(pr.baseRefName, 'trunk');
    global.fetch = origFetch;
  });

  it('listBugs shape with mocked fetch', async () => {
    const origFetch = global.fetch;
    const fakeIssues = [{ number: 42, title: 'oops', body: 'body', labels: [{ name: 'p0' }, { name: 'security' }], html_url: 'https://codeberg.org/o/r/issues/42', created_at: '2024-01-01T00:00:00Z' }];
    global.fetch = async () => ({ ok: true, json: async () => fakeIssues });
    const { forgejoProvider } = await import('../lib/bugs/forgejo.mjs');
    const bugs = await forgejoProvider.listBugs('o/r');
    assert.equal(bugs.length, 1);
    assert.equal(bugs[0].id, 'forgejo-42');
    assert.equal(bugs[0].priority, 'P1');
    assert.equal(bugs[0].isSecurityVulnerability, true);
    global.fetch = origFetch;
  });
});

describe('forgejo close routing (regression: forgejo ids must not fall through to detail)', () => {
  // closeBugAndIssues runs discovery + caches an (empty) overview — point the
  // cache at a temp dir so tests never touch the real ~/.cache/devflow.
  let tmpCache;
  let origCache;
  before(() => {
    origCache = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });
  after(() => {
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    fs.rmSync(tmpCache, { recursive: true, force: true });
  });

  const forgejoConfig = { scanRoots: [], repos: {}, defaults: { bugs: 'forgejo', scm: 'forgejo' } };

  it('dry-run reports forgejo source, not detail', async () => {
    const { closeBugAndIssues } = await import('../lib/close.mjs');
    const res = await closeBugAndIssues('forgejo-42', 'resolved', { dryRun: true, config: forgejoConfig });
    assert.equal(res.source, 'forgejo');
    assert.equal(res.commands.length, 1);
    assert.ok(res.commands[0].includes('/api/v1/repos/REPO/issues/42'), `unexpected command: ${res.commands[0]}`);
    assert.ok(!res.commands[0].includes('detail bugs close'), `must not route to detail CLI: ${res.commands[0]}`);
  });

  it('forgejo- prefix wins even when defaults are github', async () => {
    const { closeBugAndIssues } = await import('../lib/close.mjs');
    const cfg = { scanRoots: [], repos: {}, defaults: { bugs: 'github', scm: 'github' } };
    const res = await closeBugAndIssues('forgejo-42', 'resolved', { dryRun: true, config: cfg });
    assert.equal(res.source, 'forgejo');
  });

  it('real close PATCHes state=closed via the forgejo api', async () => {
    const origFetch = global.fetch;
    let seen = null;
    global.fetch = async (url, opts = {}) => {
      seen = { url, opts };
      return { ok: true, json: async () => ({ id: 42, state: 'closed' }) };
    };
    try {
      const { closeBugAndIssues } = await import('../lib/close.mjs');
      const res = await closeBugAndIssues('forgejo-42', 'resolved', { config: forgejoConfig, repo: 'o/r' });
      assert.equal(res.source, 'forgejo');
      assert.ok(seen.url.includes('/api/v1/repos/o/r/issues/42'), `unexpected url: ${seen.url}`);
      assert.equal(seen.opts.method, 'PATCH');
      assert.ok(String(seen.opts.body).includes('"closed"'), `unexpected body: ${seen.opts.body}`);
      assert.equal(res.forgejoResult.closed, true);
    } finally {
      global.fetch = origFetch;
    }
  });

  it('already-closed forgejo error is swallowed', async () => {
    const origFetch = global.fetch;
    global.fetch = async () => ({ ok: false, status: 422, text: async () => 'already closed' });
    try {
      const { closeBugAndIssues } = await import('../lib/close.mjs');
      const res = await closeBugAndIssues('forgejo-42', 'resolved', { config: forgejoConfig, repo: 'o/r' });
      assert.equal(res.source, 'forgejo');
      assert.equal(res.forgejoResult.alreadyClosed, true);
    } finally {
      global.fetch = origFetch;
    }
  });
});
