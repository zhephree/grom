import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../../exec.mjs';
import { isIgnored } from '../chunker.mjs';


function capEvidence(s) {
  return String(s || '').slice(0, 200);
}

function lineOf(content, index) {
  return content.slice(0, index).split('\n').length;
}

async function listDocFiles(repoPath, ignorePatterns = []) {
  const candidates = [];
  const docNames = ['README.md', 'AGENTS.md', 'CLAUDE.md'];
  for (const name of docNames) {
    const abs = path.join(repoPath, name);
    if (fs.existsSync(abs)) candidates.push(name);
  }
  // docs/**/*.md
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-files', '--cached', '--others', '--exclude-standard', '--', 'docs/**/*.md', '*.md', '**/*.md'], { timeout: 5000, maxBuffer: 10 * 1024 * 1024 });
    const files = stdout.split('\n').filter(Boolean).map(s => s.trim()).filter(f => f.endsWith('.md'));
    for (const f of files) if (!candidates.includes(f)) candidates.push(f);
  } catch {
    // fallback walk for docs folder
    const docsDir = path.join(repoPath, 'docs');
    if (fs.existsSync(docsDir)) {
      function walk(dir, relBase = 'docs') {
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const ent of entries) {
          const rel = path.join(relBase, ent.name);
          const abs = path.join(dir, ent.name);
          if (ent.isDirectory()) walk(abs, rel);
          else if (ent.isFile() && ent.name.endsWith('.md')) {
            if (isIgnored(rel, ignorePatterns)) continue;
            if (!candidates.includes(rel)) candidates.push(rel);
          }
        }
      }
      walk(docsDir);
    }
  }
  return candidates.filter(f => !isIgnored(f, ignorePatterns));
}

async function listCodeFiles(repoPath, ignorePatterns = []) {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, 'ls-files', '--cached', '--others', '--exclude-standard'], { timeout: 5000, maxBuffer: 10 * 1024 * 1024 });
    const files = stdout.split('\n').filter(Boolean).map(s => s.trim()).filter(f => /\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|php|phtml|inc|css|scss|less)$/.test(f));
    const srcPrefixed = files.filter(f => f.startsWith('src/') || f.startsWith('lib/') || f.startsWith('bin/') || f.startsWith('app/') || !f.includes('/'));
    // prefer src/** but keep others as fallback
    const chosen = srcPrefixed.length ? srcPrefixed : files;
    return chosen.filter(f => !isIgnored(f, ignorePatterns) && !f.includes('__tests__') && !f.endsWith('.test.js') && !f.endsWith('.test.ts') && !f.includes('node_modules') && !f.startsWith('.git'));
  } catch {
    // walk
    const out = [];
    function walk(dir, relBase = '') {
      if (out.length > 1000) return;
      let entries = [];
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const ent of entries) {
        if (ent.name.startsWith('.git') || ent.name === 'node_modules') continue;
        const abs = path.join(dir, ent.name);
        const rel = relBase ? path.join(relBase, ent.name) : ent.name;
        if (ent.isDirectory()) {
          if (['docs', '.cache', 'dist', 'build'].includes(ent.name)) continue;
          walk(abs, rel);
        } else if (ent.isFile() && /\.(js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|php|phtml|inc|css|scss|less)$/.test(ent.name)) {
          if (isIgnored(rel, ignorePatterns)) continue;
          out.push(rel);
        }
      }
    }
    walk(repoPath);
    return out;
  }
}

function extractCodeFences(content) {
  const fences = [];
  const re = /```(\w*)\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const lang = m[1] || '';
    const code = m[2].trim();
    const line = content.slice(0, m.index).split('\n').length;
    if (code) fences.push({ lang, code, line });
  }
  return fences;
}

function extractHeadings(content) {
  const headings = [];
  const re = /^#{1,6}\s+(.+)$/gm;
  let m;
  while ((m = re.exec(content)) !== null) {
    const line = content.slice(0, m.index).split('\n').length;
    headings.push({ text: m[1].trim(), line });
  }
  return headings;
}

import { getLanguageForFence, isStdlib, isImportLine, isMemberAccess } from '../languages.mjs';

function collectImportedNames(code) {
  // names a doc fence imports (import { x } / require() / from x import y /
  // php use) resolve to dependencies, not project symbols
  const imported = new Set();
  const addList = (list) => {
    for (const part of String(list || '').split(',')) {
      const name = part.trim().split(/\s+as\s+/i).pop().trim().split(/\s+/)[0];
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) imported.add(name);
    }
  };
  let m;
  const importBraceRe = /import\s*\{([^}]+)\}\s*from/g;
  while ((m = importBraceRe.exec(code)) !== null) addList(m[1]);
  const importDefaultRe = /import\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:,|\s+from)/g;
  while ((m = importDefaultRe.exec(code)) !== null) imported.add(m[1]);
  const requireDestructureRe = /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\s*\(/g;
  while ((m = requireDestructureRe.exec(code)) !== null) addList(m[1]);
  const requireDefaultRe = /(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*require\s*\(/g;
  while ((m = requireDefaultRe.exec(code)) !== null) imported.add(m[1]);
  const pyFromRe = /^\s*from\s+\S+\s+import\s+(.+)$/gm;
  while ((m = pyFromRe.exec(code)) !== null) addList(m[1].split('#')[0].split(';')[0].replace(/[()]/g, ' '));
  const pyImportRe = /^\s*import\s+(.+)$/gm;
  while ((m = pyImportRe.exec(code)) !== null) {
    for (const part of m[1].split('#')[0].split(';')[0].split(',')) {
      const mod = part.trim().split(/\s+as\s+/i).pop().trim().split('.')[0].split(/\s+/)[0];
      if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(mod)) imported.add(mod);
    }
  }
  const phpUseRe = /^\s*use\s+(?:function\s+)?([A-Za-z0-9_\\]+)/gm;
  while ((m = phpUseRe.exec(code)) !== null) {
    const base = m[1].split('\\').pop();
    if (base && base.length > 1) imported.add(base);
  }
  return imported;
}

function extractSymbolsFromCode(code, lang = '') {
	const fenceLang = getLanguageForFence(lang);
	const stdlibLang = fenceLang || 'js';
	const symbols = new Set();
	const imported = collectImportedNames(code);
	// declarations only: function/class/def and arrow-function consts.
	// plain `const x =` locals are not documented API — skipping them
	// removes the `const child = spawn(...)` false-positive class.
	const fnRe = /(?:function\s+([A-Za-z0-9_\\$]+))|(?:def\s+([A-Za-z0-9_]+))|(?:const\s+([A-Za-z0-9_$]+)\s*=\s*(?:async\s*)?(?:\(|[\w$]+\s*=>|\([^)]*\)\s*=>))|(?:^[ \t]*class\s+([A-Za-z0-9_$]+))/gm;
	let m;
	while ((m = fnRe.exec(code)) !== null) {
		const raw = m[1] || m[2] || m[3] || m[4];
		if (!raw || raw.length < 2) continue;
		if (imported.has(raw)) continue;
		if (isStdlib(stdlibLang, raw)) continue;
		symbols.add(raw);
		if (raw.includes('\\')) {
			const base = raw.split('\\').pop();
			if (base && base.length > 1 && !imported.has(base) && !isStdlib(stdlibLang, base)) symbols.add(base);
		}
	}
	const callRe = /([A-Za-z0-9_\\$]+)\(/g;
	while ((m = callRe.exec(code)) !== null) {
		const raw = m[1];
		if (!raw) continue;
		const at = m.index;
		const lineStart = code.lastIndexOf('\n', at - 1) + 1;
		const lineEnd = code.indexOf('\n', at);
		const lineText = code.slice(lineStart, lineEnd === -1 ? undefined : lineEnd);
		if (isImportLine(stdlibLang, lineText)) continue;
		const col = at - lineStart;
		if (isMemberAccess(lineText, col)) continue;
		const base = String(raw).split('\\').pop();
		for (const name of new Set([raw, base])) {
			if (!name || name.length < 2) continue;
			if (['if', 'for', 'while', 'switch', 'catch', 'function', 'def', 'return', 'echo'].includes(name)) continue;
			if (imported.has(name)) continue;
			if (isStdlib(stdlibLang, name)) continue;
			symbols.add(name);
		}
	}
  // css selectors only make sense in css fences (e.g. ```css .foo { }) —
  // elsewhere dots are file paths (config.mjs, ~/.cache) or member access
  if (['css', 'scss', 'less'].includes(lang.toLowerCase())) {
    const cssRe = /\.([A-Za-z0-9_-]+)/g;
    while ((m = cssRe.exec(code)) !== null) {
      if (m[1] && m[1].length > 1) symbols.add(m[1]);
    }
  }
  return [...symbols];
}

function toCamel(s) {
  return String(s || '').replace(/_([a-z0-9])/g, (_, c) => String(c).toUpperCase());
}

function collectCodeSymbols(repoPath, codeFiles) {
  const symbols = new Map(); // name -> {file, line}
  const symbolSet = new Set();
  for (const f of codeFiles) {
    try {
      const content = fs.readFileSync(path.join(repoPath, f), 'utf8');
      // quickly collect exported/function names via regex
      const re = /(?:export\s+(?:async\s+)?(?:function|const|let|var|class)\s+([A-Za-z0-9_$]+))|(?:function\s+([A-Za-z0-9_\\$]+))|(?:^\s*(?:async\s+)?def\s+([A-Za-z0-9_]+))/gm;
      let m;
      while ((m = re.exec(content)) !== null) {
        const raw = m[1] || m[2] || m[3];
        if (raw) {
          // php namespaced: register both full and basename
          const parts = String(raw).split('\\');
          const names = parts.length > 1 ? [raw, parts[parts.length - 1]] : [raw];
          for (const name of names) {
            const line = lineOf(content, m.index);
            if (!symbolSet.has(name)) {
              symbolSet.add(name);
              if (!symbols.has(name)) symbols.set(name, { file: f, line });
            }
          }
        }
      }
      // also class/method names via simple scan
      if (content.includes('class ') || content.includes('interface ') || content.includes('trait ')) {
        const classRe = /(?:class|interface|trait)\s+([A-Za-z0-9_$]+)/g;
        while ((m = classRe.exec(content)) !== null) {
          const name = m[1];
          if (!symbolSet.has(name)) { symbolSet.add(name); symbols.set(name, { file: f, line: lineOf(content, m.index) }); }
        }
      }
      // css selectors count as symbols so ```css fences don't false-positive
      if (/\.(css|scss|less)$/.test(f)) {
        const cssSelRe = /\.([A-Za-z0-9_-]+)/g;
        while ((m = cssSelRe.exec(content)) !== null) {
          const name = m[1];
          if (name && name.length > 1 && !symbolSet.has(name)) {
            symbolSet.add(name);
            symbols.set(name, { file: f, line: lineOf(content, m.index) });
          }
        }
      }
      // mcp tool registry names are snake_case string literals
      // (name: 'list_bugs'), not js identifiers — index them too so skill
      // docs referencing tools.grom.list_bugs don't read as drift
      const toolRe = /name\s*:\s*['"]([A-Za-z0-9_-]+)['"]/g;
      while ((m = toolRe.exec(content)) !== null) {
        const name = m[1];
        if (name && name.length > 1 && !symbolSet.has(name)) {
          symbolSet.add(name);
          symbols.set(name, { file: f, line: lineOf(content, m.index) });
        }
      }
    } catch {}
  }
  return { symbols, symbolSet };
}

const SHELL_FENCE_LANGS = new Set(['sh', 'bash', 'shell', 'console', 'terminal', 'zsh', 'fish', 'ps1', 'powershell']);

/**
 * Find doc drift candidates deterministically (0 tokens).
 * @param {string} repoPath
 * @param {string[]} ignorePatterns
 * @returns {Promise<Array<{file:string,line:number,summary:string,evidence:string,confidence:string}>>}
 */
export async function findDriftCandidates(repoPath, ignorePatterns = []) {
  const docFiles = await listDocFiles(repoPath, ignorePatterns);
  if (docFiles.length === 0) return [];
  const codeFiles = await listCodeFiles(repoPath, ignorePatterns);
  const { symbols, symbolSet } = collectCodeSymbols(repoPath, codeFiles);

  const candidates = [];
  for (const docFile of docFiles) {
    let content = '';
    try { content = fs.readFileSync(path.join(repoPath, docFile), 'utf8'); } catch { continue; }
    const fences = extractCodeFences(content);
    const headings = extractHeadings(content);

    // check code fences against code symbols
    for (const fence of fences) {
      // shell fences document CLI usage (commands, paths like ~/.config/grom/config.json),
      // not code symbols — extracting js-style calls/selectors from them is pure noise
      if (SHELL_FENCE_LANGS.has(fence.lang.toLowerCase())) continue;
      const snippetSymbols = extractSymbolsFromCode(fence.code, fence.lang);
      if (snippetSymbols.length === 0) continue;
      for (const sym of snippetSymbols) {
        if (sym.length < 2) continue;
        // heuristic: if symbol not in code set, it's drift.
        // snake_case doc refs (mcp tools like list_bugs) also match their
        // camelCase handler (listBugs) so renames across the seam don't flag.
        if (!symbolSet.has(sym) && !symbolSet.has(toCamel(sym))) {
          // try fuzzy: maybe renamed? Only flag if no close match
          const evidence = capEvidence(`${docFile}:${fence.line} \`\`\`${fence.lang} ${sym}()\`\`\` vs ${[...symbols.keys()].slice(0, 3).join(', ') || 'no exports'} (not found)`);
          candidates.push({ file: docFile, line: fence.line, summary: `Doc drift: ${docFile} documents '${sym}()' but not found in code`, evidence, confidence: 'medium' });
        }
      }
      // cap candidates per file to avoid explosion
      if (candidates.length > 20) break;
    }

    // check headings that look like code references `foo()` or `src/foo.ts`
    for (const h of headings) {
      const m = h.text.match(/([A-Za-z0-9_$-]+\.[a-z]{1,4})|([A-Za-z0-9_$]+\(\))/);
      if (!m) continue;
      const candidate = (m[1] || m[2] || '').replace('()','').trim();
      if (!candidate) continue;
      // if heading mentions a file path that doesn't exist
      if (candidate.includes('.')) {
        const maybePath = candidate;
        if (!codeFiles.includes(maybePath) && !fs.existsSync(path.join(repoPath, maybePath))) {
          // only flag if looks like a file ref (contains / or .)
          if (maybePath.includes('/') || /\.(js|ts|mjs|cjs|jsx|tsx|py|php|css|scss|less|go|rs|java)$/.test(maybePath)) {
            const evidence = capEvidence(`${docFile}:${h.line} heading "${h.text}" vs missing ${maybePath}`);
            candidates.push({ file: docFile, line: h.line, summary: `Doc drift: ${docFile} references missing file ${maybePath}`, evidence, confidence: 'low' });
          }
        }
      }
      if (candidates.length > 30) break;
    }
  }

  // dedup by file+evidence slice
  const seen = new Set();
  const deduped = [];
  for (const c of candidates) {
    const key = `${c.file}:${c.evidence.slice(0, 60)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(c);
  }
  return deduped.slice(0, 10);
}

export default findDriftCandidates;
