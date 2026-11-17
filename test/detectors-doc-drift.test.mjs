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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-doc-drift-'));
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

describe('doc-drift prose/shell fences', () => {
  it('does not flag dictionary definition "grom (n.)" as a call', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# grom\n\n```\ngrom (n.)\n1. a young rider learning the break.\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some(c => c.summary.includes("'grom()'")), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not flag shell fences (prose parens and file paths)', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```sh\nnpm link\n# or: npm install -g grom  (once published)\n```\n\n```sh\ngrom init   # writes ~/.config/grom/config.json from config.example.json\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.deepEqual(out, [], JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still flags a genuinely missing symbol in a js fence', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```js\nnoSuchFnXyz();\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(out.some(c => c.summary.includes('noSuchFnXyz')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not flag file paths in fences as selectors', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```\ncaches via state.mjs (providers are per-repo classes: Bugs.forRepo)\nconfig lives at ~/.cache/grom/overview.json\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.deepEqual(out, [], JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('still flags a missing selector in a css fence', async () => {
    const dir = await initRepo({
      'style.css': '.real-class { color: red; }\n',
      'README.md': '# style\n\n```css\n.no-such-class-xyz { color: blue; }\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(out.some(c => c.summary.includes('no-such-class-xyz')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not flag English "class <noun>" prose as a declaration', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```\ncaches via state.mjs (providers are per-repo class instances: Bugs.forRepo)\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.deepEqual(out, [], JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips config path in sh fence but still flags js drift (scan-doc-drift-8e7ce7)', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```sh\ngrom init   # writes ~/.config/grom/config.json from config.example.json\n```\n\n```js\nnoSuchFnXyzFor8e7ce7();\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some((c) => c.summary.includes("'config()'")), JSON.stringify(out));
      assert.ok(out.some((c) => c.summary.includes('noSuchFnXyzFor8e7ce7')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips --json flags and json paths in sh fence in AGENTS.md (scan-doc-drift-0991f8)', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'AGENTS.md': '# grom\n\n```sh\ngrom status --json\ngrom repos --json\ngrom init   # writes ~/.config/grom/config.json from config.example.json\n```\n\n```js\nnoSuchFnXyzFor0991f8();\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some((c) => c.summary.includes("'json()'")), JSON.stringify(out));
      assert.ok(out.some((c) => c.summary.includes('noSuchFnXyzFor0991f8')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips json extension in sh fence but still flags js drift (scan-doc-drift-ce2af1)', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```sh\ngrom init   # writes ~/.config/grom/config.json from config.example.json\n```\n\n```js\nnoSuchFnXyzForCe2af1();\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some((c) => c.summary.includes("'json()'")), JSON.stringify(out));
      assert.ok(out.some((c) => c.summary.includes('noSuchFnXyzForCe2af1')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips AGENTS.md commands sh fence (scan-doc-drift-2cc269)', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'AGENTS.md': '# grom\n\n```sh\ngrom bug list|show|create|comment|comments|close|reopen|bulk-close|bulk-reopen|promote  # --where detail|github|forgejo|grom|scan, --repo, --json, --dry-run, --yes\ngrom autofix kill <bug_id>      # kill a running autofix (also: POST /api/autofix/:id/kill, Kill button in bug detail)\ngrom pr close <repo> <pr> [--delete-branch] [--close-issue] [-m "reason"] [--dry-run] [--yes]\n```\n\n```js\nnoSuchFnXyzFor2cc269();\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some((c) => c.summary.includes("'grom()'")), JSON.stringify(out));
      assert.ok(out.some((c) => c.summary.includes('noSuchFnXyzFor2cc269')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
