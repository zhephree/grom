import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getBugSource, getBugSourceForRepo, listBugSources, BugProvider } from '../lib/bugs/base.mjs';
import { GithubBugs } from '../lib/bugs/github.mjs';
import { ForgejoBugs } from '../lib/bugs/forgejo.mjs';
import { DetailBugs } from '../lib/bugs/detail.mjs';
import { MondayBugs } from '../lib/bugs/monday.mjs';

const CONTRACT = ['listBugs', 'getBug', 'closeBug', 'reopenBug', 'commentBug', 'listComments'];

describe('bugs plugin architecture', () => {
	it('lists every source', () => {
		assert.deepEqual(listBugSources().sort(), ['detail', 'forgejo', 'github', 'gitlab', 'grom', 'monday']);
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
		assert.equal(new MondayBugs().name, 'monday');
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

// GROM-GR-114: the conversation write seam. Agent posts carry a footer on
// hosted trackers (only the logged-in account is attributed there) and a
// structured field on grom issues.
describe('comment write seam', () => {
	it('commentPR builds one argv per forge', async () => {
		const { ghPrComment } = await import('../lib/scm/github.mjs');
		const { glabMrComment } = await import('../lib/scm/gitlab.mjs');
		const { forgejoPrComment } = await import('../lib/scm/forgejo.mjs');
		const { bktPrComment } = await import('../lib/scm/bitbucket.mjs');
		const gh = await ghPrComment('o/r', 7, 'hi', { dryRun: true });
		assert.match(gh.cmd, /pr comment 7 --repo o\/r --body hi/);
		const gl = await glabMrComment('o/r', 7, 'hi', { dryRun: true });
		assert.match(gl.cmd, /mr note 7 --repo o\/r -m hi/);
		const fj = await forgejoPrComment('o/r', 7, 'hi', { dryRun: true, base: 'https://git.example' });
		assert.match(fj.cmd, /POST .*\/issues\/7\/comments/);
		const bkt = await bktPrComment('o/r', 7, 'hi', { dryRun: true });
		assert.match(bkt.cmd, /pr comment 7 --text hi/);
	});

	it('agent names are normalized and footered once', async () => {
		const { normalizeAgentName, formatAgentComment } = await import('../lib/issues/author.mjs');
		assert.equal(normalizeAgentName('Scan'), 'scan');
		assert.equal(normalizeAgentName('not a name'), null);
		assert.equal(normalizeAgentName(''), null);
		assert.equal(formatAgentComment('why', null), 'why');
		assert.equal(formatAgentComment('why', 'autofix'), 'why\n\n---\n*Posted automatically by grom autofix*');
	});

	it('commentOnBug refuses scan findings and empty bodies', async () => {
		const { commentOnBug } = await import('../lib/bugs/base.mjs');
		await assert.rejects(() => commentOnBug({ repo: 'o/r', bugId: 'scan-abc', body: 'x' }), (e) => e.code === 'SCAN_NO_COMPOSE');
		await assert.rejects(() => commentOnBug({ repo: 'o/r', bugId: 'gh-1', body: '   ' }), (e) => e.code === 'BAD_ARGS');
	});
});
