import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findDriftCandidates } from '../lib/scan/detectors/doc-drift.mjs';

const execFileAsync = promisify(execFile);

async function initRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'devflow-doc-drift-'));
  await execFileAsync('git', ['init', dir]);
  await execFileAsync('git', ['-C', dir, 'config', 'user.email', 'test@test.com']);
  await execFileAsync('git', ['-C', dir, 'config', 'user.name', 'test']);
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  await execFileAsync('git', ['-C', dir, 'add', '.']);
  await execFileAsync('git', ['-C', dir, 'commit', '-m', 'init']);
  return dir;
}

describe('doc-drift php/python symbols', () => {
  it('does not flag php fence for existing function', async () => {
    const dir = await initRepo({
      'api/api.php': '<?php\nfunction getEventById($id) { return $id; }\n',
      'README.md': '# api\n\n```php\nfunction getEventById($id) {}\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some(c => c.summary.includes('getEventById')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('flags fence for missing python symbol', async () => {
    const dir = await initRepo({
      'app.py': 'def real_fn():\n    return 1\n',
      'README.md': '# app\n\n```python\ndef no_such_fn_xyz():\n    pass\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(out.some(c => c.summary.includes('no_such_fn_xyz')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not flag fence for existing python def', async () => {
    const dir = await initRepo({
      'app.py': 'def real_fn():\n    return 1\n',
      'README.md': '# app\n\n```python\ndef real_fn():\n    pass\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some(c => c.summary.includes('real_fn')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('sees php files in code-file set (heading file refs)', async () => {
    const dir = await initRepo({
      'api/api.php': '<?php\nfunction foo() {}\n',
      'README.md': '# api\n\n## api/api.php\n\ntext\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some(c => c.summary.includes('api/api.php') && c.summary.includes('missing')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
