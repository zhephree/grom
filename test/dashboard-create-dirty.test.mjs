import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Backdrop click / Escape on the new PR and new issue modals must not
// silently discard typed drafts — implicit dismiss is only allowed while
// every field is empty. isCreateFormDirty backs both guards in app.js.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DRAWER_JS = fs.readFileSync(
	path.join(__dirname, '..', 'dashboard/js/modal-drawer.js'),
	'utf8',
);

function extractFn(name) {
	const m = DRAWER_JS.match(
		new RegExp(`function ${name}\\(([^)]*)\\)\\s*\\{([\\s\\S]*?)\\n\\}`),
	);
	assert.ok(m, `expected function ${name} in dashboard/js/modal-drawer.js`);
	const params = m[1]
		.split(',')
		.map((s) => s.trim())
		.filter(Boolean);
	return new Function(...params, m[2]);
}

const isCreateFormDirty = extractFn('isCreateFormDirty');

function stubDom(values = {}, staged = []) {
	const els = {};
	for (const [id, value] of Object.entries(values)) els[id] = { value };
	globalThis.document = {
		getElementById: (id) => els[id] ?? null,
	};
	globalThis.window = { _gromStaged: staged };
}

afterEach(() => {
	delete globalThis.document;
	delete globalThis.window;
});

describe('isCreateFormDirty', () => {
	it('is clean when no create modal is open', () => {
		stubDom();
		assert.equal(isCreateFormDirty(), false);
	});
	it('is clean when fields exist but are all empty', () => {
		stubDom({
			createPrTitle: '',
			createPrBody: '   ',
			createIssueTitle: '',
			createIssueBody: '',
			createIssuePriority: '',
		});
		assert.equal(isCreateFormDirty(), false);
	});
	it('is dirty when any PR/issue field, priority or staged image has content', () => {
		stubDom({ createPrTitle: 'fix queue sort', createPrBody: '' });
		assert.equal(isCreateFormDirty(), true);
		stubDom({ createPrTitle: '', createPrBody: 'body text' });
		assert.equal(isCreateFormDirty(), true);
		stubDom({ createIssueTitle: 'x', createIssueBody: '', createIssuePriority: '' });
		assert.equal(isCreateFormDirty(), true);
		stubDom({ createIssueTitle: '', createIssueBody: '', createIssuePriority: 'P1' });
		assert.equal(isCreateFormDirty(), true);
		stubDom({ createPrTitle: '', createPrBody: '' }, [{ name: 'shot.png' }]);
		assert.equal(isCreateFormDirty(), true);
	});
});
