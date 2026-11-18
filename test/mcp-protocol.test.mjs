import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleMcpRequest, handleInitialize, handlePing, formatSuccess, formatError, validateArgs, PROTOCOL_VERSION } from '../lib/mcp/protocol.mjs';

describe('mcp protocol', () => {
	it('initialize returns server info', () => {
		const out = handleInitialize({ protocolVersion: '2024-11-05' });
		assert.equal(out.protocolVersion, PROTOCOL_VERSION);
		assert.equal(out.serverInfo.name, 'grom');
		assert.deepEqual(out.capabilities, { tools: {} });
	});

	it('ping ok', () => {
		assert.deepEqual(handlePing(), { ok: true });
	});

	it('format envelopes', () => {
		assert.deepEqual(formatSuccess(1, { a: 1 }), { jsonrpc: '2.0', id: 1, result: { a: 1 } });
		const e = formatError(1, -32601, 'nope');
		assert.equal(e.error.code, -32601);
	});

	it('validateArgs rejects unknown + missing + wrong type', () => {
		const schema = { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'], additionalProperties: false };
		assert.throws(() => validateArgs(schema, {}), /missing required/);
		assert.throws(() => validateArgs(schema, { repo: 1 }), /must be string/);
		assert.throws(() => validateArgs(schema, { repo: 'a/b', x: 1 }), /unknown argument/);
	});

	it('handleMcpRequest unknown method -> -32601', async () => {
		const out = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'nope', params: {} });
		assert.equal(out.error.code, -32601);
	});

	it('handleMcpRequest bad envelope -> -32600', async () => {
		const out = await handleMcpRequest({ jsonrpc: '1.0', id: 1, method: 'ping', params: {} });
		assert.equal(out.error.code, -32600);
	});

	it('tools/list returns 16 tools', async () => {
		const out = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
		assert.equal(out.result.tools.length, 16);
	});

	it('tools/call unknown tool -> -32601', async () => {
		const out = await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope', arguments: {} } });
		assert.equal(out.error.code, -32601);
	});

	it('tools/call validation error -> isError', async () => {
		const out = await handleMcpRequest({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_bugs', arguments: {} } });
		assert.equal(out.result.isError, true);
	});
});
