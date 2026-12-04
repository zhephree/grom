import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// grom-64: every list is keyboard-drivable, one autofix key everywhere.
// Repos rows were plain divs (no tabindex, no Enter, no j/k); the '?'
// panel only knew queue rows. PR autofix was 'f' while bugs used 'a'.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const js = (f) =>
	fs.readFileSync(path.join(__dirname, '..', 'dashboard/js', f), 'utf8');
const queueJs = js('queue.js');
const reposJs = js('repo-views.js');
const prJs = js('pr-detail.js');
const tasksJs = js('tasks.js');

describe('dashboard keyboard coverage (grom-64)', () => {
	it('repos rows are focusable with Enter + j/k movement', () => {
		assert.ok(
			reposJs.includes('data-repo-row="${esc(r.repo)}" tabindex="0"'),
			'repos rows must take focus',
		);
		assert.ok(
			reposJs.includes("e.key === 'Enter'"),
			'Enter must open the focused repo',
		);
		assert.ok(
			reposJs.includes('bindReposListKeys'),
			'j/k + / must work from the repos body',
		);
		assert.ok(
			reposJs.includes("getElementById('repoFilter')"),
			'/ must land in the repo filter',
		);
	});

	it('one autofix key (a) on both detail views', () => {
		for (const k of ["k !== 'm'", "k !== 'c'", "k !== 'a'"]) {
			assert.ok(prJs.includes(k), `PR dispatch must accept ${k}`);
		}
		assert.ok(
			!prJs.includes('(shortcut: f)'),
			'no stale f shortcut titles on PR buttons',
		);
		assert.ok(
			queueJs.includes("['<kbd>A</kbd>', 'Autofix this PR']"),
			'PR shortcut row must name A',
		);
	});

	it('the ? panel picks rows by view and defers to detail views', () => {
		assert.ok(
			queueJs.includes('reposShortcutRows'),
			'repos need their own shortcut rows',
		);
		assert.ok(
			queueJs.includes('configShortcutRows'),
			'config needs its own shortcut rows',
		);
		assert.ok(
			queueJs.includes('tasksShortcutRows'),
			'tasks need their own shortcut rows, not the list default',
		);
		assert.ok(
			queueJs.includes('fileShortcutRows'),
			'file view needs its own shortcut rows',
		);
		assert.ok(
			queueJs.includes("S.view === 'bug' || S.view === 'pr'"),
			'list dispatch must defer to detail handlers',
		);
	});

	it('tasks search is one keystroke away', () => {
		assert.ok(
			tasksJs.includes("getElementById('tasksSearch')?.focus()"),
			'/ must land in the tasks search',
		);
	});
});
