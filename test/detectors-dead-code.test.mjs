import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { findUnusedExports } from '../lib/scan/detectors/dead-code.mjs';

const execFileAsync = promisify(execFile);

async function initRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-dead-code-'));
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

function byFile(list, file) {
  return list.filter(c => c.file === file).map(c => c.summary);
}

describe('dead-code php', () => {
  it('flags unused function but not used one', async () => {
    const dir = await initRepo({
      'api.php': '<?php\nfunction used_func() { return 1; }\nfunction dead_func() { return 2; }\nused_func();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'api.php');
      assert.ok(summaries.some(s => s.includes('dead_func')), `dead_func missing in ${JSON.stringify(summaries)}`);
      assert.ok(!summaries.some(s => s.includes('used_func')), `used_func false positive in ${JSON.stringify(summaries)}`);
      assert.equal(out.find(c => c.summary.includes('dead_func')).confidence, 'high');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('flags unused class/interface', async () => {
    const dir = await initRepo({
      'api.php': '<?php\nclass UsedClass {}\nclass DeadClass {}\ninterface DeadIface {}\n$x = new UsedClass();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'api.php');
      assert.ok(summaries.some(s => s.includes('DeadClass')), JSON.stringify(summaries));
      assert.ok(summaries.some(s => s.includes('DeadIface')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes('UsedClass')), JSON.stringify(summaries));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dead-code python', () => {
  it('flags unused def, keeps used def and bare-used variable', async () => {
    const dir = await initRepo({
      'app.py': 'CONFIG = {"a": 1}\nprint(CONFIG)\nUNUSED_CONST = 5\ndef used_fn():\n    return 1\ndef dead_fn():\n    return 2\nused_fn()\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'app.py');
      assert.ok(summaries.some(s => s.includes('dead_fn')), JSON.stringify(summaries));
      assert.ok(summaries.some(s => s.includes('UNUSED_CONST')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes('used_fn')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes('CONFIG')), JSON.stringify(summaries));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dead-code css', () => {
  it('flags unused selector low, keeps referenced one', async () => {
    const dir = await initRepo({
      'style.css': '.used { color: red; }\n.oldClass { color: blue; }\n',
      'index.html': '<html><link rel="stylesheet" href="style.css"><div class="used">hi</div></html>',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'style.css');
      assert.ok(summaries.some(s => s.includes('.oldClass')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes("'.used'")), JSON.stringify(summaries));
      assert.equal(out.find(c => c.summary.includes('.oldClass')).confidence, 'low');
      // linked stylesheet is not dead
      assert.ok(!summaries.some(s => s.includes('Unused stylesheet')), JSON.stringify(summaries));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('flags unlinked stylesheet', async () => {
    const dir = await initRepo({
      'lonely.css': '.x { color: red; }\n',
      'index.html': '<html><body>hi</body></html>',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'lonely.css');
      assert.ok(summaries.some(s => s.includes('Unused stylesheet')), JSON.stringify(summaries));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('skips minified css', async () => {
    const dir = await initRepo({
      'app.min.css': '.a{color:red}\n',
      'index.html': '<html><body>hi</body></html>',
    });
    try {
      const out = await findUnusedExports(dir, []);
      assert.ok(!out.some(c => c.file === 'app.min.css'), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dead-code js regression', () => {
  it('still flags unused js export', async () => {
    const dir = await initRepo({
      'a.js': 'export function goneFn() { return 2; }\nexport function liveFn() { return 1; }\n',
      'b.js': 'import { liveFn } from "./a.js";\nliveFn();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'a.js');
      assert.ok(summaries.some(s => s.includes('goneFn')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes('liveFn')), JSON.stringify(summaries));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('static default import alongside unrelated dynamic import is a real ref', async () => {
    const dir = await initRepo({
      'a.js': 'export function liveFn() { return 1; }\nexport function goneFn() { return 2; }\n',
      'b.js': 'import liveFn from "./a.js";\nliveFn();\nasync function lazy() { const m = await import("./other.js"); return m; }\nlazy();\n',
      'other.js': 'export const x = 1;\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'a.js');
      assert.ok(!summaries.some(s => s.includes('liveFn')), `liveFn false positive: ${JSON.stringify(summaries)}`);
      assert.ok(summaries.some(s => s.includes('goneFn')), JSON.stringify(summaries));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('import of a longer name does not mark its prefix as used', async () => {
    const dir = await initRepo({
      'a.js': 'export function liveFn() { return 1; }\nexport function liveFnExtra() { return 2; }\n',
      'b.js': 'import { liveFnExtra } from "./a.js";\nliveFnExtra();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'a.js');
      assert.ok(summaries.some(s => s.includes('liveFn') && !s.includes('liveFnExtra')), `liveFn should still flag: ${JSON.stringify(summaries)}`);
      assert.ok(!summaries.some(s => s.includes('liveFnExtra')), `liveFnExtra false positive: ${JSON.stringify(summaries)}`);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('symbol named only inside import() stays dynamic-only medium', async () => {
    const dir = await initRepo({
      'a.js': 'export function lazyMod() { return 1; }\n',
      'b.js': 'async function lazy() { const m = await import("lazyMod"); return m; }\nlazy();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const hit = out.find(c => c.file === 'a.js' && c.summary.includes('lazyMod'));
      assert.ok(hit, `lazyMod missing: ${JSON.stringify(out)}`);
      assert.equal(hit.confidence, 'medium');
      assert.ok(hit.summary.includes('dynamic import only'), JSON.stringify(hit));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dead-code $-prefixed identifiers', () => {
	it('does not flag imported $app as dead', async () => {
		// $ is non-word so \b never matches it — hasReference used to miss
		// every $-leading export and flag it dead (scan-dead-code-e30b7b).
		const dir = await initRepo({
			'state.js': 'export const $app = document.getElementById("app");\nexport const $dead = 1;\n',
			'app.js': 'import { $app } from "./state.js";\n$app.innerHTML = "hi";\n',
		});
		try {
			const out = await findUnusedExports(dir, []);
			const summaries = byFile(out, 'state.js');
			assert.ok(!summaries.some((s) => s.includes('$app')), `$app false positive: ${JSON.stringify(summaries)}`);
			assert.ok(summaries.some((s) => s.includes('$dead')), JSON.stringify(summaries));
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe('dead-code extensionless entry scripts', () => {
	it('scans shebang entry files so their imports are not flagged dead', async () => {
    // bin/grom has no extension, so it used to fall out of the JS file set
    // entirely and every symbol it imported looked unreferenced.
    const dir = await initRepo({
      'bin/grom': '#!/usr/bin/env node\nimport { cmdUsed } from "../lib/cmd.mjs";\ncmdUsed();\n',
      'lib/cmd.mjs': 'export async function cmdUsed() {}\nexport async function cmdDead() {}\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'lib/cmd.mjs');
      assert.ok(!summaries.some(s => s.includes('cmdUsed')), `cmdUsed false positive: ${JSON.stringify(summaries)}`);
      assert.ok(summaries.some(s => s.includes('cmdDead')), JSON.stringify(summaries));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not treat extensionless non-scripts as sources', async () => {
    const dir = await initRepo({
      'Makefile': 'build:\n\techo hi\n',
      'a.js': 'export function goneFn() { return 1; }\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      assert.ok(out.some(c => c.summary.includes('goneFn')), JSON.stringify(out));
      assert.ok(!out.some(c => c.file === 'Makefile'), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
