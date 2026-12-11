import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseRemote, getScmForHost } from '../lib/discover.mjs';
import { getScmProvider } from '../lib/scm/base.mjs';
import { getBugSource } from '../lib/bugs/base.mjs';

describe('forgejo host mapping', () => {
	it('maps forgejo + gitea alias, case-insensitive, on providers', () => {
		const cfg = { hosts: { 'git.myco.com': 'forgejo' }, defaults: { scm: 'github' } };
		assert.equal(getScmForHost('git.myco.com', cfg), 'forgejo');
		assert.equal(getScmForHost('gitea.example.com', { hosts: { 'gitea.example.com': 'gitea' }, defaults: { scm: 'github' } }), 'forgejo');
		assert.equal(getScmForHost('git.myco.com', { hosts: { 'GIT.MYCO.COM': 'ForgeJo' }, defaults: { scm: 'github' } }), 'forgejo');
		assert.equal(getScmProvider('forgejo').name, 'forgejo');
		assert.equal(getScmProvider('gitea').name, 'forgejo');
		assert.equal(getBugSource('forgejo').name, 'forgejo');
		assert.equal(getBugSource('gitea').name, 'forgejo');
	});
});

describe('parseRemote with forgejo N-part', () => {
	it('keeps 2- and 3-part names, github still rejects 3-part', () => {
		const cfg = { hosts: { 'git.myco.com': 'forgejo' }, defaults: { scm: 'github' } };
		assert.equal(parseRemote('git@git.myco.com:group/subgroup/repo.git', cfg).fullName, 'group/subgroup/repo');
		assert.equal(parseRemote('https://codeberg.org/owner/repo.git', { hosts: { 'codeberg.org': 'forgejo' }, defaults: { scm: 'github' } }).fullName, 'owner/repo');
		assert.equal(parseRemote('https://git.myco.com/team/group/project', cfg).fullName, 'team/group/project');
		assert.equal(parseRemote('git@github.com:org/team/repo.git', { hosts: {}, defaults: { scm: 'github' } }), null);
	});
});

describe('forgejo providers mocked fetch', () => {
	it('listPRs/getPR read nested and flat refs', async () => {
		const origFetch = global.fetch;
		try {
			global.fetch = async () => ({ ok: true, json: async () => [{ number: 1, title: 'hello', head: { ref: 'feat/x' }, base: { ref: 'trunk' }, body: 'bug_abc', state: 'open', mergeable: true, html_url: 'https://codeberg.org/o/r/pulls/1' }] });
			const { forgejoProvider } = await import('../lib/scm/forgejo.mjs');
			const prs = await forgejoProvider.listPRs('o/r');
			assert.equal(prs[0].headRefName, 'feat/x');
			global.fetch = async () => ({ ok: true, json: async () => [{ number: 2, title: 'legacy', head_branch: 'feat/legacy', base_branch: 'main', body: '', state: 'open', mergeable: true, html_url: 'https://codeberg.org/o/r/pulls/2' }] });
			assert.equal((await forgejoProvider.listPRs('o/r'))[0].baseRefName, 'main');
			global.fetch = async () => ({ ok: true, json: async () => ({ number: 3, title: 'view', head: { ref: 'fix/bug_abc123' }, base: { ref: 'trunk' }, body: '', state: 'open', mergeable: true, html_url: 'https://codeberg.org/o/r/pulls/3', merged_commit_id: 'aaa1111' }) });
			const view = await forgejoProvider.getPR('o/r', 3);
			assert.deepEqual([view.headRefName, view.mergeSha], ['fix/bug_abc123', 'aaa1111']);
		} finally {
			global.fetch = origFetch;
		}
	});

	it('forgejoPrList queries state=all unless openOnly', async () => {
		const origFetch = global.fetch;
		const origUrl = process.env.FORGEJO_URL;
		const seen = [];
		process.env.FORGEJO_URL = 'https://forgejo.test';
		global.fetch = async (url) => {
			seen.push(String(url));
			return { ok: true, json: async () => [] };
		};
		try {
			const { forgejoPrList } = await import('../lib/scm/forgejo.mjs');
			await forgejoPrList('o/r', {});
			await forgejoPrList('o/r', { openOnly: false });
			await forgejoPrList('o/r', { openOnly: true });
			const pulls = seen.filter((u) => u.includes('/pulls?'));
			assert.equal(pulls.length, 3);
			assert.ok(pulls[0].includes('state=all'), `default should ask all, got: ${pulls[0]}`);
			assert.ok(pulls[1].includes('state=all'), `openOnly:false should ask all, got: ${pulls[1]}`);
			assert.ok(pulls[2].includes('state=open'), `openOnly should ask open, got: ${pulls[2]}`);
		} finally {
			global.fetch = origFetch;
			if (origUrl === undefined) delete process.env.FORGEJO_URL;
			else process.env.FORGEJO_URL = origUrl;
		}
	});

	it('listBugs maps labels to priority/security', async () => {		const origFetch = global.fetch;
		try {
			global.fetch = async () => ({ ok: true, json: async () => [{ number: 42, title: 'oops', body: 'body', labels: [{ name: 'p0' }, { name: 'security' }], html_url: 'https://codeberg.org/o/r/issues/42', created_at: '2024-01-01T00:00:00Z' }] });
			const { forgejoProvider } = await import('../lib/bugs/forgejo.mjs');
			const bugs = await forgejoProvider.listBugs('o/r');
			assert.equal(bugs[0].id, 'forgejo-42');
			assert.equal(bugs[0].priority, 'P1');
			assert.equal(bugs[0].isSecurityVulnerability, true);
		} finally {
			global.fetch = origFetch;
		}
	});

	it('createBug resolves label names to numeric IDs (forgejo create takes int64)', async () => {
		const origFetch = global.fetch;
		const seen = [];
		global.fetch = async (url, opts = {}) => {
			seen.push({ url: String(url), opts });
			const u = String(url);
			if (u.endsWith('/labels?limit=100')) {
				return { ok: true, json: async () => [{ id: 5, name: 'priority:low' }] };
			}
			if (u.endsWith('/labels') && opts.method === 'POST') {
				const name = JSON.parse(String(opts.body)).name;
				return { ok: true, json: async () => ({ id: 9, name }) };
			}
			return { ok: true, json: async () => ({ number: 3, html_url: 'https://codeberg.org/o/r/issues/3' }) };
		};
		try {
			const { forgejoProvider } = await import('../lib/bugs/forgejo.mjs');
			const created = await forgejoProvider.createBug('o/r', { title: 't', labels: ['priority:low', 42], status: 'in_review' });
			const post = seen.find(s => s.opts.method === 'POST' && /\/issues$/.test(s.url));
			assert.ok(post, 'expected a POST /issues call');
			assert.deepEqual(JSON.parse(String(post.opts.body)).labels, [5, 42, 9]);
			assert.equal(created.id, 'forgejo-3');
		} finally {
			global.fetch = origFetch;
		}
	});
});

