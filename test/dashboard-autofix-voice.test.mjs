import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Autofix voice contract: the feature is `Autofix` — capital-A, never
// hyphenated — in every user-visible string. The 28/40 rescore found
// `Auto-fix`/`auto-fix` leaking across palette, config, queue, repo views
// and the PR notes; the sweep removed them all, including comments, so this
// pins the raw source (identifiers like autoFixBtn and endpoints like
// /api/autofix-conflict contain no hyphenated form and are unaffected).
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const JS = fs
	.readdirSync(JS_DIR)
	.filter((f) => f.endsWith('.js'))
	.sort()
	.map((f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8'))
	.join('\n');

describe('dashboard autofix voice', () => {
	it('never hyphenates the feature name', () => {
		assert.doesNotMatch(JS, /Auto-fix/);
		assert.doesNotMatch(JS, /auto-fix/);
	});

	it('keeps the one-voice anchors', () => {
		assert.ok(JS.includes('Autofix PR'), 'single repair label');
		assert.ok(JS.includes('Retry Autofix'), 'single retry label');
		assert.ok(
			JS.includes('Autofix stopped — partial work stays in the worktree.'),
			'shared kill sentence',
		);
		assert.ok(JS.includes('Autofix started for'), 'started notes');
		assert.ok(JS.includes('toast-action'), 'toast buttons');
	});
});
