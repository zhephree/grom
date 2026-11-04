import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getChangedFiles } from '../lib/scan/diff.mjs';

const execFileAsync = promisify(execFile);

describe('getChangedFiles', () => {
  it('returns real paths for non-ascii untracked names (no quotepath octal escapes)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-diff-'));
    try {
      await execFileAsync('git', ['init', dir]);
      await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'test@test.com']);
      await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'test']);
      fs.writeFileSync(path.join(dir, 'plain.js'), 'plain\n');
      await execFileAsync('git', ['-C', dir, 'add', '.']);
      await execFileAsync('git', ['-C', dir, 'commit', '-m', 'init']);
      fs.writeFileSync(path.join(dir, 'новый-файл.mjs'), 'untracked\n');
      const files = await getChangedFiles(dir);
      assert.ok(files.includes('новый-файл.mjs'), `missing новый-файл.mjs in ${JSON.stringify(files)}`);
      assert.ok(!files.some(f => f.includes('\\321') || f.startsWith('"')), `quoted path leaked: ${JSON.stringify(files)}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
