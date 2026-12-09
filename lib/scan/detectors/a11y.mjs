import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../../exec.mjs';
import { isIgnored } from '../chunker.mjs';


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

// Full set of concrete WAI-ARIA roles (WAI-ARIA 1.2, plus the 1.3 'generic' and
// 'image' synonyms). Abstract roles (roletype, widget, command, composite,
// input, landmark, range, section, sectionhead, select, structure, window)
// are intentionally excluded — they are never valid on an element.
const VALID_ROLES = new Set(['alert', 'alertdialog', 'application', 'article', 'banner', 'button', 'cell', 'checkbox', 'columnheader', 'combobox', 'complementary', 'contentinfo', 'definition', 'dialog', 'directory', 'document', 'feed', 'figure', 'form', 'generic', 'grid', 'gridcell', 'group', 'heading', 'image', 'img', 'link', 'list', 'listbox', 'listitem', 'log', 'main', 'marquee', 'math', 'menu', 'menubar', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'navigation', 'none', 'note', 'option', 'presentation', 'progressbar', 'radio', 'radiogroup', 'region', 'row', 'rowgroup', 'rowheader', 'scrollbar', 'search', 'searchbox', 'separator', 'slider', 'spinbutton', 'status', 'switch', 'tab', 'table', 'tablist', 'tabpanel', 'term', 'textbox', 'timer', 'toolbar', 'tooltip', 'tree', 'treegrid', 'treeitem']);

const A11Y_GUIDANCE = {
  imgAlt: {
    why: 'Screen readers fall back to announcing the file name (or nothing at all), so the image content is lost to blind users (WCAG 1.1.1).',
    fixHint: 'Add a meaningful alt="..." describing the image; if purely decorative, use alt="" so assistive tech skips it.',
    testHint: 'Tab to the image with a screen reader running and confirm it announces useful text (or is skipped when decorative).',
  },
  formLabel: {
    why: 'Without an accessible name the control is announced as bare "edit text" or "combo box", so screen reader and voice-control users cannot tell its purpose (WCAG 1.3.1, 3.3.2, 4.1.2).',
    fixHint: 'Associate a <label for="id"> with the control, or give it an aria-label / aria-labelledby.',
    testHint: 'Tab to the control with a screen reader and confirm it announces its purpose; check the accessible name in devtools.',
  },
  buttonName: {
    why: 'A focusable button with no name is announced as just "button", so screen reader users cannot tell what it does (WCAG 4.1.2).',
    fixHint: 'Add visible text inside the <button>, or an aria-label / aria-labelledby describing the action.',
    testHint: 'Tab to the button with a screen reader and confirm it announces the action, not just "button".',
  },
  hiddenFocusable: {
    why: 'Keyboard users can tab to the element while assistive tech hides it, so focus appears to vanish (WCAG 4.1.2, 2.4.3).',
    fixHint: 'Remove aria-hidden="true" from the focusable element, or remove the element from the tab order (tabindex="-1" / disabled) if it should stay hidden.',
    testHint: 'Tab through the page with a screen reader and confirm focus never lands on hidden content.',
  },
  invalidRole: {
    why: 'Assistive tech ignores unknown roles and falls back unpredictably, so the element loses its semantics (WCAG 4.1.2).',
    fixHint: 'Replace the role with a valid WAI-ARIA role (e.g. button, navigation, status, none/presentation for decorative).',
    testHint: 'Inspect the element in devtools accessibility tree and confirm it exposes the intended role.',
  },
  headingSkip: {
    why: 'Screen readers build a navigable outline from heading levels; skipping a level makes content look nested under a section that does not exist, so users miss or misjudge it (WCAG 1.3.1, 2.4.6).',
    fixHint: 'Keep a single h1 per page and do not skip levels — demote the heading (e.g. h4 to h3) or insert the missing level.',
    testHint: 'Open the headings list (VoiceOver rotor / NVDA elements list) and confirm levels nest without gaps.',
  },
};

