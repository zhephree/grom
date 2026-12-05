import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../../exec.mjs';
import { isIgnored } from '../chunker.mjs';


const SKIP_PATTERNS = ['**/*.test.*', '**/__tests__/**', '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.cache/**'];

const SCANNABLE_RE = /\.(js|mjs|cjs|ts|tsx|jsx|py|php|phtml|inc|sh|bash|yml|yaml|env)$/;

function shouldSkipFile(file) {
	if (file.includes('__tests__/')) return true;
	if (file.includes('/node_modules/') || file.startsWith('node_modules/')) return true;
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

async function listRelevantFiles(repoPath, ignorePatterns = []) {
	try {
		const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-files', '--cached', '--others', '--exclude-standard'], { timeout: 5000, maxBuffer: 10 * 1024 * 1024 });
		const files = stdout.split('\n').filter(Boolean).map(s => s.trim());
		return files.filter(f => {
			if (shouldSkipFile(f)) return false;
			if (isIgnored(f, ignorePatterns)) return false;
			if (isIgnored(f, SKIP_PATTERNS)) return false;
			if (!SCANNABLE_RE.test(f) && !/(^|\/)\.env(\.|$)/.test(f)) return false;
			return true;
		});
	} catch {
		const out = [];
		function walk(dir, relBase = '') {
			if (out.length > 2000) return;
			let entries = [];
			try { entries = readdirSyncSafe(dir); } catch { return; }
			for (const ent of entries) {
				if (ent.name.startsWith('.git')) continue;
				if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'build' || ent.name === '.cache') continue;
				const full = path.join(dir, ent.name);
				const rel = relBase ? path.join(relBase, ent.name) : ent.name;
				if (ent.isDirectory()) walk(full, rel);
				else if (ent.isFile()) {
					if (shouldSkipFile(rel)) continue;
					if (isIgnored(rel, ignorePatterns)) continue;
					if (!SCANNABLE_RE.test(ent.name)) continue;
					out.push(rel);
				}
			}
		}
		walk(repoPath);
		return out;
	}
}

function readdirSyncSafe(dir) {
	return fs.readdirSync(dir, { withFileTypes: true });
}

const RULES = [
	{ id: 'aws-key', re: /AKIA[0-9A-Z]{16}/g, severity: 'critical', confidence: 'high', label: "Hardcoded AWS access key" },
	{ id: 'secret-key', re: /sk-(live|test)-[A-Za-z0-9]{16,}|sk-[A-Za-z0-9]{20,}/g, severity: 'critical', confidence: 'high', label: "Hardcoded secret key" },
	{ id: 'github-token', re: /gh[op]_[A-Za-z0-9]{20,}/g, severity: 'critical', confidence: 'high', label: "Hardcoded GitHub token" },
	{ id: 'password-assign', re: /password\s*[:=]\s*['"][^'"]{4,}['"]/gi, severity: 'high', confidence: 'medium', label: "Hardcoded password" },
	{ id: 'innerhtml', re: /\.innerHTML\s*=/g, severity: 'high', confidence: 'medium', label: "Direct innerHTML assignment (XSS sink)" },
	{ id: 'outerhtml', re: /\.outerHTML\s*=/g, severity: 'high', confidence: 'medium', label: "Direct outerHTML assignment (XSS sink)" },
	{ id: 'dangerous-html', re: /dangerouslySetInnerHTML/g, severity: 'high', confidence: 'medium', label: "dangerouslySetInnerHTML (XSS sink)" },
	{ id: 'document-write', re: /document\.write\s*\(/g, severity: 'medium', confidence: 'medium', label: "document.write (XSS sink)" },
	{ id: 'eval', re: /[^A-Za-z0-9_$]eval\s*\(/g, severity: 'medium', confidence: 'medium', label: "eval() with dynamic code" },
	{ id: 'new-function', re: /new\s+Function\s*\(/g, severity: 'medium', confidence: 'medium', label: "new Function() with dynamic code" },
	{ id: 'shell-true', re: /shell\s*:\s*true/g, severity: 'high', confidence: 'medium', label: "child_process with shell:true (command injection risk)" },
	{ id: 'dynamic-child-process', re: /await\s+import\s*\(\s*['"](?:node:)?child_process['"]\s*\)|require\s*\(\s*['"](?:node:)?child_process['"]\s*\)/g, severity: 'high', confidence: 'medium', label: "Dynamic child_process import (evades static import audits)" },
	{ id: 'exec-sync', re: /exec(File)?Sync\s*\(/g, severity: 'medium', confidence: 'low', label: "Synchronous child_process exec (blocks event loop)" },
	{ id: 'open-redirect', re: /res\.redirect\s*\(\s*req\.(query|body|params)/g, severity: 'high', confidence: 'medium', label: "Open redirect from request input" },
	{ id: 'math-random', re: /Math\.random\s*\(\)/g, severity: 'high', confidence: 'low', label: "Math.random() — not for tokens/nonces" },
];

function isPlaceholder(content, index, len = 20) {
	const slice = content.slice(Math.max(0, index - 60), index + len + 60).toLowerCase();
	return slice.includes('example') || slice.includes('placeholder') || slice.includes('xxx') || slice.includes('test') || slice.includes('changeme');
}

/**
 * Find security candidates deterministically (0 tokens).
 * @param {string} repoPath - absolute path to repo checkout
 * @param {string[]} ignorePatterns
 * @returns {Promise<Array<{file:string,line:number,summary:string,evidence:string,confidence:string,severity:string}>>}
 */
export async function findSecurityCandidates(repoPath, ignorePatterns = []) {
	const files = await listRelevantFiles(repoPath, ignorePatterns);
	const candidates = [];
	for (const file of files) {
		// randomness outside auth/security context is noise — still flag but low
		const isAuthFile = /auth|security|token|password|session/i.test(file);
		let content = '';
		try { content = fs.readFileSync(path.join(repoPath, file), 'utf8'); } catch { continue; }
		for (const rule of RULES) {
			rule.re.lastIndex = 0;
			let m;
			let hits = 0;
			while ((m = rule.re.exec(content)) !== null) {
				if (rule.id === 'math-random' && !isAuthFile) continue;
				if ((rule.id === 'secret-key' || rule.id === 'password-assign' || rule.id === 'aws-key') && isPlaceholder(content, m.index)) continue;
				const line = lineOf(content, m.index);
				const snippet = content.slice(m.index, m.index + 80).split('\n')[0].trim();
				const evidence = capEvidence(`${file}:${line} ${rule.id} ${snippet}`);
				const summary = `${rule.label} in ${file}`;
				let confidence = rule.confidence;
				// user-controlled input nearby raises confidence for sinks
				if ((rule.id === 'innerhtml' || rule.id === 'outerhtml' || rule.id === 'dangerous-html') && /req\.|params|query|input|user/i.test(content.slice(Math.max(0, m.index - 200), m.index + 200))) {
					confidence = 'high';
				}
				candidates.push({ file, line, summary, evidence, confidence, severity: rule.severity });
				hits++;
				if (hits >= 3) break;
				if (candidates.length >= 20) break;
				// avoid infinite loop on zero-width matches
				if (m[0].length === 0) rule.re.lastIndex++;
			}
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
	}
	return candidates.slice(0, 20);
}

export default findSecurityCandidates;
