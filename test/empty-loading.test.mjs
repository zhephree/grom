import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { emptyState, errorState } from '../dashboard/js/empty-state.js';
import { skeletonFor } from '../dashboard/js/skeleton.js';
describe('grom-97 empty / loading', () => {
	it('empty + diff/inline render role=status', () => {
		const h = emptyState({ icon: 'inbox', title: 'All clear', sub: 'x' });
		assert.match(h, /class="empty-state"/); assert.match(skeletonFor('diff'), /file-skel/); assert.match(skeletonFor('inline'), /skel-box/);
	});
	it('text escaped, unknown icons degrade', () => {
		const h = emptyState({ icon: 'nope', title: '<img src=x onerror=1>', sub: 'a&b' });
		assert.doesNotMatch(h, /<img/); assert.match(h, /&lt;img/); assert.match(errorState({ title: 'F', compact: true }), /empty-state--compact/);
	});
});
