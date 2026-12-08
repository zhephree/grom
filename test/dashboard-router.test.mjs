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
		S.view = 'queue';
		S.configSection = 'discovery';
		S.configRepo = null;
		S.configTab = 'overview';
		S.selectedRepo = null;
		S.selectedPR = null;
		S.selectedBugId = null;
		S.globalRepo = null;
	});

	it('each section survives buildUrl -> parseUrl', () => {
		for (const section of [
			'discovery',
			'automation',
			'scanning',
			'notifications',
			'network',
			'repos',
			'appearance',
			'shell',
			'cleanup',
		]) {
			S.view = 'config';
			S.configSection = section;
			S.configRepo = null;
			const url = buildUrl();
			const q = url.indexOf('?');
			globalThis.location = {
				pathname: q === -1 ? url : url.slice(0, q),
				search: q === -1 ? '' : url.slice(q),
			};
			S.view = 'queue';
			S.configSection = 'discovery';
			parseUrl();
			assert.equal(S.view, 'config', `${section}: view lost`);
			assert.equal(
				S.configSection,
				section,
				`${section}: fell back to ${S.configSection}`,
			);
		}
		delete globalThis.location;
	});

	it('unknown sections fall back to discovery', () => {
		globalThis.location = { pathname: '/config/nope', search: '' };
		parseUrl();
		assert.equal(S.view, 'config');
		assert.equal(S.configSection, 'discovery');
		delete globalThis.location;
	});
});
