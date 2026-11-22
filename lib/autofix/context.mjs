import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../exec.mjs';

export function estimateTokens(str) {
	return Math.ceil(String(str || '').length / 4);
}

function isBinary(buf) {
	// cheap null-byte check on first 8k
	const n = Math.min(buf.length, 8000);
	for (let i = 0; i < n; i++) {
		if (buf[i] === 0) return true;
	}
	return false;
}

export function buildAutofixContext({ repoPath, file, line }) {
	const lineNum = parseInt(line, 10) || 0;
	let fileSlice = '';
	if (!file) {
		fileSlice = '// (no file path for this finding)';
	} else {
		try {
			const abs = path.isAbsolute(file) ? file : path.join(repoPath || '', file);
			const stat = fs.statSync(abs);
			if (stat.size > 500 * 1024) {
				fileSlice = `// (file ${file} too large ${(Math.round(stat.size / 1024))}KB, skipped)`;
			} else {
				const raw = fs.readFileSync(abs);
				if (isBinary(raw)) {
					fileSlice = `// (file ${file} is binary, skipped)`;
				} else {
					const text = raw.toString('utf8');
					const lines = text.split('\n');
					let start, end;
					if (!lineNum || lineNum < 1) {
						start = 0;
						end = Math.min(80, lines.length);
						fileSlice = lines.slice(start, end).join('\n');
						fileSlice += `\n// (line unknown, showing head ${end}/${lines.length} lines of ${file})`;
					} else {
						start = Math.max(0, lineNum - 61);
						end = Math.min(lines.length, lineNum + 60);
						// cap to 100 lines
						if (end - start > 100) end = start + 100;
						const numbered = lines.slice(start, end).map((l, i) => `${start + i + 1}: ${l}`);
						fileSlice = numbered.join('\n');
					}
				}
			}
		} catch (e) {
			fileSlice = `// (could not read ${file}: ${e.message || e})`;
		}
	}
	let testCmd = 'npm test';
	let agentsExcerpt = '';
	try {
		const base = repoPath || process.cwd();
		const agentsPath = path.join(base, 'AGENTS.md');
		if (fs.existsSync(agentsPath)) {
			const ag = fs.readFileSync(agentsPath, 'utf8');
			const lines = ag.split('\n');
			const testLines = lines.filter(l => /test/i.test(l) && /(npm|node|pnpm|yarn|pytest|go test)/i.test(l)).slice(0, 3);
			if (testLines.length) {
				agentsExcerpt = testLines.join('\n').slice(0, 500);
				const m = testLines[0].match(/(npm test[^`\n]*|node --test[^`\n]*|pnpm test[^`\n]*|yarn test[^`\n]*|pytest[^`\n]*|go test[^`\n]*)/i);
				if (m && m[1]) testCmd = m[1].trim();
			}
		}
	} catch {}
	if (testCmd === 'npm test') {
		try {
			const pkgPath = path.join(repoPath || process.cwd(), 'package.json');
			if (fs.existsSync(pkgPath)) {
				const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
				if (pkg.scripts && pkg.scripts.test) {
					testCmd = 'npm test';
					if (!agentsExcerpt) agentsExcerpt = `scripts.test: ${String(pkg.scripts.test).slice(0, 200)}`;
				}
			}
		} catch {}
	}
	let relatedFiles = [];
	try {
		// best-effort 1-hop importer search, capped. pure fs walk — no spawn
		// (shell audit requires every spawn to go through lib/exec.mjs).
		const sym = String(file || '').split('/').pop().split('.')[0];
		if (sym && repoPath && fs.existsSync(repoPath)) {
			const hits = [];
			const stack = [repoPath];
			let scanned = 0;
			while (stack.length && hits.length < 5 && scanned < 200) {
				const dir = stack.pop();
				let entries = [];
				try {
					entries = fs.readdirSync(dir, { withFileTypes: true });
				} catch { continue; }
				for (const e of entries) {
					if (hits.length >= 5 || scanned >= 200) break;
					if (e.name === 'node_modules' || e.name === '.git') continue;
					const full = path.join(dir, e.name);
					if (e.isDirectory()) {
						stack.push(full);
					} else if (e.isFile() && /\.(m?js|ts|py|go|rs|java|php)$/.test(e.name)) {
						scanned++;
						try {
							if (fs.statSync(full).size > 256 * 1024) continue;
							if (fs.readFileSync(full, 'utf8').includes(sym)) {
								const rel = path.relative(repoPath, full) || full;
								if (rel !== file) hits.push(rel);
							}
						} catch {}
					}
				}
			}
			relatedFiles = hits.slice(0, 5);
		}
	} catch {
		relatedFiles = [];
	}
	return { fileSlice, testCmd, agentsExcerpt, relatedFiles };
}

export async function buildConflictContext({ worktreePath, baseRef, headRef, conflictedFiles }) {
	const files = Array.isArray(conflictedFiles) ? conflictedFiles.filter(f => typeof f === 'string' && f.trim()).slice(0, 8) : [];
	const sides = [];
	for (const file of files) {
		try {
			const getStage = async (stage) => {
				try {
					const { stdout } = await execFileAsync('git', ['-C', worktreePath, 'show', `:${stage}:${file}`], { timeout: 5000, maxBuffer: 512 * 1024 });
					return stdout.slice(0, 6000);
				} catch { return ''; }
			};
			const ours = await getStage(2);
			const theirs = await getStage(3);
			sides.push({ file, ours: String(ours || '').split('\n').slice(0, 150).join('\n'), theirs: String(theirs || '').split('\n').slice(0, 150).join('\n') });
		} catch {
			sides.push({ file, ours: '', theirs: '' });
		}
	}
	return { sides };
}
