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
  it('flags unused function/class/interface, keeps used', async () => {
    const dir = await initRepo({
      'api.php': '<?php\nfunction used_func() { return 1; }\nfunction dead_func() { return 2; }\nused_func();\nclass UsedClass {}\nclass DeadClass {}\ninterface DeadIface {}\n$x = new UsedClass();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'api.php');
      assert.ok(summaries.some(s => s.includes('dead_func')), JSON.stringify(summaries));
      assert.ok(summaries.some(s => s.includes('DeadClass')), JSON.stringify(summaries));
      assert.ok(summaries.some(s => s.includes('DeadIface')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes('used_func')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes('UsedClass')), JSON.stringify(summaries));
      assert.equal(out.find(c => c.summary.includes('dead_func')).confidence, 'high');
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
  it('flags unused selectors + unlinked sheets, keeps linked, skips minified', async () => {
    const dir = await initRepo({
      'style.css': '.used { color: red; }\n.oldClass { color: blue; }\n',
      'lonely.css': '.x { color: red; }\n',
      'app.min.css': '.a{color:red}\n',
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
      assert.ok(byFile(out, 'lonely.css').some(s => s.includes('Unused stylesheet')), JSON.stringify(out));
      assert.ok(!out.some(c => c.file === 'app.min.css'), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dead-code js regression', () => {
  it('flags unused exports while static and dynamic imports count as refs', async () => {
    const dir = await initRepo({
      'a.js': 'export function goneFn() { return 2; }\nexport function liveFn() { return 1; }\n',
      'b.js': 'import liveFn from "./a.js";\nliveFn();\nasync function lazy() { const m = await import("./other.js"); return m; }\nlazy();\n',
      'other.js': 'export const x = 1;\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'a.js');
      assert.ok(summaries.some(s => s.includes('goneFn')), JSON.stringify(summaries));
      assert.ok(!summaries.some(s => s.includes('liveFn')), `liveFn false positive: ${JSON.stringify(summaries)}`);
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

  it('ignores export-like text inside comments', async () => {
    // the detector documents its own export regex in a comment
    // (`export class Foo`) — the regex matched the comment and reported a
    // phantom unused export 'Foo' (scan-dead-code-34a7d0).
    const dir = await initRepo({
      'a.js': '// covers `export function foo`, `export class Foo`\n/* export const bar */\nexport function realFn() { return 1; }\n',
      'b.js': 'import { realFn } from "./a.js";\nrealFn();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      assert.ok(!out.some(c => c.summary.includes("'Foo'")), `comment Foo false positive: ${JSON.stringify(out)}`);
      assert.ok(!out.some(c => c.summary.includes("'foo'") || c.summary.includes("'bar'")), JSON.stringify(out));
      assert.ok(!byFile(out, 'a.js').some(s => s.includes('realFn')), JSON.stringify(out));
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
	it('scans shebang files as sources but ignores non-scripts like Makefiles', async () => {
    // bin/grom has no extension, so it used to fall out of the JS file set
    // entirely and every symbol it imported looked unreferenced.
    const dir = await initRepo({
      'bin/grom': '#!/usr/bin/env node\nimport { cmdUsed } from "../lib/cmd.mjs";\ncmdUsed();\n',
      'lib/cmd.mjs': 'export async function cmdUsed() {}\nexport async function cmdDead() {}\n',
      'Makefile': 'build:\n\techo hi\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'lib/cmd.mjs');
      assert.ok(!summaries.some(s => s.includes('cmdUsed')), `cmdUsed false positive: ${JSON.stringify(summaries)}`);
      assert.ok(summaries.some(s => s.includes('cmdDead')), JSON.stringify(summaries));
      assert.ok(!out.some(c => c.file === 'Makefile'), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dead-code vendored code', () => {
  it('skips vendor/ exports entirely (scan-dead-code-ce4ae9, scan-dead-code-d1825c, scan-dead-code-12feb4, scan-dead-code-7ebbd7, scan-dead-code-d6516b, scan-dead-code-536514, scan-dead-code-d905e9, scan-dead-code-cebebf, scan-dead-code-49c65c, scan-dead-code-87c36c, scan-dead-code-5c56cc, scan-dead-code-c18fc3, scan-dead-code-8585e8, scan-dead-code-ee2204, scan-dead-code-82f53c, scan-dead-code-896533, scan-dead-code-52d161, scan-dead-code-83114d, scan-dead-code-631c99, scan-dead-code-3210ba, scan-dead-code-22583e, scan-dead-code-b5194e, scan-dead-code-3ee2c4, scan-dead-code-93413c, scan-dead-code-0e6f62, scan-dead-code-af5561, scan-dead-code-5278f9, scan-dead-code-f7da18, scan-dead-code-e2586c, scan-dead-code-dfb288, scan-dead-code-67d34c, scan-dead-code-8530d0, scan-dead-code-904baa, scan-dead-code-196de7, scan-dead-code-a83ef8)', async () => {
    // dashboard/vendor/twinkleplop is third-party bundle output — its
    // exports are library API, not ours to prune. the detector flagged
    // ANY/ASCII/CONTROL/PRINT/PUNCT/SPACE/WORD/etc from core.compiler.js and
    // FRAME_BRACKET_PAREN/FRAME_KIND_BRACKET/FRAME_KIND_PAREN/FRAME_KIND_TOP/GRAMMAR_EXTENSION_CATEGORIES/GRAMMAR_EXTENSION_DOWNGRADES/OVERLAY_LINE_MODE/OVERLAY_VERBATIM/RUN_EMITTING/RUN_NONE/RUN_TOKENLESS/SIGNAL_TERNARY_COLON/FIND_CLAIM_CONFLICTS/MAKE_SCOPE_STACK/BUILD_ANNOTATION_EXTRACTOR/COLLECT_CLAIMS_PER_PASS/PERMUTE_CLAIM_PRODUCERS/RECLASSIFY/SET_DEBUG_WARNINGS/TOKENS_TO_NAMED/VISIBLE_TEXT/VISIBLE_TEXT_MAP/WARN_ONCE/WORD_TABLE_GET from core.production.js and
    // BOOLEAN_LITERALS/CONTROL_HEAD_KEYWORDS/DIVISION_KEYWORDS from javascript.js because no first-party
    // file imports them; deleting them would corrupt the vendor bundle.
    const dir = await initRepo({
      'dashboard/vendor/twinkleplop/core.compiler.js': 'export { o as ALNUM, e as ANY, a as ASCII, c as CONTROL, r as PRINT, d as PUNCT, c as SPACE, i as WORD };\n',
      'dashboard/vendor/twinkleplop/core.production.js': 'export { p as FRAME_BRACKET_PAREN, s as FRAME_KIND_BRACKET, f as FRAME_KIND_PAREN, i as FRAME_KIND_TOP, zi as GRAMMAR_EXTENSION_CATEGORIES, Ri as GRAMMAR_EXTENSION_DOWNGRADES, e as OVERLAY_LINE_MODE, d as OVERLAY_VERBATIM, a as RUN_EMITTING, n as RUN_NONE, t as RUN_TOKENLESS, r as SIGNAL_TERNARY_COLON, Fa as find_claim_conflicts, Gi as make_scope_stack, b as build_annotation_extractor, Pa as collect_claims_per_pass, J as debug_enabled, Qr as disassemble_rules, ja as permute_claim_producers, ki as reclassify, kt as set_debug_warnings, Ma as tokens_to_named, io as visible_text, ao as visible_text_map, Y as warn_once, Ra as word_table_get };\n',
      'dashboard/vendor/twinkleplop/javascript.js': 'export { ue as BOOLEAN_LITERALS, j as CONTROL_HEAD_KEYWORDS, fe as DIVISION_KEYWORDS };\n',
      'dashboard/js/app.js': 'export function appDead() {}\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      assert.ok(!out.some((c) => c.file.startsWith('dashboard/vendor/')), `vendor false positive: ${JSON.stringify(out)}`);
      assert.ok(byFile(out, 'dashboard/js/app.js').some((s) => s.includes('appDead')), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dead-code test-file references', () => {
  it('helper used only by a .test file is not dead, truly unused export still flags', async () => {
    // test/*.test.mjs files are excluded from candidates but must still count
    // as references — otherwise every helper used only by tests looks dead
    // (scan-dead-code-101674: writeConfig in test/helpers/repo.mjs).
    const dir = await initRepo({
      'test/helpers/repo.mjs': 'export function writeConfig() { return 1; }\nexport function deadHelper() { return 2; }\n',
      'test/server-branches.test.mjs': 'import { writeConfig } from "./helpers/repo.mjs";\nwriteConfig();\n',
    });
    try {
      const out = await findUnusedExports(dir, []);
      const summaries = byFile(out, 'test/helpers/repo.mjs');
      assert.ok(!summaries.some(s => s.includes('writeConfig')), `writeConfig false positive: ${JSON.stringify(summaries)}`);
      assert.ok(summaries.some(s => s.includes('deadHelper')), JSON.stringify(summaries));
      assert.ok(!out.some(c => c.file === 'test/server-branches.test.mjs'), JSON.stringify(out));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
