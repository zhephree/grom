const DEFS = {
	js: {
		names: ['javascript', 'js', 'jsx', 'typescript', 'ts', 'tsx', 'mjs', 'cjs'],
		extensions: ['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts'],
		stdlib: new Set([
			'console', 'log', 'warn', 'error', 'info', 'debug', 'assert',
			'process', 'spawn', 'exec', 'fork', 'require', 'import', 'export',
			'module', 'exports', '__dirname', '__filename',
			'Math', 'JSON', 'Object', 'Array', 'String', 'Number', 'Boolean',
			'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'BigInt',
			'Date', 'RegExp', 'Error', 'fetch', 'setTimeout', 'setInterval',
			'clearTimeout', 'clearInterval', 'queueMicrotask',
			'Buffer', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder',
			'child', 'pid', 'stdout', 'stderr', 'argv', 'env',
		]),
		importRe: /^\s*(?:import\b|export\b.*\bfrom\b|const\s+.*=\s*require\s*\()/,
	},
	python: {
		names: ['python', 'py'],
		extensions: ['.py', '.pyi'],
		stdlib: new Set([
			'print', 'len', 'range', 'str', 'int', 'float', 'bool', 'list',
			'dict', 'set', 'tuple', 'open', 'super', 'isinstance', 'hasattr',
			'getattr', 'setattr', 'enumerate', 'zip', 'map', 'filter', 'sorted',
			'min', 'max', 'sum', 'any', 'all', 'abs', 'round', 'self', 'cls',
		]),
		importRe: /^\s*(?:import\b|from\b.*\bimport\b)/,
	},
	php: {
		names: ['php', 'phtml', 'inc'],
		extensions: ['.php', '.phtml', '.inc'],
		stdlib: new Set([
			'echo', 'print', 'count', 'isset', 'empty', 'array', 'strlen',
			'sprintf', 'var_dump', 'exit', 'die', 'include', 'require',
		]),
		importRe: /^\s*(?:use\b|require\b|include\b)/,
	},
	css: {
		names: ['css', 'scss', 'less'],
		extensions: ['.css', '.scss', '.less'],
		stdlib: new Set(),
		importRe: /^\s*@(?:import|use|forward)\b/,
	},
	go: {
		names: ['go', 'golang'],
		extensions: ['.go'],
		stdlib: new Set([
			'print', 'println', 'len', 'cap', 'append', 'copy', 'delete',
			'panic', 'recover', 'make', 'new',
		]),
		importRe: /^\s*(?:import\b)/,
	},
	rust: {
		names: ['rust', 'rs'],
		extensions: ['.rs'],
		stdlib: new Set([
			'println', 'print', 'vec', 'string', 'option', 'result',
			'some', 'none', 'ok', 'err', 'self', 'super', 'crate',
		]),
		importRe: /^\s*use\b/,
	},
	java: {
		names: ['java'],
		extensions: ['.java'],
		stdlib: new Set([
			'system', 'out', 'println', 'print', 'string', 'integer',
			'object', 'class', 'this', 'super',
		]),
		importRe: /^\s*import\b/,
	},
	ruby: {
		names: ['ruby', 'rb'],
		extensions: ['.rb'],
		stdlib: new Set([
			'puts', 'print', 'p', 'gets', 'require', 'attr', 'self',
		]),
		importRe: /^\s*require\b/,
	},
	shell: {
		names: ['sh', 'bash', 'shell', 'console', 'terminal', 'zsh', 'fish', 'ps1', 'powershell'],
		extensions: ['.sh', '.bash'],
		stdlib: new Set(),
		importRe: /^\s*(?:source|\.)\s+/,
	},
};

const EXT_TO_LANG = new Map();
for (const [lang, def] of Object.entries(DEFS)) {
	for (const ext of def.extensions) EXT_TO_LANG.set(ext, lang);
}

const ALIAS_TO_LANG = new Map();
for (const [lang, def] of Object.entries(DEFS)) {
	for (const alias of def.names) ALIAS_TO_LANG.set(String(alias).toLowerCase(), lang);
}

export function getLanguageForFile(file) {
	const base = String(file || '').split('/').pop();
	const dot = base.lastIndexOf('.');
	if (dot === -1) return null;
	return EXT_TO_LANG.get(base.slice(dot).toLowerCase()) || null;
}

export function getLanguageForFence(lang) {
	if (!lang) return null;
	return ALIAS_TO_LANG.get(String(lang).toLowerCase()) || null;
}

export function getStdlib(lang) {
	return DEFS[lang]?.stdlib || new Set();
}

export function isStdlib(lang, sym) {
	if (!sym) return false;
	const set = DEFS[lang]?.stdlib;
	if (!set) return false;
	if (set.has(sym)) return true;
	if (lang === 'js') {
		const lower = String(sym).toLowerCase();
		if (['log', 'warn', 'error', 'info', 'child', 'pid'].includes(lower)) return true;
	}
	return false;
}

export function isImportLine(lang, line) {
	const re = DEFS[lang]?.importRe;
	if (!re) return /^\s*(?:import\b|from\b|use\b|require\b|include\b)/.test(line);
	return re.test(line);
}

export function isMemberAccess(lineText, matchIndex) {
	let i = matchIndex - 1;
	while (i >= 0 && (lineText[i] === ' ' || lineText[i] === '\t')) i--;
	return i >= 0 && lineText[i] === '.';
}

export function addLanguage(name, def) {
	const key = String(name).toLowerCase();
	DEFS[key] = {
		names: def.names || [key],
		extensions: def.extensions || [],
		stdlib: new Set(def.stdlib || []),
		importRe: def.importRe || /^\s*import\b/,
	};
	for (const ext of DEFS[key].extensions) EXT_TO_LANG.set(ext, key);
	for (const alias of DEFS[key].names) ALIAS_TO_LANG.set(String(alias).toLowerCase(), key);
}

export function listLanguages() {
	return Object.keys(DEFS);
}
