import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as chunker from '../lib/scan/chunker.mjs';

const execFileAsync = promisify(execFile);

const { getChunks, getNextChunkInfo, isIgnored, listTrackedFiles } = chunker;

describe('chunker exports', () => {
  it('exports only the documented helpers', () => {
    // advanceCursor lives here too: daemon.mjs builds cursors with it (#27)
    assert.deepEqual(Object.keys(chunker).sort(), ['advanceCursor', 'getChunks', 'getNextChunkInfo', 'isIgnored', 'listTrackedFiles']);
  });
});

describe('getChunks', () => {
  it('slices into stable chunks', () => {
    assert.deepEqual(getChunks(['a', 'b', 'c', 'd', 'e'], 2), [['a', 'b'], ['c', 'd'], ['e']]);
    assert.deepEqual(getChunks([], 3), []);
    assert.deepEqual(getChunks(['a'], 0), [['a']]); // size clamped to 1
  });
});

describe('getNextChunkInfo', () => {
  it('first run (no cursor) → chunk 0', () => {
    const info = getNextChunkInfo(['a', 'b', 'c'], 2, null);
    assert.equal(info.chunkIndex, 0);
    assert.deepEqual(info.files, ['a', 'b']);
    assert.equal(info.totalChunks, 2);
  });
  it('advances cursor modulo totalChunks', () => {
    const info = getNextChunkInfo(['a', 'b', 'c'], 2, { chunkIndex: 1, totalChunks: 2 });
    assert.equal(info.chunkIndex, 0);
    assert.deepEqual(info.files, ['a', 'b']);
  });
  it('empty file list → zero chunks', () => {
    const info = getNextChunkInfo([], 10, null);
    assert.equal(info.totalChunks, 0);
    assert.deepEqual(info.files, []);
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-chunker-'));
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

  it('returns real paths for non-ascii names (no quotepath octal escapes)', async () => {
    const dir = await initRepoWithOddNames();
    try {
      const files = await listTrackedFiles(dir);
      assert.ok(files.includes('файл.txt'), `missing файл.txt in ${JSON.stringify(files)}`);
      assert.ok(files.includes('новый.mjs'), `missing новый.mjs in ${JSON.stringify(files)}`);
      assert.ok(!files.some(f => f.includes('\\321') || f.startsWith('"')), `quoted path leaked: ${JSON.stringify(files)}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves leading/trailing spaces in filenames', async () => {
    const dir = await initRepoWithOddNames();
    try {
      const files = await listTrackedFiles(dir);
      assert.ok(files.includes(' leadspace.js'), `space-prefixed name mangled: ${JSON.stringify(files)}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still applies ignorePatterns', async () => {
    const dir = await initRepoWithOddNames();
    try {
      const files = await listTrackedFiles(dir, ['*.mjs']);
      assert.ok(files.includes('файл.txt'));
      assert.ok(!files.includes('новый.mjs'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
