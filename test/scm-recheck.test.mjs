import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GithubScm } from '../lib/scm/github.mjs';
import { GitlabScm } from '../lib/scm/gitlab.mjs';
import { ForgejoScm } from '../lib/scm/forgejo.mjs';
import { BitbucketScm } from '../lib/scm/bitbucket.mjs';
import { getRecheckAvailable } from '../lib/pr-recheck.mjs';

// Recheck: dashboard "Recheck failed" button. Only providers with a clean
// rerun path advertise it — bitbucket (no rerun API) and old forgejo
// servers stay silent instead of offering a fallback. Server route glue
// is covered via getRecheckAvailable (no HTTP harness needed).
describe('recheck availability', () => {
  // one row per provider, not one file per platform.
  for (const [name, provider, expected] of [
    ['github', new GithubScm({}), true],
    ['gitlab', new GitlabScm({}), true],
    ['bitbucket', new BitbucketScm({}), false],
  ]) {
    it(`${name} advertises ${expected}`, async () => {
      assert.equal(await getRecheckAvailable(provider), expected);
    });
  }
  it('an unreachable forgejo host reads as unavailable, never throws', async () => {
    const scm = new ForgejoScm({});
    assert.equal(await scm.supportsRecheck('o/r', { host: 'http://127.0.0.1:9' }), false);
  });
  it('a throwing probe reads as unavailable, never throws', async () => {
    assert.equal(await getRecheckAvailable({ supportsRecheck: async () => { throw new Error('offline'); } }), false);
  });
});

describe('github recheck', () => {
  const canned = (map) => async (args) => {
    const key = args.slice(0, 2).join(' ');
    if (key === 'run list') return { stdout: JSON.stringify(map.runs) };
    if (key === 'run rerun') { map.reran.push(args); return { stdout: '' }; }
    return { stdout: JSON.stringify({ headRefName: 'feat-x' }) };
  };
  it('reruns only the failed jobs of the latest run on the head branch', async () => {
    const map = { runs: [{ databaseId: 99, status: 'completed' }], reran: [] };
    const out = await new GithubScm({}).recheckPR('o/r', 7, { execFn: canned(map) });
    assert.deepEqual(out, { ok: true, reran: 'failed', runId: 99 });
    assert.ok(map.reran[0].includes('99') && map.reran[0].includes('--failed'));
  });
  it('no runs means nothing to re-run', async () => {
    const map = { runs: [], reran: [] };
    await assert.rejects(new GithubScm({}).recheckPR('o/r', 7, { execFn: canned(map) }), (e) => e.code === 'NO_RUN');
  });
});

describe('gitlab recheck', () => {
  it('retries each failed job explicitly (bare retry would prompt)', async () => {
    const seen = [];
    const execFn = async (args) => {
      seen.push(args);
      if (args[0] === 'api' && args[1].includes('/pipelines?')) return { stdout: JSON.stringify([{ id: 7 }]) };
      if (args[0] === 'api') return { stdout: JSON.stringify([{ id: 11 }, { id: 12 }]) };
      return { stdout: '' };
    };
    const out = await new GitlabScm({}).recheckPR('o/r', 42, { execFn });
    assert.deepEqual(out, { ok: true, retried: [11, 12] });
    assert.ok(seen.some((a) => a.join(' ').includes('ci retry 11')));
    assert.ok(seen.some((a) => a.join(' ').includes('ci retry 12')));
  });
  it('no pipelines means nothing to re-run', async () => {
    const execFn = async (args) => ({ stdout: args[0] === 'api' ? '[]' : '' });
    await assert.rejects(new GitlabScm({}).recheckPR('o/r', 42, { execFn }), (e) => e.code === 'NO_RUN');
  });
});

describe('forgejo recheck', () => {
  const stub = (version, jobs) => async (url, opts = {}) => {
    if (String(url).endsWith('/api/v1/version')) return { ok: true, json: async () => ({ version }) };
    if (String(url).includes('/actions/runs/') && String(url).includes('/jobs')) return { ok: true, json: async () => ({ jobs }) };
    if (String(url).includes('/actions/runs')) return { ok: true, json: async () => ({ runs: [{ id: 3, head_branch: 'feat-f' }] }) };
    if (String(url).includes('/pulls/')) return { ok: true, json: async () => ({ head: { ref: 'feat-f' } }) };
    stub.posts.push({ url, method: opts.method });
    return { ok: true, json: async () => ({}) };
  };
  it('reruns each failed job on new servers', async () => {
    stub.posts = [];
    const fetchFn = stub('17.1.0', [{ id: 9, conclusion: 'failure' }, { id: 10, conclusion: 'success' }]);
    const out = await new ForgejoScm({}).recheckPR('o/r', 5, { fetchFn, host: 'fj-new.example' });
    assert.deepEqual(out, { ok: true, reran: 'failed', runId: 3, retried: [9] });
    assert.ok(stub.posts.some((p) => p.url.includes('/actions/jobs/9/rerun')));
    assert.ok(!stub.posts.some((p) => p.url.includes('/jobs/10/')));
  });
  it('old servers advertise unsupported and throw instead of 404ing', async () => {
    const fetchFn = stub('8.0.0', []);
    const scm = new ForgejoScm({});
    assert.equal(await scm.supportsRecheck('o/r', { fetchFn, host: 'fj-old.example' }), false);
    await assert.rejects(scm.recheckPR('o/r', 5, { fetchFn, host: 'fj-old.example' }), (e) => e.code === 'RECHECK_UNSUPPORTED');
  });
});

describe('bitbucket recheck', () => {
  it('has no clean rerun path, so it stays silent', async () => {
    await assert.rejects(new BitbucketScm({}).recheckPR('o/r', 3), (e) => e.code === 'RECHECK_UNSUPPORTED');
  });
});
