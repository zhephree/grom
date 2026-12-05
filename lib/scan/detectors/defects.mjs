import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../../exec.mjs';
import { isIgnored } from '../chunker.mjs';
import { getLanguageForFile } from '../languages.mjs';

const SKIP_PATTERNS = ['**/*.test.*', '**/__tests__/**', '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.cache/**', '**/vendor/**'];

const SCANNABLE_EXTS = new Set([
	'.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts',
	'.py', '.php', '.phtml', '.inc', '.go', '.rs', '.java', '.rb',
	'.html', '.htm', '.vue', '.svelte',
]);

function shouldSkipFile(file) {
	if (file.includes('/node_modules/') || file.startsWith('node_modules/')) return true;
	if (file.includes('/vendor/') || file.startsWith('vendor/')) return true;
	if (file.includes('/.git/') || file.startsWith('.git/')) return true;
	if (file.includes('/dist/') || file.includes('/build/') || file.includes('/.cache/')) return true;
	if (/\.test\.[^/]+$/.test(file)) return true;
	if (/\.spec\.[^/]+$/.test(file)) return true;
	if (/\.min\.[^/]+$/.test(file)) return true;
	return false;
}

function capEvidence(s) {
	return String(s || '').slice(0, 200);
}

function lineOf(content, index) {
	return content.slice(0, index).split('\n').length;
}

function lineTextAt(content, index) {
	const lines = content.split('\n');
	return lines[lineOf(content, index) - 1] || '';
}

async function listRelevantFiles(repoPath, ignorePatterns = []) {
	try {
		const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-files', '--cached', '--others', '--exclude-standard'], { timeout: 5000, maxBuffer: 10 * 1024 * 1024 });
		return stdout.split('\n').filter(Boolean).map(s => s.trim()).filter(f => {
			if (shouldSkipFile(f)) return false;
			if (isIgnored(f, ignorePatterns)) return false;
			if (isIgnored(f, SKIP_PATTERNS)) return false;
			const lang = getLanguageForFile(f);
			if (lang) return true;
			const ext = path.extname(f).toLowerCase();
			if (SCANNABLE_EXTS.has(ext)) return true;
			if (/\.(html|htm|vue|svelte)$/.test(f)) return true;
			return false;
		});
	} catch {
		const out = [];
		function walk(dir, relBase = '') {
			if (out.length > 2000) return;
			let entries = [];
			try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
			for (const ent of entries) {
				if (ent.name.startsWith('.git')) continue;
				if (['node_modules', 'dist', 'build', '.cache', 'vendor'].includes(ent.name)) continue;
				const full = path.join(dir, ent.name);
				const rel = relBase ? path.join(relBase, ent.name) : ent.name;
				if (ent.isDirectory()) walk(full, rel);
				else if (ent.isFile()) {
					if (shouldSkipFile(rel)) continue;
					if (isIgnored(rel, ignorePatterns)) continue;
					const ext = path.extname(ent.name).toLowerCase();
					if (SCANNABLE_EXTS.has(ext) || getLanguageForFile(rel)) out.push(rel);
				}
			}
		}
		walk(repoPath);
		return out;
	}
}

function push(candidates, file, line, summary, evidence, confidence, severity = 'medium') {
	if (candidates.length >= 20) return;
	candidates.push({ file, line, summary, evidence: capEvidence(evidence), confidence, severity });
}

