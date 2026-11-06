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
    const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-deploy-'));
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
});
