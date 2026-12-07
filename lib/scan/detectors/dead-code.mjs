import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../../exec.mjs';
import { isIgnored } from '../chunker.mjs';


const SKIP_PATTERNS = ['**/*.test.*', '**/__tests__/**', '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.cache/**', '**/*.min.css', '**/vendor/**'];

// crude export regex — covers `export function foo`, `export const foo`, `export class Foo`, `export default`, `export { foo, bar }`
const EXPORT_RE = /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g;
const EXPORT_NAMED_RE = /export\s*\{\s*([^}]+)\s*\}/g;
const EXPORT_STAR_RE = /export\s*\*\s*from\s+['"][^'"]+['"]/g;

const JS_EXT_RE = /\.(js|mjs|cjs|ts|tsx|jsx)$/;
const PHP_EXT_RE = /\.(php|phtml|inc)$/;
const PY_EXT_RE = /\.py$/;
const CSS_EXT_RE = /\.(css|scss|less)$/;
// files that can reference CSS selectors or CSS files
const CSS_CONSUMER_RE = /\.(html|htm|php|phtml|js|mjs|cjs|ts|tsx|jsx|vue|svelte)$/;

// Extensionless entry scripts (bin/grom) are real JS but match no extension,
// so they were invisible to the reference scan. Every symbol imported only
// from one of them looked unreferenced and became a false positive.
function isScannedSource(repoPath, file) {
  if (JS_EXT_RE.test(file)) return true;
  if (path.extname(file)) return false;
  try {
    const head = fs.readFileSync(path.join(repoPath, file), 'utf8').split('\n', 1)[0] || '';
    return head.startsWith('#!') && /\bnode\b/.test(head);
  } catch {
    return false;
  }
}

function isJunkFile(file) {
	if (file.includes('/node_modules/') || file.startsWith('node_modules/')) return true;
	if (file.includes('/vendor/') || file.startsWith('vendor/')) return true;
	if (file.includes('/.git/') || file.startsWith('.git/')) return true;
	if (file.includes('/dist/') || file.includes('/build/') || file.includes('/.cache/')) return true;
	if (/\.min\.css$/.test(file)) return true;
	return false;
}

function isTestFile(file) {
	if (file.includes('__tests__/')) return true;
	if (/\.test\.[^/]+$/.test(file)) return true;
	if (/\.spec\.[^/]+$/.test(file)) return true;
	return false;
}

function shouldSkipFile(file) {
	if (isJunkFile(file)) return true;
	if (isTestFile(file)) return true;
	return false;
}

function capEvidence(s) {
  return String(s || '').slice(0, 200);
}

function lineOf(content, index) {
  return content.slice(0, index).split('\n').length;
}

async function listRelevantFiles(repoPath, ignorePatterns = [], { includeTests = false } = {}) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-files', '--cached', '--others', '--exclude-standard'], { timeout: 5000, maxBuffer: 10 * 1024 * 1024 });
    const files = stdout.split('\n').filter(Boolean).map(s => s.trim());
    return files.filter(f => {
      // test files never yield candidates, but they still reference shared
      // helpers — include them in the reference corpus so a helper used only
      // by tests doesn't look dead (scan-dead-code-101674).
      if (includeTests ? isJunkFile(f) : shouldSkipFile(f)) return false;
      if (isIgnored(f, ignorePatterns)) return false;
      if (!includeTests && isIgnored(f, SKIP_PATTERNS)) return false;
      return true;
    });
  } catch {
    // fallback: walk filesystem shallow?
    const out = [];
    function walk(dir, relBase = '') {
      if (out.length > 2000) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (ent.name.startsWith('.git')) continue;
        if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'build' || ent.name === '.cache' || ent.name === 'vendor') continue;
        const full = path.join(dir, ent.name);
        const rel = relBase ? path.join(relBase, ent.name) : ent.name;
        if (ent.isDirectory()) walk(full, rel);
        else if (ent.isFile()) {
          if (includeTests ? isJunkFile(rel) : shouldSkipFile(rel)) continue;
          if (isIgnored(rel, ignorePatterns)) continue;
          if (!includeTests && isIgnored(rel, SKIP_PATTERNS)) continue;
          if (JS_EXT_RE.test(ent.name) || PHP_EXT_RE.test(ent.name) || PY_EXT_RE.test(ent.name) || CSS_EXT_RE.test(ent.name)) out.push(rel);
        }
      }
    }
    walk(repoPath);
    return out;
  }
}

