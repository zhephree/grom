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
  it('explicit opts.host wins over the first forgejo host in config', async () => {
    const base = await resolveForgejoBase('o/r', { config: multiHostConfig(), host: 'git.myco.com' });
    assert.equal(base, 'https://git.myco.com');
  });

  it('config.repos[repo].host wins over the first forgejo host', async () => {
    const cfg = multiHostConfig({ 'o/r': { host: 'git.myco.com' } });
    const base = await resolveForgejoBase('o/r', { config: cfg });
    assert.equal(base, 'https://git.myco.com');
  });

  it('discovers the host from the checkout origin remote', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-forgejo-base-'));
    try {
      execFileSync('git', ['init', '-q', dir]);
      execFileSync('git', ['-C', dir, 'remote', 'add', 'origin', 'https://git.myco.com/o/r.git']);
      const cfg = multiHostConfig({ 'o/r': { path: dir } });
      const base = await resolveForgejoBase('o/r', { config: cfg });
      assert.equal(base, 'https://git.myco.com');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses to guess when several forgejo hosts exist and the repo host is unknown', async () => {
    await assert.rejects(
      () => resolveForgejoBase('o/r', { config: multiHostConfig() }),
      /refusing to guess/
    );
  });

  it('uses the single configured forgejo host when unambiguous', async () => {
    const cfg = { hosts: { 'git.myco.com': 'forgejo' }, defaults: {}, repos: {} };
    assert.equal(await resolveForgejoBase('o/r', { config: cfg }), 'https://git.myco.com');
  });

  it('keeps the codeberg default when no forgejo host is configured', async () => {
    const cfg = { hosts: {}, defaults: {}, repos: {} };
    assert.equal(await resolveForgejoBase('o/r', { config: cfg }), 'https://codeberg.org');
  });

  it('honours explicit FORGEJO_URL when no per-repo host is known', async () => {
    process.env.FORGEJO_URL = 'https://forgejo.example.com/';
    const cfg = { hosts: {}, defaults: {}, repos: {} };
    assert.equal(await resolveForgejoBase('o/r', { config: cfg }), 'https://forgejo.example.com');
  });

  it('per-repo host beats FORGEJO_URL', async () => {
    process.env.FORGEJO_URL = 'https://other.example.com';
    const base = await resolveForgejoBase('o/r', { config: multiHostConfig(), host: 'git.myco.com' });
    assert.equal(base, 'https://git.myco.com');
  });

  it('refuses a host configured for a different provider', async () => {
    const cfg = { hosts: { 'github.com': 'github' }, defaults: {}, repos: {} };
    await assert.rejects(
      () => resolveForgejoBase('o/r', { config: cfg, host: 'github.com' }),
      /not forgejo/
    );
  });
});

describe('scan promote sends the forgejo token to the repo host only (bug_81dcfe76)', () => {
  let tmpCache;
  let savedXdg;
  let origFetch;

  before(() => {
    savedXdg = process.env.XDG_CACHE_HOME;
    tmpCache = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-promote-test-'));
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
      calls.push({ url, headers: opts?.headers || {} });
      return { ok: true, json: async () => ({ number: 7, html_url: 'https://git.myco.com/myco/widget/issues/7' }) };
    };
    const config = multiHostConfig();
    const res = await promoteFinding(repo, 'f1', { config, host: 'git.myco.com' });
    assert.equal(res.ok, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.startsWith('https://git.myco.com/api/v1/repos/myco/widget/issues'), `posted to ${calls[0].url}`);
    assert.equal(calls[0].headers.Authorization, 'token secret-token');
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
