import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isIgnored } from '../chunker.mjs';

const execFileAsync = promisify(execFile);

const SKIP_PATTERNS = ['**/*.test.*', '**/__tests__/**', '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.cache/**'];

// crude export regex — covers `export function foo`, `export const foo`, `export class Foo`, `export default`, `export { foo, bar }`
const EXPORT_RE = /export\s+(?:default\s+)?(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+)/g;
const EXPORT_NAMED_RE = /export\s*\{\s*([^}]+)\s*\}/g;
const EXPORT_STAR_RE = /export\s*\*\s*from\s+['"][^'"]+['"]/g;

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

async function listRelevantFiles(repoPath, ignorePatterns = []) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-files', '--cached', '--others', '--exclude-standard'], { timeout: 5000, maxBuffer: 10 * 1024 * 1024 });
    const files = stdout.split('\n').filter(Boolean).map(s => s.trim());
    return files.filter(f => {
      if (shouldSkipFile(f)) return false;
      if (isIgnored(f, ignorePatterns)) return false;
      if (isIgnored(f, SKIP_PATTERNS)) return false;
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
        if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === 'build' || ent.name === '.cache') continue;
        const full = path.join(dir, ent.name);
        const rel = relBase ? path.join(relBase, ent.name) : ent.name;
        if (ent.isDirectory()) walk(full, rel);
        else if (ent.isFile()) {
          if (shouldSkipFile(rel)) continue;
          if (isIgnored(rel, ignorePatterns)) continue;
          if (isIgnored(rel, SKIP_PATTERNS)) continue;
          // only js/ts-ish
          if (/\.(js|mjs|cjs|ts|tsx|jsx)$/.test(ent.name)) out.push(rel);
        }
      }
    }
    walk(repoPath);
    return out;
  }
}

function collectExports(filePath, content) {
  const exports = [];
  let m;
  EXPORT_RE.lastIndex = 0;
  while ((m = EXPORT_RE.exec(content)) !== null) {
    if (m[1]) exports.push({ name: m[1], line: content.slice(0, m.index).split('\n').length });
  }
  EXPORT_NAMED_RE.lastIndex = 0;
  while ((m = EXPORT_NAMED_RE.exec(content)) !== null) {
    const inside = m[1];
    const names = inside.split(',').map(s => s.trim().split(/\s+as\s+/).pop().trim()).map(s => s.split(':')[0].trim()).filter(Boolean);
    for (const n of names) {
      if (!n || n === 'default') continue;
      const line = content.slice(0, m.index).split('\n').length;
      exports.push({ name: n, line });
    }
  }
  // star re-exports are considered dynamic — mark whole file as medium, not per-symbol
  const hasStar = EXPORT_STAR_RE.test(content);
  return { exports, hasStar };
}

function hasReference(symbol, filesContent, ownFile) {
  for (const [file, content] of filesContent.entries()) {
    if (file === ownFile) {
      // count occurrences outside export line — quick check: remove export lines then search
      const stripped = content.replace(EXPORT_RE, '').replace(EXPORT_NAMED_RE, '');
      if (stripped.includes(symbol)) return { found: true, reExport: false };
      continue;
    }
    // import statement?
    if (content.includes(symbol)) {
      // check for re-export or dynamic import
      const isReExport = /export\s+\*\s+from/.test(content) && content.includes(symbol) ? false : false; // not used per symbol
      const isDynamic = content.includes(`import(`) && content.includes(symbol);
      return { found: true, reExport: isDynamic };
    }
  }
  return { found: false };
}

/**
 * Find unused exports deterministically (0 tokens).
 * @param {string} repoPath - absolute path to repo checkout
 * @param {string[]} ignorePatterns
 * @returns {Promise<Array<{file:string,line:number,summary:string,evidence:string,confidence:string}>>}
 */
export async function findUnusedExports(repoPath, ignorePatterns = []) {
  const files = await listRelevantFiles(repoPath, ignorePatterns);
  const jsFiles = files.filter(f => /\.(js|mjs|cjs|ts|tsx|jsx)$/.test(f));
  if (jsFiles.length === 0) return [];

  const filesContent = new Map();
  for (const f of jsFiles) {
    try {
      const abs = path.join(repoPath, f);
      const content = fs.readFileSync(abs, 'utf8');
      filesContent.set(f, content);
    } catch {}
  }

  const candidates = [];
  for (const [file, content] of filesContent.entries()) {
    // skip test files already filtered, but double-check
    if (shouldSkipFile(file)) continue;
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
  return candidates;
}

export default findUnusedExports;
