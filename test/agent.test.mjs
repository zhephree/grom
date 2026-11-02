import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_PRESETS, getAgentConfig, buildAgentInvocation, getDefaultAgentArgs } from '../lib/agent/index.mjs';
import { validateConfig } from '../lib/config.mjs';

describe('agent presets', () => {
  it('every preset has command and args', () => {
    for (const [key, p] of Object.entries(AGENT_PRESETS)) {
      assert.equal(typeof p.command, 'string', `${key}: command`);
      assert.ok(Array.isArray(p.args) && p.args.length > 0, `${key}: args`);
      assert.ok(p.args.includes('{prompt}'), `${key}: args must include {prompt}`);
    }
  });

  it('opencode preset reproduces legacy invocation', () => {
    const agent = getAgentConfig('o/r', { defaults: { agent: 'opencode' } });
    const inv = buildAgentInvocation(agent, { title: 'T', prompt: 'P', worktree: '/wt' });
    assert.equal(inv.command, 'opencode');
    assert.deepEqual(inv.args, ['run', '--auto', '--title', 'T', 'P', '/wt']);
    // legacy spawn had no cwd — keep it that way
    assert.equal(inv.cwd, '');
  });
});

describe('getAgentConfig precedence', () => {
  it('per-repo agent beats defaults', () => {
    const cfg = { defaults: { agent: 'opencode' }, repos: { 'o/r': { agent: 'claude' } } };
    assert.equal(getAgentConfig('o/r', cfg).command, 'claude');
    assert.equal(getAgentConfig('o/other', cfg).command, 'opencode');
  });

  it('defaults to opencode when unset', () => {
    assert.equal(getAgentConfig('o/r', {}).command, 'opencode');
    assert.equal(getAgentConfig('o/r', null).command, 'opencode');
  });

  it('accepts object form with args and cwd', () => {
    const cfg = { defaults: { agent: { command: 'mycli', args: ['run', '{prompt}'], cwd: '{worktree}' } } };
    const a = getAgentConfig('o/r', cfg);
    assert.equal(a.command, 'mycli');
    assert.deepEqual(a.args, ['run', '{prompt}']);
    assert.equal(a.cwd, '{worktree}');
  });

  it('object form without args falls back to preset args when command matches a preset', () => {
    const cfg = { defaults: { agent: { command: 'claude' } } };
    const a = getAgentConfig('o/r', cfg);
    assert.deepEqual(a.args, AGENT_PRESETS.claude.args);
  });

  it('bare unknown command gets generic args + worktree cwd', () => {
    const a = getAgentConfig('o/r', { defaults: { agent: 'weirdcli' } });
    assert.deepEqual(a.args, ['{prompt}']);
    assert.equal(a.cwd, '{worktree}');
  });

  it('rejects garbage agent config', () => {
    assert.throws(() => getAgentConfig('o/r', { defaults: { agent: 42 } }));
    assert.throws(() => getAgentConfig('o/r', { defaults: { agent: [] } }));
  });
});

describe('buildAgentInvocation', () => {
  it('expands all placeholders', () => {
    const agent = { command: 'x', args: ['{prompt}', '{title}', '{worktree}', '{bugId}', '{repo}', '{issueId}'], cwd: '{worktree}' };
    const inv = buildAgentInvocation(agent, { prompt: 'p', title: 't', worktree: '/w', bugId: 'b1', repo: 'o/r', issueId: 'i9' });
    assert.deepEqual(inv.args, ['p', 't', '/w', 'b1', 'o/r', 'i9']);
    assert.equal(inv.cwd, '/w');
  });

  it('leaves unknown placeholders verbatim (visible typo, not silent drop)', () => {
    const agent = { command: 'x', args: ['{nope}', '{prompt}'], cwd: '' };
    const inv = buildAgentInvocation(agent, { prompt: 'p' });
    assert.deepEqual(inv.args, ['{nope}', 'p']);
    assert.equal(inv.cwd, '');
  });
});

describe('config validation for agent', () => {
  it('accepts string and object forms', () => {
    assert.deepEqual(validateConfig({ scanRoots: [], defaults: { agent: 'opencode' } }), []);
    assert.deepEqual(validateConfig({ scanRoots: [], defaults: { agent: { command: 'x', args: ['a'], cwd: 'd' } } }), []);
    assert.deepEqual(validateConfig({ scanRoots: [], repos: { 'o/r': { agent: 'claude' } } }), []);
  });

  it('rejects bad shapes', () => {
    assert.ok(validateConfig({ scanRoots: [], defaults: { agent: '' } }).length > 0);
    assert.ok(validateConfig({ scanRoots: [], defaults: { agent: 42 } }).length > 0);
    assert.ok(validateConfig({ scanRoots: [], defaults: { agent: { command: '' } } }).length > 0);
    assert.ok(validateConfig({ scanRoots: [], defaults: { agent: { command: 'x', args: 'not-array' } } }).length > 0);
    assert.ok(validateConfig({ scanRoots: [], defaults: { agent: { command: 'x', args: [1] } } }).length > 0);
    assert.ok(validateConfig({ scanRoots: [], repos: { 'o/r': { agent: { cwd: 5 } } } }).length > 0);
  });
});

describe('getDefaultAgentArgs', () => {
  it('returns preset args for known commands and generic for unknown', () => {
    assert.deepEqual(getDefaultAgentArgs('claude'), AGENT_PRESETS.claude.args);
    assert.deepEqual(getDefaultAgentArgs('nope'), ['{prompt}']);
  });
});
