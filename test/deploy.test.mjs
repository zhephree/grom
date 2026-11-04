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