describe('forgejo close routing (regression: forgejo ids must not fall through to detail)', () => {
  // closeBugAndIssues runs discovery + caches an (empty) overview — point the
  // cache at a temp dir so tests never touch the real ~/.cache/grom.
  let tmpCache;
  let origCache;
  before(() => {
    origCache = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
  });
  after(() => {
    if (origCache === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = origCache;
    fs.rmSync(tmpCache, { recursive: true, force: true });
  });

  const forgejoConfig = { scanRoots: [], repos: {}, defaults: { bugs: 'forgejo', scm: 'forgejo' } };

  it('dry-run reports forgejo source, prefix wins over github defaults', async () => {
    const { closeBugAndIssues } = await import('../lib/close.mjs');
    const res = await closeBugAndIssues('forgejo-42', 'resolved', { dryRun: true, config: forgejoConfig });
    assert.equal(res.source, 'forgejo');
    assert.ok(res.commands[0].includes('/api/v1/repos/REPO/issues/42'), `unexpected command: ${res.commands[0]}`);
    assert.ok(!res.commands[0].includes('detail bugs close'), `must not route to detail CLI: ${res.commands[0]}`);
    const gh = await closeBugAndIssues('forgejo-42', 'resolved', { dryRun: true, config: { scanRoots: [], repos: {}, defaults: { bugs: 'github', scm: 'github' } } });
    assert.equal(gh.source, 'forgejo');
  });

  it('real close PATCHes state=closed via the forgejo api', async () => {
    const origFetch = global.fetch;
    const seen = [];
    global.fetch = async (url, opts = {}) => {
      seen.push({ url, opts });
      const u = String(url);
      if (u.includes('/labels')) {
        if (opts && opts.method === 'PUT') return { ok: true, json: async () => ({}) };
        return { ok: true, json: async () => [{ id: 7, name: 'agent' }, { id: 1, name: 'bug' }] };
      }
      if (opts && opts.method === 'PATCH') return { ok: true, json: async () => ({ id: 42, state: 'closed' }) };
      return { ok: true, json: async () => ({ id: 42, state: 'open', labels: [{ name: 'agent' }, { name: 'bug' }] }) };
    };
    try {
      const { closeBugAndIssues } = await import('../lib/close.mjs');
      const res = await closeBugAndIssues('forgejo-42', 'resolved', { config: forgejoConfig, repo: 'o/r' });
      assert.equal(res.source, 'forgejo');
      const patch = seen.find((s) => s.opts && s.opts.method === 'PATCH');
      assert.ok(patch, 'expected a PATCH close call');
      assert.ok(patch.url.includes('/api/v1/repos/o/r/issues/42'), `unexpected url: ${patch.url}`);
      assert.ok(String(patch.opts.body).includes('"closed"'), `unexpected body: ${patch.opts.body}`);
      assert.equal(res.forgejoResult.closed, true);
      // closing drops the agent claim: label set rewritten without it
      const put = seen.find((s) => s.opts && s.opts.method === 'PUT' && String(s.url).includes('/issues/42/labels'));
      assert.ok(put, 'expected agent-label cleanup call');
      assert.deepEqual(JSON.parse(String(put.opts.body)).labels, [1]);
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
