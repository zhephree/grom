import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseRemote, getScmForHost } from '../lib/discover.mjs';
import { getWorktreePath } from '../lib/worktree.mjs';
import { getScmForHost as getScmForHostBase } from '../lib/scm/base.mjs';

describe('parseRemote host-aware', () => {
  it('gitlab subgroup keeps full path', () => {
    const r = parseRemote('https://gitlab.com/group/subgroup/proj.git');
    assert.equal(r.fullName, 'group/subgroup/proj');
    assert.equal(r.host, 'gitlab.com');
  });
  it('gitlab ssh subgroup', () => {
    const r = parseRemote('git@gitlab.com:group/sub/proj.git');
    assert.equal(r.fullName, 'group/sub/proj');
  });
  it('github 3-part returns null', () => {
    const r = parseRemote('https://github.com/org/team/repo');
    assert.equal(r, null);
  });
  it('github 2-part ok', () => {
    const r = parseRemote('https://github.com/org/repo.git');
    assert.equal(r.fullName, 'org/repo');
  });
  it('hosts map override: custom gitlab host', () => {
    const cfg = { hosts: { 'gitlab.myco.com': 'gitlab' }, defaults: { scm: 'github' } };
    const r = parseRemote('https://gitlab.myco.com/group/sub/project.git', cfg);
    assert.equal(r.fullName, 'group/sub/project');
    assert.equal(getScmForHost('gitlab.myco.com', cfg), 'gitlab');
  });
  it('hosts map override: custom ghe host as github', () => {
    const cfg = { hosts: { 'ghe.myco.com': 'github' }, defaults: { scm: 'gitlab' } };
    const r = parseRemote('https://ghe.myco.com/org/repo.git', cfg);
    assert.equal(r.fullName, 'org/repo');
    assert.equal(getScmForHost('ghe.myco.com', cfg), 'github');
  });
  it('unknown host falls back to defaults.scm', () => {
    const cfg = { defaults: { scm: 'gitlab' } };
    assert.equal(getScmForHost('unknown.example.com', cfg), 'gitlab');
    assert.equal(getScmForHostBase('unknown.example.com', cfg), 'gitlab');
  });
  it('worktreePathFor 3-part uses __ for all slashes', () => {
    const p = getWorktreePath('platform/apps/api', 'bug_123');
    assert.ok(p.includes('platform__apps__api'));
    assert.ok(!p.includes('platform/apps'));
  });
});
