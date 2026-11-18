import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Sidequest: self-restarting deploys (`... && grom serve restart`) kill the
// server holding the SSE stream, so the modal reported failure (Safari:
// "Load failed") even though the deploy landed — and the outcome was never
// recorded, leaving the Close card disabled. Worse, the old parse-loop
// swallowed server-sent error events and fell through to a false Deployed ✓.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/pr-detail.js'), 'utf8');
const MODAL = JS.slice(JS.indexOf('export function openDeployModal'), JS.indexOf('export function openCloseModal'));

describe('deploy modal survives self-restart aborts', () => {
	it('tracks the terminal done event instead of trusting socket EOF', () => {
		assert.ok(MODAL.includes('gotDone = true'), 'expected done-event tracking');
		assert.ok(MODAL.includes('if (!gotDone) await verifyDeployRecovery()'), 'expected EOF-without-done to verify, not claim success');
	});

	it('server-sent error events fail loud, never swallowed by the parse loop', () => {
		assert.ok(MODAL.includes('gotServerError = data.error'), 'expected server errors to be flagged');
		assert.ok(!MODAL.includes("includes('✗')"), 'old swallow-unless-✗ catch must be gone');
		assert.ok(MODAL.includes('} catch { continue; }'), 'expected parse errors alone to be skipped');
	});

	it('transport aborts verify instead of reporting failure', () => {
		assert.ok(MODAL.includes('isTransportAbort(e)'), 'expected transport-vs-server error split');
		assert.ok(MODAL.includes('/api/health'), 'expected health polling for the restarted server');
		assert.ok(MODAL.includes('freshDeployEvidence()'), 'expected lastRun/deployedSha confirmation before claiming success');
		assert.ok(MODAL.includes('RESTART_MARKERS'), 'expected restart-output check before trusting a restart cycle');
		assert.ok(MODAL.includes('pull ok - restarting'), 'expected the delayed-restart marker in the match set');
	});

	it('verified success reuses one success path and leaves Closed ✓ alone', () => {
		assert.ok(MODAL.includes('showDeploySuccess()'), 'expected a shared success renderer');
		assert.ok(MODAL.includes("closeBtn2.textContent !== 'Closed ✓'"), 'expected deploy success to respect an already-closed card');
		assert.ok(MODAL.includes("cancelBtn.textContent = 'Close'"), 'expected an explicit dismiss after success');
	});

	it('success reconverges the rail via overview reload', () => {
		assert.ok(MODAL.includes('const showDeploySuccess = (reload = true)'), 'expected reloadable success renderer');
		assert.ok(MODAL.includes('showDeploySuccess(false)'), 'expected verify path to skip the second reload (already loaded)');
		const reloads = MODAL.match(/load\(\)\.catch\(\(\) => \{\}\)/g) || [];
		assert.ok(reloads.length >= 1, 'expected success to trigger an overview reload for the deploy card');
	});
});
