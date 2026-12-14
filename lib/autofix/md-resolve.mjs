import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../exec.mjs';

function logLine(logPath, msg) {
	if (!logPath) return;
	try { fs.appendFileSync(logPath, msg + '\n'); } catch {}
}

async function runGit(cwd, args, timeout = 30000) {
	return execFileAsync('git', ['-C', cwd, ...args], { timeout, maxBuffer: 5 * 1024 * 1024 });
}

function unionFixesMd(ours, base, theirs) {
	// keep both sections: split on markdown headings, dedupe identical blocks
	const split = (t) => String(t || '').split(/(?=^#+\s)/m);
	const seen = new Set();
	const out = [];
	for (const part of [...split(ours), ...split(base), ...split(theirs)]) {
		const key = part.trim();
		if (!key) continue;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(part);
	}
	// ensure trailing newline, no markers
	return out.join('').replace(/<{7}[\s\S]*?>{7}[^\n]*\n?/g, '');
}

export async function tryMdResolve({ worktreePath, baseRef, mainCheckoutPath, pr, repoFullName, conflictedFiles, logPath }) {
	const files = Array.isArray(conflictedFiles) ? conflictedFiles.filter(f => typeof f === 'string' && f.trim()) : [];
	if (!files.length || !files.every(f => /\.md$/i.test(f.trim()))) {
		return { ok: false, reason: 'non-md-present' };
	}
	if (!worktreePath) return { ok: false, reason: 'no-worktree' };
	try {
		if (mainCheckoutPath && path.resolve(worktreePath) === path.resolve(mainCheckoutPath)) {
			throw new Error('refusing to run md-resolve in main checkout');
		}
	} catch (e) {
		if (/refusing/.test(e.message || '')) throw e;
	}
	const base = baseRef || 'main';
	try {
		logLine(logPath, `[md-resolve] fetch origin/${base} + rebase`);
		try {
			await runGit(worktreePath, ['fetch', 'origin', base], 30000);
		} catch (e) {
			return { ok: false, reason: `fetch-failed: ${e.message || e}` };
		}
		try {
			await runGit(worktreePath, ['rebase', `origin/${base}`], 30000);
		} catch (e) {
			try { await runGit(worktreePath, ['rebase', '--abort'], 10000); } catch {}
			const msg = e.stderr ? String(e.stderr).slice(0, 500) : (e.message || String(e));
			// if rebase hit non-md conflicts, bail to agent
			return { ok: false, reason: `rebase-conflict: ${msg.slice(0, 200)}` };
		}
		// check for remaining markers — if rebase succeeded there should be none,
		// but the PR may still be conflicting vs base (needs merge, not rebase path)
		// resolve each .md via merge-file ours/base/theirs
		for (const file of files) {
			let ours = '', baseContent = '', theirs = '';
			try {
				ours = (await runGit(worktreePath, ['show', `HEAD:${file}`], 10000)).stdout;
			} catch { ours = fs.existsSync(path.join(worktreePath, file)) ? fs.readFileSync(path.join(worktreePath, file), 'utf8') : ''; }
			try {
				baseContent = (await runGit(worktreePath, ['show', `origin/${base}:${file}`], 10000)).stdout;
			} catch { baseContent = ''; }
			// theirs = origin base version already fetched; ours = HEAD version
			// for union we need both; merge-file needs temp files
			const tmpDir = fs.mkdtempSync(path.join('/tmp', 'grom-md-'));
			try {
				const pOurs = path.join(tmpDir, 'ours'), pBase = path.join(tmpDir, 'base'), pTheirs = path.join(tmpDir, 'theirs');
				// theirs here is origin/<base> content for same path
				theirs = baseContent;
				fs.writeFileSync(pOurs, ours);
				fs.writeFileSync(pBase, baseContent);
				fs.writeFileSync(pTheirs, theirs);
				let merged = '';
				if (/FIXES\.md$/i.test(file)) {
					merged = unionFixesMd(ours, baseContent, theirs);
				} else {
					try {
						const { stdout } = await execFileAsync('git', ['merge-file', '-p', pOurs, pBase, pTheirs], { timeout: 10000, maxBuffer: 2 * 1024 * 1024 });
						merged = stdout;
					} catch (e) {
						// merge-file exits non-zero on conflict, stdout still has markers
						merged = e.stdout ? String(e.stdout) : ours;
					}
					if (/^<{7}/m.test(merged)) {
						// markers remain — fall back to union for md (keep both, drop markers)
						merged = unionFixesMd(ours, '', theirs);
						if (/^<{7}/m.test(merged)) {
							try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
							return { ok: false, reason: `markers-remain:${file}` };
						}
					}
				}
				if (/^<{7}/m.test(merged)) {
					try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
					return { ok: false, reason: `markers-remain:${file}` };
				}
				fs.writeFileSync(path.join(worktreePath, file), merged);
			} finally {
				try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
			}
		}
		// final marker check
		try {
			const { stdout } = await execFileAsync('grep', ['-r', '<<<<<<<', '--include=*.md', '.'], { cwd: worktreePath, timeout: 10000 });
			if (stdout && stdout.trim()) return { ok: false, reason: 'markers-remain' };
		} catch (e) {
			// grep exits 1 when no matches — that's success
			if (e.code !== 1 && e.code !== undefined && e.code !== null && String(e.message || '').includes('<<<<<<<')) {
				return { ok: false, reason: 'markers-remain' };
			}
		}
		try {
			await runGit(worktreePath, ['add', ...files], 15000);
		} catch (e) {
			return { ok: false, reason: `git-add-failed: ${e.message || e}` };
		}
		// commit if needed (rebase may already be clean)
		try {
			const { stdout } = await runGit(worktreePath, ['status', '--porcelain'], 10000);
			if (stdout.trim()) {
				await runGit(worktreePath, ['commit', '-m', `resolve md conflicts for PR #${pr || ''} (deterministic)`], 15000);
			}
		} catch {}
		// stale-base guard: never push a resolved tree that reverted a file to an
		// older version of the rebase target (whole-file resolution, ours-fallback)
		try {
			const { staleBaseGate } = await import('../git/stale-base.mjs');
			const stale = await staleBaseGate({
				repo: repoFullName,
				pr,
				base: `origin/${base}`,
				baseLabel: `origin/${base}`,
				head: 'HEAD',
				repoPath: worktreePath,
				mode: 'resolve',
				fetch: false,
			});
			if (stale.ok === false) {
				logLine(logPath, `[md-resolve] stale-base: ${stale.files.join(', ')}`);
				return { ok: false, code: 'STALE_BASE', reason: 'stale-base', error: stale.error, files: stale.files };
			}
		} catch (e) {
			logLine(logPath, `[md-resolve] stale-base check skipped: ${e.message || e}`);
		}
		try {
			await runGit(worktreePath, ['push', '--force-with-lease'], 30000);
		} catch (e) {
			return { ok: false, reason: `push-failed: ${(e.stderr || e.message || e).toString().slice(0, 200)}` };
		}
		logLine(logPath, `[md-resolve] deterministic push succeeded for PR #${pr || ''}`);
		return { ok: true, pushed: true };
	} catch (e) {
		if (/refusing/.test(e.message || '')) throw e;
		return { ok: false, reason: String(e.message || e).slice(0, 200) };
	}
}
