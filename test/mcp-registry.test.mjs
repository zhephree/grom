import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, listTools, getTool } from '../lib/mcp/registry.mjs';

describe('mcp registry', () => {
	it('16 unified tools, no per-provider explosion', () => {
		assert.equal(TOOLS.length, 16);
		const names = TOOLS.map((t) => t.name);
		assert.ok(!names.some((n) => n.startsWith('github_') || n.startsWith('detail_')));
		for (const n of ['queue_overview', 'list_bugs', 'get_bug', 'list_bug_comments', 'create_bug', 'update_bug', 'comment_bug', 'close_bug', 'reopen_bug', 'list_prs', 'get_pr', 'list_pr_comments', 'create_pr', 'review_pr', 'close_pr', 'reopen_pr']) {
			assert.ok(names.includes(n), `missing ${n}`);
		}
	});

	it('strict schemas, no duplicates', () => {
		const seen = new Set();
		for (const t of TOOLS) {
			assert.ok(!seen.has(t.name), `dup ${t.name}`);
			seen.add(t.name);
			assert.equal(t.inputSchema.additionalProperties, false);
			assert.equal(t.inputSchema.type, 'object');
			for (const r of t.inputSchema.required || []) {
				assert.ok(t.inputSchema.properties[r], `${t.name} required ${r} missing from properties`);
			}
		}
	});

	it('close schemas never expose deleteBranch', () => {
		for (const n of ['close_bug', 'close_pr', 'reopen_bug', 'reopen_pr']) {
			const t = getTool(n);
			assert.ok(!t.inputSchema.properties.deleteBranch, `${n} must not expose deleteBranch`);
		}
	});

	it('review_pr has no event param (COMMENT forced)', () => {
		const t = getTool('review_pr');
		assert.ok(!t.inputSchema.properties.event);
	});

	it('listTools strips handlers', () => {
		for (const t of listTools()) {
			assert.ok(t.name && t.description && t.inputSchema);
			assert.equal(t.handler, undefined);
		}
	});
});
