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
  it('does not flag prose, shell, paths or class-noun text', async () => {
    for (const md of [
      '# grom\n\n```\ngrom (n.)\n1. a young rider learning the break.\n```\n',
      '# tool\n\n```sh\nnpm link\n# or: npm install -g grom  (once published)\n```\n\n```sh\ngrom init   # writes ~/.config/grom/config.json from config.example.json\n```\n',
      '# tool\n\n```\ncaches via state.mjs (providers are per-repo classes: Bugs.forRepo)\nconfig lives at ~/.cache/grom/overview.json\n```\n',
      '# tool\n\n```\ncaches via state.mjs (providers are per-repo class instances: Bugs.forRepo)\n```\n',
    ]) {
      const dir = await initRepo({ 'lib/foo.mjs': 'export function realFn() {}\n', 'README.md': md });
      try {
        assert.deepEqual(await findDriftCandidates(dir, []), [], md);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('still flags genuinely missing js and css symbols', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'style.css': '.real-class { color: red; }\n',
      'README.md': '# tool\n\n```js\nnoSuchFnXyz();\n```\n\n```css\n.no-such-class-xyz { color: blue; }\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(out.some(c => c.summary.includes('noSuchFnXyz')), JSON.stringify(out));
      assert.ok(out.some(c => c.summary.includes('no-such-class-xyz')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not flag stdlib/member/import/local symbols in js fences (bug_ea1b8145)', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```js\nimport { spawn } from "node:child_process";\nconst child = spawn("ls");\nconsole.log(child.pid);\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some((c) => /'(child|spawn|log)\(\)'/.test(c.summary)), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips sh-fence config/json noise but flags js drift (8e7ce7/0991f8/ce2af1)', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'AGENTS.md': '# grom\n\n```sh\ngrom status --json\ngrom repos --json\ngrom init   # writes ~/.config/grom/config.json from config.example.json\n```\n\n```js\nnoSuchFnXyzPinned();\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some(c => c.summary.includes('json()') || c.summary.includes('config()')), JSON.stringify(out));
      assert.ok(out.some(c => c.summary.includes('noSuchFnXyzPinned')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not flag mcp snake_case tool for camelCase handler (scan-doc-drift-641c77)', async () => {
    const dir = await initRepo({
      'lib/mcp/registry.mjs': "export const TOOLS = [{ name: 'list_bugs', handler: listBugs }];\n",
      'lib/mcp/handlers/bugs.mjs': 'export async function listBugs(args = {}, ctx = {}) { return {}; }\n',
      '.opencode/skills/grom/SKILL.md': '# grom\n\n```js\nawait tools.grom.list_bugs({ repo: "owner/repo" })\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some((c) => c.summary.includes('list_bugs')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips sh-fence noise but still flags js drift (scan-doc-drift-2cc269/05db1a/4d49f4)', async () => {    for (const [md, pinned, noise] of [
      ['# grom\n\n```sh\ngrom bug list|show|create|comment|comments|close|reopen|bulk-close|bulk-reopen|promote  # --where detail|github|forgejo|grom|scan, --repo, --json, --dry-run, --yes\ngrom autofix kill <bug_id>      # kill a running autofix (also: POST /api/autofix/:id/kill, Kill button in bug detail)\ngrom pr close <repo> <pr> [--delete-branch] [--close-issue] [-m "reason"] [--dry-run] [--yes]\n```\n\n```js\nnoSuchFnXyzFor2cc269();\n```\n', 'noSuchFnXyzFor2cc269', "'grom()'"],
      ['# grom\n\n```sh\ngrom autofix kill <bug_id>      # kill a running autofix (also: POST /api/autofix/:id/kill, Kill button in bug detail)\n```\n\n```js\nnoSuchFnXyzFor05db1a();\n```\n', 'noSuchFnXyzFor05db1a', "'autofix()'"],
      ['# tool\n\n```sh\ngrom init   # writes ~/.config/grom/config.json from config.example.json\n```\n\n```js\nnoSuchFnXyzFor4d49f4();\n```\n', 'noSuchFnXyzFor4d49f4', "'example()'"],
    ]) {
      const dir = await initRepo({
        'lib/foo.mjs': 'export function realFn() {}\n',
        'AGENTS.md': md,
      });
      try {
        const out = await findDriftCandidates(dir, []);
        assert.ok(!out.some((c) => c.summary.includes(noise)), JSON.stringify(out));
        assert.ok(out.some((c) => c.summary.includes(pinned)), JSON.stringify(out));
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('ignores stdlib/builtin/member/local symbols in js fences', async () => {
    const dir = await initRepo({
      'lib/foo.mjs': 'export function realFn() {}\n',
      'README.md': '# tool\n\n```js\nimport { spawn } from "node:child_process";\nconst child = spawn("ls");\nconsole.log(child.pid);\nnoSuchFnXyzStdlib();\n```\n',
    });
    try {
      const out = await findDriftCandidates(dir, []);
      assert.ok(!out.some((c) => c.summary.includes("'spawn()'")), JSON.stringify(out));
      assert.ok(!out.some((c) => c.summary.includes("'log()'")), JSON.stringify(out));
      assert.ok(!out.some((c) => c.summary.includes("'child()'")), JSON.stringify(out));
      assert.ok(out.some((c) => c.summary.includes('noSuchFnXyzStdlib')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
