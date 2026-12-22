import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeReq } from './helpers/server.mjs';

// Onboarding service + API contract: shared state feeds both `grom init` and
// the dashboard, missing tools stay non-blocking, and saving keeps existing
// config/repos while writing the chosen storage mode.
describe('onboarding', () => {
  let tmpDir, repoPath, cfgDir, origEnv = {};
  const KEY = ['XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME', 'GROM_NO_DISCOVERY_CACHE', 'GROM_TOKEN'];

  before(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-onboarding-'));
    repoPath = path.join(tmpDir, 'code', 'example');
    fs.mkdirSync(path.join(repoPath, '.grom', 'instructions'), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'main', repoPath]);
    execFileSync('git', ['-C', repoPath, 'remote', 'add', 'origin', 'https://github.com/acme/example.git']);
    fs.writeFileSync(path.join(repoPath, '.grom', 'approvals.json'), JSON.stringify({ mode: 'shadow', minSeats: 1, rules: [{ name: 'a', paths: ['src/**'], action: 'approve', seats: 2 }] }));
    fs.writeFileSync(path.join(repoPath, '.grom', 'ship.md'), '# ship\nkeep it short\n');
    fs.writeFileSync(path.join(repoPath, '.grom', 'instructions', 'pr.md'), 'pr notes\n');
    cfgDir = path.join(tmpDir, 'config');
    fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
    for (const k of KEY) origEnv[k] = process.env[k];
    process.env.XDG_CONFIG_HOME = cfgDir;
    process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
    process.env.XDG_DATA_HOME = path.join(tmpDir, 'data');
    process.env.GROM_NO_DISCOVERY_CACHE = '1';
    delete process.env.GROM_TOKEN;
    const existing = {
      scanRoots: [path.join(tmpDir, 'code')], hosts: {},
      serve: { host: '127.0.0.1', port: 4747, token: 'keep-this-token-value' },
      auth: { mode: 'token' }, notify: 'auto',
      repos: { 'keep/me': { path: repoPath, bugs: 'github', scm: 'github' } },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
    };
    fs.writeFileSync(path.join(cfgDir, 'grom', 'config.json'), JSON.stringify(existing, null, 2));
  });

  after(() => {
    for (const k of KEY) {
      if (origEnv[k] === undefined) delete process.env[k];
      else process.env[k] = origEnv[k];
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  it('builds state with discovered team conventions and non-blocking checks', async () => {
    const { buildOnboardingState } = await import('../lib/onboarding.mjs');
    const state = await buildOnboardingState({ config: JSON.parse(fs.readFileSync(path.join(cfgDir, 'grom/config.json'), 'utf8')), cwd: repoPath });
    const repo = state.repos.find(r => r.fullName === 'acme/example');
    assert.ok(repo, 'discovered repo present');
    assert.equal(fs.realpathSync(repo.path), fs.realpathSync(repoPath));
    assert.equal(repo.teamConfigured, true);
    assert.equal(repo.conventions.files.length, 3);
    assert.ok(state.checks.length >= 2);
    assert.ok(state.checks.every(c => c.blocking === false && ['ready', 'missing', 'needs-auth'].includes(c.status)));
    assert.equal(state.configPath, path.join(cfgDir, 'grom/config.json'));
    const { probeTools } = await import('../lib/onboarding.mjs');
    const checks = await probeTools({ defaults: { bugs: 'grom', scm: 'github', agent: 'opencode' }, repos: { 'a/b': { scm: 'bitbucket' } } });
    assert.ok(checks.some(c => c.id === 'bkt'));
    assert.ok(!checks.some(c => c.id === 'gh'));
  });

  it('preview preserves existing config and validates sidecar storage', async () => {
    const { previewOnboardingPlan } = await import('../lib/onboarding.mjs');
    const missing = previewOnboardingPlan({ repos: ['acme/example'], issueStorage: { mode: 'sidecar' } });
    assert.equal(missing.ok, false);
    assert.ok(missing.errors.some(e => /issue repo/i.test(e)));
    const ok = previewOnboardingPlan({
      track: 'machine', scanRoots: [path.join(tmpDir, 'code')],
      repos: [{ fullName: 'acme/example', path: repoPath }],
      issueStorage: { mode: 'sidecar', repo: 'acme/grom-data' },
      defaults: { bugs: 'github', scm: 'github', agent: 'claude' },
    });
    assert.equal(ok.ok, true, ok.errors.join('; '));
    assert.deepEqual(ok.summary.addedRepos, ['acme/example']);
    assert.deepEqual(ok.summary.preservedRepos, ['keep/me']);
    assert.equal(ok.nextConfig.repos['keep/me'].path, repoPath);
    assert.equal(ok.nextConfig.serve.token, 'keep-this-token-value');
    assert.deepEqual(ok.nextConfig.repos['acme/example'].issueSync, { mode: 'sidecar', repo: 'acme/grom-data', intervalMinutes: 15 });
  });

  it('saves the plan without clobbering preserved repos', async () => {
    const { saveOnboardingPlan } = await import('../lib/onboarding.mjs');
    const res = saveOnboardingPlan({
      track: 'machine', scanRoots: [path.join(tmpDir, 'code')],
      repos: [{ fullName: 'acme/example', path: repoPath }],
      issueStorage: { mode: 'in-repo' },
      defaults: { bugs: 'github', scm: 'github', agent: 'opencode' },
    });
    assert.equal(res.ok, true, res.errors.join('; '));
    const onDisk = JSON.parse(fs.readFileSync(path.join(cfgDir, 'grom/config.json'), 'utf8'));
    assert.ok(onDisk.repos['keep/me'], 'existing repo preserved');
    assert.equal(onDisk.repos['acme/example'].issueSync.mode, 'in-repo');
    assert.ok(fs.existsSync(path.join(cfgDir, 'grom/config.json.bak')), 'backup written');
  });

  it('grom init non-interactive onboarding writes the selected repo and storage', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-init-onb-'));
    try {
      const demo = path.join(home, 'code', 'demo');
      fs.mkdirSync(demo, { recursive: true });
      execFileSync('git', ['init', '-q', '-b', 'main', demo]);
      execFileSync('git', ['-C', demo, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git']);
      const bin = fileURLToPath(new URL('../bin/grom', import.meta.url));
      const res = spawnSync(process.execPath, [bin, 'init', '--yes', '--track', 'machine', '--storage', 'local'], {
        cwd: home, encoding: 'utf8', timeout: 20000,
        env: { ...process.env, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), XDG_CACHE_HOME: path.join(home, '.cache'), XDG_DATA_HOME: path.join(home, '.local/share'), GROM_NO_DISCOVERY_CACHE: '1', GROM_TOKEN: '' },
      });
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /Saved /);
      const cfg = JSON.parse(fs.readFileSync(path.join(home, '.config/grom/config.json'), 'utf8'));
      assert.deepEqual(cfg.scanRoots, ['~/code']);
      assert.ok(cfg.repos['acme/demo']);
      assert.equal(cfg.repos['acme/demo'].issueSync.mode, 'local');
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  });

  it('serves the shared state and preview/save API', async () => {
    const { createServer } = await import('../lib/server.mjs');
    const server = createServer();
    await new Promise(r => server.listen(0, '127.0.0.1', r));
    try {
      const req = makeReq(server.address().port);
      const state = await req('GET', '/api/onboarding');
      assert.equal(state.status, 200);
      assert.ok(Array.isArray(state.json.checks));
      assert.ok(state.json.repos.some(r => r.fullName === 'acme/example'));
      const preview = await req('POST', '/api/onboarding/preview', { plan: { repos: ['acme/example'], issueStorage: { mode: 'local' } } });
      assert.equal(preview.status, 200);
      assert.equal(preview.json.ok, true);
      assert.equal(preview.json.summary.issueStorage.mode, 'local');
      const save = await req('POST', '/api/onboarding/save', { plan: { repos: ['acme/example'], issueStorage: { mode: 'local' } } });
      assert.equal(save.status, 200);
      assert.equal(save.json.ok, true);
      assert.equal(save.json.config.serve.token, '***');
      const view = await req('GET', '/views/onboarding.html');
      assert.equal(view.status, 200);
      assert.match(view.json._raw, /onboarding-view/);
    } finally {
      await new Promise(r => server.close(r));
    }
  });
});
