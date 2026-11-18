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
	it('confirm button says Close Issue, not Close now', () => {
		assert.ok(MODAL.includes('>Close Issue<'), 'expected a Close Issue confirm button');
		assert.ok(!MODAL.includes('id="cDo">Close now'), 'old confusing Close now label should be gone');
	});

	it('offers Run in background via /api/close background task', () => {
		assert.ok(MODAL.includes('id="cBg"'), 'expected a background checkbox');
		assert.ok(MODAL.includes('background: true'), 'expected background:true in the close payload');
		assert.ok(MODAL.includes("trackBackgroundTask(j.taskId, 'bug-close'"), 'expected background task tracking');
	});

	it('success path can be dismissed and auto-closes', () => {
		assert.ok(MODAL.includes("cancelBtn.textContent = 'Close'"), 'cancel should become a Close dismiss button on success');
		assert.ok(MODAL.includes('closeThisModal()'), 'expected a shared modal close helper');
		assert.match(MODAL, /setTimeout\(async \(\) => \{\s*closeThisModal\(\)/, 'expected auto-close after success');
	});

	it('follows the shared modal grid: stack for body, spaced row for actions', () => {
		assert.ok(MODAL.includes('modal-pad pr-action-modal'), 'expected pr-action-modal rhythm like the sibling close modals');
		assert.ok(MODAL.includes('pr-action-stack'), 'expected body wrapped in pr-action-stack (8px gap)');
		assert.ok(MODAL.includes('modal-row modal-row--spaced'), 'expected footer on modal-row modal-row--spaced');
		assert.ok(!MODAL.includes('x-repo-11'), 'one-off x-repo-11 footer should be gone');
	});

	it('pill and command preview name the bug tracker, not the SCM host', () => {
		assert.ok(MODAL.includes('provider: ${_bugSrcClose}'), 'expected the pill to name the bug source');
		assert.ok(MODAL.includes('grom bug close'), 'expected a grom-local preview for grom-N ids');
		assert.ok(!MODAL.includes('provider: ${_scmClose}'), 'SCM-based pill should be gone');
	});
});

describe('grom-only close skips detail (grom-45)', () => {
	const CLOSE = fs.readFileSync(path.join(__dirname, '..', 'lib/close.mjs'), 'utf8');

	it('grom-N takes the direct fast path with a repo hint', () => {
		assert.ok(
			CLOSE.includes("effectiveSource === 'grom'") || /hintedIsDirect.*grom/.test(CLOSE),
			'expected grom in the direct fast-path check so it never falls through to resolveBugAndRepo/detail',
		);
	});

	it('reopen with a repo hint never falls through to discovery', () => {
		const REOPEN = CLOSE.slice(CLOSE.indexOf('export async function reopenBugAndIssues'));
		assert.ok(REOPEN.includes('bugRepo = opts.repo'), 'expected hinted reopen to pin bugRepo before discovery');
		assert.ok(REOPEN.includes('if (!bug && !bugRepo)'), 'expected discovery to be skipped when the hint set a repo');
	});
});

describe('close card reflects just-closed bugs (grom-45)', () => {
	const STORE = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/overview-store.js'), 'utf8');
	const BUGJS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/bug-detail.js'), 'utf8');

	it('overview-store tracks closed bugs refresh-safe like settled PRs', () => {
		for (const fn of ['markBugClosed(', 'isBugClosed(', 'unmarkBugClosed(']) {
			assert.ok(STORE.includes(fn), `expected ${fn} in overview-store.js`);
		}
		assert.ok(STORE.includes('grom:closedBugs'), 'expected localStorage persistence for closed bugs');
		assert.ok(JS.includes('isBugClosed(_linkedBug)'), 'expected the close card to consult isBugClosed');
	});

	it('closed card renders Closed ✓ instead of an enabled Close now', () => {
		assert.ok(JS.includes('Closed ✓</button></div></div>'), 'expected a disabled Closed ✓ card variant');
		assert.ok(MODAL.includes('markBugClosed(bugId)'), 'expected the PR close modal to record the close');
	});

	it('bug-detail close marks and reopen unmarks', () => {
		assert.ok(BUGJS.includes('markBugClosed(bugId)'), 'expected bug close to record the close');
		assert.ok(BUGJS.includes('unmarkBugClosed(bugId)'), 'expected reopen to clear the mark');
	});
});
