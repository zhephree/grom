import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// grom-67: action buttons are dimensional (12px), selection stays pill.
// Survivors of the secondary :not() chain inherited the .btn pill —
// this pins them into the machined family without touching their colors.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const secondaryCss = fs.readFileSync(
	path.join(
		__dirname,
		'..',
		'dashboard/styles/components/buttons-secondary.css',
	),
	'utf8',
);

describe('dashboard button uniformity (grom-67)', () => {
	it('action survivors use the dimensional radius', () => {
		for (const cls of [
			'btn--bulk-clear',
			'btn--deploy',
			'btn--clear-focus',
			'btn--rail',
			'btn--rail-light',
			'btn--rail-light-dim',
			'btn--review-pr',
			'btn--open-strong',
			'merge-btn',
		]) {
			assert.ok(
				secondaryCss.includes(`.${cls}`),
				`${cls} must be in the dimensional family`,
			);
		}
		assert.ok(
			secondaryCss.includes('border-radius: var(--button-secondary-radius)'),
			'dimensional radius must be token-only',
		);
	});

	it('selection controls stay pill on purpose', () => {
		const start = secondaryCss.indexOf('.btn--bulk-clear,');
		const end = secondaryCss.indexOf('wins last */', start);
		const block = secondaryCss.slice(start, end);
		assert.ok(
			!/\.btn--tab(?![\w-])/.test(block),
			'tabs must not be pulled into the dimensional block',
		);
		assert.ok(
			!/\.btn--promoted(?![\w-])/.test(block),
			'promoted status must stay pill',
		);
	});
});
