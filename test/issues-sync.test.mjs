import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unionIssues, mirrorToInRepo, readInRepoIssues, getSyncClonePath } from '../lib/issues/sync.mjs';
import { getIssueStore } from '../lib/issues/store.mjs';

describe('issues sync', () => {
	it('union newer-wins + dedup + cap', () => {
		const local = [{ id: 'grom-1', updatedAt: '2026-01-01', createdAt: '2026-01-01' }];
		const extra = [
			{ id: 'grom-1', updatedAt: '2026-02-01', createdAt: '2026-01-01', title: 'newer' },
			{ id: 'grom-2', updatedAt: '2026-01-02', createdAt: '2026-01-02' },
		];
		const u = unionIssues(local, extra);
		assert.equal(u.length, 2);
		assert.equal(u.find(i => i.id === 'grom-1').title, 'newer');
	});

	it('in-repo mirror + read + offline sidecar skipped', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-sync-'));
		const checkout = path.join(tmp, 'repo');
		fs.mkdirSync(checkout, { recursive: true });
		const config = { repos: { 'acme/app': { path: checkout, issueSync: { mode: 'in-repo' } } }, defaults: {} };
		const ok = mirrorToInRepo('acme/app', config, { id: 'grom-1', title: 't', updatedAt: '2026-01-01', createdAt: '2026-01-01' });
		assert.equal(ok, true);
		assert.ok(fs.existsSync(path.join(checkout, '.grom/issues/grom-1.json')));
		assert.equal(readInRepoIssues('acme/app', config).length, 1);
		const { syncSidecar } = await import('../lib/issues/sync.mjs');
		const r = await syncSidecar('acme/app', { defaults: { issueSync: { mode: 'local' } }, repos: {} });
		assert.equal(r.skipped, 'not-sidecar');
		assert.ok(getSyncClonePath('acme/grom-issues', tmp).includes('acme__grom-issues'));
	});

	it('local mode never writes into the checkout', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-sync-local-'));
		const checkout = path.join(tmp, 'repo');
		fs.mkdirSync(checkout, { recursive: true });
		const config = { repos: { 'acme/app': { path: checkout } }, defaults: {} };
		assert.equal(mirrorToInRepo('acme/app', config, { id: 'grom-1', title: 't' }), false);
		assert.ok(!fs.existsSync(path.join(checkout, '.grom/issues/grom-1.json')));
	});

	it('in-repo union via GromBugs', async () => {		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-union-'));
		const checkout = path.join(tmp, 'co');
		fs.mkdirSync(path.join(checkout, '.grom/issues'), { recursive: true });
		fs.writeFileSync(path.join(checkout, '.grom/issues/grom-9.json'), JSON.stringify({ id: 'grom-9', title: 'teammate', status: 'open', createdAt: '2026-01-01', updatedAt: '2026-01-02' }));
		const { GromBugs } = await import('../lib/bugs/grom.mjs');
		const p = new GromBugs({ config: { repos: { 'acme/app': { path: checkout } }, defaults: { issueSync: { mode: 'in-repo' } } }, repo: 'acme/app' });
		const bugs = await p.listBugs({ config: p.config, dataHome: tmp });
		assert.ok(bugs.some(b => b.id === 'grom-9'));
	});
});
