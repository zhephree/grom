import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_PRESETS,
  getAgentConfig,
  buildAgentInvocation,
  withScanModel,
  generateOpencodeSessionId,
  isOpencodeAgent,
  isClaudeAgent,
  agentHasSessionFlag,
  withEphemeralSession,
  deleteAgentSession,
  isFreeModelId,
} from '../lib/agent/index.mjs';

describe('ephemeral opencode sessions (issue #112)', () => {
  it('generates ids and detects agents/flags', () => {
    const a = generateOpencodeSessionId();
    assert.match(a, /^ses_[0-9a-f]{24}$/);
    assert.notEqual(a, generateOpencodeSessionId());
    assert.equal(isOpencodeAgent({ command: 'opencode', args: [] }), true);
    assert.equal(isOpencodeAgent({ command: 'claude', args: [] }), false);
    assert.equal(agentHasSessionFlag({ args: ['run', '--session', 'x'] }), true);
    assert.equal(agentHasSessionFlag({ args: ['run', '-s', 'x'] }), true);
    assert.equal(agentHasSessionFlag({ args: ['run', '--auto'] }), false);
  });

  it('injects after run, respects user flag and agents without set-id', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const { agent: out, sessionId } = withEphemeralSession(agent);
    assert.deepEqual(out.args.slice(0, 3), ['run', '--session', sessionId]);
    assert.deepEqual(agent.args, AGENT_PRESETS.opencode.args);
    const mine = { command: 'opencode', args: ['run', '--session', 'ses_mine', '--auto', '{prompt}'], cwd: '' };
    assert.equal(withEphemeralSession(mine).sessionId, null);
    assert.equal(withEphemeralSession(getAgentConfig('o/r', { defaults: { agent: 'codex' } })).sessionId, null);
    const inv = buildAgentInvocation(out, { title: 'T', prompt: 'P', worktree: '/wt' });
    assert.ok(inv.args.indexOf('--session') < inv.args.indexOf('P'));
  });

  it('skips free models, injects paid', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    assert.equal(withEphemeralSession(agent, undefined, { model: 'opencode/nemotron-3.5-super-vl-free' }).sessionId, null);
    assert.match(withEphemeralSession(agent, undefined, { model: 'opencode-go/muse-spark-1.3-contributor' }).sessionId, /^ses_[0-9a-f]{24}$/);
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

const scanOpts = (agent, extra = {}) => ({
  repo: 'o/r', files: ['a.js'], category: 'doc-drift', repoPath: '/tmp',
  config: { defaults: { agent }, repos: agent === 'opencode' ? { 'o/r': { path: '/tmp' } } : {}, scan: { agent, model: null, categories: {} } },
  ...extra,
});

describe('runScan session cleanup', () => {
  it('dryRun exposes sessionId and --session without spawning', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    let spawned = false;
    const res = await runScan(scanOpts('opencode', { dryRun: true, spawnFn: async () => { spawned = true; return ''; } }));
    assert.equal(res.dryRun, true); assert.match(res.sessionId, /^ses_[0-9a-f]{24}$/); assert.ok(res.invocation.args.includes('--session')); assert.equal(spawned, false);
  });

  it('deletes the session after a successful spawn', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    const seen = {};
    const res = await runScan(scanOpts('opencode', {
      spawnFn: async (inv) => { seen.invocation = inv; return JSON.stringify({ findings: [{ file: 'a.js', line: 1, summary: 's', evidence: 'e', confidence: 'high' }] }); },
      deleteSessionFn: async (id) => { seen.deleted = id; return { ok: true }; },
    }));
    assert.equal(res.findings.length, 1); assert.ok(seen.invocation.args.includes('--session')); assert.equal(seen.deleted, res.sessionId);
  });

  it('deletes the session even when the spawn fails', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    let deleted = null;
    await assert.rejects(() => runScan(scanOpts('opencode', { spawnFn: async () => { throw new Error('boom'); }, deleteSessionFn: async (id) => { deleted = id; return { ok: true }; } })), /boom/);
    assert.match(deleted, /^ses_[0-9a-f]{24}$/);
  });

  it('skips cleanup for agents without a set-id flag', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    let deleteCalled = false;
    const res = await runScan(scanOpts('aider', { spawnFn: async () => JSON.stringify({ findings: [] }), deleteSessionFn: async () => { deleteCalled = true; return { ok: true }; } }));
    assert.ok(!res.sessionId); assert.equal(deleteCalled, false);
  });

  it('apple-fm inlines file contents with no agent session', async () => {
    const { runScan, buildAppleScanPrompt } = await import('../lib/scan/runner.mjs');
    const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-apple-scan-'));
    fs.writeFileSync(path.join(tmp, 'a.js'), 'export const unused = 1;\n');
    let seen = '';
    const res = await runScan(scanOpts('opencode', {
      repoPath: tmp, files: ['a.js'],
      config: { defaults: { agent: 'opencode' }, repos: { 'o/r': { path: tmp } }, scan: { agent: 'opencode', model: 'apple-fm', categories: {} } },
      probeAppleFm: async () => ({ available: true, contextSize: 4096 }),
      runAppleFm: async (p) => { seen = p; return JSON.stringify({ findings: [] }); },
    }));
    assert.equal(res.sessionId, null); assert.match(seen, /export const unused = 1/); assert.equal(res.invocation.command, 'apple-fm');
    assert.match(buildAppleScanPrompt({ prompt: 'P', files: ['../escape.js'], repoPath: tmp }), /no file contents could be read/);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('claude runs get a session id and cleanup', async () => {
    const { runScan } = await import('../lib/scan/runner.mjs');
    let deleted = null;
    const res = await runScan(scanOpts('claude', { spawnFn: async () => JSON.stringify({ findings: [] }), deleteSessionFn: async (id) => { deleted = id; return { ok: true }; } }));
    assert.match(res.sessionId, /^[0-9a-f-]{36}$/); assert.equal(deleted, res.sessionId);
  });
});

