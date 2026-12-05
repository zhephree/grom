import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unionIssues, mirrorToInRepo, readInRepoIssues, getSyncClonePath, pushIssuesToSidecarDir, maxGromId, isSameIssue } from '../lib/issues/sync.mjs';
import { getIssueStore, seedCounterForIssues } from '../lib/issues/store.mjs';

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

	it('union keeps distinct issues sharing an id instead of hiding one', () => {
		const u = unionIssues(
			[{ id: 'grom-1', createdAt: '2026-01-01', updatedAt: '2026-03-01', title: 'mine' }],
			[{ id: 'grom-1', createdAt: '2026-01-02', updatedAt: '2026-02-01', title: 'teammate' }],
		);
		assert.equal(u.filter(i => i.id === 'grom-1').length, 2);
		assert.equal(isSameIssue({ createdAt: '2026-01-01', title: 't' }, { createdAt: '2026-01-01', title: 't' }), true);
		assert.equal(isSameIssue({ createdAt: '2026-01-01', title: 'a' }, { createdAt: '2026-01-01', title: 'b' }), false);
		assert.equal(isSameIssue({ createdAt: '2026-01-01', title: 't' }, { createdAt: '2026-01-02', title: 't' }), false);
	});

	it('sidecar push renames colliding local id instead of overwriting teammate file', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-collide-'));
		const dataHome = path.join(tmp, 'data');
		const repo = 'acme/app';
		// teammate's distinct issue already in the shared sidecar dir
		const dest = path.join(tmp, 'clone/issues/acme__app');
		fs.mkdirSync(dest, { recursive: true });
		fs.writeFileSync(path.join(dest, 'grom-1.json'), JSON.stringify({ id: 'grom-1', repo, title: 'teammate', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' }));
		// fresh checkout mints grom-1 locally (counter starts at 1)
		const store = getIssueStore(repo, { dataHome });
		const mine = store.createIssue({ title: 'mine' });
		assert.equal(mine.id, 'grom-1');

		const { written, renamed } = pushIssuesToSidecarDir(repo, store.listIssues(), dest, { dataHome });
		assert.equal(renamed.length, 1);
		assert.equal(renamed[0].from, 'grom-1');
		assert.equal(renamed[0].to, 'grom-2');
		assert.ok(written.includes('grom-2'));
		// teammate file untouched, renamed copy pushed alongside it
		assert.equal(JSON.parse(fs.readFileSync(path.join(dest, 'grom-1.json'), 'utf8')).title, 'teammate');
		assert.equal(JSON.parse(fs.readFileSync(path.join(dest, 'grom-2.json'), 'utf8')).title, 'mine');
		// local file renamed, counter seeded past the max
		assert.ok(!fs.existsSync(path.join(dataHome, 'grom/issues/acme__app/grom-1.json')));
		assert.equal(maxGromId([{ id: 'grom-2' }]), 2);
		const counter = JSON.parse(fs.readFileSync(path.join(dataHome, 'grom/issues/acme__app/counter.json'), 'utf8'));
		assert.ok(counter.next >= 3);
		// same-identity re-push overwrites (update propagation), no new rename
		const again = pushIssuesToSidecarDir(repo, store.listIssues(), dest, { dataHome });
		assert.equal(again.renamed.length, 0);
		// next create skips taken ids
		const second = store.createIssue({ title: 'second' });
		assert.ok(!['grom-1', 'grom-2'].includes(second.id));
	});

	it('seedCounterForIssues only moves the counter forward', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-seed-'));
		assert.equal(seedCounterForIssues('acme/app', [], tmp), null);
		assert.equal(seedCounterForIssues('acme/app', [{ id: 'grom-5' }], tmp), 6);
		assert.equal(seedCounterForIssues('acme/app', [{ id: 'grom-2' }], tmp), 6);
		assert.equal(getIssueStore('acme/app', { dataHome: tmp }).createIssue({ title: 't' }).id, 'grom-6');
	});
});
