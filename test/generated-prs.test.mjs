import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
	isGeneratedPr,
	partitionGeneratedPRs,
} from '../dashboard/js/generated-prs.js';

const pr = (over = {}) => ({
	number: 1,
	title: 'fix thing',
	body: '',
	labels: [],
	author: { login: 'amy', name: 'Amy', isBot: false },
	headRefName: 'fix/gh-1',
	...over,
});

describe('generated PR classification (GROM-GR-138)', () => {
	it('flags bot authors, automation labels, and grom body footers', () => {
		assert.equal(isGeneratedPr(pr()), false);
		assert.equal(isGeneratedPr(pr({ author: { login: 'dependabot[bot]' } })), true);
		assert.equal(isGeneratedPr(pr({ author: { login: 'bot', isBot: true } })), true);
		assert.equal(isGeneratedPr(pr({ labels: ['grom-generated'] })), true);
		assert.equal(isGeneratedPr(pr({ labels: ['AUTOMATED'] })), true);
		assert.equal(isGeneratedPr(pr({ body: '---\n*Created automatically by grom autofix*\n' })), true);
		assert.equal(isGeneratedPr(pr({ body: '---\n*Created automatically by grom scan*\n' })), true);
		assert.equal(isGeneratedPr(pr({ body: 'We copied: Created automatically by grom scan' })), false);
		assert.equal(isGeneratedPr(pr({ labels: ['dependencies'] })), false);
		assert.equal(isGeneratedPr(null), false);
	});

	it('partitions plain before generated while preserving order', () => {
		const plain = pr({ number: 1 });
		const bot = pr({ number: 2, author: { login: 'renovate[bot]' } });
		const gen = pr({ number: 3, labels: ['grom-generated'] });
		const out = partitionGeneratedPRs([bot, plain, gen]);
		assert.deepEqual(out.plain.map((p) => p.number), [1]);
		assert.deepEqual(out.generated.map((p) => p.number), [2, 3]);
	});
});
