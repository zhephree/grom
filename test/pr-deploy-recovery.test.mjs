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
const STORE = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/overview-store.js'), 'utf8');
const TASKS = fs.readFileSync(path.join(__dirname, '..', 'dashboard/js/tasks.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(__dirname, '..', 'lib/server.mjs'), 'utf8');

describe('deploy modal survives self-restart aborts', () => {
	it('tracks done/error/transport outcomes and verifies before claiming success', () => {
		assert.ok(MODAL.includes('gotDone = true'), 'expected done-event tracking');
		assert.ok(MODAL.includes('if (!gotDone) await verifyDeployRecovery()'), 'expected EOF-without-done to verify, not claim success');
		assert.ok(MODAL.includes('gotServerError = data.error'), 'expected server errors to be flagged');
		assert.ok(!MODAL.includes("includes('✗')"), 'old swallow-unless-✗ catch must be gone');
		assert.ok(MODAL.includes('isTransportAbort(e)'), 'expected transport-vs-server error split');
		assert.ok(MODAL.includes('/api/health') && MODAL.includes('freshDeployEvidence()'), 'expected health polling + evidence before claiming success');
		assert.ok(MODAL.includes('showDeploySuccess()'), 'expected a shared success renderer');
		assert.ok(MODAL.includes("cancelBtn.textContent = 'Close'"), 'expected an explicit dismiss after success');
		assert.ok(MODAL.includes('await load()') && MODAL.includes('deployed just now'), 'expected reload + instant feedback');
	});
});

describe('step-2 check flips when this PR is deployed', () => {
	it('deploys track refresh-safe, flip step 2 and ride background tasks', () => {
		for (const fn of ['markDeployed(repo, prNum)', 'isDeployed(repo, prNum)']) {
			assert.ok(STORE.includes(fn), `expected ${fn} in overview-store.js`);
		}
		assert.ok(STORE.includes('grom:deployedPrs'), 'expected localStorage persistence for deployed PRs');
		assert.ok(JS.includes('isDeployed(repo, prNum)'), 'expected the close card to consult isDeployed');
		assert.ok(MODAL.includes('markDeployed(repo, S.selectedPR)'), 'expected success to record the deploy for this PR');
		for (const name of ['_deployed', '_bugClosed', '_bugKnownOpen']) {
			assert.ok(JS.includes(`const ${name} =`), `expected a const ${name} declaration`);
		}
		assert.ok(SERVER.includes("createTask('deploy'") && TASKS.includes('markDeployed(t.repo, t.pr)'), 'expected background deploys to record the same mark');
	});
});
