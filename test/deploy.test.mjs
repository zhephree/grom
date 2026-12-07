import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runDeploy } from '../lib/deploy.mjs';

describe('runDeploy script timeout', () => {
  it('resolves fast scripts normally', async () => {
    const config = { repos: { 'a/b': { deploy: { type: 'script', cmd: 'echo hi' } } } };
    const res = await runDeploy('a/b', config);
    assert.equal(res.code, 0);
    assert.match(res.stdout, /hi/);
  });

  it('rejects a hanging script with a 120s timeout', async () => {
    const config = { repos: { 'a/b': { deploy: { type: 'script', cmd: 'sleep 30' } } } };
    const origSetTimeout = global.setTimeout;
    let sawDelay = 0;
    global.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 120000 ? (sawDelay = ms, 20) : ms, ...args);
    try {
      await assert.rejects(runDeploy('a/b', config), /deploy timed out after 120s/);
      assert.equal(sawDelay, 120000);
    } finally {
      global.setTimeout = origSetTimeout;
    }
  });
});

describe('cmdDeploy lastRun', () => {
  it('records ok:true after a successful script deploy', async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs');
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-deploy-'));
    const prevConfig = process.env.XDG_CONFIG_HOME;
    const prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CONFIG_HOME = path.join(tmpBase, 'config');
    process.env.XDG_CACHE_HOME = path.join(tmpBase, 'cache');
    const origLog = console.log;
    console.log = () => {};
    try {
      const { ensureDefaultConfig, loadConfig, saveConfig } = await import('../lib/config.mjs');
      ensureDefaultConfig();
      const cfg = loadConfig();
      cfg.repos['a/b'] = { deploy: { type: 'script', cmd: 'echo hi' } };
      saveConfig(cfg);
      const { cmdDeploy } = await import('../lib/cmd/deploy.mjs');
      await cmdDeploy('a/b', { yes: true });
      const { loadState } = await import('../lib/state.mjs');
      const state = loadState();
      assert.equal(state.lastRun['a/b'].ok, true);
      assert.equal(state.lastRun['a/b'].deployType, 'script');
    } finally {
      console.log = origLog;
      if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevConfig;
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });

  it('deploys all envs by default and records per-env results', async () => {
    const os = await import('node:os');
    const path = await import('node:path');
    const fs = await import('node:fs');
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-deploy-env-'));
    const prevConfig = process.env.XDG_CONFIG_HOME;
    const prevCache = process.env.XDG_CACHE_HOME;
    process.env.XDG_CONFIG_HOME = path.join(tmpBase, 'config');
    process.env.XDG_CACHE_HOME = path.join(tmpBase, 'cache');
    const origLog = console.log;
    const origErr = console.error;
    console.log = () => {};
    console.error = () => {};
    try {
      const { ensureDefaultConfig, loadConfig, saveConfig } = await import('../lib/config.mjs');
      ensureDefaultConfig();
      const cfg = loadConfig();
      cfg.repos['a/b'] = {
        environments: ['staging', 'production'],
        deploy: { type: 'script', cmd: 'echo prod' },
        deployByEnv: { staging: { type: 'script', cmd: 'echo staging' } },
      };
      saveConfig(cfg);
      const { cmdDeploy } = await import('../lib/cmd/deploy.mjs');
      await cmdDeploy('a/b', { yes: true, env: [] });
      const { loadState } = await import('../lib/state.mjs');
      const state = loadState();
      assert.equal(state.lastRun['a/b'].ok, true);
      assert.equal(state.lastRun['a/b'].byEnv.staging.ok, true);
      assert.equal(state.lastRun['a/b'].byEnv.production.ok, true);
    } finally {
      console.log = origLog;
      console.error = origErr;
      if (prevConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevConfig;
      if (prevCache === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prevCache;
      fs.rmSync(tmpBase, { recursive: true, force: true });
    }
  });
});

describe('deploy environments (grom-85)', () => {
  it('resolves per-repo env list with legacy fallback and per-env targets', async () => {
    const { getEnvironments, getDeployConfigForEnv } = await import('../lib/config.mjs');
    const { buildDeployCommands } = await import('../lib/deploy.mjs');
    const config = {
      defaults: { environments: ['staging'] },
      repos: {
        'a/b': {
          environments: ['staging', 'production'],
          deploy: { type: 'script', cmd: 'echo prod' },
          deployByEnv: { staging: { type: 'script', cmd: 'echo staging' } },
        },
        'c/d': { deploy: { type: 'script', cmd: 'echo hi' } },
      },
    };
    assert.deepEqual(getEnvironments('a/b', config), ['staging', 'production']);
    assert.deepEqual(getEnvironments('c/d', config), ['staging']);
    assert.equal(getDeployConfigForEnv('a/b', config, 'staging').cmd, 'echo staging');
    assert.equal(getDeployConfigForEnv('a/b', config, 'production').cmd, 'echo prod');
    assert.equal(buildDeployCommands('a/b', config, 'staging').cmd, 'echo staging');
    assert.equal(buildDeployCommands('c/d', config).cmd, 'echo hi');
  });

  it('rejects bad environments and unknown --env', async () => {
    const { validateConfig } = await import('../lib/config.mjs');
    assert.ok(validateConfig({ scanRoots: [], repos: { 'a/b': { environments: 'staging' } } }).some(e => e.includes('environments')));
    assert.ok(validateConfig({ scanRoots: [], repos: { 'a/b': { environments: ['bad env!'] } } }).some(e => e.includes('environments')));
    const { resolveRequestedEnvs } = await import('../lib/cmd/deploy.mjs');
    assert.throws(() => resolveRequestedEnvs('a/b', { defaults: {}, repos: { 'a/b': { environments: ['staging'] } } }, { env: ['prod'] }), /Unknown environment/);
  });

  it('merges per-env results without clobbering siblings', async () => {
    const { mergeDeployResultIntoLastRun } = await import('../lib/deploy.mjs');
    const draft = { lastRun: {} };
    mergeDeployResultIntoLastRun(draft, 'a/b', 'staging', { ok: true, deployType: 'script' });
    mergeDeployResultIntoLastRun(draft, 'a/b', 'production', { ok: false, deployType: 'script', error: 'boom' });
    assert.equal(draft.lastRun['a/b'].byEnv.staging.ok, true);
    assert.equal(draft.lastRun['a/b'].byEnv.production.ok, false);
    assert.equal(draft.lastRun['a/b'].ok, false);
  });
});
