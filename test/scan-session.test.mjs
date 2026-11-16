import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_PRESETS,
  getAgentConfig,
  buildAgentInvocation,
  withScanModel,
  generateOpencodeSessionId,
  isOpencodeAgent,
  agentHasSessionFlag,
  withEphemeralSession,
  isFreeModelId,
} from '../lib/agent/index.mjs';

describe('ephemeral opencode sessions (issue #112)', () => {
  it('generates ses_ ids with 24 hex chars', () => {
    const a = generateOpencodeSessionId();
    const b = generateOpencodeSessionId();
    assert.match(a, /^ses_[0-9a-f]{24}$/);
    assert.match(b, /^ses_[0-9a-f]{24}$/);
    assert.notEqual(a, b);
  });

  it('detects opencode agents only', () => {
    assert.equal(isOpencodeAgent({ command: 'opencode', args: [] }), true);
    assert.equal(isOpencodeAgent({ command: 'claude', args: [] }), false);
    assert.equal(isOpencodeAgent(null), false);
  });

  it('detects existing session flags', () => {
    assert.equal(agentHasSessionFlag({ args: ['run', '--session', 'x'] }), true);
    assert.equal(agentHasSessionFlag({ args: ['run', '-s', 'x'] }), true);
    assert.equal(agentHasSessionFlag({ args: ['run', '--session=xyz'] }), true);
    assert.equal(agentHasSessionFlag({ args: ['run', '--auto'] }), false);
  });

  it('injects --session right after run for opencode', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const { agent: out, sessionId } = withEphemeralSession(agent);
    assert.ok(sessionId);
    assert.match(sessionId, /^ses_[0-9a-f]{24}$/);
    // flags precede the prompt/worktree positionals
    assert.deepEqual(out.args.slice(0, 3), ['run', '--session', sessionId]);
    // input not mutated
    assert.deepEqual(agent.args, AGENT_PRESETS.opencode.args);
  });

  it('respects a user-provided --session flag', () => {
    const agent = { command: 'opencode', args: ['run', '--session', 'ses_mine', '--auto', '{prompt}'], cwd: '' };
    const { agent: out, sessionId } = withEphemeralSession(agent);
    assert.equal(sessionId, null);
    assert.deepEqual(out.args, agent.args);
  });

  it('leaves non-opencode agents untouched', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'claude' } });
    const { agent: out, sessionId } = withEphemeralSession(agent);
    assert.equal(sessionId, null);
    assert.deepEqual(out.args, agent.args);
  });

  it('skips injection for free-tier models (free + --session is rejected)', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const { agent: out, sessionId } = withEphemeralSession(agent, undefined, { model: 'opencode/nemotron-3.5-super-vl-free' });
    assert.equal(sessionId, null);
    assert.ok(!out.args.includes('--session'));
  });

  it('still injects for paid models when model is passed', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const { sessionId } = withEphemeralSession(agent, undefined, { model: 'opencode-go/muse-spark-1.3-contributor' });
    assert.match(sessionId, /^ses_[0-9a-f]{24}$/);
  });

  it('invocation expands the session id into args', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const { agent: out, sessionId } = withEphemeralSession(agent, 'ses_fixed1234567890abcdef12');
    const inv = buildAgentInvocation(out, { title: 'T', prompt: 'P', worktree: '/wt' });
    assert.ok(inv.args.includes('ses_fixed1234567890abcdef12'));
    const sessIdx = inv.args.indexOf('--session');
    const promptIdx = inv.args.indexOf('P');
    assert.ok(sessIdx !== -1 && sessIdx < promptIdx, '--session must precede the prompt positional');
  });
});

describe('withScanModel flag placement', () => {
  it('inserts --model before {prompt}, not after positionals', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const out = withScanModel(agent, 'haiku');
    const modelIdx = out.args.indexOf('--model');
    const promptIdx = out.args.indexOf('{prompt}');
    assert.ok(modelIdx !== -1 && promptIdx !== -1 && modelIdx < promptIdx);
    // worktree positional stays last
    assert.equal(out.args[out.args.length - 1], '{worktree}');
  });

  it('session + model flags both precede positionals', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const withModel = withScanModel(agent, 'haiku');
    const { agent: out } = withEphemeralSession(withModel, 'ses_aaaaaaaaaaaaaaaaaaaaaaaa');
    const inv = buildAgentInvocation(out, { title: 'T', prompt: 'P', worktree: '/wt', model: 'haiku' });
    const sessIdx = inv.args.indexOf('--session');
    const modelIdx = inv.args.indexOf('--model');
    const promptIdx = inv.args.indexOf('P');
    assert.ok(sessIdx !== -1 && sessIdx < promptIdx);
    assert.ok(modelIdx !== -1 && modelIdx < promptIdx);
  });
});

