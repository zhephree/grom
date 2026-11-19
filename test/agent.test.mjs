import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_PRESETS, getAgentConfig, buildAgentInvocation, getDefaultAgentArgs } from '../lib/agent/index.mjs';
import { validateConfig } from '../lib/config.mjs';

describe('agent presets', () => {
  it('every preset has command/args and opencode reproduces legacy invocation', () => {
    for (const [key, p] of Object.entries(AGENT_PRESETS)) {
      assert.equal(typeof p.command, 'string', `${key}: command`);
      assert.ok(p.args.includes('{prompt}'), `${key}: args must include {prompt}`);
    }
    const inv = buildAgentInvocation(getAgentConfig('o/r', { defaults: { agent: 'opencode' } }), { title: 'T', prompt: 'P', worktree: '/wt' });
    assert.deepEqual(inv.args, ['run', '--auto', '--title', 'T', 'P', '/wt']);
    assert.equal(inv.cwd, '');
  });
});

describe('getAgentConfig precedence', () => {
  it('resolves per-repo/defaults/object/preset/generic forms', () => {
    const cfg = { defaults: { agent: 'opencode' }, repos: { 'o/r': { agent: 'claude' } } };
    assert.equal(getAgentConfig('o/r', cfg).command, 'claude');
    assert.equal(getAgentConfig('o/other', cfg).command, 'opencode');
    assert.equal(getAgentConfig('o/r', {}).command, 'opencode');
    assert.equal(getAgentConfig('o/r', null).command, 'opencode');
    const a = getAgentConfig('o/r', { defaults: { agent: { command: 'mycli', args: ['run', '{prompt}'], cwd: '{worktree}' } } });
    assert.deepEqual(a.args, ['run', '{prompt}']);
    assert.deepEqual(getAgentConfig('o/r', { defaults: { agent: { command: 'claude' } } }).args, AGENT_PRESETS.claude.args);
    assert.deepEqual(getAgentConfig('o/r', { defaults: { agent: 'weirdcli' } }).args, ['{prompt}']);
    assert.deepEqual(getDefaultAgentArgs('claude'), AGENT_PRESETS.claude.args);
    assert.deepEqual(getDefaultAgentArgs('nope'), ['{prompt}']);
  });

  it('rejects garbage agent config', () => {
    assert.throws(() => getAgentConfig('o/r', { defaults: { agent: 42 } }));
    assert.throws(() => getAgentConfig('o/r', { defaults: { agent: [] } }));
  });
});

describe('buildAgentInvocation', () => {
  it('expands placeholders, leaves unknown verbatim', () => {
    const inv = buildAgentInvocation({ command: 'x', args: ['{prompt}', '{title}', '{worktree}', '{bugId}', '{repo}', '{issueId}'], cwd: '{worktree}' }, { prompt: 'p', title: 't', worktree: '/w', bugId: 'b1', repo: 'o/r', issueId: 'i9' });
    assert.deepEqual(inv.args, ['p', 't', '/w', 'b1', 'o/r', 'i9']);
    const typo = buildAgentInvocation({ command: 'x', args: ['{nope}', '{prompt}'], cwd: '' }, { prompt: 'p' });
    assert.deepEqual(typo.args, ['{nope}', 'p']);
  });
});

describe('config validation for agent', () => {
  it('accepts string/object forms, rejects bad shapes', () => {
    assert.deepEqual(validateConfig({ scanRoots: [], defaults: { agent: 'opencode' } }), []);
    assert.deepEqual(validateConfig({ scanRoots: [], defaults: { agent: { command: 'x', args: ['a'], cwd: 'd' } } }), []);
    for (const bad of ['', 42, { command: '' }, { command: 'x', args: 'not-array' }, { command: 'x', args: [1] }]) {
      assert.ok(validateConfig({ scanRoots: [], defaults: { agent: bad } }).length > 0, JSON.stringify(bad));
    }
    assert.ok(validateConfig({ scanRoots: [], repos: { 'o/r': { agent: { cwd: 5 } } } }).length > 0);
  });
});
