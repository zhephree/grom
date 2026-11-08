import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../lib/cmd/shared.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');

describe('readme ship usage documents --delete-branch (scan-doc-drift-3b67e9)', () => {
  it('readme ship line includes --delete-branch', () => {
    const line = readme.split('\n').find((l) => l.startsWith('devflow ship '));
    assert.ok(line, 'readme should have a devflow ship usage line');
    assert.ok(line.includes('--delete-branch'), `ship line should document --delete-branch, got: ${line}`);
  });

  it('readme merge line includes --delete-branch', () => {
    const line = readme.split('\n').find((l) => l.startsWith('devflow merge '));
    assert.ok(line, 'readme should have a devflow merge usage line');
    assert.ok(line.includes('--delete-branch'), `merge line should document --delete-branch, got: ${line}`);
  });

  it('cli parses --delete-branch', () => {
    const { flags } = parseArgs(['node', 'devflow', 'ship', 'o/r', '1', '--delete-branch']);
    assert.equal(flags.deleteBranch, true);
  });
});