describe('runScan session cleanup', () => {
  it('dryRun exposes sessionId and --session without spawning', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    let spawned = false;
    const res = await runScan({
      repo: 'o/r',
      files: ['a.js'],
      category: 'doc-drift',
      config: { defaults: { agent: 'opencode' }, repos: { 'o/r': { path: '/tmp' } }, scan: { agent: 'opencode', model: null, categories: {} } },
      dryRun: true,
      spawnFn: async () => { spawned = true; return ''; },
    });
    assert.equal(res.dryRun, true);
    assert.match(res.sessionId, /^ses_[0-9a-f]{24}$/);
    assert.ok(res.invocation.args.includes('--session'));
    assert.equal(spawned, false);
  });

  it('deletes the session after a successful spawn', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    const seen = {};
    const res = await runScan({
      repo: 'o/r',
      files: ['a.js'],
      category: 'doc-drift',
      config: { defaults: { agent: 'opencode' }, repos: { 'o/r': { path: '/tmp' } }, scan: { agent: 'opencode', model: null, categories: {} } },
      spawnFn: async (inv) => {
        seen.invocation = inv;
        return JSON.stringify({ findings: [{ file: 'a.js', line: 1, summary: 's', evidence: 'e', confidence: 'high' }] });
      },
      deleteSessionFn: async (id) => { seen.deleted = id; return { ok: true }; },
    });
    assert.equal(res.findings.length, 1);
    assert.ok(seen.invocation.args.includes('--session'));
    assert.equal(seen.deleted, res.sessionId);
  });

  it('deletes the session even when the spawn fails', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    let deleted = null;
    await assert.rejects(() => runScan({
      repo: 'o/r',
      files: ['a.js'],
      category: 'doc-drift',
      config: { defaults: { agent: 'opencode' }, repos: { 'o/r': { path: '/tmp' } }, scan: { agent: 'opencode', model: null, categories: {} } },
      spawnFn: async () => { throw new Error('boom'); },
      deleteSessionFn: async (id) => { deleted = id; return { ok: true }; },
    }), /boom/);
    assert.match(deleted, /^ses_[0-9a-f]{24}$/);
  });

  it('skips cleanup for non-opencode agents', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    let deleteCalled = false;
    const res = await runScan({
      repo: 'o/r',
      files: ['a.js'],
      category: 'doc-drift',
      config: { defaults: { agent: 'claude' }, repos: {}, scan: { agent: 'claude', model: null, categories: {} } },
      repoPath: '/tmp',
      spawnFn: async () => JSON.stringify({ findings: [] }),
      deleteSessionFn: async () => { deleteCalled = true; return { ok: true }; },
    });
    assert.ok(!res.sessionId);
    assert.equal(deleteCalled, false);
  });
});

describe('isFreeModelId', () => {
  it('matches -free suffix, case-insensitive, trims', () => {
    assert.equal(isFreeModelId('opencode/nemotron-3.5-super-vl-free'), true);
    assert.equal(isFreeModelId('opencode-go/beam-free'), true);
    assert.equal(isFreeModelId('opencode-go/beam-FREE '), true);
    assert.equal(isFreeModelId('opencode-go/muse-spark-1.3-contributor'), false);
    assert.equal(isFreeModelId('haiku'), false);
    assert.equal(isFreeModelId(null), false);
    assert.equal(isFreeModelId(undefined), false);
    assert.equal(isFreeModelId(''), false);
  });
});

describe('verifier session cleanup', () => {
  it('callOpencodeBatch deletes its session after spawn', async () => {
    const { callOpencodeBatch } = await import('../lib/scan/verifier.mjs');
    const seen = {};
    const results = await callOpencodeBatch(
      [{ file: 'a.js', line: 1, summary: 's', evidence: 'e', confidence: 'high' }],
      'haiku',
      { agent: 'opencode' },
      {
        repo: 'o/r',
        repoPath: '/tmp',
        category: 'doc-drift',
        spawnFn: async (inv) => {
          seen.invocation = inv;
          return JSON.stringify({ results: [{ id: 'c0', isReal: true, confidence: 'high' }] });
        },
        deleteSessionFn: async (id) => { seen.deleted = id; return { ok: true }; },
      },
    );
    assert.equal(results.length, 1);
    assert.ok(seen.invocation.args.includes('--session'));
    const sessIdx = seen.invocation.args.indexOf('--session');
    assert.equal(seen.invocation.args[sessIdx + 1], seen.deleted);
  });
});
