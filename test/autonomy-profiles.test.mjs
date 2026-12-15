import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function withTempHome(prefix, fn) {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const prev = { c: process.env.XDG_CONFIG_HOME, h: process.env.XDG_CACHE_HOME };
  process.env.XDG_CONFIG_HOME = path.join(tmpBase, 'config');
  process.env.XDG_CACHE_HOME = path.join(tmpBase, 'cache');
  const logs = [console.log, console.error];
  console.log = console.error = () => {};
  try { await fn(); }
  finally {
    [console.log, console.error] = logs;
    if (prev.c === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prev.c;
    if (prev.h === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prev.h;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

function fakeProvider({ ci = 'pass', calls = [], body = '' } = {}) {
  return {
    name: 'github',
    deriveCi: () => ci,
    getPR: async () => ({ state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', statusCheckRollup: [], reviewDecision: null, ci, body }),
    mergePR: async (repo, num, strategy, opts) => { calls.push({ repo, num, strategy, opts }); return { ok: true }; },
  };
}

describe('autonomy profiles', () => {
  it('config: resolution + validation + per-env deploy auto', async () => {
    const { getAutonomy, normalizeAutonomy, validateConfig, isDeployAutoEnabled } = await import('../lib/config.mjs');
    assert.equal(normalizeAutonomy('AUTOPILOT'), 'autopilot');
    assert.equal(normalizeAutonomy('bogus'), 'assist');
    assert.equal(normalizeAutonomy(undefined), 'assist');
    assert.equal(getAutonomy('o/r', { defaults: { autonomy: 'observe' }, repos: {} }), 'observe');
    assert.equal(getAutonomy('o/r', { defaults: { autonomy: 'observe' }, repos: { 'o/r': { autonomy: 'autopilot' } } }), 'autopilot');
    assert.equal(getAutonomy('o/r', { repos: {} }), 'assist');
    assert.ok(validateConfig({ scanRoots: [], defaults: { autonomy: 'bogus' }, repos: {} }).some((e) => e.includes('autonomy')));
    assert.ok(validateConfig({ scanRoots: [], repos: { 'o/r': { autonomy: 'bogus' } } }).some((e) => e.includes('autonomy')));
    assert.ok(validateConfig({ scanRoots: [], repos: { 'o/r': { deploy: { type: 'script', cmd: 'echo', auto: 'yes' } } } }).some((e) => e.includes('deploy.auto')));
    const cfg = { repos: { 'o/r': { environments: ['staging', 'prod'], deploy: { type: 'script', cmd: 'echo', auto: false }, deployByEnv: { staging: { type: 'script', cmd: 'echo', auto: true }, prod: { type: 'script', cmd: 'echo' } } } } };
    assert.equal(isDeployAutoEnabled('o/r', cfg, 'staging'), true);
    assert.equal(isDeployAutoEnabled('o/r', cfg, 'prod'), false);
    assert.equal(isDeployAutoEnabled('o/r', cfg, null), false);
  });

  it('merge gate: observe holds even at high risk, assist merges + closes + cleans', async () => {
    await withTempHome('grom-autonomy-gate-', async () => {
      const { maybeAutoMergeByRisk } = await import('../lib/tasks/handlers/merge.mjs');
      const calls = [];
      const observeCfg = { defaults: { merge: { autoMergeRisk: 'high', strategy: 'squash' }, autonomy: 'observe' }, repos: {} };
      const held = await maybeAutoMergeByRisk('o/r', { number: 1, state: 'OPEN', risk: 'low', ci: 'pass' }, observeCfg, { provider: fakeProvider({ calls }) });
      assert.equal(held.skipped, 'autonomy-observe');
      assert.equal(calls.length, 0);
      const assistCfg = { defaults: { merge: { autoMergeRisk: 'low', strategy: 'squash' }, autonomy: 'assist' }, repos: {} };
      let closed = null, cleaned = null;
      const prov = fakeProvider({ calls, body: 'Closes grom-9' });
      prov.prLinkedBugId = (v) => (/Closes grom-9/.test(v.body || '') ? 'grom-9' : null);
      const merged = await maybeAutoMergeByRisk('o/r', { number: 2, state: 'OPEN', risk: 'low', ci: 'pass' }, assistCfg, {
        provider: prov,
        closeFn: async (bugId, state, opts) => { closed = { bugId, state, opts }; return { ok: true }; },
        cleanupFn: async (args) => { cleaned = args; return { removed: true }; },
      });
      assert.equal(merged.merged, true);
      assert.equal(merged.linkedBugId, 'grom-9');
      assert.deepEqual(closed, { bugId: 'grom-9', state: 'resolved', opts: { repo: 'o/r' } });
      assert.equal(cleaned.bugId, 'grom-9');
      assert.equal(merged.deployPending, undefined);
    });
  });

  it('autopilot marks deploy pending only for auto opt-in envs', async () => {
    await withTempHome('grom-autonomy-', async () => {
      const { maybeAutoMergeByRisk } = await import('../lib/tasks/handlers/merge.mjs');
      const { loadDeployPending } = await import('../lib/state.mjs');
      const cfg = {
        defaults: { merge: { autoMergeRisk: 'low', strategy: 'squash' } },
        repos: { 'o/r': { autonomy: 'autopilot', environments: ['staging', 'prod'], deployByEnv: { staging: { type: 'script', cmd: 'echo', auto: true }, prod: { type: 'script', cmd: 'echo' } } } },
      };
      const r = await maybeAutoMergeByRisk('o/r', { number: 3, state: 'OPEN', risk: 'low', ci: 'pass' }, cfg, { provider: fakeProvider() });
      assert.equal(r.merged, true);
      const pending = loadDeployPending()['o/r'];
      assert.equal(pending.merges, 1);
      assert.deepEqual(pending.envs, ['staging']);
    });
  });

  it('deploy batch: coalesces merges, deploys once, filters auto envs, cools down on failure', async () => {
    await withTempHome('grom-deploy-batch-', async () => {
      const { markDeployPending, loadDeployPending, clearDeployPending } = await import('../lib/state.mjs');
      const { pendingDeployTargets, tryDeployPending } = await import('../lib/deploy.mjs');
      const config = { repos: { 'o/r': { environments: ['staging', 'prod'], deployByEnv: { staging: { type: 'script', cmd: 'echo ok', auto: true }, prod: { type: 'script', cmd: 'echo no' } } } } };
      markDeployPending('o/r', { envs: ['staging'], sha: 'a' });
      markDeployPending('o/r', { envs: ['staging'], sha: 'b' });
      markDeployPending('o/r', { envs: ['staging'], sha: 'c' });
      const entry = loadDeployPending()['o/r'];
      assert.equal(entry.merges, 3);
      assert.equal(entry.sha, 'c');
      assert.deepEqual(pendingDeployTargets('o/r', config, entry).map((t) => t.env), ['staging']);
      const ok = await tryDeployPending('o/r', config, { force: true });
      assert.equal(ok.ok, true);
      assert.deepEqual(ok.envs, ['staging']);
      assert.equal(loadDeployPending()['o/r'], undefined);

      const badCfg = { repos: { 'o/r': { deploy: { type: 'script', cmd: 'exit 1', auto: true } } } };
      markDeployPending('o/r', { envs: [null] });
      const fail = await tryDeployPending('o/r', badCfg, { force: true });
      assert.equal(fail.ok, false);
      assert.ok(loadDeployPending()['o/r']);
      const cooled = await tryDeployPending('o/r', badCfg);
      assert.equal(cooled.ran, false);
      assert.equal(cooled.reason, 'cooldown');
      clearDeployPending('o/r');
      assert.equal(loadDeployPending()['o/r'], undefined);
    });
  });

  it('bulk deploy after merge: one deploy per repo, all configured envs, failure stops that repo', async () => {
    await withTempHome('grom-deploy-after-merge-', async () => {
      const { deployMergedRepos } = await import('../lib/deploy.mjs');
      const config = { repos: {
        'a/b': { environments: ['staging', 'prod'], deployByEnv: { staging: { type: 'script', cmd: 'echo s' }, prod: { type: 'script', cmd: 'echo p' } } },
        'c/d': { deploy: { type: 'script', cmd: 'echo d' } },
        'e/f': { deploy: { type: 'script', cmd: 'exit 1' } },
      } };
      const r = await deployMergedRepos([
        { repo: 'a/b', merged: true }, { repo: 'a/b', merged: true }, { repo: 'c/d', merged: true }, { repo: 'e/f', merged: true },
      ], config);
      assert.deepEqual(r.results.filter((x) => x.repo === 'a/b').map((x) => [x.env, x.ok]), [['staging', true], ['prod', true]]);
      assert.equal(r.ok, false);
      assert.ok(r.results.some((x) => x.repo === 'e/f' && !x.ok));
      const { loadState } = await import('../lib/state.mjs');
      assert.equal(loadState().lastRun['a/b'].byEnv.staging.ok, true);
    });
  });

  it('batch selection: filters, sort, skips blocked/running, concurrency cap 2 + override', async () => {
    const { selectAutofixCandidates } = await import('../lib/autofix/batch.mjs');
    const bug = (id, repo, priority, createdAt, extra = {}) => ({ id, repo, priority, createdAt, title: id, status: 'open', ...extra });
    const overview = { queue: [
      bug('a1', 'a/b', 'P1', 1), bug('a2', 'a/b', 'P1', 2), bug('a3', 'a/b', 'P1', 3),
      bug('b1', 'c/d', 'P2', 1), bug('blk', 'c/d', 'P1', 0, { status: 'blocked' }), bug('run', 'a/b', 'P1', 0),
    ] };
    const jobs = [{ bugId: 'run', repo: 'a/b', running: true }];
    const { picked, skipped } = selectAutofixCandidates({ overview, jobs });
    // the running a/b job already occupies one of the two slots
    assert.deepEqual(picked.map((b) => b.id), ['a1', 'b1']);
    assert.ok(skipped.some((s) => s.bugId === 'blk' && s.reason === 'blocked'));
    assert.ok(skipped.some((s) => s.bugId === 'run' && s.reason === 'already-running'));
    assert.ok(skipped.some((s) => s.bugId === 'a2' && s.reason === 'concurrency-cap'));
    const wider = selectAutofixCandidates({ overview, jobs, concurrency: 4 });
    assert.deepEqual(wider.picked.map((b) => b.id), ['a1', 'a2', 'a3', 'b1']);
    const filtered = selectAutofixCandidates({ overview: { queue: [bug('x', 'o/r', 'P1', 5, { title: 'fix crash' }), bug('y', 'o/r', 'P2', 6, { title: 'docs' })] }, filters: { repos: ['o/r'], search: 'crash' } });
    assert.deepEqual(filtered.picked.map((b) => b.id), ['x']);
    const selected = selectAutofixCandidates({ overview, jobs, selectedIds: ['b1', 'a1'] });
    assert.deepEqual(selected.picked.map((b) => b.id), ['b1', 'a1']);
  });
});