describe('isFreeModelId', () => {
  it('matches -free suffix, case-insensitive, trims', () => {
    for (const [v, want] of [['opencode/nemotron-3.5-super-vl-free', true], ['opencode-go/beam-free', true], ['opencode-go/beam-FREE ', true], ['opencode-go/muse-spark-1.3-contributor', false], ['haiku', false], [null, false], [undefined, false], ['', false]]) assert.equal(isFreeModelId(v), want);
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

describe('ephemeral sessions for every agent (grom-94)', () => {
  it('claude gets --session-id uuid, others pass through untouched', () => {
    const claude = getAgentConfig('o/r', { defaults: { agent: 'claude' } });
    assert.equal(isClaudeAgent(claude), true);
    const { agent: out, sessionId } = withEphemeralSession(claude);
    assert.match(sessionId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    assert.deepEqual(out.args.slice(0, 2), ['--session-id', sessionId]);
    // user-set flag wins, never duplicated
    const mine = { command: 'claude', args: ['--session-id', 'mine', '-p', '{prompt}'], cwd: '' };
    assert.equal(withEphemeralSession(mine).sessionId, null);
    assert.equal(agentHasSessionFlag(mine), true);
    assert.equal(agentHasSessionFlag({ args: ['--session-id=abc'] }), true);
    // agents without a set-id flag pass through
    for (const name of ['codex', 'gemini', 'aider', 'cursor-agent']) {
      assert.equal(withEphemeralSession(getAgentConfig('o/r', { defaults: { agent: name } })).sessionId, null);
    }
  });

  it('deleteAgentSession routes per agent without throwing', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-sess-'));
    const proj = path.join(tmp, 'proj');
    fs.mkdirSync(proj, { recursive: true });
    const fakeId = '11111111-2222-4333-8444-555555555555';
    fs.writeFileSync(path.join(proj, `${fakeId}.jsonl`), '{"type":"x"}\n');
    // stub the real claude binary: the real `claude rm` can hang waiting on
    // stdin/network, which must never stall the suite (or cleanup)
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 0\n');
    fs.chmodSync(path.join(bin, 'claude'), 0o755);
    const oldPath = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${oldPath}`;
    try {
      const r = await deleteAgentSession('claude', fakeId, { claudeDir: tmp });
      assert.equal(r.ok, true);
      assert.equal(fs.existsSync(path.join(proj, `${fakeId}.jsonl`)), false);
      // unknown ids are a no-op ok, unsupported agents fail loud-but-typed
      assert.equal((await deleteAgentSession('claude', 'nope', { claudeDir: tmp })).ok, true);
    } finally {
      process.env.PATH = oldPath;
    }
    assert.equal((await deleteAgentSession('cursor-agent', 'x')).unsupported, true);
    assert.equal((await deleteAgentSession('aider', 'x')).skipped, true);
    assert.equal((await deleteAgentSession('nope-cli', 'x')).unsupported, true);
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe('known session ids (grom-94)', () => {
  it('recognizes grom titles for pre-tracking sessions', async () => {
    const { isGromTitle, isGromEntry } = await import('../lib/sessions.mjs');
    assert.equal(isGromTitle('autofix-conflict grom-85 zhephree/grom#416'), true);
    assert.equal(isGromTitle('autofix scan-dea zhephree/504comedy'), true);
    assert.equal(isGromTitle('scan doc-drift o/r chunk 1/4'), true);
    assert.equal(isGromTitle('scan verify sec o/r (3 candidates)'), true);
    assert.equal(isGromTitle('pr-gen feat into main'), true);
    assert.equal(isGromTitle('my weekend project'), false);
    assert.equal(isGromTitle('autofixup'), false);
    assert.equal(isGromEntry({ id: 'x', title: 'scan a b' }, new Map()), true);
    assert.equal(isGromEntry({ id: 'x', title: 'hello' }, new Map([['x', 'opencode']])), true);
    assert.equal(isGromEntry({ id: 'y', title: 'hello' }, new Map()), false);
  });

  it('collects job session ids and lists claude files with grom flags', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { collectKnownSessionIds, listAgentSessions } = await import('../lib/sessions.mjs');
    const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-cache-'));
    const claudeBase = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-claude-'));
    const jobDir = path.join(cache, 'grom', 'autofix', 'gh-1');
    fs.mkdirSync(jobDir, { recursive: true });
    const claudeId = '22222222-3333-4444-8555-666666666666';
    fs.writeFileSync(path.join(jobDir, 'job.json'), JSON.stringify({ sessionId: claudeId, agent: { command: 'claude' } }));
    const otherId = '33333333-4444-4555-8666-777777777777';
    const proj = path.join(claudeBase, 'proj');
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, `${claudeId}.jsonl`), '{}\n');
    fs.writeFileSync(path.join(proj, `${otherId}.jsonl`), '{}\n');
    const known = collectKnownSessionIds({ cacheHome: cache });
    assert.equal(known.get(claudeId), 'claude');
    assert.equal(known.has(otherId), false);
    const { sessions } = await listAgentSessions({ agents: ['claude'], claudeDir: claudeBase, known });
    assert.equal(sessions.find((s) => s.id === claudeId).grom, true);
    assert.equal(sessions.find((s) => s.id === otherId).grom, false);
    fs.rmSync(cache, { recursive: true, force: true });
    fs.rmSync(claudeBase, { recursive: true, force: true });
  });
});
