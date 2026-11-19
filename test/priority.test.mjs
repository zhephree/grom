import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { sortBugs, compareBugs } from '../lib/priority.mjs';

describe('priority sorting', () => {
	it('orders P1 > P2 > P3 > none with SEC first, oldest within tier', () => {
		const bugs = [
			{ priority: 'none', createdAt: 1, isSecurityVulnerability: true },
			{ priority: 'P3', createdAt: 1, isSecurityVulnerability: false },
			{ priority: 'P2', createdAt: 1, isSecurityVulnerability: false },
			{ priority: 'P1', createdAt: 200, isSecurityVulnerability: false },
			{ priority: 'P1', createdAt: 100, isSecurityVulnerability: true },
			{ priority: 'P1', createdAt: 50, isSecurityVulnerability: false },
			{ priority: 'P1', createdAt: 150, isSecurityVulnerability: true },
			{ priority: 'P2', createdAt: 1, isSecurityVulnerability: true },
			{ priority: 'P3', createdAt: 1, isSecurityVulnerability: true },
			{ priority: 'none', createdAt: 1, isSecurityVulnerability: false },
		];
		const sorted = sortBugs(bugs);
		assert.deepEqual(
			sorted.map((b) => `${b.priority}${b.isSecurityVulnerability ? '·SEC' : ''}:${b.createdAt}`),
			[
				'P1·SEC:100',
				'P1·SEC:150',
				'P1:50',
				'P1:200',
				'P2·SEC:1',
				'P2:1',
				'P3·SEC:1',
				'P3:1',
				'none·SEC:1',
				'none:1',
			],
		);
	});
});
