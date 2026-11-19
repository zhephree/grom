import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getChunks, getNextChunkInfo, isIgnored, listTrackedFiles } from '../lib/scan/chunker.mjs';

const execFileAsync = promisify(execFile);

describe('getChunks', () => {
  it('slices into stable chunks', () => {
    assert.deepEqual(getChunks(['a', 'b', 'c', 'd', 'e'], 2), [['a', 'b'], ['c', 'd'], ['e']]);
    assert.deepEqual(getChunks([], 3), []);
    assert.deepEqual(getChunks(['a'], 0), [['a']]); // size clamped to 1
  });
});

describe('getNextChunkInfo', () => {
  it('starts at 0, advances modulo total, handles empty', () => {
    const first = getNextChunkInfo(['a', 'b', 'c'], 2, null);
    assert.equal(first.chunkIndex, 0);
    assert.deepEqual(first.files, ['a', 'b']);
    assert.equal(first.totalChunks, 2);
    const adv = getNextChunkInfo(['a', 'b', 'c'], 2, { chunkIndex: 1, totalChunks: 2 });
    assert.equal(adv.chunkIndex, 0);
    const empty = getNextChunkInfo([], 10, null);
    assert.equal(empty.totalChunks, 0);
    assert.deepEqual(empty.files, []);
  });
});

describe('isIgnored', () => {
  it('matches glob patterns', () => {
    assert.equal(isIgnored('node_modules/foo/bar.js', ['node_modules/**']), true);
    assert.equal(isIgnored('lib/index.mjs', ['node_modules/**']), false);
    assert.equal(isIgnored('dist', ['dist/**']), true); // dir itself matches /** pattern
    assert.equal(isIgnored('anything.log', ['*.log']), true);
  });
});

describe('listTrackedFiles', () => {
  async function initRepoWithOddNames() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-chunker-'));
    await execFileAsync('git', ['init', dir]);
    await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'test@test.com']);
    await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'test']);
    fs.writeFileSync(path.join(dir, 'файл.txt'), 'cyrillic\n');
    fs.writeFileSync(path.join(dir, ' leadspace.js'), 'space\n');
    fs.writeFileSync(path.join(dir, 'plain.js'), 'plain\n');
    await execFileAsync('git', ['-C', dir, 'add', '.']);
    await execFileAsync('git', ['-C', dir, 'commit', '-m', 'init']);
    // untracked non-ascii file should be listed too
    fs.writeFileSync(path.join(dir, 'новый.mjs'), 'untracked\n');
    return dir;
  }

  it('handles odd names and ignorePatterns in one repo', async () => {
    const dir = await initRepoWithOddNames();
    try {
      const files = await listTrackedFiles(dir);
      assert.ok(files.includes('файл.txt'), `missing файл.txt in ${JSON.stringify(files)}`);
      assert.ok(files.includes('новый.mjs'), `missing новый.mjs in ${JSON.stringify(files)}`);
      assert.ok(files.includes(' leadspace.js'), `space-prefixed name mangled: ${JSON.stringify(files)}`);
      assert.ok(!files.some(f => f.includes('\\321') || f.startsWith('"')), `quoted path leaked: ${JSON.stringify(files)}`);
      const filtered = await listTrackedFiles(dir, ['*.mjs']);
      assert.ok(filtered.includes('файл.txt'));
      assert.ok(!filtered.includes('новый.mjs'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
