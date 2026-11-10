import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Static contract for the task-queue dashboard surface: the floating bar,
// background checkboxes, move-to-background, /tasks view and polling.
// (No DOM here — these pin the markup/CSS/JS markers the bar depends on.)
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(__dirname, '..', 'dashboard/index.html'), 'utf8');
const COMPONENTS_DIR = path.join(__dirname, '..', 'dashboard/styles/components');
const COMPONENTS = fs.readdirSync(COMPONENTS_DIR).filter(f => f.endsWith('.css')).sort().map(f => fs.readFileSync(path.join(COMPONENTS_DIR, f), 'utf8')).join('\n');

describe('dashboard task queue surface', () => {
  it('floating bar container exists', () => {
    assert.match(HTML, /id="taskBar" class="task-bar"/);
  });

  it('bar CSS uses fixed card + state classes, no inline styles', () => {
    assert.match(COMPONENTS, /\.task-bar\s*\{\s*position:\s*fixed;\s*bottom:\s*16px;\s*right:\s*16px;\s*width:\s*360px/);
    assert.match(COMPONENTS, /\.task-bar\.is-visible/);
    assert.match(COMPONENTS, /\.task-bar\.is-expanded \.task-bar__drawer/);
    assert.match(COMPONENTS, /\.task-bar__drawer\s*\{[^}]*max-height:\s*60vh/);
    assert.match(COMPONENTS, /\.task-bar__row\.is-done/);
    assert.match(COMPONENTS, /\.task-bar__fill--p100\s*\{\s*width:\s*100%\s*;?\s*\}/);
    // task code drives progress through bucket classes, never el.style
    const taskJs = HTML.slice(HTML.indexOf('background task queue (GET /api/tasks'));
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
    assert.match(HTML, /id="bulkBg"/);
    assert.match(HTML, /id="bulkCloseBg"/);
    assert.match(HTML, /id="bulkMinBtn"/);
    assert.match(HTML, /id="bulkCloseMinBtn"/);
    assert.match(HTML, /Move to background/);
    assert.match(HTML, /background: bg/);
  });

  it('single merge + deploy modals offer Run in background', () => {
    assert.match(HTML, /id="mergeBg"/);
    assert.match(HTML, /id="deployBg"/);
    assert.match(HTML, /trackBackgroundTask\(j\.taskId, 'merge'/);
    assert.match(HTML, /trackBackgroundTask\(bj\.taskId, 'deploy'/);
  });

  it('/tasks view is routed and rendered', () => {
    assert.match(HTML, /else if\(view==='tasks'\) path='\/tasks'/);
    assert.match(HTML, /if\(p==='\/tasks'\)\{ view='tasks'/);
    assert.match(HTML, /function renderTasksView\(\)/);
    assert.match(HTML, /data-task="prune"/);
    assert.match(HTML, /Clear done/);
  });

  it('tasks poll every 5s with optimistic + toast plumbing', () => {
    assert.match(HTML, /setInterval\(\(\)=>\{ refreshAutofixRunning\(\); refreshTasks\(\); \},5000\)/);
    assert.match(HTML, /_optimisticTasks/);
    assert.match(HTML, /_taskPrevStatus/);
    assert.match(HTML, /function taskKill\(id\)/);
    assert.match(HTML, /function taskLog\(id\)/);
    assert.match(HTML, /function taskPrune\(\)/);
    assert.match(HTML, /data-task="kill"/);
    assert.match(HTML, /data-task="log"/);
    assert.match(HTML, /data-task="open-pr"/);
  });

  it('confirmed merges/closes stay out of the list until the server converges', () => {
    // settled-PR suppression: gh pr list is search-backed and can report a
    // just-merged PR as OPEN, resurrecting the optimistic prune on load()
    assert.match(HTML, /function markPrSettled\(repo, prNum\)/);
    assert.match(HTML, /function isPrSettled\(repo, prNum\)/);
    assert.match(HTML, /all = all\.filter\(pr=> !isPrSettled\(pr\.repo, pr\.number\)\)/);
    // nav pill, queue stat + header selector counts agree with the list
    assert.match(HTML, /!isPrSettled\(r\.repo, pr\.number\)/);
    // single merge + single close settle (reopen/review paths untouched)
    assert.match(HTML, /prunePrFromOverview\(repo, pr\); markPrSettled\(repo, pr\)/);
    assert.match(HTML, /prunePrFromOverview\(repo, prNum\); markPrSettled\(repo, prNum\)/);
    // background merge/bulk completions settle succeeded items + revalidate
    assert.match(HTML, /markPrSettled\(item\.repo, item\.pr\)/);
    assert.match(HTML, /if\(tasksSettled\)/);
    // suppression survives reload (refresh right after merge must not resurrect)
    assert.match(HTML, /devflow:settledPrs/);
    assert.match(HTML, /function persistSettledPrs\(\)/);
  });

  it('scan rows show category and never offer Kill', () => {
    // Kill is owned-tasks only — a scan heartbeat pid may be the server itself
    assert.match(HTML, /const canKill=active && t\.source==='task';/);
    assert.match(HTML, /t\.type==='scan' && t\.category \? `\$\{t\.repo\} · \$\{t\.category\}` : t\.repo/);
  });
});