function stripJsComments(content) {
  const src = String(content || '');
  let out = '';
  let i = 0;
  const n = src.length;
  let quote = null;
  let escaped = false;
  let inLine = false;
  let inBlock = false;
  while (i < n) {
    const c = src[i];
    const next = i + 1 < n ? src[i + 1] : '';
    if (inLine) {
      if (c === '\n') {
        inLine = false;
        out += '\n';
      } else {
        out += ' ';
      }
      i++;
      continue;
    }
    if (inBlock) {
      if (c === '*' && next === '/') {
        inBlock = false;
        out += '  ';
        i += 2;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i++;
      continue;
    }
    if (quote) {
      out += c;
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === quote) {
        quote = null;
      }
      i++;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === '/' && next === '/') {
      inLine = true;
      out += '  ';
      i += 2;
      continue;
    }
    if (c === '/' && next === '*') {
      inBlock = true;
      out += '  ';
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function collectExports(filePath, content) {
  const code = stripJsComments(content);
  const exports = [];
  let m;
  EXPORT_RE.lastIndex = 0;
  while ((m = EXPORT_RE.exec(code)) !== null) {
    if (m[1]) exports.push({ name: m[1], line: lineOf(code, m.index) });
  }
  EXPORT_NAMED_RE.lastIndex = 0;
  while ((m = EXPORT_NAMED_RE.exec(code)) !== null) {
    const inside = m[1];
    const names = inside.split(',').map(s => s.trim().split(/\s+as\s+/).pop().trim()).map(s => s.split(':')[0].trim()).filter(Boolean);
    for (const n of names) {
      if (!n || n === 'default') continue;
      const line = lineOf(code, m.index);
      exports.push({ name: n, line });
    }
  }
  // star re-exports are considered dynamic — mark whole file as medium, not per-symbol
  const hasStar = EXPORT_STAR_RE.test(code);
  return { exports, hasStar };
}

function hasReference(symbol, filesContent, ownFile) {
	const esc = escapeRegExp(symbol);
	// \b fails for identifiers starting with $ ($ is non-word, so there is
	// no boundary between a space and $). use identifier-char lookarounds.
	const symRe = `(?<![A-Za-z0-9_$])${esc}(?![A-Za-z0-9_$])`;
	const wordRe = new RegExp(symRe);
	const staticImportRe = new RegExp(`\\bimport\\b(?!\\s*\\()[^;]*?${symRe}`);
	const dynamicImportRe = new RegExp(`\\bimport\\s*\\([^)]*${symRe}[^)]*\\)`);
  for (const [file, content] of filesContent.entries()) {
    if (file === ownFile) {
      // count occurrences outside export line — quick check: remove export lines then search
      const stripped = content.replace(EXPORT_RE, '').replace(EXPORT_NAMED_RE, '');
      if (wordRe.test(stripped)) return { found: true, reExport: false };
      continue;
    }
    if (!wordRe.test(content)) continue;
    // a static `import { sym } from` / `import sym from` is a real reference,
    // even when the same file has an unrelated await import(...) elsewhere
    if (staticImportRe.test(content)) return { found: true, reExport: false };
    // any other use outside dynamic import() calls (require, member access,
    // bare call) is also real — only symbols named solely inside import(...)
    // stay dynamic-only
    const withoutDynamic = content.replace(/import\s*\([^)]*\)/g, '');
    if (wordRe.test(withoutDynamic)) return { found: true, reExport: false };
    if (dynamicImportRe.test(content)) return { found: true, reExport: true };
    return { found: true, reExport: true };
  }
  return { found: false };
}

function collectPhpExports(content) {
  const out = [];
  const patterns = [
    [/function\s+([A-Za-z0-9_\\]+)\s*\(/g, 'function'],
    [/class\s+([A-Za-z0-9_]+)/g, 'class'],
    [/interface\s+([A-Za-z0-9_]+)/g, 'interface'],
    [/trait\s+([A-Za-z0-9_]+)/g, 'trait'],
  ];
  for (const [re, kind] of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(content)) !== null) {
      if (m[1]) out.push({ name: m[1], line: lineOf(content, m.index), kind });
    }
  }
  return out;
}

function phpBasename(sym) {
  const parts = String(sym).split('\\');
  return parts[parts.length - 1] || sym;
}

function hasPhpReference(symbol, phpFilesContent, ownFile) {
  const base = phpBasename(symbol);
  // strip own definition lines so self-definition doesn't count
  const defRes = [
    new RegExp(`function\\s+${escapeRegExp(symbol)}\\s*\\(`),
    new RegExp(`function\\s+${escapeRegExp(base)}\\s*\\(`),
    new RegExp(`class\\s+${escapeRegExp(base)}\\b`),
    new RegExp(`interface\\s+${escapeRegExp(base)}\\b`),
    new RegExp(`trait\\s+${escapeRegExp(base)}\\b`),
  ];
  for (const [file, content] of phpFilesContent.entries()) {
    if (file === ownFile) {
      let stripped = content;
      for (const re of defRes) stripped = stripped.replace(re, '');
      if (stripped.includes(symbol) || (base !== symbol && stripped.includes(base))) {
        return { found: true };
      }
      continue;
    }
    if (content.includes(symbol) || content.includes(base)) return { found: true };
  }
  return { found: false };
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectPythonExports(content) {
  const out = [];
  let m;
  const defRe = /^\s*(?:async\s+)?def\s+([A-Za-z0-9_]+)/gm;
  while ((m = defRe.exec(content)) !== null) {
    out.push({ name: m[1], line: lineOf(content, m.index), kind: 'function' });
  }
  const classRe = /^\s*class\s+([A-Za-z0-9_]+)/gm;
  while ((m = classRe.exec(content)) !== null) {
    out.push({ name: m[1], line: lineOf(content, m.index), kind: 'class' });
  }
  const assignRe = /^([A-Za-z0-9_]+)\s*=/gm;
  while ((m = assignRe.exec(content)) !== null) {
    // skip dunder/private-ish noise? keep simple: only top-level ALL-CAPS or longer names
    const name = m[1];
    if (['True', 'False', 'None'].includes(name)) continue;
    if (name.startsWith('_') && name.endsWith('_')) continue;
    out.push({ name, line: lineOf(content, m.index), kind: 'variable' });
  }
  return out;
}

function hasPythonReference(symbol, pyFilesContent, ownFile, kind = 'function') {
  const esc = escapeRegExp(symbol);
  // variables can be read bare (print(CONFIG)); functions/classes need call/attr/import
  const useRe = kind === 'variable'
    ? new RegExp(`\\b${esc}\\b`)
    : new RegExp(`\\b${esc}\\s*\\(|\\b${esc}\\.|\\bimport\\b[^\\n]*\\b${esc}\\b|\\bfrom\\b[^\\n]*\\bimport\\b[^\\n]*\\b${esc}\\b`);
  for (const [file, content] of pyFilesContent.entries()) {
    if (file === ownFile) {
      // own file: strip definition line, treat __all__ mention as used
      if (/__all__/.test(content) && (content.includes(`'${symbol}'`) || content.includes(`"${symbol}"`))) return { found: true };
      const stripped = content
        .replace(new RegExp(`^\\s*(?:async\\s+)?def\\s+${esc}\\b`, 'm'), '')
        .replace(new RegExp(`^\\s*class\\s+${esc}\\b`, 'm'), '')
        .replace(new RegExp(`^${esc}\\s*=`, 'm'), '');
      useRe.lastIndex = 0;
      if (useRe.test(stripped)) return { found: true };
      continue;
    }
    if (/__all__/.test(content) && (content.includes(`'${symbol}'`) || content.includes(`"${symbol}"`))) return { found: true };
    useRe.lastIndex = 0;
    if (useRe.test(content)) return { found: true };
  }
  return { found: false };
}

function collectCssSelectors(content) {
  const seen = new Map(); // selector -> line
  const classRe = /\.([A-Za-z0-9_-]+)/g;
  const idRe = /#([A-Za-z0-9_-]+)/g;
  let m;
  while ((m = classRe.exec(content)) !== null) {
    const name = m[1];
    if (!seen.has(`.${name}`)) seen.set(`.${name}`, lineOf(content, m.index));
  }
  while ((m = idRe.exec(content)) !== null) {
    const name = m[1];
    // skip hex-color lookalikes (#fff, #ffffff, #123456)
    if (/^[0-9a-fA-F]{3,8}$/.test(name) && (name.length === 3 || name.length === 4 || name.length === 6 || name.length === 8)) continue;
    if (!seen.has(`#${name}`)) seen.set(`#${name}`, lineOf(content, m.index));
  }
  return [...seen.entries()].map(([selector, line]) => ({ selector, line }));
}

function hasCssSelectorReference(selector, consumerContents) {
  // selector like .foo or #bar — search literal string in consumers
  for (const content of consumerContents.values()) {
    if (content.includes(selector)) return true;
    // also match class="... foo ..." without dot? literal covers `foo` part:
    // keep strict: dot/id literal is the common case in html/php/js
  }
  // bare-name fallback: e.g. class="foo" has no dot, id="bar" has no hash.
  // gated on length: single-char bare names (`.x` vs `export`) are noise.
  const bare = selector.slice(1);
  if (bare && bare.length >= 2) {
    for (const content of consumerContents.values()) {
      if (content.includes(bare)) return true;
    }
  }
  return false;
}

/**
 * Find unused exports deterministically (0 tokens).
 * @param {string} repoPath - absolute path to repo checkout
 * @param {string[]} ignorePatterns
 * @returns {Promise<Array<{file:string,line:number,summary:string,evidence:string,confidence:string}>>}
 */
export async function findUnusedExports(repoPath, ignorePatterns = []) {
  const files = await listRelevantFiles(repoPath, ignorePatterns);
  const refFiles = await listRelevantFiles(repoPath, ignorePatterns, { includeTests: true });
  const jsFiles = files.filter(f => isScannedSource(repoPath, f));
  const refJsFiles = refFiles.filter(f => isScannedSource(repoPath, f));
  const phpFiles = files.filter(f => PHP_EXT_RE.test(f));
  const refPhpFiles = refFiles.filter(f => PHP_EXT_RE.test(f));
  const pyFiles = files.filter(f => PY_EXT_RE.test(f));
  const refPyFiles = refFiles.filter(f => PY_EXT_RE.test(f));
  const cssFiles = files.filter(f => CSS_EXT_RE.test(f));
  if (jsFiles.length === 0 && phpFiles.length === 0 && pyFiles.length === 0 && cssFiles.length === 0) return [];

  const readMap = (list) => {
    const m = new Map();
    for (const f of list) {
      try {
        const abs = path.join(repoPath, f);
        const content = fs.readFileSync(abs, 'utf8');
        m.set(f, content);
      } catch {}
    }
    return m;
  };

  const filesContent = readMap(refJsFiles);

  const candidates = [];
  for (const file of jsFiles) {
    const content = filesContent.get(file);
    if (content === undefined) continue;
    const { exports } = collectExports(file, content);
    if (exports.length === 0) continue;
    for (const exp of exports) {
      const ref = hasReference(exp.name, filesContent, file);
      if (!ref.found) {
        // high confidence: 0 refs
        const evidence = capEvidence(`${file}:${exp.line} export ${exp.name} — no imports/refs found`);
        candidates.push({ file, line: exp.line, summary: `Unused export '${exp.name}' in ${file}`, evidence, confidence: 'high' });
      } else if (ref.reExport) {
        const evidence = capEvidence(`${file}:${exp.line} export ${exp.name} — only dynamic import/re-export found`);
        candidates.push({ file, line: exp.line, summary: `Possibly unused export '${exp.name}' in ${file} (dynamic import only)`, evidence, confidence: 'medium' });
      } else {
        // has real ref -> skip (not dead)
      }
    }
  }

  // PHP: functions/classes/interfaces/traits never referenced in any php file
  if (phpFiles.length > 0) {
    const phpContent = readMap(refPhpFiles);
    for (const file of phpFiles) {
      const content = phpContent.get(file);
      if (content === undefined) continue;
      const exps = collectPhpExports(content);
      for (const exp of exps) {
        const ref = hasPhpReference(exp.name, phpContent, file);
        if (!ref.found) {
          const evidence = capEvidence(`${file}:${exp.line} ${exp.kind} ${exp.name} — no refs in php files`);
          candidates.push({ file, line: exp.line, summary: `Unused ${exp.kind} '${exp.name}' in ${file}`, evidence, confidence: 'high' });
        }
      }
    }
  }

  // Python: top-level def/class/assignment never used
  if (pyFiles.length > 0) {
    const pyContent = readMap(refPyFiles);
    for (const file of pyFiles) {
      const content = pyContent.get(file);
      if (content === undefined) continue;
      const exps = collectPythonExports(content);
      for (const exp of exps) {
        const ref = hasPythonReference(exp.name, pyContent, file, exp.kind);
        if (!ref.found) {
          const evidence = capEvidence(`${file}:${exp.line} ${exp.kind} ${exp.name} — no refs in py files`);
          candidates.push({ file, line: exp.line, summary: `Unused ${exp.kind} '${exp.name}' in ${file}`, evidence, confidence: 'high' });
        }
      }
    }
  }

  // CSS: selectors never referenced by html/php/js + dead css files
  if (cssFiles.length > 0) {
    const cssContent = readMap(cssFiles);
    const consumerFiles = refFiles.filter(f => CSS_CONSUMER_RE.test(f));
    const consumerContent = readMap(consumerFiles);
    // also let css files reference each other via @import — include css content as consumer for file refs
    for (const [file, content] of cssContent.entries()) {
      if (shouldSkipFile(file)) continue;
      const selectors = collectCssSelectors(content);
      for (const sel of selectors) {
        if (!hasCssSelectorReference(sel.selector, consumerContent)) {
          const evidence = capEvidence(`${file}:${sel.line} selector ${sel.selector} — no refs in html/php/js`);
          candidates.push({ file, line: sel.line, summary: `Unused selector '${sel.selector}' in ${file}`, evidence, confidence: 'low' });
        }
      }
      // dead css file: basename never mentioned in consumers (link/import)
      const base = file.split('/').pop();
      let fileReferenced = false;
      for (const c of consumerContent.values()) {
        if (c.includes(base)) { fileReferenced = true; break; }
      }
      // css-to-css @import counts too
      if (!fileReferenced) {
        for (const [otherFile, otherContent] of cssContent.entries()) {
          if (otherFile === file) continue;
          if (otherContent.includes(base)) { fileReferenced = true; break; }
        }
      }
      if (!fileReferenced && consumerContent.size > 0) {
        const evidence = capEvidence(`${file}:1 stylesheet ${base} — never linked/@imported`);
        candidates.push({ file, line: 1, summary: `Unused stylesheet '${base}'`, evidence, confidence: 'low' });
      }
    }
  }

  return candidates;
}

export default findUnusedExports;
