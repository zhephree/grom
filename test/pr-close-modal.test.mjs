import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// grom-45: PR-view Close-trackers modal left users stuck — slow synchronous
// POST /api/close, no dismiss after success, and a "Close now" label that
// reads like closing the modal instead of the issue.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/pr-detail.js'), 'utf8');
const MODAL = JS.slice(JS.indexOf('export function openCloseModal'), JS.indexOf('export function openPrActionModal'));

describe('pr close-trackers modal (grom-45)', () => {
	it('modal contract: Close Issue button, background, dismiss, grid, tracker pill', () => {
		assert.ok(MODAL.includes('>Close Issue<'), 'expected a Close Issue confirm button');
		assert.ok(!MODAL.includes('id="cDo">Close now'), 'old confusing Close now label should be gone');
		assert.ok(MODAL.includes('id="cBg"') && MODAL.includes('background: true'), 'expected background close wiring');
		assert.ok(MODAL.includes("trackBackgroundTask(j.taskId, 'bug-close'"), 'expected background task tracking');
		assert.ok(MODAL.includes("cancelBtn.textContent = 'Close'"), 'cancel should become a Close dismiss button on success');
		assert.match(MODAL, /setTimeout\(async \(\) => \{\s*closeThisModal\(\)/, 'expected auto-close after success');
		assert.ok(MODAL.includes('pr-action-stack') && MODAL.includes('modal-row modal-row--spaced'), 'expected shared modal grid');
		assert.ok(MODAL.includes('provider: ${_bugSrcClose}'), 'expected the pill to name the bug source');
		assert.ok(MODAL.includes('grom bug close'), 'expected a grom-local preview for grom-N ids');
	});
});

describe('grom-only close skips detail (grom-45)', () => {
	const CLOSE = fs.readFileSync(path.join(__dirname, '..', 'lib/close.mjs'), 'utf8');

	it('grom-N fast path and hinted reopen skip discovery', () => {
		assert.ok(
			CLOSE.includes("effectiveSource === 'grom'") || /hintedIsDirect.*grom/.test(CLOSE),
			'expected grom in the direct fast-path check so it never falls through to resolveBugAndRepo/detail',
		);
		const REOPEN = CLOSE.slice(CLOSE.indexOf('export async function reopenBugAndIssues'));
		assert.ok(REOPEN.includes('bugRepo = opts.repo'), 'expected hinted reopen to pin bugRepo before discovery');
		assert.ok(REOPEN.includes('if (!bug && !bugRepo)'), 'expected discovery to be skipped when the hint set a repo');
	});
});

describe('close card reflects just-closed bugs (grom-45)', () => {
	const STORE = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/overview-store.js'), 'utf8');
	const BUGJS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/bug-detail.js'), 'utf8');

	it('closed bugs track refresh-safe and render Closed across views', () => {
		for (const fn of ['markBugClosed(', 'isBugClosed(', 'unmarkBugClosed(']) {
			assert.ok(STORE.includes(fn), `expected ${fn} in overview-store.js`);
		}
		assert.ok(STORE.includes('grom:closedBugs'), 'expected localStorage persistence for closed bugs');
		assert.ok(JS.includes('id="railClose" disabled>${icon('), 'expected a disabled Closed card variant');
		assert.ok(MODAL.includes('markBugClosed(bugId)'), 'expected the PR close modal to record the close');
		assert.ok(BUGJS.includes('markBugClosed(bugId)') && BUGJS.includes('unmarkBugClosed(bugId)'), 'expected bug-detail close/reopen to mark/unmark');
	});
});
