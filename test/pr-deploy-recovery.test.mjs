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
		assert.ok(MODAL.includes('deployShaNote'), 'expected the deploy note to be addressable for optimistic update');
		assert.ok(MODAL.includes('deployed just now'), 'expected instant deploy feedback on the card, not just after reload');
		assert.ok(MODAL.includes('await load()'), 'expected a reload after success so step 2/3 reconverge');
	});
});

describe('step-2 check flips when this PR is deployed', () => {
	it('overview-store tracks repo:pr deploys refresh-safe', () => {
		for (const fn of ['markDeployed(repo, prNum)', 'isDeployed(repo, prNum)']) {
			assert.ok(STORE.includes(fn), `expected ${fn} in overview-store.js`);
		}
		assert.ok(STORE.includes('grom:deployedPrs'), 'expected localStorage persistence for deployed PRs');
	});

	it('rail step 2 renders a green check for deployed PRs', () => {
		assert.ok(JS.includes('isDeployed(repo, prNum)'), 'expected the close card to consult isDeployed');
		assert.ok(JS.includes("step-num--ok' : deployEnabled ? ' step-num--light'"), 'expected step 2 to go green when deployed');
		assert.ok(MODAL.includes('markDeployed(repo, S.selectedPR)'), 'expected success to record the deploy for this PR');
	});

	it('rail marks are declared before the cards that read them (no TDZ)', () => {
		for (const name of ['_deployed', '_bugClosed', '_bugKnownOpen']) {
			const decl = JS.indexOf(`const ${name} =`);
			assert.ok(decl !== -1, `expected a const ${name} declaration`);
			assert.ok(JS.indexOf(name) === decl + 'const '.length, `${name} must be declared before any use or renderPR throws`);
		}
	});

	it('close card goes green for bugs closed outside this session', () => {
		assert.ok(JS.includes('_bugKnownOpen'), 'expected an overview lookup for the linked bug');
		assert.ok(JS.includes('pendingBugs'), 'expected the lookup to cover per-repo pending bugs');
		assert.ok(JS.includes('S.overview ? !_bugKnownOpen : false'), 'expected absence from a loaded overview to count as closed');
	});

	it('background deploys carry the PR through tasks to the same mark', () => {
		assert.ok(SERVER.includes('createTask(\'deploy\''), 'expected deploy task creation');
		assert.ok(SERVER.includes('pr ? { repo, pr } : { repo }'), 'expected the PR to ride along on background deploy tasks');
		assert.ok(TASKS.includes('t.type === \'deploy\''), 'expected task completion to handle deploys');
		assert.ok(TASKS.includes('markDeployed(t.repo, t.pr)'), 'expected deploy tasks to record the same mark on done');
	});
});
