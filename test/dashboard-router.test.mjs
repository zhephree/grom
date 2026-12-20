import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { S } from '../dashboard/js/state.js';
import { buildUrl, parseUrl } from '../dashboard/js/router.js';

// Every config section the rail can show must survive a reload: buildUrl
// emits /config/<section>, parseUrl must read it back. cleanup fell out of
// the parse allowlist while buildUrl kept emitting it, so reloading the
// Cleanup panel landed on discovery.
describe('dashboard router config round-trip', () => {
	beforeEach(() => {
		Object.assign(S, {
			view: 'queue', configSection: 'discovery', configRepo: null, configTab: 'overview',
			selectedRepo: null, selectedPR: null, selectedBugId: null, selectedBugRepo: null,
			globalRepo: null, overview: null,
		});
	});

	it('each section survives buildUrl -> parseUrl', () => {
		const sections = ['discovery', 'automation', 'scanning', 'notifications', 'network', 'repos', 'appearance', 'shell', 'cleanup', 'raw'];
		for (const section of sections) {
			S.view = 'config'; S.configSection = section; S.configRepo = null;
			const url = buildUrl();
			const q = url.indexOf('?');
			globalThis.location = { pathname: q === -1 ? url : url.slice(0, q), search: q === -1 ? '' : url.slice(q) };
			S.view = 'queue'; S.configSection = 'discovery';
			parseUrl();
			assert.equal(S.view, 'config', `${section}: view lost`);
			assert.equal(S.configSection, section, `${section}: fell back to ${S.configSection}`);
		}
		for (const tab of ['agents', 'policy', 'templates', 'scan']) {
			S.view = 'config'; S.configSection = 'automation'; S.automationTab = tab; const u = buildUrl(); const q = u.indexOf('?');
			globalThis.location = { pathname: q === -1 ? u : u.slice(0, q), search: q === -1 ? '' : u.slice(q) };
			parseUrl(); assert.equal(S.automationTab, tab, `${tab}: automation tab lost`); delete globalThis.location;
		}
		globalThis.location = { pathname: '/config/nope', search: '' };
		parseUrl();
		assert.equal(S.configSection, 'discovery');
		delete globalThis.location;
	});

	it('issue URLs emit keyed refs and parse all accepted forms back', () => {
		Object.assign(S, { view: 'bug', selectedBugId: 'grom-119', selectedBugRepo: 'zhephree/grom' });
		S.overview = { repos: [{ repo: 'zhephree/grom', key: 'GROM', pendingBugs: [] }], queue: [] };
		assert.equal(buildUrl(), '/bugs/GROM-GR-119');
		Object.assign(S, { selectedBugId: 'gh-12', selectedBugRepo: 'o/r' });
		S.overview = { repos: [{ repo: 'o/r', key: null, pendingBugs: [] }], queue: [] };
		assert.equal(buildUrl(), '/bugs/o%2Fr%23gh-12');
		for (const [path, id, repo] of [
			['/bugs/GROM-GR-119', 'grom-119', null],
			['/bugs/o%2Fr%23gh-12', 'gh-12', 'o/r'],
			['/bugs/grom-119', 'grom-119', null],
			['/bugs/bug_abc', 'bug_abc', null],
			['/bug/gh-4', 'gh-4', null],
		]) {
			globalThis.location = { pathname: path, search: '' };
			parseUrl();
			assert.equal(S.selectedBugId, id, path);
			assert.equal(S.selectedBugRepo, repo, path);
		}
		delete globalThis.location;
	});
});
