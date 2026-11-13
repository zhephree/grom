import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

describe('server branches + create', () => {
  let server;
  let port;
  let tmpDir;
  let repoPath;
  let githubProvider;
  let origListPRs;
  let origCreate;

  function req(method, pathname, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const opts = {
        hostname: '127.0.0.1', port, path: pathname, method,
        headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers },
      };
      const r = http.request(opts, (res) => {
        let buf = '';
        res.on('data', (c) => { buf += c; });
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(buf); } catch { json = { _raw: buf }; }
          resolve({ status: res.statusCode, json });
        });
      });
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });
  }

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-branches-test-'));
    repoPath = path.join(tmpDir, 'repo');
    fs.mkdirSync(repoPath, { recursive: true });
    execFileSync('git', ['init', '-b', 'main', repoPath]);
    execFileSync('git', ['-C', repoPath, 'config', 'user.email', 't@t.t']);
    execFileSync('git', ['-C', repoPath, 'config', 'user.name', 't']);
    fs.writeFileSync(path.join(repoPath, 'a.txt'), 'hi\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'init']);
    execFileSync('git', ['-C', repoPath, 'checkout', '-b', 'feat-a']);
    fs.writeFileSync(path.join(repoPath, 'b.txt'), 'a\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'feat a']);
    execFileSync('git', ['-C', repoPath, 'checkout', 'main']);
    execFileSync('git', ['-C', repoPath, 'checkout', '-b', 'feat-b']);
    fs.writeFileSync(path.join(repoPath, 'c.txt'), 'b\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'feat b']);
    // A real origin so `pushed` means something: main/feat-a/feat-b land on the
    // remote, feat-local stays local-only (the shape that used to sail past
    // validation and come back from GitHub as a raw GraphQL error).
    const originPath = path.join(tmpDir, 'origin.git');
    execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', originPath]);
    execFileSync('git', ['-C', repoPath, 'remote', 'add', 'origin', originPath]);
    execFileSync('git', ['-C', repoPath, 'push', '--quiet', 'origin', 'main', 'feat-a', 'feat-b']);
    execFileSync('git', ['-C', repoPath, 'checkout', 'main']);
    execFileSync('git', ['-C', repoPath, 'checkout', '-b', 'feat-local']);
    fs.writeFileSync(path.join(repoPath, 'd.txt'), 'd\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'feat local']);
    execFileSync('git', ['-C', repoPath, 'checkout', 'main']);

    const cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0 }, auth: { mode: 'off' }, notify: 'auto',
      repos: { 'o/r': { scm: 'github', path: repoPath } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    delete process.env.GROM_TOKEN;

    ({ githubProvider } = await import('../lib/scm/github.mjs'));
    origListPRs = githubProvider.listPRs;
    origCreate = githubProvider.createPR;
    githubProvider.listPRs = async () => [{ number: 1, state: 'OPEN', headRefName: 'feat-a', title: 'x' }];
    githubProvider.createPR = async (repo, { head, base, title, draft }) => ({ number: 12, url: `https://github.com/${repo}/pull/12`, title, headRefName: head, baseRefName: base, isDraft: !!draft });

    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });

  after(() => {
    if (githubProvider) {
      githubProvider.listPRs = origListPRs;
      if (origCreate) githubProvider.createPR = origCreate; else delete githubProvider.createPR;
    }
    return new Promise((resolve) => {
      server.close(resolve);
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
    });
  });

  it('GET branches returns picker shape with open-PR deprioritized', async () => {
    const r = await req('GET', '/api/repos/o/r/branches');
    assert.equal(r.status, 200);
    assert.equal(r.json.repo, 'o/r');
    assert.ok(r.json.defaultBranch, 'has default');
    assert.ok(Array.isArray(r.json.branches));
    assert.ok(r.json.branches.length >= 2);
    assert.deepEqual(r.json.openPrBranches, ['feat-a']);
    assert.deepEqual(r.json.openPrMap, { 'feat-a': { number: 1, url: null } });
    // feat-a has an open PR so it sorts after feat-b despite dates
    const names = r.json.branches.map((b) => b.name);
    assert.ok(names.indexOf('feat-b') < names.indexOf('feat-a'), `expected feat-b before feat-a, got ${names}`);
    assert.equal(r.json.source, 'local');
    assert.equal(r.json.path, repoPath);
    assert.equal(typeof r.json.timings.totalMs, 'number');
  });

  it('POST validation: head===base is 400 BAD_HEAD', async () => {
    const r = await req('POST', '/api/prs/create', { repo: 'o/r', head: 'feat-b', base: 'feat-b', title: 'x' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BAD_HEAD');
  });

  it('POST validation: missing title is 400', async () => {
    const r = await req('POST', '/api/prs/create', { repo: 'o/r', head: 'feat-b', base: 'main', title: '  ' });
    assert.equal(r.status, 400);
  });

  it('POST validation: unknown head hints at push', async () => {
    const r = await req('POST', '/api/prs/create', { repo: 'o/r', head: 'nope-zzz', base: 'main', title: 'x' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BRANCH_NOT_FOUND');
    assert.match(r.json.error, /git push origin/);
  });

  it('POST validation: local-only head is 400 with the push hint, provider never called', async () => {
    let called = 0;
    const prev = githubProvider.createPR;
    githubProvider.createPR = async () => { called++; throw new Error('must not be called'); };
    try {
      const r = await req('POST', '/api/prs/create', { repo: 'o/r', head: 'feat-local', base: 'main', title: 'x' });
      assert.equal(r.status, 400);
      assert.equal(r.json.code, 'BRANCH_NOT_FOUND');
      assert.match(r.json.error, /git push origin feat-local/);
      assert.equal(called, 0, 'gh must not be handed an unpushed head');
    } finally {
      githubProvider.createPR = prev;
    }
  });

  it('POST validation: pushed local branch still creates (no false positive)', async () => {
    const r = await req('POST', '/api/prs/create', { repo: 'o/r', head: 'feat-b', base: 'main', title: 'pushed one' });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.equal(r.json.pr.headRefName, 'feat-b');
  });

  it('assertBranchUsable only blocks an unpushed head on a fresh fetch', async () => {
    const { assertBranchUsable } = await import('../lib/server.mjs');
    const data = {
      repo: 'o/r',
      defaultBranch: 'main',
      branches: [{ name: 'main', pushed: true }, { name: 'local-only', pushed: false }, { name: 'api-branch' }],
    };
    assert.throws(
      () => assertBranchUsable({ ...data, fetchOk: true }, 'local-only', 'main'),
      (e) => e.code === 'BRANCH_NOT_FOUND' && /git push origin local-only/.test(e.message) && e.defaultBranch === 'main',
      'fresh fetch + local-only head → push hint',
    );
    // a failed fetch leaves remote-tracking refs stale enough to lie — don't block
    assert.doesNotThrow(() => assertBranchUsable({ ...data, fetchOk: false }, 'local-only', 'main'));
    // API branch lists carry no `pushed` field → unknown, don't block
    assert.doesNotThrow(() => assertBranchUsable({ ...data, fetchOk: undefined }, 'api-branch', 'main'));
    assert.doesNotThrow(() => assertBranchUsable({ ...data, fetchOk: true }, 'main', 'api-branch'));
    assert.throws(() => assertBranchUsable({ ...data, fetchOk: true }, 'nope', 'main'), (e) => e.code === 'BRANCH_NOT_FOUND');
    assert.throws(() => assertBranchUsable({ ...data, fetchOk: true }, 'main', 'nope'), (e) => e.code === 'BRANCH_NOT_FOUND');
    // base may be the default with no branch entry of its own
    assert.doesNotThrow(() => assertBranchUsable({ ...data, branches: [{ name: 'main', pushed: true }], defaultBranch: 'develop', fetchOk: true }, 'main', 'develop'));
  });

  it('POST push sends a local-only branch to origin and clears the flag', async () => {
    const before = await req('GET', '/api/repos/o/r/branches');
    assert.equal((before.json.branches || []).find((b) => b.name === 'feat-local').pushed, false, 'fixture starts unpushed');
    const r = await req('POST', '/api/repos/o/r/push', { branch: 'feat-local' });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.ok, true);
    assert.equal(r.json.branch, 'feat-local');
    const after = await req('GET', '/api/repos/o/r/branches');
    assert.equal((after.json.branches || []).find((b) => b.name === 'feat-local').pushed, true, 'push must flip the flag the banner reads');
  });

  it('POST push rejects an unknown branch', async () => {
    const r = await req('POST', '/api/repos/o/r/push', { branch: 'nope-zzz' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BRANCH_NOT_FOUND');
  });

  it('POST push rejects a name shaped like a git option before fetching', async () => {
    const r = await req('POST', '/api/repos/o/r/push', { branch: '--force' });
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BAD_BRANCH');
  });

  it('POST push requires a branch', async () => {
    const r = await req('POST', '/api/repos/o/r/push', {});
    assert.equal(r.status, 400);
    assert.equal(r.json.code, 'BAD_ARGS');
  });

  it('POST maps ALREADY_EXISTS to 409', async () => {
    githubProvider.createPR = async () => { const e = new Error('already exists: https://github.com/o/r/pull/9'); e.code = 'ALREADY_EXISTS'; e.existingUrl = 'https://github.com/o/r/pull/9'; e.existingNumber = 9; throw e; };
    const r = await req('POST', '/api/prs/create', { repo: 'o/r', head: 'feat-b', base: 'main', title: 'x' });
    assert.equal(r.status, 409);
    assert.equal(r.json.code, 'ALREADY_EXISTS');
    assert.equal(r.json.existingNumber, 9);
    githubProvider.createPR = origCreate;
    githubProvider.createPR = async (repo, { head, base, title, draft }) => ({ number: 12, url: `https://github.com/${repo}/pull/12`, title, headRefName: head, baseRefName: base, isDraft: !!draft });
  });

  it('POST success is 201', async () => {
    const r = await req('POST', '/api/prs/create', { repo: 'o/r', head: 'feat-b', base: 'main', title: 'my pr', draft: false });
    assert.equal(r.status, 201);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.pr.number, 12);
  });

  it('GET unknown repo is 400', async () => {
    const r = await req('GET', '/api/repos/nope/nope/branches');
    assert.equal(r.status, 400);
  });

  it('runs ahead-of-base for recent candidates (24h filter)', async () => {
    const { fetchBranchesForRepo } = await import('../lib/server.mjs');
    // 15 branches, newest first — first 10 are recent (<24h), last 5 are old (>24h).
    // Only recent non-default, no-PR branches should be checked.
    const now = Math.floor(Date.now() / 1000);
    const dayAgo = now - 24 * 3600;
    const lines = [
      ...Array.from({ length: 10 }, (_, i) => `b${i}|${now - i * 60}|sha${i}|refs/heads/b${i}`),
      ...Array.from({ length: 5 }, (_, i) => `old${i}|${dayAgo - 3600 - i * 60}|sha${i}|refs/heads/old${i}`),
    ];
    let aheadCalls = 0;
    const execFn = async (args) => {
      const cmd = args.join(' ');
      if (cmd.includes('symbolic-ref')) return { stdout: 'refs/remotes/origin/main\n' };
      if (cmd.includes('for-each-ref')) return { stdout: lines.join('\n') };
      if (cmd.includes('rev-parse') && cmd.includes('origin/')) {
        aheadCalls++;
        return { stdout: 'abc\n' };
      }
      if (cmd.includes('rev-list')) {
        aheadCalls++;
        return { stdout: '1\n' };
      }
      return { stdout: '' };
    };
    const data = await fetchBranchesForRepo('o/r', { git: { execFn } });
    assert.equal(data.branches.length, 15);
    // 10 recent × (rev-parse + rev-list) = 20 calls; old ones skipped
    assert.ok(aheadCalls <= 22, `expected <= 22 git calls, got ${aheadCalls}`);
    const byName = new Map(data.branches.map((b) => [b.name, b]));
    assert.equal(byName.get('b0').aheadOfBase, true);
    assert.equal(byName.get('b9').aheadOfBase, true);
    assert.equal(byName.get('old0').aheadOfBase, undefined);
    assert.equal(byName.get('old4').aheadOfBase, undefined);
  });

  it('awaitFetch waits for the fetch (create-path strictness)', async () => {
    const { fetchBranchesForRepo } = await import('../lib/server.mjs');
    const now = Math.floor(Date.now() / 1000);
    const execFn = async (args) => {
      const cmd = args.join(' ');
      if (cmd.includes('symbolic-ref')) return { stdout: 'refs/remotes/origin/main\n' };
      if (cmd.includes('for-each-ref')) return { stdout: `feat-y|${now}|sha1|refs/heads/feat-y\n` };
      if (cmd.includes('fetch')) { await new Promise((r) => setTimeout(r, 600)); return { stdout: '' }; }
      if (cmd.includes('rev-list')) return { stdout: '1\n' };
      return { stdout: '' };
    };
    const start = Date.now();
    const data = await fetchBranchesForRepo('o/r', { git: { execFn }, awaitFetch: true });
    // proves the fetch was awaited, not raced
    assert.ok(Date.now() - start >= 500, 'expected to wait for the 600ms fetch');
    assert.equal(data.branches.length, 1);
  });

  // Must run before the hanging-fetch test below: ensureBackgroundFetch
  // dedups per checkout, so a still-pending fetch from that test gets reused
  // here and masks the failure this one exists to catch.
  it('fetchOk is false only when the fetch itself fails', async () => {
    const { fetchBranchesForRepo } = await import('../lib/server.mjs');
    const now = Math.floor(Date.now() / 1000);
    const execFn = async (args) => {
      const cmd = args.join(' ');
      if (cmd.includes('symbolic-ref')) return { stdout: 'refs/remotes/origin/main\n' };
      if (cmd.includes('for-each-ref')) return { stdout: `feat-x|${now}|sha1|refs/heads/feat-x\nmain|${now - 9999}|sha0|refs/heads/main\n` };
      if (cmd.includes('fetch')) throw new Error('offline');
      if (cmd.includes('rev-list')) return { stdout: '1\n' };
      return { stdout: '' };
    };
    const data = await fetchBranchesForRepo('o/r', { git: { execFn } });
    assert.equal(data.fetchOk, false, 'a failed fetch must not trust the pushed flags');
    assert.match(data.warning || '', /offline/);
  });

  it('returns without waiting for a slow remote fetch', async () => {
    const { fetchBranchesForRepo } = await import('../lib/server.mjs');
    const now = Math.floor(Date.now() / 1000);
    const execFn = async (args) => {
      const cmd = args.join(' ');
      if (cmd.includes('symbolic-ref')) return { stdout: 'refs/remotes/origin/main\n' };
      if (cmd.includes('for-each-ref')) return { stdout: `feat-x|${now}|sha1|refs/heads/feat-x\nmain|${now - 9999}|sha0|refs/heads/main\n` };
      if (cmd.includes('fetch')) {
        // hanging remote — unref'd so the 5s timer can't hold the suite open
        await new Promise((r) => { const t = setTimeout(r, 5000); if (t && typeof t.unref === 'function') t.unref(); });
        return { stdout: '' };
      }
      if (cmd.includes('rev-list')) return { stdout: '1\n' };
      return { stdout: '' };
    };
    const start = Date.now();
    const data = await fetchBranchesForRepo('o/r', { git: { execFn } });
    // freshness budget is 2.5s — a 5s fetch must not block the response
    assert.ok(Date.now() - start < 4000, 'expected return inside the freshness budget');
    assert.equal(data.branches.length, 2);
    assert.equal(data.warning, null);
    assert.equal(data.timings.fetchRaced, true);
    // a raced fetch still reflects the last good refs — the nudge banner must
    // keep trusting `pushed`, or an unpushed branch gets suggested again
    assert.equal(data.fetchOk, true, 'a raced fetch must not disable the pushed check');
  });

  it('returns without waiting for a slow PR list (degrades to unannotated)', async () => {
    const { fetchBranchesForRepo } = await import('../lib/server.mjs');
    const now = Math.floor(Date.now() / 1000);
    const execFn = async (args) => {
      const cmd = args.join(' ');
      if (cmd.includes('symbolic-ref')) return { stdout: 'refs/remotes/origin/main\n' };
      if (cmd.includes('for-each-ref')) return { stdout: `feat-x|${now}|sha1|refs/heads/feat-x\n` };
      if (cmd.includes('rev-list')) return { stdout: '1\n' };
      return { stdout: '' };
    };
    const orig = githubProvider.listPRs;
    githubProvider.listPRs = async () => {
      await new Promise((r) => { const t = setTimeout(r, 5000); if (t && typeof t.unref === 'function') t.unref(); });
      return [];
    };
    try {
      const start = Date.now();
      const data = await fetchBranchesForRepo('o/r', { git: { execFn } });
      // prs budget is 3.5s — a 5s gh call must not block the response
      assert.ok(Date.now() - start < 4500, 'expected return inside the prs budget');
      assert.equal(data.timings.prsRaced, true);
      assert.deepEqual(data.openPrBranches, []);
      // GH-128: unknown PR state must be explicit so the banner stops nudging
      assert.equal(data.prsIncomplete, true);
    } finally {
      githubProvider.listPRs = orig;
    }
  });

  it('marks prsIncomplete when listPRs throws (GH-128)', async () => {
    const { fetchBranchesForRepo } = await import('../lib/server.mjs');
    const now = Math.floor(Date.now() / 1000);
    const execFn = async (args) => {
      const cmd = args.join(' ');
      if (cmd.includes('symbolic-ref')) return { stdout: 'refs/remotes/origin/main\n' };
      if (cmd.includes('for-each-ref')) return { stdout: `feat-x|${now}|sha1|refs/heads/feat-x\n` };
      if (cmd.includes('rev-list')) return { stdout: '1\n' };
      return { stdout: '' };
    };
    const orig = githubProvider.listPRs;
    githubProvider.listPRs = async () => { throw new Error('boom'); };
    try {
      const data = await fetchBranchesForRepo('o/r', { git: { execFn } });
      assert.equal(data.prsIncomplete, true);
      assert.deepEqual(data.openPrBranches, []);
    } finally {
      githubProvider.listPRs = orig;
    }
  });

  it('prsIncomplete is false when the PR list resolves (GH-128)', async () => {
    const { fetchBranchesForRepo } = await import('../lib/server.mjs');
    const now = Math.floor(Date.now() / 1000);
    const execFn = async (args) => {
      const cmd = args.join(' ');
      if (cmd.includes('symbolic-ref')) return { stdout: 'refs/remotes/origin/main\n' };
      if (cmd.includes('for-each-ref')) return { stdout: `feat-x|${now}|sha1|refs/heads/feat-x\n` };
      if (cmd.includes('rev-list')) return { stdout: '1\n' };
      return { stdout: '' };
    };
    const data = await fetchBranchesForRepo('o/r', { git: { execFn } });
    assert.equal(data.prsIncomplete, false);
    assert.deepEqual(data.openPrBranches, ['feat-a']);
    assert.deepEqual(data.openPrMap, { 'feat-a': { number: 1, url: null } });
  });
});

describe('server branches auth gate', () => {
  it('proxied branches + create require token when set', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-br-auth-'));
    const cfgDir = path.join(tmp, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    const token = 'test-token-1234567890-abcdef';
    fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
      scanRoots: [], hosts: {}, serve: { host: '127.0.0.1', port: 0, token }, auth: { mode: 'token' }, notify: 'auto',
      repos: {}, defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    }, null, 2));
    const prevCfg = process.env.XDG_CONFIG_HOME;
    const prevCache = process.env.XDG_CACHE_HOME;
    const prevTok = process.env.GROM_TOKEN;
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmp, 'cache');
    process.env.GROM_TOKEN = token;
    const { createServer } = await import('../lib/server.mjs');
    const srv = createServer();
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const p = srv.address().port;
    const proxied = (method, pathname, body) => new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const opts = {
        hostname: '127.0.0.1', port: p, path: pathname, method,
        headers: { 'X-Forwarded-For': '1.2.3.4', ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) },
      };
      const q = http.request(opts, (res) => { let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode })); });
      q.on('error', reject);
      if (data) q.write(data);
      q.end();
    });
    try {
      assert.equal((await proxied('GET', '/api/repos/o/r/branches')).status, 401);
      assert.equal((await proxied('POST', '/api/prs/create', { repo: 'o/r', head: 'a', base: 'main', title: 't' })).status, 401);
      assert.equal((await proxied('POST', '/api/repos/o/r/push', { branch: 'a' })).status, 401);
    } finally {
      await new Promise((r) => srv.close(r));
      if (prevCfg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevCfg;
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
      if (prevTok === undefined) delete process.env.GROM_TOKEN; else process.env.GROM_TOKEN = prevTok;
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  });
});

