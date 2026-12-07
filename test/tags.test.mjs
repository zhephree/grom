import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import { initRepo, cleanup } from './helpers/repo.mjs';
import { resolveTagForSha, listTagNames, suggestNextTag, assertTagName, createTag, pushTag, getTagHead } from '../lib/git/tags.mjs';
import { deployTagHtml } from '../dashboard/js/utils.js';

function git(repoPath, args) {
  return execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
}

describe('git tags', () => {
  let tmpDir;
  let repoPath;
  let originPath;
  let sha0;
  let sha1;

  before(() => {
    ({ tmpDir, repoPath, originPath } = initRepo({ branches: ['main'] }));
    sha0 = git(repoPath, ['rev-parse', 'HEAD']);
    execFileSync('git', ['-C', repoPath, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0', sha0]);
    execFileSync('git', ['-C', repoPath, 'tag', '-a', 'stable', '-m', 'stable', sha0]);
    fs.writeFileSync(path.join(repoPath, 'b.txt'), 'b\n');
    execFileSync('git', ['-C', repoPath, 'add', '.']);
    execFileSync('git', ['-C', repoPath, 'commit', '-m', 'second']);
    sha1 = git(repoPath, ['rev-parse', 'HEAD']);
  });

  after(() => cleanup(tmpDir));

  it('resolves tags pointing at a commit, null otherwise', async () => {
    const r = await resolveTagForSha(repoPath, sha0);
    assert.ok(r && typeof r.current === 'string');
    assert.deepEqual([...r.all].sort(), ['stable', 'v1.0.0']);
    assert.equal(await resolveTagForSha(repoPath, sha1), null);
    assert.equal(await resolveTagForSha(repoPath, 'deadbeef'), null);
  });

  it('suggests the next patch, keeping the v prefix', () => {
    assert.equal(suggestNextTag(['v1.2.3', 'v1.10.0', 'stable']), 'v1.10.1');
    assert.equal(suggestNextTag(['1.2.3']), '1.2.4');
    assert.equal(suggestNextTag(['stable', 'latest']), null);
    assert.equal(suggestNextTag([]), null);
  });

  it('rejects bad tag names without touching git', async () => {
    for (const bad of ['', 'has space', 'a..b', '.hidden', 'trail/']) {
      assert.throws(() => assertTagName(bad), (e) => e.code === 'BAD_NAME', bad || '(empty)');
    }
    assert.equal(assertTagName('v1.2.3'), 'v1.2.3');
    await assert.rejects(createTag(repoPath, 'has space', sha1), (e) => e.code === 'BAD_NAME');
  });

  it('creates and pushes a tag to the remote', async () => {
    const created = await createTag(repoPath, 'v9.9.9', sha1);
    assert.equal(created.sha, sha1);
    const pushed = await pushTag(repoPath, 'v9.9.9');
    assert.equal(pushed.pushed, true);
    const local = git(repoPath, ['tag', '--list']).split('\n').map((s) => s.trim());
    assert.ok(local.includes('v9.9.9'));
    const remote = execFileSync('git', ['--git-dir', originPath, 'tag', '--list'], { encoding: 'utf8' }).split('\n').map((s) => s.trim());
    assert.ok(remote.includes('v9.9.9'));
  });

  it('refuses a duplicate tag name', async () => {
    await assert.rejects(createTag(repoPath, 'v1.0.0', sha1), /already exists/);
  });

  it('resolves origin head for the tag form', async () => {
    const head = await getTagHead(repoPath, { getDefaultBranch: async () => ({ name: 'main' }) });
    assert.equal(head.sha, sha0);
    assert.equal(head.branch, 'main');
  });
});

describe('deploy tag display helper', () => {
  it('prefers the tag, falls back to short sha', () => {
    assert.equal(deployTagHtml({ deployedTags: { e: 'v1.2.3' }, deployedShas: { e: 'abcdef123456' } }, 'e'), 'v1.2.3');
    assert.equal(deployTagHtml({ deployedShas: { e: 'abcdef123456' } }, 'e'), 'abcdef1');
    assert.equal(deployTagHtml({}, 'e'), '');
  });

  it('collapses extra tags with an escaped hover list', () => {
    const html = deployTagHtml({ deployedTagLists: { e: ['v1.2.3', 'stable', 'x"><y'] } }, 'e');
    assert.ok(html.startsWith('v1.2.3 <span'));
    assert.ok(html.includes('+2'));
    assert.ok(!html.includes('x"><y'));
    assert.ok(html.includes('x&quot;&gt;&lt;y'));
  });
});
