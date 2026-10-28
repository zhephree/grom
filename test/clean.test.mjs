import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyWorktree, classifyJob, isAlive } from '../lib/clean.mjs';

describe('classifyWorktree', () => {
  it('stale dir (not a worktree) → remove', () => {
    assert.equal(classifyWorktree({ isWorktree: false, dirty: false, prState: null }), 'remove');
    assert.equal(classifyWorktree({ isWorktree: false, dirty: true, prState: 'OPEN' }), 'remove');
  });
  it('dirty → keep:dirty even if PR merged', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: 'MERGED' }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: 'CLOSED' }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: 'OPEN' }), 'keep:dirty');
    assert.equal(classifyWorktree({ isWorktree: true, dirty: true, prState: null }), 'keep:dirty');
  });
  it('clean + MERGED → remove', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'MERGED' }), 'remove');
  });
  it('clean + CLOSED → remove', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'CLOSED' }), 'remove');
  });
  it('clean + OPEN → keep:pr-open', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: 'OPEN' }), 'keep:pr-open');
  });
  it('clean + no PR → keep:no-pr', () => {
    assert.equal(classifyWorktree({ isWorktree: true, dirty: false, prState: null }), 'keep:no-pr');
  });
});

describe('classifyJob', () => {
  it('running with alive pid → keep:running', () => {
    assert.equal(classifyJob({ status: 'running', pid: process.pid }), 'keep:running');
  });
  it('running with dead pid → remove (pid-dead)', () => {
    assert.equal(classifyJob({ status: 'running', pid: 999999 }), 'remove');
  });
  it('done → remove', () => {
    assert.equal(classifyJob({ status: 'done', pid: 999999 }), 'remove');
    assert.equal(classifyJob({ status: 'done', pid: null }), 'remove');
  });
  it('error → keep:error by default', () => {
    assert.equal(classifyJob({ status: 'error', pid: 999999 }), 'keep:error');
    assert.equal(classifyJob({ status: 'error', pid: process.pid }), 'keep:error');
  });
  it('error with --force → remove', () => {
    assert.equal(classifyJob({ status: 'error', pid: 999999 }, { force: true }), 'remove');
  });
  it('isAlive helper', () => {
    assert.equal(isAlive(process.pid), true);
    assert.equal(isAlive(999999), false);
    assert.equal(isAlive(null), false);
    assert.equal(isAlive(undefined), false);
  });
});
