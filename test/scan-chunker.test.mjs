import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as chunker from '../lib/scan/chunker.mjs';

const { getChunks, getNextChunkInfo, isIgnored } = chunker;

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
