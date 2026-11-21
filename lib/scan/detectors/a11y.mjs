import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIgnored } from '../chunker.mjs';

const execFileAsync = promisify(execFile);

const SKIP_PATTERNS = ['**/*.test.*', '**/__tests__/**', '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.cache/**'];

const TEMPLATE_RE = /\.(html|htm|vue|svelte|php|phtml|jsx|tsx)$/;

function shouldSkipFile(file) {
	if (file.includes('__tests__/')) return true;
	if (file.includes('/node_modules/') || file.startsWith('node_modules/')) return true;
	if (file.includes('/.git/') || file.startsWith('.git/')) return true;
	if (file.includes('/dist/') || file.includes('/build/') || file.includes('/.cache/')) return true;
	if (/\.test\.[^/]+$/.test(file)) return true;
	if (/\.spec\.[^/]+$/.test(file)) return true;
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
			return TEMPLATE_RE.test(f);
		});
	} catch {
		const out = [];
		function walk(dir, relBase = '') {
			if (out.length > 2000) return;
			let entries = [];
			try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
			for (const ent of entries) {
				if (ent.name.startsWith('.git')) continue;
				if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'build' || ent.name === '.cache') continue;
				const full = path.join(dir, ent.name);
				const rel = relBase ? path.join(relBase, ent.name) : ent.name;
				if (ent.isDirectory()) walk(full, rel);
				else if (ent.isFile()) {
					if (shouldSkipFile(rel)) continue;
					if (isIgnored(rel, ignorePatterns)) continue;
					if (!TEMPLATE_RE.test(ent.name)) continue;
					out.push(rel);
				}
			}
		}
		walk(repoPath);
		return out;
	}
}

const VALID_ROLES = new Set(['button', 'link', 'checkbox', 'dialog', 'alert', 'alertdialog', 'banner', 'complementary', 'contentinfo', 'form', 'main', 'navigation', 'region', 'search', 'heading', 'img', 'list', 'listitem', 'menu', 'menubar', 'menuitem', 'option', 'progressbar', 'radio', 'radiogroup', 'scrollbar', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'textbox', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem', 'presentation', 'none']);

/**
 * Find a11y candidates deterministically (0 tokens).
 * @param {string} repoPath
 * @param {string[]} ignorePatterns
 * @returns {Promise<Array<{file:string,line:number,summary:string,evidence:string,confidence:string,severity:string}>>}
 */
export async function findA11yCandidates(repoPath, ignorePatterns = []) {
	const files = await listRelevantFiles(repoPath, ignorePatterns);
	const candidates = [];
	for (const file of files) {
		let content = '';
		try { content = fs.readFileSync(path.join(repoPath, file), 'utf8'); } catch { continue; }
		// img without alt
		const imgRe = /<img\b([^>]*)>/gi;
		let m;
		while ((m = imgRe.exec(content)) !== null) {
			const attrs = m[1] || '';
			if (/alt\s*=/i.test(attrs)) continue;
			if (/aria-hidden\s*=\s*['"]true['"]/i.test(attrs)) continue;
			const line = lineOf(content, m.index);
			candidates.push({ file, line, summary: `Image without alt text in ${file}`, evidence: capEvidence(`${file}:${line} <img> missing alt`), confidence: 'high', severity: 'medium' });
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
		// input/textarea/select without label or aria-label
		const inputRe = /<(input|textarea|select)\b([^>]*)>/gi;
		while ((m = inputRe.exec(content)) !== null) {
			const tag = m[1];
			const attrs = m[2] || '';
			if (/type\s*=\s*['"]hidden['"]/i.test(attrs)) continue;
			if (/aria-label\s*=/i.test(attrs) || /aria-labelledby\s*=/i.test(attrs) || /id\s*=\s*['"][^'"]+['"]/i.test(attrs)) {
				// has accessible name via aria or id (assumes label[for]) — still flag if neither label nor aria? keep simple: id counts as labelled
				continue;
			}
			const line = lineOf(content, m.index);
			candidates.push({ file, line, summary: `Form control without label in ${file}`, evidence: capEvidence(`${file}:${line} <${tag}> missing label/aria-label`), confidence: 'high', severity: 'medium' });
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
		// button without accessible name
		const buttonRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/gi;
		while ((m = buttonRe.exec(content)) !== null) {
			const attrs = m[1] || '';
			const inner = (m[2] || '').replace(/<[^>]+>/g, '').trim();
			if (/aria-label\s*=/i.test(attrs) || /aria-labelledby\s*=/i.test(attrs)) continue;
			if (inner.length > 0) continue;
			const line = lineOf(content, m.index);
			candidates.push({ file, line, summary: `Button without accessible name in ${file}`, evidence: capEvidence(`${file}:${line} <button> empty, no aria-label`), confidence: 'high', severity: 'medium' });
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
		// aria-hidden on focusable
		const hiddenFocusableRe = /<(button|a|input|select|textarea)[^>]*aria-hidden\s*=\s*['"]true['"][^>]*>/gi;
		while ((m = hiddenFocusableRe.exec(content)) !== null) {
			const line = lineOf(content, m.index);
			candidates.push({ file, line, summary: `aria-hidden on focusable element in ${file}`, evidence: capEvidence(`${file}:${line} aria-hidden=true on focusable`), confidence: 'medium', severity: 'medium' });
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
		// invalid role
		const roleRe = /role\s*=\s*['"]([^'"]+)['"]/gi;
		while ((m = roleRe.exec(content)) !== null) {
			const role = String(m[1] || '').trim().toLowerCase();
			if (!role || VALID_ROLES.has(role)) continue;
			const line = lineOf(content, m.index);
			candidates.push({ file, line, summary: `Invalid ARIA role '${role}' in ${file}`, evidence: capEvidence(`${file}:${line} role="${role}" invalid`), confidence: 'medium', severity: 'low' });
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
		// heading hierarchy jumps
		const headingRe = /<h([1-6])\b[^>]*>/gi;
		let lastLevel = 0;
		while ((m = headingRe.exec(content)) !== null) {
			const level = parseInt(m[1], 10);
			if (lastLevel > 0 && level - lastLevel > 1) {
				const line = lineOf(content, m.index);
				candidates.push({ file, line, summary: `Heading level jumps from h${lastLevel} to h${level} in ${file}`, evidence: capEvidence(`${file}:${line} h${lastLevel} → h${level} skip`), confidence: 'low', severity: 'low' });
				if (candidates.length >= 20) break;
			}
			lastLevel = level;
		}
		if (candidates.length >= 20) break;
	}
	return candidates.slice(0, 20);
}

export default findA11yCandidates;