export function guidanceForSummary(summary = '') {
  const s = String(summary || '');
  if (/^Image without alt text/.test(s)) return A11Y_GUIDANCE.imgAlt;
  if (/^Form control without label/.test(s)) return A11Y_GUIDANCE.formLabel;
  if (/^Button without accessible name/.test(s)) return A11Y_GUIDANCE.buttonName;
  if (/^aria-hidden on focusable/.test(s)) return A11Y_GUIDANCE.hiddenFocusable;
  if (/^Invalid ARIA role/.test(s)) return A11Y_GUIDANCE.invalidRole;
  if (/^Heading level jumps/.test(s)) return A11Y_GUIDANCE.headingSkip;
  return null;
}

/**
 * Find a11y candidates deterministically (0 tokens).
 * Each candidate carries `why` (user impact), `fixHint` (imperative fix),
 * and `testHint` (how to verify) so promoted issues explain the problem
 * instead of just pointing at the file.
 * @param {string} repoPath
 * @param {string[]} ignorePatterns
 * @returns {Promise<Array<{file:string,line:number,summary:string,evidence:string,confidence:string,severity:string,why:string,fixHint:string,testHint:string}>>}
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
			candidates.push({ file, line, summary: `Image without alt text in ${file}`, evidence: capEvidence(`${file}:${line} <img> missing alt`), confidence: 'high', severity: 'medium', ...A11Y_GUIDANCE.imgAlt });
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
			candidates.push({ file, line, summary: `Form control without label in ${file}`, evidence: capEvidence(`${file}:${line} <${tag}> missing label/aria-label`), confidence: 'high', severity: 'medium', ...A11Y_GUIDANCE.formLabel });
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
			candidates.push({ file, line, summary: `Button without accessible name in ${file}`, evidence: capEvidence(`${file}:${line} <button> empty, no aria-label`), confidence: 'high', severity: 'medium', ...A11Y_GUIDANCE.buttonName });
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
		// aria-hidden on focusable
		const hiddenFocusableRe = /<(button|a|input|select|textarea)[^>]*aria-hidden\s*=\s*['"]true['"][^>]*>/gi;
		while ((m = hiddenFocusableRe.exec(content)) !== null) {
			const line = lineOf(content, m.index);
			candidates.push({ file, line, summary: `aria-hidden on focusable element in ${file}`, evidence: capEvidence(`${file}:${line} aria-hidden=true on focusable`), confidence: 'medium', severity: 'medium', ...A11Y_GUIDANCE.hiddenFocusable });
			if (candidates.length >= 20) break;
		}
		if (candidates.length >= 20) break;
		// invalid role
		const roleRe = /role\s*=\s*['"]([^'"]+)['"]/gi;
		while ((m = roleRe.exec(content)) !== null) {
			const raw = String(m[1] || '').trim().toLowerCase();
			if (!raw) continue;
			// role accepts a whitespace-separated fallback list — valid if any token is valid
			const tokens = raw.split(/\s+/).filter(Boolean);
			if (tokens.some(t => VALID_ROLES.has(t))) continue;
			const line = lineOf(content, m.index);
			candidates.push({ file, line, summary: `Invalid ARIA role '${raw}' in ${file}`, evidence: capEvidence(`${file}:${line} role="${raw}" invalid`), confidence: 'medium', severity: 'low', ...A11Y_GUIDANCE.invalidRole });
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
				candidates.push({ file, line, summary: `Heading level jumps from h${lastLevel} to h${level} in ${file}`, evidence: capEvidence(`${file}:${line} h${lastLevel} → h${level} skip`), confidence: 'low', severity: 'low', ...A11Y_GUIDANCE.headingSkip });
				if (candidates.length >= 20) break;
			}
			lastLevel = level;
		}
		if (candidates.length >= 20) break;
	}
	return candidates.slice(0, 20);
}

export default findA11yCandidates;
