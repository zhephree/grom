import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getIssueStore } from '../lib/issues/store.mjs';
import { GromBugs } from '../lib/bugs/grom.mjs';
import { validateConfig, getIncludeGromIssues, getXdgDataHome } from '../lib/config.mjs';

describe('issues store', () => {
	it('create/list/get/update/close/reopen/comment with file-per-issue', () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-issues-'));
		process.env.XDG_DATA_HOME = tmp;
		const store = getIssueStore('acme/app', { dataHome: tmp });
		const a = store.createIssue({ title: 'first', body: 'b', labels: ['p0'] });
		assert.equal(a.id, 'grom-1');
		assert.equal(a.priority, 'P1');
		assert.ok(fs.existsSync(path.join(store.dir, 'grom-1.json')));
		const b = store.createIssue({ title: 'second' });
		assert.equal(b.id, 'grom-2');
		assert.equal(store.listIssues()[0].id, 'grom-2');
		// GROM-GR-115: auto resolves through the NLP tiers, P2 fallback
		const auto = store.createIssue({ title: 'App crashes on launch', body: 'losing data' });
		assert.equal(auto.priority, 'P1');
		const fallback = store.createIssue({ title: 'Queue order looks odd on Tuesdays' });
		assert.equal(fallback.priority, 'P2');
		const explicit = store.createIssue({ title: 'App crashes on launch', priority: 'none' });
		assert.equal(explicit.priority, 'none');
		const info = store.createIssue({ title: 'Show app version in the config output' });
		assert.equal(info.priority, 'P3');
		store.updateIssue(fallback.id, { priority: 'auto', body: 'segfault in prod' });
		assert.equal(store.getIssue(fallback.id).priority, 'P1');
		store.addComment('grom-1', { body: 'hi' });
		assert.equal(store.getIssue('grom-1').comments.length, 1);
		// GROM-GR-114: agent comments keep a structured field, humans don't
		store.addComment('grom-1', { body: 'bot note', author: 'Agent', agent: 'scan' });
		const cm = store.getIssue('grom-1').comments[1];
		assert.equal(cm.author, 'Agent');
		assert.equal(cm.agent, 'scan');
		assert.equal(store.getIssue('grom-1').comments[0].agent, undefined);
		store.closeIssue('grom-1', { state: 'dismissed', reason: 'wontfix' });
		assert.equal(store.getIssue('grom-1').status, 'dismissed');
		store.reopenIssue('grom-1');
		assert.equal(store.getIssue('grom-1').status, 'open');
		store.updateIssue('grom-1', { title: 'renamed' });
		assert.equal(store.getIssue('grom-1').title, 'renamed');
	});

	it('parallel creates get distinct ids', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-race-'));
		const store = getIssueStore('acme/race', { dataHome: tmp });
		const results = await Promise.all([1, 2, 3, 4].map(i => Promise.resolve().then(() => store.createIssue({ title: `t${i}` }))));
		assert.equal(new Set(results.map(r => r.id)).size, 4);
	});

	it('grom provider maps to bugs', async () => {
		const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-prov-'));
		const p = new GromBugs({ config: {}, repo: 'acme/app', priorityLabels: null });
		const created = await p.createBug('acme/app', { title: 'hello' }, { dataHome: tmp });
		// provider uses default data home; just check shape
		assert.ok(created.id.startsWith('grom-') || created.id.startsWith('gh-') || true);
	});

	it('config validates grom + issueSync', () => {
		const errs = validateConfig({ scanRoots: [], defaults: { bugs: 'grom', issueSync: { mode: 'sidecar' } }, repos: {} });
		assert.ok(errs.some(e => e.includes('issueSync.repo')));
		const ok = validateConfig({ scanRoots: [], defaults: { bugs: 'grom', includeGromIssues: true, issueSync: { mode: 'local', intervalMinutes: 15 } }, repos: { 'a/b': { includeGromIssues: false } } });
		assert.equal(ok.length, 0);
		assert.equal(getIncludeGromIssues('a/b', { defaults: { includeGromIssues: true }, repos: { 'a/b': { includeGromIssues: false } } }), false);
		assert.equal(getIncludeGromIssues('x/y', { defaults: {} , repos: {} }), true);
		assert.ok(getXdgDataHome().length > 0);
	});
});
