import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { handleMcpRequest, handleInitialize, handlePing, formatSuccess, formatError, validateArgs, PROTOCOL_VERSION } from '../lib/mcp/protocol.mjs';

describe('mcp protocol', () => {
	it('handshake returns server info and envelopes', () => {
		const out = handleInitialize({ protocolVersion: '2024-11-05' });
		assert.equal(out.protocolVersion, PROTOCOL_VERSION);
		assert.equal(out.serverInfo.name, 'grom');
		assert.deepEqual(handlePing(), { ok: true });
		assert.deepEqual(formatSuccess(1, { a: 1 }), { jsonrpc: '2.0', id: 1, result: { a: 1 } });
		assert.equal(formatError(1, -32601, 'nope').error.code, -32601);
	});

	it('rejects bad envelopes, methods and args', async () => {
		const schema = { type: 'object', properties: { repo: { type: 'string' } }, required: ['repo'], additionalProperties: false };
		assert.throws(() => validateArgs(schema, {}), /missing required/);
		assert.throws(() => validateArgs(schema, { repo: 1 }), /must be string/);
		assert.throws(() => validateArgs(schema, { repo: 'a/b', x: 1 }), /unknown argument/);
		assert.equal((await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'nope', params: {} })).error.code, -32601);
		assert.equal((await handleMcpRequest({ jsonrpc: '1.0', id: 1, method: 'ping', params: {} })).error.code, -32600);
	});

	it('tools list and call route with validation', async () => {
		const list = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
		assert.equal(list.result.tools.length, 16);
		assert.equal((await handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'nope', arguments: {} } })).error.code, -32601);
		assert.equal((await handleMcpRequest({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'list_bugs', arguments: {} } })).result.isError, true);
	});
});
