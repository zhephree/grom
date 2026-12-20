import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// grom-63: newer config fields rendered without their key handle, and the
// handles shifted layout when advanced opened. Every field with a computable
// config path must get a key button; pills must reserve space via visibility
// (not display) so toggling never reflows.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/config.js'),
	'utf8',
);
const CSS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/styles/views/config.css'),
	'utf8',
);

describe('dashboard config field keys (grom-63)', () => {
	it('template editors map to their files', () => {
		assert.ok(JS.includes("'cfg-tpl-pr': 'templates/pr.md'"));
		assert.ok(JS.includes("'cfg-tpl-issues': 'templates/issues.md'"));
		assert.ok(JS.includes("'cfg-inst-pr': 'instructions/pr.md'"));
	});

	it('sounds hub fields map to ui.sounds.*', () => {
		for (const [id, key] of [
			['cfg-sounds-enabled', 'ui.sounds.enabled'],
			['cfg-sounds-success', 'ui.sounds.success'],
			['cfg-sounds-volume', 'ui.sounds.volume'],
			['cfg-show-navstats', 'ui.showNavStats'],
		]) {
			assert.ok(JS.includes(`'${id}': '${key}'`), `${id} missing`);
		}
	});

	it('scan minSeverity participates in the key chain', () => {
		assert.ok(JS.includes('data-scan-cat-minsev'));
	});

	it('labels resolve beyond the previous sibling', () => {
		assert.ok(JS.includes('label.config-label[for='));
		assert.ok(JS.includes("closest('td.config__table-cell,"));
	});

	it('notify override keys follow the picked repo', () => {
		assert.ok(JS.includes('cfg-notify-repo-pick'));
		assert.ok(JS.includes('repos["${repo}"].notify'));
	});

	it('repos-list toggles map to repos[repo].enabled', () => {
		assert.ok(JS.includes('data-config-repo-enabled'));
		assert.ok(JS.includes('repos["${repEnabled}"].enabled'));
	});

	it('destructive actions carry no key', () => {
		assert.ok(JS.includes("'cfg-serve-token-clear'"));
	});

	it('key pills reflow in flow instead of overlaying labels', () => {
		assert.ok(CSS.includes('.show-field-keys .config-label.has-key'));
		assert.ok(/\.show-field-keys \.field-key \{[^}]*display: inline-flex/s.test(CSS));
		assert.ok(!CSS.includes('.field-key::before'));
	});
});
