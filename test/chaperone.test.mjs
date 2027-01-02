import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

async function withCache(prefix, fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); const prev = process.env.XDG_CACHE_HOME; process.env.XDG_CACHE_HOME = tmp;
  try { return await fn(); }
  finally { if (prev === undefined) delete process.env.XDG_CACHE_HOME; else process.env.XDG_CACHE_HOME = prev; fs.rmSync(tmp, { recursive: true, force: true }); }
}

describe('chaperone', () => {
  it('classifies blockers and caps rounds', async () => {
    const { decideChaperoneStep, classifyBlockers } = await import('../lib/chaperone.mjs');
    const { getChaperoneConfig, validateConfig } = await import('../lib/config.mjs');
    assert.deepEqual(getChaperoneConfig('o/r', { defaults: { chaperone: { enabled: true, maxRounds: 2 } }, repos: { 'o/r': { chaperone: { maxRounds: 5 } } } }), { enabled: true, maxRounds: 5, flakyChecks: [] });
    assert.ok(validateConfig({ scanRoots: [], defaults: {}, repos: { 'o/r': { chaperone: { maxRounds: 99, flakyChecks: 'nope' } } } }).some(e => e.includes('chaperone.maxRounds'))); assert.ok(validateConfig({ scanRoots: [], defaults: {}, repos: { 'o/r': { chaperone: { flakyChecks: ['ok', ''] } } } }).some(e => e.includes('flakyChecks')));
    const view = { state: 'OPEN', ci: 'fail', mergeable: 'CONFLICTING', statusCheckRollup: [{ name: 'ci', conclusion: 'FAILURE', detailsUrl: 'http://x' }] };
    const c0 = { ...view, mergeable: 'MERGEABLE' };
    assert.equal(decideChaperoneStep({ view, rounds: 0, maxRounds: 3 }).action, 'conflict'); const checks = decideChaperoneStep({ view: c0, rounds: 0, maxRounds: 3 }); assert.equal(checks.action, 'checks'); assert.equal(checks.failingChecks[0].name, 'ci');
    assert.equal(decideChaperoneStep({ view: c0, rounds: 3, maxRounds: 3 }).action, 'needs-human');
    assert.equal(decideChaperoneStep({ view: { state: 'OPEN', ci: 'pending', mergeable: 'MERGEABLE' }, rounds: 0, maxRounds: 3 }).action, 'wait'); assert.equal(decideChaperoneStep({ view: { state: 'OPEN', ci: 'pass', mergeable: 'MERGEABLE' }, rounds: 0, maxRounds: 3 }).action, 'done'); assert.equal(decideChaperoneStep({ view: { state: 'MERGED' }, rounds: 0, maxRounds: 3 }).reason, 'merged');
    const base = { state: 'OPEN', ci: 'pass', mergeable: 'MERGEABLE' };
    const staleGate = { ok: false, code: 'STALE_BASE', files: ['a.php'], flagged: [{ file: 'a.php' }] };
    assert.equal(decideChaperoneStep({ view: base, rounds: 0, maxRounds: 3, staleBase: staleGate }).action, 'stale-base');
    assert.equal(decideChaperoneStep({ view: base, rounds: 3, maxRounds: 3, staleBase: staleGate }).action, 'needs-human');
    assert.equal(classifyBlockers({ ...base, reviewDecision: 'CHANGES_REQUESTED' }, { reviews: [{ id: 1, state: 'CHANGES_REQUESTED', body: 'fix', author: 'amy' }] }).blockers[0].type, 'review');
    const reReview = decideChaperoneStep({ view: { ...base, reviewDecision: 'CHANGES_REQUESTED' }, reviews: [{ id: 1, state: 'CHANGES_REQUESTED', author: 'amy' }], handledReviewIds: ['1', 'decision:CHANGES_REQUESTED'], rounds: 1, maxRounds: 3 });
    assert.equal(reReview.action, 'needs-human'); assert.equal(reReview.handoff.responder, 'amy');
    assert.equal(classifyBlockers(base, { comments: [{ id: 7, body: 'please fix', author: 'amy' }, { id: 8, body: 'Posted automatically by grom opencode' }] }).blockers[0].type, 'comments'); assert.deepEqual(classifyBlockers(base, { comments: [{ id: 7, body: 'please fix' }], handledCommentIds: ['7'] }).blockers, []);
  });
  it('prompt includes review feedback, comments and repo conventions', async () => {
    const { buildChaperonePrompt } = await import('../lib/chaperone.mjs');
    const p = buildChaperonePrompt({ repoFullName: 'o/r', pr: 4, baseRef: 'main', headRef: 'feat', worktreePath: '/tmp/wt', kind: 'review', reviews: [{ author: 'amy', state: 'CHANGES_REQUESTED', body: 'rename foo' }], comments: [{ author: 'bob', body: 'please answer' }], conventions: 'leave bot comments alone' });
    assert.match(p, /rename foo/); assert.match(p, /please answer/); assert.match(p, /leave bot comments alone/); assert.match(p, /git push origin HEAD:feat/);
  });
  it('runChaperoneTask routes fixes, caps rounds, and stops needs-human', async () => {
    await withCache('grom-chaperone-', async () => {
      const { createTask, getTask } = await import('../lib/tasks/store.mjs'); const { runChaperoneTask } = await import('../lib/chaperone.mjs');
      const { id, job } = createTask('chaperone', { repo: 'o/r', pr: '4', maxRounds: 2, intervalMs: 50 }); let started = 0;
      const conflict = { state: 'OPEN', ci: 'fail', mergeable: 'CONFLICTING', baseRefName: 'main', headRefName: 'feat', statusCheckRollup: [] };
      const res = await runChaperoneTask(id, job, { sleep: async () => {}, pollOnce: async () => ({ state: 'OPEN', ci: 'fail', raw: conflict }), notify: async () => {}, config: { repos: {} }, provider: { listReviews: async () => [], listComments: async () => [], prLinkedBugId: () => null }, startConflict: async () => { started++; return { ok: true, started: true, bugId: 'k1' }; }, getAutofixJob: () => ({ status: 'done' }) });
      assert.equal(started, 2); assert.equal(res.status, 'waiting-human'); assert.match(res.reason, /max rounds \(2\)/); assert.equal(getTask(id).status, 'waiting-human');
      assert.equal(getTask(id).handoff.state, 'open'); assert.match(getTask(id).handoff.decision, /still blocked by conflict/); assert.equal(getTask(id).handoff.responder, 'human'); assert.equal(getTask(id).handoff.requestedBy, 'chaperone (opencode)');
      assert.equal(getTask(id).agent.name, 'opencode'); assert.equal(getTask(id).agent.role, 'chaperone'); assert.equal(getTask(id).owner, 'human');
    });
  });
  it('reruns matched flaky checks once before spawning checks autofix', async () => {
    await withCache('grom-chaperone-flaky-', async () => { const { createTask } = await import('../lib/tasks/store.mjs'); const { runChaperoneTask } = await import('../lib/chaperone.mjs'); const { id, job } = createTask('chaperone', { repo: 'o/r', pr: '5', maxRounds: 1, intervalMs: 1 });
      const checkView = { state: 'OPEN', ci: 'fail', mergeable: 'MERGEABLE', baseRefName: 'main', headRefName: 'feat', statusCheckRollup: [{ name: 'ci / flaky tests', conclusion: 'FAILURE' }] }; let reruns = 0; let starts = 0; let polls = 0;
      const res = await runChaperoneTask(id, job, { sleep: async () => {}, pollOnce: async () => { polls++; const pass = polls > 1; return { state: 'OPEN', ci: pass ? 'pass' : 'fail', raw: { ...checkView, ci: pass ? 'pass' : 'fail', statusCheckRollup: pass ? [] : checkView.statusCheckRollup } }; }, notify: async () => {}, config: { repos: { 'o/r': { chaperone: { flakyChecks: ['*flaky*'] } } } }, provider: { listReviews: async () => [], listComments: async () => [], prLinkedBugId: () => null }, recheck: async () => { reruns++; return { ok: true }; }, startChecks: async () => { starts++; return { ok: true, bugId: 'k1' }; }, getAutofixJob: () => ({ status: 'done' }) }); assert.equal(reruns, 1); assert.equal(starts, 0); assert.equal(res.status, 'done'); assert.equal(res.reason, 'ready');
    });
  });
  it('repairs a stale-base PR and sweep starts one with no view blockers', async () => {
    await withCache('grom-chaperone-stale-', async () => {
      const { createTask, getTask } = await import('../lib/tasks/store.mjs'); const { runChaperoneTask, sweepChaperones } = await import('../lib/chaperone.mjs');
      const { id, job } = createTask('chaperone', { repo: 'o/r', pr: '6', maxRounds: 1, intervalMs: 1 });
      const view = { state: 'OPEN', ci: 'pass', mergeable: 'MERGEABLE', baseRefName: 'main', headRefName: 'feat' }; let stale = { ok: false, code: 'STALE_BASE', files: ['a.php'], flagged: [{ file: 'a.php' }] }; const starts = [];
      const res = await runChaperoneTask(id, job, { sleep: async () => {}, pollOnce: async () => ({ state: 'OPEN', ci: 'pass', raw: view }), notify: async () => {}, config: { repos: {} }, repoPath: '/tmp', staleBaseGate: async () => stale, provider: { listReviews: async () => [], listComments: async () => [], prLinkedBugId: () => null }, startConflict: async (p) => { starts.push(p); stale = { ok: true }; return { ok: true, bugId: 'k1' }; }, getAutofixJob: () => ({ status: 'done' }) });
      assert.equal(starts.length, 1); assert.equal(starts[0].staleBase, true); assert.equal(res.status, 'done'); assert.equal(res.reason, 'ready'); assert.equal(getTask(id).status, 'done');
      const config = { repos: { 'o/r': { chaperone: { enabled: true }, path: '/tmp' } } }; let spawned = 0;
      const overview = { repos: [{ repo: 'o/r', openPRs: [{ ...view, number: 7, updatedAt: 't1' }] }] };
      const sweep = await sweepChaperones({ config, loadOverview: async () => overview, spawnRunner: async () => { spawned++; }, staleBaseGate: async () => ({ ok: false, code: 'STALE_BASE', files: ['a.php'], flagged: [{ file: 'a.php' }] }) });
      assert.equal(sweep.started.length, 1); assert.equal(spawned, 1);
    });
  });
  it('sweepChaperones starts only enabled repos with blockers and dedupes by PR signature', async () => {
    await withCache('grom-chaperone-sweep-', async () => {
      const { sweepChaperones } = await import('../lib/chaperone.mjs');
      const config = { defaults: { chaperone: { enabled: false } }, repos: { 'o/r': { chaperone: { enabled: true } }, 'o/off': {} } }; const pr = { number: 9, state: 'OPEN', ci: 'fail', mergeable: 'CONFLICTING', updatedAt: 't1' };
      const overview = { repos: [{ repo: 'o/r', openPRs: [pr, { number: 10, state: 'OPEN', ci: 'pass', mergeable: 'MERGEABLE' }] }, { repo: 'o/off', openPRs: [pr] }] }; const spawnRunner = async () => {};
      assert.equal((await sweepChaperones({ config, loadOverview: async () => overview, spawnRunner })).started.length, 1); assert.equal((await sweepChaperones({ config, loadOverview: async () => overview, spawnRunner })).started.length, 0);
    });
  });
});
