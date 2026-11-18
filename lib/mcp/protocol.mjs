import { VERSION } from '../cmd/shared.mjs';

export const PROTOCOL_VERSION = '2024-11-05';

export function handleInitialize(params = {}) {
	return {
		protocolVersion: PROTOCOL_VERSION,
		serverInfo: { name: 'grom', version: VERSION },
		capabilities: { tools: {} },
	};
}

export function handlePing() {
	return { ok: true };
}

export function formatSuccess(id, result) {
	return { jsonrpc: '2.0', id: id ?? null, result };
}

export function formatError(id, code, message, data) {
	const err = { code, message: String(message || 'error') };
	if (data !== undefined) err.data = data;
	return { jsonrpc: '2.0', id: id ?? null, error: err };
}

function isObject(v) {
	return v !== null && typeof v === 'object' && !Array.isArray(v);
}

export function parseJsonRpc(body) {
	if (!isObject(body)) return { error: { code: -32700, message: 'parse error: body must be an object' } };
	if (body.jsonrpc !== '2.0') return { error: { code: -32600, message: 'invalid request: jsonrpc must be "2.0"' } };
	if (typeof body.method !== 'string' || !body.method) return { error: { code: -32600, message: 'invalid request: method is required' } };
	const id = body.id ?? null;
	const params = body.params == null ? {} : body.params;
	if (body.params != null && !isObject(body.params) && !Array.isArray(body.params)) {
		return { error: { code: -32602, message: 'invalid params: must be an object' }, id };
	}
	return { id, method: body.method, params };
}

function checkType(v, t) {
	if (t === 'string') return typeof v === 'string';
	if (t === 'number') return typeof v === 'number' && Number.isFinite(v);
	if (t === 'integer') return typeof v === 'number' && Number.isInteger(v);
	if (t === 'boolean') return typeof v === 'boolean';
	if (t === 'array') return Array.isArray(v);
	if (t === 'object') return isObject(v);
	return true;
}

// minimal JSON-schema validation — no Ajv dep. Supports the subset our
// schemas use: type, required, properties{type,enum,minLength,maxLength,
// minimum,maximum}, additionalProperties:false.
export function validateArgs(schema, args) {
	const a = args == null ? {} : args;
	if (!isObject(a)) {
		const e = new Error('invalid params: arguments must be an object');
		e.code = 'BAD_ARGS';
		throw e;
	}
	const props = schema?.properties || {};
	if (schema?.additionalProperties === false) {
		for (const k of Object.keys(a)) {
			if (!props[k]) {
				const e = new Error(`unknown argument "${k}"`);
				e.code = 'BAD_ARGS';
				throw e;
			}
		}
	}
	for (const k of schema?.required || []) {
		if (a[k] === undefined || a[k] === null) {
			const e = new Error(`missing required argument "${k}"`);
			e.code = 'BAD_ARGS';
			throw e;
		}
	}
	for (const [k, def] of Object.entries(props)) {
		const v = a[k];
		if (v === undefined || v === null) continue;
		if (def.type && !checkType(v, def.type)) {
			const e = new Error(`argument "${k}" must be ${def.type}`);
			e.code = 'BAD_ARGS';
			throw e;
		}
		if (def.enum && !def.enum.includes(v)) {
			const e = new Error(`argument "${k}" must be one of ${def.enum.join('|')}`);
			e.code = 'BAD_ARGS';
			throw e;
		}
		if (typeof v === 'string') {
			if (def.minLength != null && v.length < def.minLength) {
				const e = new Error(`argument "${k}" must be at least ${def.minLength} chars`);
				e.code = 'BAD_ARGS';
				throw e;
			}
			if (def.maxLength != null && v.length > def.maxLength) {
				const e = new Error(`argument "${k}" must be at most ${def.maxLength} chars`);
				e.code = 'BAD_ARGS';
				throw e;
			}
		}
		if (typeof v === 'number') {
			if (def.minimum != null && v < def.minimum) {
				const e = new Error(`argument "${k}" must be >= ${def.minimum}`);
				e.code = 'BAD_ARGS';
				throw e;
			}
			if (def.maximum != null && v > def.maximum) {
				const e = new Error(`argument "${k}" must be <= ${def.maximum}`);
				e.code = 'BAD_ARGS';
				throw e;
			}
		}
	}
	return a;
}

function toToolError(e) {
	const code = e?.code || 'PROVIDER_ERROR';
	const message = String(e?.stderr || e?.message || 'tool failed').slice(0, 800);
	const data = { code };
	if (e?.existingUrl) data.existingUrl = e.existingUrl;
	if (e?.existingNumber != null) data.existingNumber = e.existingNumber;
	if (e?.defaultBranch) data.defaultBranch = e.defaultBranch;
	return { content: [{ type: 'text', text: JSON.stringify({ error: message, code }) }], isError: true, _code: code, _data: data };
}

export function toToolResult(result) {
	return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

export async function handleMcpRequest(body, deps = {}) {
	const parsed = parseJsonRpc(body);
	if (parsed.error) return formatError(body?.id ?? null, parsed.error.code, parsed.error.message);
	const { id, method, params } = parsed;
	try {
		if (method === 'initialize') {
			return formatSuccess(id, handleInitialize(isObject(params) ? params : {}));
		}
		if (method === 'ping') {
			return formatSuccess(id, handlePing());
		}
		if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
			return formatSuccess(id, {});
		}
		if (method === 'tools/list') {
			const { listTools } = await import('./registry.mjs');
			return formatSuccess(id, { tools: listTools() });
		}
		if (method === 'tools/call') {
			const p = isObject(params) ? params : {};
			if (!p.name || typeof p.name !== 'string') {
				return formatError(id, -32602, 'invalid params: name is required');
			}
			const { getTool } = await import('./registry.mjs');
			const tool = getTool(p.name);
			if (!tool) {
				return formatError(id, -32601, `unknown tool "${p.name}"`);
			}
			try {
				const args = validateArgs(tool.inputSchema, p.arguments || {});
				const out = await tool.handler(args, deps);
				return formatSuccess(id, toToolResult(out));
			} catch (e) {
				if (e && (e.code === 'BAD_ARGS' || e.code === 'BAD_STATUS' || e.code === 'BAD_HEAD' || e.code === 'BAD_TITLE' || e.code === 'BAD_BRANCH')) {
					const t = toToolError(e);
					return formatSuccess(id, { content: t.content, isError: true });
				}
				if (e && e.code) {
					const t = toToolError(e);
					return formatSuccess(id, { content: t.content, isError: true });
				}
				return formatError(id, -32603, String(e?.message || 'tool failed').slice(0, 800));
			}
		}
		return formatError(id, -32601, `method not found: ${method}`);
	} catch (e) {
		return formatError(id, -32603, String(e?.message || 'internal error').slice(0, 800));
	}
}
