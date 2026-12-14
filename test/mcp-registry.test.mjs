import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, listTools, getTool } from '../lib/mcp/registry.mjs';

describe('mcp registry', () => {
	it('17 unified tools with strict schemas and stripped handlers', () => {
		assert.equal(TOOLS.length, 17);
		const names = TOOLS.map((t) => t.name);
		assert.ok(!names.some((n) => n.startsWith('github_') || n.startsWith('detail_')));
		const seen = new Set();
		for (const t of TOOLS) {
			assert.ok(!seen.has(t.name), `dup ${t.name}`);
			seen.add(t.name);
			assert.equal(t.inputSchema.additionalProperties, false);
			for (const r of t.inputSchema.required || []) {
				assert.ok(t.inputSchema.properties[r], `${t.name} required ${r} missing from properties`);
			}
		}
		for (const t of listTools()) {
			assert.equal(t.handler, undefined);
		}
	});

	it('safe-write schemas hide deleteBranch and force COMMENT reviews', () => {
		for (const n of ['close_bug', 'close_pr', 'reopen_bug', 'reopen_pr']) {
			assert.ok(!getTool(n).inputSchema.properties.deleteBranch, `${n} must not expose deleteBranch`);
		}
		assert.ok(!getTool('review_pr').inputSchema.properties.event);
	});
});
