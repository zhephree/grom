import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getBugSource, getBugSourceForRepo, listBugSources, BugProvider } from '../lib/bugs/base.mjs';
import { GithubBugs } from '../lib/bugs/github.mjs';
import { ForgejoBugs } from '../lib/bugs/forgejo.mjs';
import { DetailBugs } from '../lib/bugs/detail.mjs';

const CONTRACT = ['listBugs', 'getBug', 'closeBug', 'reopenBug', 'commentBug', 'listComments'];

describe('bugs plugin architecture', () => {
	it('lists every source', () => {
		assert.deepEqual(listBugSources().sort(), ['detail', 'forgejo', 'github', 'gitlab', 'grom']);
	});

	it('every source implements the contract', () => {
		for (const name of listBugSources()) {
			const p = getBugSource(name, { repo: 'o/r' });
			assert.ok(p instanceof BugProvider, `${name} extends BugProvider`);
			for (const fn of CONTRACT) {
				assert.equal(typeof p[fn], 'function', `${name}.${fn}`);
			}
		}
	});

	it('classes match names', () => {
		assert.equal(new GithubBugs().name, 'github');
		assert.equal(new ForgejoBugs().name, 'forgejo');
		assert.equal(new DetailBugs().name, 'detail');
	});

	it('getBugSourceForRepo respects per-repo overrides', () => {
		const cfg = { defaults: { bugs: 'detail' }, repos: { 'o/r': { bugs: 'github' } } };
		const { provider, sourceName } = getBugSourceForRepo('o/r', cfg);
		assert.equal(sourceName, 'github');
		assert.equal(provider.name, 'github');
		assert.equal(provider.repo, 'o/r');
		const other = getBugSourceForRepo('o/other', cfg);
		assert.equal(other.sourceName, 'detail');
	});

	it('per-repo instance supports repo-less listBugs via bound repo', async () => {
		const { provider } = getBugSourceForRepo('o/r', { defaults: { bugs: 'github' }, repos: {} });
		assert.equal(provider.repo, 'o/r');
		assert.equal(typeof provider.listBugs, 'function');
	});

	it('parse helpers never throw on empty', () => {
		for (const name of listBugSources()) {
			const p = getBugSource(name, { repo: 'o/r' });
			assert.doesNotThrow(() => p.parseBugId(null));
			assert.doesNotThrow(() => p.parseLinkedIssueIds(null));
		}
	});
});
