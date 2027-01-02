import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static contract for the task-queue dashboard surface: the floating bar,
// background checkboxes, move-to-background, /tasks view and polling.
// (No DOM here — these pin the markup/CSS/JS markers the bar depends on.
// Dashboard JS lives in dashboard/js/ ESM modules (GH #115); HTML holds markup only.)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(__dirname, '..', 'dashboard/index.html'), 'utf8');
const JS_DIR = path.join(__dirname, '..', 'dashboard/js');
const JS = fs
	.readdirSync(JS_DIR)
	.filter((f) => f.endsWith('.js'))
	.sort()
	.map((f) => fs.readFileSync(path.join(JS_DIR, f), 'utf8'))
	.join('\n');
const COMPONENTS_DIR = path.join(__dirname, '..', 'dashboard/styles/components');
const COMPONENTS = fs.readdirSync(COMPONENTS_DIR).filter(f => f.endsWith('.css')).sort().map(f => fs.readFileSync(path.join(COMPONENTS_DIR, f), 'utf8')).join('\n');

describe('dashboard task queue surface', () => {
	it('floating bar exists with fixed card styling and dock lift', () => {
		assert.match(HTML, /id="taskBar" class="task-bar"/);
		assert.match(COMPONENTS, /\.task-bar\s*\{\s*position:\s*fixed;\s*bottom:\s*calc\(16px \+ var\(--task-lift/);
		assert.match(COMPONENTS, /\.task-bar\.is-visible/);
		assert.match(COMPONENTS, /\.task-bar\.is-expanded \.task-bar__drawer/);
		const barCss = COMPONENTS.slice(COMPONENTS.indexOf('.task-bar'));
		assert.ok(!/#[0-9a-fA-F]{3,6}/.test(barCss), 'no raw hex in task-bar CSS');
		const taskJs = fs.readFileSync(path.join(JS_DIR, 'tasks.js'), 'utf8');
		assert.ok(!/\.style\./.test(taskJs), 'task JS must not use el.style');
		assert.match(taskJs, /S\.tasksCache\.filter\(isTaskActive\)/);
		assert.match(taskJs, /is-exiting/);
		const dockJs = fs.readFileSync(path.join(JS_DIR, 'bottom-dock.js'), 'utf8');
		assert.match(dockJs, /export function updateDock/);
		assert.match(dockJs, /--task-lift/);
	});

	it('bulk + single modals offer Run in background', () => {
		assert.match(JS, /id="bulkBg"/);
		assert.match(JS, /id="bulkCloseBg"/);
		assert.match(JS, /Move to background/);
		assert.match(JS, /background: bg/);
		assert.match(JS, /id="mergeBg"/);
		assert.match(JS, /trackBackgroundTask\(\s*j\.taskId,\s*'merge',/);
	});

	it('/tasks view is routed with 5s poll and kill/log/prune', () => {
		assert.match(JS, /function renderTasksView\(\)/);
		const tasksHtml = fs.readFileSync(
			path.join(__dirname, '..', 'dashboard/views/tasks.html'),
			'utf8',
		);
		assert.ok(
			tasksHtml.includes('data-task="prune"'),
			'prune button lives in the tasks template',
		);
		assert.match(JS, /setInterval\(\(\) => \{\s*refreshAutofixRunning\(\);\s*refreshTasks\(\);\s*\}, 5000\);/);
		assert.match(JS, /_optimisticTasks/);
		assert.match(JS, /function taskKill\(id\)/);
		assert.match(JS, /data-task="kill"/);
		const cfgJs = fs.readFileSync(path.join(JS_DIR, 'config.js'), 'utf8');
		assert.match(cfgJs, /S\.view = 'tasks'/);
	});

	it('settled PRs stay hidden and scan rows never offer Kill', () => {
		assert.match(JS, /function markPrSettled\(repo, prNum\)/);
		assert.match(JS, /all = all\.filter\(\(pr\) => !isPrSettled\(pr\.repo, pr\.number\)\);/);
		assert.match(JS, /grom:settledPrs/);
		const tasksJs = fs.readFileSync(path.join(JS_DIR, 'tasks.js'), 'utf8');
		assert.match(tasksJs, /recordPrMergeFailure\(item\.repo, item\.pr/);
		assert.match(tasksJs, /staleBase: item\.staleBase\?\.detail/);
		// autofix adapters offer Kill (routed to /api/autofix/:id/kill, one
		// sentence with the rail Stop); scan adapters never do — a daemon
		// tick's pid IS the server pid, signalling it would suicide the server.
		assert.match(
			JS,
			/const canKill =\s+active && \(t\.source === 'task' \|\| \(t\.type === 'autofix' && t\.bugId\)\);/,
		);
		assert.match(JS, /t\.type === 'scan' && t\.category/);
		// failure toast points at the bug and the log — the row must link both
		assert.match(JS, /data-nav-bug/);
	});

	it('progress.current objects never interpolate raw', () => {
		const taskJs = fs.readFileSync(path.join(JS_DIR, 'tasks.js'), 'utf8');
		assert.match(taskJs, /export function taskCurrentText\(current\)/);
		assert.match(taskJs, /current\.pr/);
		assert.match(taskJs, /current\.bugId/);
		assert.ok(
			!/\$\{p\.current\}/.test(taskJs),
			'now: lines must go through taskCurrentText, never raw ${p.current}',
		);
		assert.match(taskJs, /esc\(now\)/);
	});
});
