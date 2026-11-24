import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let templates;
let tmpHome;

beforeEach(async () => {
	tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-tpl-'));
	process.env.XDG_CONFIG_HOME = tmpHome;
	// bust module cache so TEMPLATES_DIR picks up the temp XDG home
	const modPath = new URL('../lib/templates.mjs', import.meta.url).href;
	delete globalThis.__tplCache;
	templates = await import(`${modPath}?t=${Date.now()}`);
});

afterEach(() => {
	delete process.env.XDG_CONFIG_HOME;
	try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch {}
});

describe('templates', () => {
	it('missing files read as null', () => {
		assert.equal(templates.getPrTemplate(), null);
		assert.equal(templates.getIssueTemplate(), null);
	});

	it('save/load round-trip, empty deletes', () => {
		templates.savePrTemplate('## PR\nbody here');
		assert.equal(templates.getPrTemplate(), '## PR\nbody here');
		templates.savePrTemplate('   ');
		assert.equal(templates.getPrTemplate(), null);
		assert.equal(fs.existsSync(templates.PR_TEMPLATE_FILE), false);
	});

	it('whitespace-only reads as null', () => {
		templates.saveIssueTemplate('\n  \n');
		assert.equal(templates.getIssueTemplate(), null);
	});

	it('rejects oversized content', () => {
		assert.throws(() => templates.savePrTemplate('x'.repeat(templates.TEMPLATE_MAX_CHARS + 1)), /too large/);
	});

	it('effective getters match global in v1', () => {
		templates.savePrTemplate('tmpl');
		assert.equal(templates.getEffectivePrTemplate('o/r'), 'tmpl');
		assert.equal(templates.getEffectiveIssueTemplate('o/r'), null);
	});

	it('built-in defaults mirror the no-template body sections', () => {
		assert.match(templates.DEFAULT_PR_TEMPLATE, /## Summary[\s\S]*## Changes[\s\S]*## Testing/);
		assert.match(templates.DEFAULT_ISSUES_TEMPLATE, /## Description[\s\S]*## Expected vs actual[\s\S]*## Repro/);
	});
});
