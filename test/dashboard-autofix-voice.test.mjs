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

	it('documents the repair shortcut where shortcuts live', () => {
		assert.ok(
			JS.includes("['<kbd>A</kbd>', 'Autofix this PR']"),
			'palette row must name the key',
		);
		assert.ok(
			JS.includes("k !== 'a'"),
			'PR key dispatch must accept a',
		);
		assert.ok(
			JS.includes('autofixFailRetry'),
			'a prefers the fail-card Retry',
		);
	});

	it('paints terminal states in surface voice', () => {
		assert.ok(JS.includes("failed: 'Failed'"));
		assert.ok(JS.includes("killed: 'Stopped'"));
		assert.ok(JS.includes("'Stopped by user'"));
		assert.ok(!JS.includes("textContent = 'done'"));
		assert.ok(!JS.includes("textContent = 'idle'"));
		assert.ok(!JS.includes("textContent = 'running'"));
		// the ternary form evades the literal pins above — pin the absence
		// of direct writes instead: all rail status goes through the painter
		const bugJs = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/js/bug-detail.js'),
			'utf8',
		);
		assert.ok(!bugJs.includes('hdrStatus.textContent'));
		assert.ok(!bugJs.includes('status.textContent'));
		assert.ok(bugJs.includes('function paintRailStatus'));
	});
});
