import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// glab is not installed in CI, so every test injects opts.execFn and asserts
// the argv we hand glab plus the mapping back to bug shape. Mirrors the
// forgejo mocked-fetch suite: one file for the transport specifics, status
// parity lives in bugs-status.test.mjs.
function fakeGlab(handler) {
	const calls = [];
	const execFn = async (args) => {
		calls.push(args);
		return handler(args, calls);
	};
	return { calls, execFn };
}

const issue = {
	iid: 42,
	title: 'login crashes',
	description: 'steps to repro',
	state: 'opened',
	labels: ['critical', 'security', 'status:in_progress'],
	web_url: 'https://gitlab.com/acme/app/-/issues/42',
	created_at: '2026-11-01T10:00:00Z',
};

describe('gitlab bug provider (glab transport)', () => {
	it('listBugs maps iid, labels, priority/security and status', async () => {
		const { gitlabBugsList } = await import('../lib/bugs/gitlab.mjs');
		const { calls, execFn } = fakeGlab(async () => ({ stdout: JSON.stringify([issue]) }));
		const bugs = await gitlabBugsList('acme/app', { execFn });
		assert.equal(calls[0][0], 'issue');
		assert.equal(calls[0][1], 'list');
		assert.ok(calls[0].includes('--per-page'));
		assert.equal(bugs.length, 1);
		assert.equal(bugs[0].id, 'gl-42');
		assert.equal(bugs[0].number, 42);
		assert.equal(bugs[0].priority, 'P1');
		assert.equal(bugs[0].isSecurityVulnerability, true);
		assert.equal(bugs[0].status, 'in_progress');
		assert.equal(bugs[0].url, issue.web_url);
	});

	it('listBugs retries without --per-page when glab does not know the flag', async () => {
		const { gitlabBugsList } = await import('../lib/bugs/gitlab.mjs');
		let first = true;
		const { execFn } = fakeGlab(async () => {
			if (first) {
				first = false;
				const e = new Error('unknown flag: --per-page');
				e.stderr = 'unknown flag: --per-page';
				throw e;
			}
			return { stdout: JSON.stringify([]) };
		});
		assert.deepEqual(await gitlabBugsList('acme/app', { execFn }), []);
	});

	it('listComments drops system notes and normalizes authors', async () => {
		const { gitlabIssueComments } = await import('../lib/bugs/gitlab.mjs');
		const { calls, execFn } = fakeGlab(async () => ({
			stdout: JSON.stringify([
				{ id: 1, body: 'looks good', author: { username: 'ana' }, created_at: '2026-11-02T00:00:00Z' },
				{ id: 2, body: 'changed milestone', system: true, author: { username: 'ana' } },
			]),
		}));
		const notes = await gitlabIssueComments('acme/app', 'gl-42', { execFn });
		assert.equal(calls[0][0], 'api');
		assert.match(calls[0][1], /issues\/42\/notes$/);
		assert.deepEqual(notes.map((n) => n.body), ['looks good']);
		assert.equal(notes[0].author, 'ana');
	});

	it('closeBug closes and remembers dismissed; reopenBug maps already-open', async () => {
		const { GitlabBugs } = await import('../lib/bugs/gitlab.mjs');
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-gl-'));
		const p = new GitlabBugs({ repo: 'acme/app' });
		const { calls, execFn } = fakeGlab(async (args) => {
			if (args.includes('reopen')) {
				const e = new Error('issue is already open');
				e.stderr = 'issue is already open';
				throw e;
			}
			return { stdout: 'closed' };
		});
		const out = await p.closeBug('acme/app', 'gl-42', { execFn, dataHome: tmp, state: 'dismissed' });
		assert.equal(out.closed, true);
		assert.deepEqual(calls[0].slice(0, 3), ['issue', 'close', '42']);
		const { readOverlay } = await import('../lib/issues/overlay.mjs');
		assert.equal(readOverlay('acme/app', 'gl-42', { dataHome: tmp }).status, 'dismissed');
		const re = await p.reopenBug('acme/app', 'gl-42', { execFn, dataHome: tmp });
		assert.equal(re.alreadyOpen, true);
		assert.equal(readOverlay('acme/app', 'gl-42', { dataHome: tmp }), null);
	});

	it('updateBug swaps the status label and falls back to the overlay on failure', async () => {
		const { GitlabBugs } = await import('../lib/bugs/gitlab.mjs');
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-gl-'));
		const p = new GitlabBugs({ repo: 'acme/app' });
		const labels = ['critical', 'status:in_progress'];
		const { calls, execFn } = fakeGlab(async (args) => {
			if (args[1] === 'view') return { stdout: JSON.stringify({ ...issue, labels }) };
			if (args[1] === 'update') {
				const e = new Error('403 forbidden');
				e.stderr = '403 forbidden';
				throw e;
			}
			return { stdout: '' };
		});
		const out = await p.updateBug('acme/app', 'gl-42', { status: 'blocked' }, { execFn, dataHome: tmp });
		assert.equal(out.status, 'blocked');
		assert.equal(out._overlayFallback, true);
		const upd = calls.find((a) => a[1] === 'update');
		assert.ok(upd.includes('--label'));
		assert.ok(upd.includes('status:blocked'));
		assert.ok(upd.includes('--unlabel'));
		assert.ok(upd.includes('status:in_progress'));
		const { readOverlay } = await import('../lib/issues/overlay.mjs');
		assert.equal(readOverlay('acme/app', 'gl-42', { dataHome: tmp }).status, 'blocked');

		const term = await p.updateBug('acme/app', 'gl-42', { status: 'dismissed' }, { execFn, dataHome: tmp });
		assert.equal(term.status, 'dismissed');
		assert.ok(calls.some((a) => a[1] === 'close' && a[2] === '42'));
	});

	it('createBug parses the printed URL into gl-N and closes terminals', async () => {
		const { GitlabBugs } = await import('../lib/bugs/gitlab.mjs');
		const p = new GitlabBugs({ repo: 'acme/app' });
		const { calls, execFn } = fakeGlab(async () => ({ stdout: 'https://gitlab.com/acme/app/-/issues/77\n' }));
		const created = await p.createBug('acme/app', { title: 'new thing', status: 'in_review' }, { execFn });
		assert.equal(created.id, 'gl-77');
		assert.equal(created.number, 77);
		assert.equal(created.status, 'in_review');
		const createArgs = calls.find((a) => a[1] === 'create');
		assert.ok(createArgs.includes('--no-editor'));
		assert.ok(createArgs.includes('status:in_review'));
		await p.createBug('acme/app', { title: 'settled', status: 'resolved' }, { execFn });
		assert.ok(calls.some((a) => a[1] === 'close' && a[2] === '77'));
	});

	it('missing glab surfaces PROVIDER_MISSING with an install hint', async () => {
		const { gitlabBugsList } = await import('../lib/bugs/gitlab.mjs');
		const execFn = async () => {
			const e = new Error('spawn glab ENOENT');
			e.code = 'ENOENT';
			throw e;
		};
		await assert.rejects(gitlabBugsList('acme/app', { execFn }), (e) => e.code === 'PROVIDER_MISSING' && /glab/.test(e.message));
	});
});
