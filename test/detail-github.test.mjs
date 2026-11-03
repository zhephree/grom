import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseBugIdFromBody } from '../lib/detail.mjs';
import { extractBugId, extractClosesIssueIds } from '../lib/github.mjs';

describe('PR body ↔ bug extraction', () => {
  it('extracts bug id from body', () => {
    const body = 'Fixes bug_72f0e824-6f89-43f6-ad63-fe35a7c46219 and detail url https://detail.dev/bugs/bug_abc';
    assert.ok(parseBugIdFromBody(body).startsWith('bug_'));
    assert.equal(extractBugId(body), 'bug_72f0e824-6f89-43f6-ad63-fe35a7c46219');
  });
  it('returns null when no bug', () => {
    assert.equal(parseBugIdFromBody('no bug here'), null);
    assert.equal(extractBugId(null), null);
  });
  it('extracts Closes #issue', () => {
    const body = 'Fix bug_xxx\nCloses #102\ncloses #103';
    const ids = extractClosesIssueIds(body);
    assert.deepEqual(ids, ['102','103']);
  });
  it('combined parser', () => {
    const body = 'Detail: bug_3ce67615-8132-448a-a9a1-82e5a0a7ce77\nCloses #182';
    const bugId = parseBugIdFromBody(body);
    const issueIds = extractClosesIssueIds(body);
    assert.equal(bugId, 'bug_3ce67615-8132-448a-a9a1-82e5a0a7ce77');
    assert.deepEqual(issueIds, ['182']);
  });
});

import { validateConfig } from '../lib/config.mjs';
describe('config validation', () => {
  it('accepts missing deploy', () => {
    const err = validateConfig({ scanRoots: [], repos: { 'zhephree/sideboard': {} } });
    assert.equal(err.length, 0);
  });
  it('rejects unknown deploy type', () => {
    const err = validateConfig({ scanRoots: [], repos: { 'zhephree/x': { deploy: { type: 'bogus' } } } });
    assert.ok(err[0].includes('unknown deploy.type'));
  });
  it('requires host/dir for ssh-pull', () => {
    const err = validateConfig({ scanRoots: [], repos: { 'zhephree/x': { deploy: { type: 'ssh-pull' } } } });
    assert.ok(err.some(e=>e.includes('host')));
    assert.ok(err.some(e=>e.includes('dir')));
  });
  it('requires cmd for script', () => {
    const err = validateConfig({ scanRoots: [], repos: { 'zhephree/x': { deploy: { type: 'script' } } } });
    assert.ok(err[0].includes('cmd'));
  });
});
