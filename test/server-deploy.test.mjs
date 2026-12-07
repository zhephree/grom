import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { initRepo, writeConfig, cleanup } from './helpers/repo.mjs';
import { makeReq } from './helpers/server.mjs';

// grom-85: POST /api/deploy honors env selection — an explicit empty pick is
// a 400 (never a silent deploy-all), and --env limits the run to that target.
describe('server deploy environments', () => {
  let server;
  let port;
  let tmpDir;
  let req;

  before(async () => {
    ({ tmpDir } = initRepo({ branches: ['main'] }));
    writeConfig(tmpDir, {
      repos: {
        'o/r': {
          environments: ['staging', 'production'],
          deploy: { type: 'script', cmd: 'echo base' },
          deployByEnv: { staging: { type: 'script', cmd: 'echo staging' } },
        },
      },
    });
    const { createServer } = await import('../lib/server.mjs');
    server = createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
    req = makeReq(port);
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    cleanup(tmpDir);
  });

  it('rejects an explicit empty environment pick instead of deploying all', async () => {
    const r = await req('POST', '/api/deploy', { repo: 'o/r', envs: [] });
    assert.equal(r.status, 400);
    assert.match(r.json.error || '', /at least one environment/);
    const { loadState } = await import('../lib/state.mjs');
    assert.equal(loadState().lastRun?.['o/r'], undefined);
  });

  it('deploys only the requested environment and records per-env state', async () => {
    const r = await req('POST', '/api/deploy', { repo: 'o/r', envs: ['staging'] });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.deepEqual(r.json.envs, ['staging']);
    const { loadState } = await import('../lib/state.mjs');
    const run = loadState().lastRun?.['o/r'];
    assert.equal(run?.ok, true);
    assert.equal(run?.byEnv?.staging?.ok, true);
    assert.equal(run?.byEnv?.production, undefined);
  });
});