function checkFile(file, content, candidates) {
	const lines = content.split('\n');

	// dynamic child_process import evades static import guards
	for (const m of content.matchAll(/await\s+import\s*\(\s*['"](?:node:)?child_process['"]\s*\)|require\s*\(\s*['"](?:node:)?child_process['"]\s*\)/g)) {
		push(candidates, file, lineOf(content, m.index), `Dynamic child_process import evades static import guards in ${file}`, `${file}:${lineOf(content, m.index)} dynamic import of child_process`, 'medium', 'high');
	}

	// optional CLI value swallows short flags: guard checks -- but not -
	for (const m of content.matchAll(/startsWith\s*\(\s*['"]--['"]\s*\)/g)) {
		const lineText = lineTextAt(content, m.index);
		if (/nxt|next|arg/i.test(lineText) && /deleteBranch|optional|branch/i.test(content.slice(Math.max(0, m.index - 2000), m.index + 200))) {
			push(candidates, file, lineOf(content, m.index), `Optional CLI value guard misses single-dash flags in ${file}`, `${file}:${lineOf(content, m.index)} startsWith('--') should be startsWith('-')`, 'medium', 'medium');
			break;
		}
	}

	// null skips validation via continue
	for (const m of content.matchAll(/===\s*null\s*\)\s*continue|==\s*null\s*\)\s*continue/g)) {
		push(candidates, file, lineOf(content, m.index), `Null value skips type validation in ${file}`, `${file}:${lineOf(content, m.index)} explicit null bypasses checks`, 'medium', 'high');
		break;
	}

	// tri-state null coercion: !== undefined guard then === true
	if (/!==\s*undefined/.test(content) && /===\s*true/.test(content)) {
		const idx = content.search(/!==\s*undefined/);
		push(candidates, file, lineOf(content, idx), `Tri-state flag coerces null to false in ${file}`, `${file}:${lineOf(content, idx)} use != null guard for true/false/unset`, 'medium', 'medium');
	}

	// fail-open probe before destructive delete in same file
	if (/catch\s*\{\s*return\s+false/.test(content) && /rmSync|rm\s+-rf|unlink.*force|remove.*recursive/.test(content)) {
		const idx = content.search(/catch\s*\{\s*return\s+false/);
		push(candidates, file, lineOf(content, idx), `Fail-open probe before destructive delete in ${file}`, `${file}:${lineOf(content, idx)} probe error treated as absent before rm`, 'medium', 'critical');
	}

	// cache keyed by id subset while fetch uses repo
	if (/Cache\[.*?(id|key).*?\]/.test(content) && /\?repo=|repo.*param|\(.*\bid\b.*\brepo\b/.test(content)) {
		const idx = content.search(/Cache\[/);
		push(candidates, file, lineOf(content, idx), `Cache key drops repo while fetch varies by repo in ${file}`, `${file}:${lineOf(content, idx)} key by id only, fetch uses repo`, 'medium', 'medium');
	}

	// stale text mirror as visibility signal
	if (/textContent/.test(content) && /toggle\s*\(\s*['"]is-visible['"]\s*,\s*!!.*trim\(\)/.test(content)) {
		const idx = content.search(/toggle\s*\(\s*['"]is-visible['"]/);
		push(candidates, file, lineOf(content, idx), `Mirror uses stale textContent as visibility signal in ${file}`, `${file}:${lineOf(content, idx)} clear text when hiding source`, 'medium', 'low');
	}

	// focus restore after innerHTML replacement
	if (/\.innerHTML\s*=/.test(content) && /activeElement\?\.\s*focus\(\)/.test(content)) {
		const idx = content.search(/activeElement\?\.\s*focus/);
		push(candidates, file, lineOf(content, idx), `Focus restore reads activeElement after DOM replacement in ${file}`, `${file}:${lineOf(content, idx)} innerHTML destroys focused node`, 'medium', 'medium');
	}

	// stopPropagation suppressing document closers
	if (/stopPropagation\(\)/.test(content) && /document\.addEventListener\s*\(\s*['"]click['"]/.test(content)) {
		const idx = content.search(/stopPropagation\(\)/);
		push(candidates, file, lineOf(content, idx), `stopPropagation blocks other menus document click-to-close in ${file}`, `${file}:${lineOf(content, idx)} trigger suppresses outside-click closers`, 'low', 'low');
	}

	// keyup re-runs handler and resets selection
	if (/addEventListener\s*\(\s*['"]keyup['"]/.test(content) && /selectedIdx:\s*0/.test(content)) {
		const idx = content.search(/addEventListener\s*\(\s*['"]keyup['"]/);
		push(candidates, file, lineOf(content, idx), `keyup handler resets keyboard selection in ${file}`, `${file}:${lineOf(content, idx)} navigation keys rebuild state`, 'medium', 'low');
	}

	// length check on possibly-empty elements
	if (/if\s*\(\s*\w+(\.\w+)?\?\.\s*length\s*\)/.test(content) && /\.push\s*\(/.test(content)) {
		const idx = content.search(/if\s*\(\s*\w+(\.\w+)?\?\.\s*length/);
		const window = content.slice(idx, idx + 1500);
		if (/ours|theirs|''|""/.test(window)) {
			push(candidates, file, lineOf(content, idx), `Length check passes with empty content in ${file}`, `${file}:${lineOf(content, idx)} array non-empty but elements blank`, 'medium', 'medium');
		}
	}

	// diff sentinel counted as content
	if (/No newline at end of file/.test(content) && /\.old\+\+/.test(content)) {
		push(candidates, file, lines.findIndex(l => l.includes('No newline')) + 1 || 1, `Diff sentinel counted as content line in ${file}`, `${file} sentinel increments line numbers`, 'medium', 'low');
	}

	// local MRU rebuilt without hydration then persisted
	if (/mruMem\s*=\s*\[key/.test(content) && /setItem\s*\(\s*RECENT|localStorage\.setItem/.test(content)) {
		const idx = content.search(/mruMem\s*=\s*\[key/);
		push(candidates, file, lineOf(content, idx), `In-memory history overwrites persisted history in ${file}`, `${file}:${lineOf(content, idx)} hydrate from storage before push`, 'medium', 'low');
	}

	// success-only persisted state leaving stale ok
	if (/ok:\s*true/.test(content) && /mutateState|writeState|saveState|lastRun/.test(content)) {
		const idx = content.search(/ok:\s*true/);
		push(candidates, file, lineOf(content, idx), `State records success without failure path in ${file}`, `${file}:${lineOf(content, idx)} failed run leaves stale ok:true`, 'medium', 'medium');
	}
}

export async function findDefectCandidates(repoPath, ignorePatterns = []) {
	const files = await listRelevantFiles(repoPath, ignorePatterns);
	const candidates = [];
	for (const file of files) {
		let content = '';
		try { content = fs.readFileSync(path.join(repoPath, file), 'utf8'); } catch { continue; }
		if (content.length > 500000) continue;
		checkFile(file, content, candidates);
		if (candidates.length >= 20) break;
	}
	return candidates.slice(0, 20);
}

export default findDefectCandidates;
