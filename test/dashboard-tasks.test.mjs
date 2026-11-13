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
  it('floating bar container exists', () => {
    assert.match(HTML, /id="taskBar" class="task-bar"/);
  });

  it('bar CSS uses fixed card + state classes, no inline styles', () => {
    assert.match(COMPONENTS, /\.task-bar\s*\{\s*position:\s*fixed;\s*bottom:\s*calc\(16px \+ var\(--task-lift/);
    assert.match(COMPONENTS, /\.task-bar\.is-visible/);
    assert.match(COMPONENTS, /\.task-bar\.is-exiting/);
    assert.match(COMPONENTS, /\.task-bar\.is-expanded \.task-bar__drawer/);
    assert.match(COMPONENTS, /\.task-bar__drawer\s*\{[^}]*max-height:\s*60vh/);
    assert.match(COMPONENTS, /\.task-bar__row\.is-done/);
    assert.match(COMPONENTS, /\.task-bar__fill--p100\s*\{\s*width:\s*100%\s*;?\s*\}/);
    assert.match(COMPONENTS, /transition:\s*bottom 180ms/);
    // task code drives progress through bucket classes, never el.style
    const taskJs = fs.readFileSync(path.join(JS_DIR, 'tasks.js'), 'utf8');
    assert.ok(!/\.style\./.test(taskJs), 'task JS must not use el.style');
    assert.ok(!/cssText/.test(taskJs), 'task JS must not use cssText');
  });

  it('bar uses semantic tokens only', () => {
    const barCss = COMPONENTS.slice(COMPONENTS.indexOf('.task-bar'));
    assert.ok(!/#[0-9a-fA-F]{3,6}/.test(barCss), 'no raw hex in task-bar CSS');
    assert.match(barCss, /var\(--surface-background\)/);
    assert.match(barCss, /var\(--border-default\)/);
  });

  it('bulk modals offer Run in background + Move to background', () => {
    assert.match(JS, /id="bulkBg"/);
    assert.match(JS, /id="bulkCloseBg"/);
    assert.match(JS, /id="bulkMinBtn"/);
    assert.match(JS, /id="bulkCloseMinBtn"/);
    assert.match(JS, /Move to background/);
    assert.match(JS, /background: bg/);
  });

  it('single merge + deploy modals offer Run in background', () => {
    assert.match(JS, /id="mergeBg"/);
    assert.match(JS, /id="deployBg"/);
    assert.match(JS, /trackBackgroundTask\(\s*j\.taskId,\s*'merge',/);
    assert.match(JS, /trackBackgroundTask\(bj\.taskId, 'deploy'/);
  });

  it('/tasks view is routed and rendered', () => {
    assert.match(JS, /else if \(S\.view === 'tasks'\) path = '\/tasks';/);
    assert.match(JS, /if \(p === '\/tasks'\) \{\s*S\.view = 'tasks';/);
    assert.match(JS, /function renderTasksView\(\)/);
    assert.match(JS, /data-task="prune"/);
    assert.match(JS, /Clear done/);
  });

  it('tasks poll every 5s with optimistic + toast plumbing', () => {
    assert.match(JS, /setInterval\(\(\) => \{\s*refreshAutofixRunning\(\);\s*refreshTasks\(\);\s*\}, 5000\);/);
    assert.match(JS, /_optimisticTasks/);
    assert.match(JS, /_taskPrevStatus/);
    assert.match(JS, /function taskKill\(id\)/);
    assert.match(JS, /function taskLog\(id\)/);
    assert.match(JS, /function taskPrune\(\)/);
    assert.match(JS, /data-task="kill"/);
    assert.match(JS, /data-task="log"/);
    assert.match(JS, /data-task="open-pr"/);
  });

  it('confirmed merges/closes stay out of the list until the server converges', () => {
    // settled-PR suppression: gh pr list is search-backed and can report a
    // just-merged PR as OPEN, resurrecting the optimistic prune on load()
    assert.match(JS, /function markPrSettled\(repo, prNum\)/);
    assert.match(JS, /function isPrSettled\(repo, prNum\)/);
    assert.match(JS, /all = all\.filter\(\(pr\) => !isPrSettled\(pr\.repo, pr\.number\)\);/);
    // nav pill, queue stat + header selector counts agree with the list
    assert.match(JS, /!isPrSettled\(r\.repo, pr\.number\)/);
    // single merge + single close settle (reopen/review paths untouched)
    assert.match(JS, /prunePrFromOverview\(repo, pr\);\s*markPrSettled\(repo, pr\);/);
    assert.match(JS, /prunePrFromOverview\(repo, prNum\);\s*markPrSettled\(repo, prNum\);/);
    // background merge/bulk completions settle succeeded items + revalidate
    assert.match(JS, /markPrSettled\(item\.repo, item\.pr\)/);
    assert.match(JS, /if \(tasksSettled\)/);
    // suppression survives reload (refresh right after merge must not resurrect)
    assert.match(JS, /grom:settledPrs/);
    assert.match(JS, /function persistSettledPrs\(\)/);
  });

  it('scan rows show category and never offer Kill', () => {
    // Kill is owned-tasks only — a scan heartbeat pid may be the server itself
    assert.match(JS, /const canKill = active && t\.source === 'task';/);
    assert.match(JS, /t\.type === 'scan' && t\.category/);
  });

  it('bottom dock lifts over stickies and toast stacks', () => {
    const taskbarCss = fs.readFileSync(path.join(__dirname, '..', 'dashboard/styles/components/taskbar.css'), 'utf8');
    const feedbackCss = fs.readFileSync(path.join(__dirname, '..', 'dashboard/styles/components/feedback.css'), 'utf8');
    const tokensCss = fs.readFileSync(path.join(__dirname, '..', 'dashboard/styles/tokens.css'), 'utf8');
    const configCss = fs.readFileSync(path.join(__dirname, '..', 'dashboard/styles/views/config.css'), 'utf8');
    const bugCss = fs.readFileSync(path.join(__dirname, '..', 'dashboard/styles/views/bug.css'), 'utf8');
    const dockJs = fs.readFileSync(path.join(JS_DIR, 'bottom-dock.js'), 'utf8');
    assert.match(taskbarCss, /calc\(16px \+ var\(--task-lift/);
    assert.match(feedbackCss, /calc\(20px \+ var\(--toast-lift/);
    assert.match(tokensCss, /--task-lift:\s*0px/);
    assert.match(tokensCss, /--toast-lift:\s*0px/);
    assert.match(tokensCss, /--bottom-pad:\s*32px/);
    assert.match(configCss, /var\(--bottom-pad/);
    assert.match(bugCss, /var\(--bottom-pad/);
    assert.match(dockJs, /export function updateDock/);
    assert.match(dockJs, /export function setupDockObservers/);
    assert.match(dockJs, /IntersectionObserver/);
    assert.match(dockJs, /ResizeObserver/);
    assert.match(dockJs, /--task-lift/);
    assert.match(dockJs, /--toast-lift/);
    assert.match(dockJs, /--bottom-pad/);
    assert.match(COMPONENTS + feedbackCss + configCss + bugCss, /prefers-reduced-motion/);
  });

  it('task bar visible only for active tasks with exit animation', () => {
    const taskJs = fs.readFileSync(path.join(JS_DIR, 'tasks.js'), 'utf8');
    assert.match(taskJs, /S\.tasksCache\.filter\(isTaskActive\)/);
    assert.ok(!/const recent = S\.tasksCache\.filter/.test(taskJs) || /active\.length/.test(taskJs), 'bar should gate on active only');
    assert.match(taskJs, /is-exiting/);
    assert.match(taskJs, /clearTaskBarExit/);
    assert.match(taskJs, /scheduleDockUpdate/);
  });

  it('config rail has permanent Tasks entry with badge + routing', () => {
    const cfgJs = fs.readFileSync(path.join(JS_DIR, 'config.js'), 'utf8');
    assert.match(cfgJs, /data-config-tasks/);
    assert.match(cfgJs, /System/);
    assert.match(cfgJs, /rail-count/);
    assert.match(cfgJs, /S\.view = 'tasks'/);
  });
});
