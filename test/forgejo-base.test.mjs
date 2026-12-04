import { describe, it, before, after, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolveForgejoBase } from '../lib/forgejo-base.mjs';

const ENV_KEYS = ['FORGEJO_URL', 'FORGEJO_HOST', 'FORGEJO_TOKEN', 'GITEA_TOKEN', 'FORGE_TOKEN'];
let savedEnv;

before(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
});

after(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

beforeEach(() => {
  for (const k of ENV_KEYS) delete process.env[k];
});

function multiHostConfig(extraRepos = {}) {
  return {
    hosts: { 'codeberg.org': 'forgejo', 'git.myco.com': 'forgejo' },
    defaults: { bugs: 'forgejo', scm: 'forgejo' },
    repos: { ...extraRepos },
  };
}

describe('resolveForgejoBase is per-repo, never host-blind', () => {
  it('explicit, per-repo and origin-remote hosts win', async () => {
    assert.equal(await resolveForgejoBase('o/r', { config: multiHostConfig(), host: 'git.myco.com' }), 'https://git.myco.com');
    assert.equal(await resolveForgejoBase('o/r', { config: multiHostConfig({ 'o/r': { host: 'git.myco.com' } }) }), 'https://git.myco.com');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-forgejo-base-'));
    try {
      execFileSync('git', ['init', '-q', dir]);
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://git.myco.com/o/r.git']);
      assert.equal(await resolveForgejoBase('o/r', { config: multiHostConfig({ 'o/r': { path: dir } }) }), 'https://git.myco.com');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    process.env.FORGEJO_URL = 'https://other.example.com';
    assert.equal(await resolveForgejoBase('o/r', { config: multiHostConfig(), host: 'git.myco.com' }), 'https://git.myco.com');
  });

  it('refuses to guess or cross providers', async () => {
    await assert.rejects(() => resolveForgejoBase('o/r', { config: multiHostConfig() }), /refusing to guess/);
    await assert.rejects(() => resolveForgejoBase('o/r', { config: { hosts: { 'github.com': 'github' }, defaults: {}, repos: {} }, host: 'github.com' }), /not forgejo/);
  });

  it('falls back to single host, env URL, then codeberg default', async () => {
    assert.equal(await resolveForgejoBase('o/r', { config: { hosts: { 'git.myco.com': 'forgejo' }, defaults: {}, repos: {} } }), 'https://git.myco.com');
    process.env.FORGEJO_URL = 'https://forgejo.example.com/';
    assert.equal(await resolveForgejoBase('o/r', { config: { hosts: {}, defaults: {}, repos: {} } }), 'https://forgejo.example.com');
    delete process.env.FORGEJO_URL;
    assert.equal(await resolveForgejoBase('o/r', { config: { hosts: {}, defaults: {}, repos: {} } }), 'https://codeberg.org');
  });
});

describe('scan promote sends the forgejo token to the repo host only (bug_81dcfe76)', () => {
  let tmpCache;
  let savedXdg;
  let origFetch;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-promote-test-'));
    process.env.XDG_CACHE_HOME = tmpCache;
    origFetch = global.fetch;
  });

  after(() => {
    if (savedXdg === undefined) delete process.env.XDG_CACHE_HOME;
    else process.env.XDG_CACHE_HOME = savedXdg;
    global.fetch = origFetch;
    try { fs.rmSync(tmpCache, { recursive: true, force: true }); } catch {}
  });

  afterEach(() => {
    global.fetch = origFetch;
  });

  it('posts to the repo host with the token, not the first hosts entry', async () => {
    const { stageFindings } = await import('../lib/scan/store.mjs');
    const { promoteFinding } = await import('../lib/scan/promote.mjs');
    const repo = 'myco/widget';
    stageFindings(repo, [{
      id: 'f1', category: 'dead-code', summary: 'unused helper', file: 'a.js', line: 3,
      confidence: 'high', evidence: 'function foo unused', fingerprint: 'fp-widget-1',
      status: 'staged', createdAt: new Date().toISOString(),
    }]);
    process.env.FORGEJO_TOKEN = 'secret-token';
    const calls = [];
    global.fetch = async (url, opts) => {
      calls.push({ url, headers: opts?.headers || {}, body: opts?.body, method: opts?.method });
      const u = String(url);
      if (u.endsWith('/labels?limit=100')) {
        return { ok: true, json: async () => [{ id: 1, name: 'scan:dead-code' }, { id: 2, name: 'priority:low' }] };
      }
      if (u.endsWith('/labels') && opts?.method === 'POST') {
        const name = JSON.parse(String(opts.body)).name;
        return { ok: true, json: async () => ({ id: name === 'scan:dead-code' ? 1 : 2, name }) };
      }
      return { ok: true, json: async () => ({ number: 7, html_url: 'https://git.myco.com/myco/widget/issues/7' }) };
    };
    const config = multiHostConfig();
    const res = await promoteFinding(repo, 'f1', { config, host: 'git.myco.com' });
    assert.equal(res.ok, true);
    const issueCalls = calls.filter(c => /\/issues$/.test(c.url));
    assert.equal(issueCalls.length, 1);
    assert.ok(issueCalls[0].url.startsWith('https://git.myco.com/api/v1/repos/myco/widget/issues'), `posted to ${issueCalls[0].url}`);
    assert.equal(issueCalls[0].headers.Authorization, 'token secret-token');
    const payload = JSON.parse(issueCalls[0].body);
    assert.deepEqual([...payload.labels].sort(), [1, 2], `labels must be numeric IDs: ${payload.labels}`);
    assert.match(payload.body, /# Summary/);
    assert.equal(res.priority, 'P3');
  });

  it('fails closed without any request when the host is ambiguous', async () => {
    const { stageFindings } = await import('../lib/scan/store.mjs');
    const { promoteFinding } = await import('../lib/scan/promote.mjs');
    const repo = 'myco/gadget';
    stageFindings(repo, [{
      id: 'f9', category: 'dead-code', summary: 'unused helper', file: 'b.js', line: 1,
      confidence: 'high', evidence: 'x', fingerprint: 'fp-gadget-9',
      status: 'staged', createdAt: new Date().toISOString(),
    }]);
    process.env.FORGEJO_TOKEN = 'secret-token';
    let fetched = false;
    global.fetch = async () => { fetched = true; throw new Error('must not fetch'); };
    const config = multiHostConfig();
    await assert.rejects(() => promoteFinding(repo, 'f9', { config }), /refusing to guess/);
    assert.equal(fetched, false, 'no request may leave the machine when the host is ambiguous');
  });
});
