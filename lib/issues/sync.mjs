import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getXdgDataHome, getIssueSync } from '../config.mjs';
import { getIssueStore, getIssuesDir } from './store.mjs';
const execFileAsync = promisify(execFile);

function keyOf(repo) { return String(repo).replaceAll('/', '__'); }
function log(...args) {
	try {
		const home = getXdgDataHome();
		fs.mkdirSync(path.join(home, 'grom'), { recursive: true });
		fs.appendFileSync(path.join(home, 'grom/issues-sync.log'), `[${new Date().toISOString()}] ${args.join(' ')}\n`);
	} catch {}
}

export function getSyncClonePath(syncRepo, dataHome) {
	const base = dataHome || getXdgDataHome();
	return path.join(base, 'grom/sync', keyOf(syncRepo));
}

export function getInRepoDir(repoFullName, config) {
	const p = config?.repos?.[repoFullName]?.path;
	if (!p) return null;
	const home = p.startsWith('~') ? path.join(process.env.HOME || '', p.slice(1)) : p;
	return path.join(home, '.grom/issues');
}

export async function ensureSidecarClone(repoFullName, config, opts = {}) {
	const { mode, repo: syncRepo } = getIssueSync(repoFullName, config);
	if (mode !== 'sidecar' || !syncRepo) return null;
	const dir = getSyncClonePath(syncRepo, opts.dataHome);
	try {
		if (!fs.existsSync(path.join(dir, '.git'))) {
			fs.mkdirSync(path.dirname(dir), { recursive: true });
			await execFileAsync('git', ['clone', `git@github.com:${syncRepo}.git`, dir], { timeout: 30000 });
		} else {
			await execFileAsync('git', ['-C', dir, 'pull', '--rebase'], { timeout: 30000 });
		}
		return dir;
	} catch (e) {
		log('sidecar clone/pull failed', syncRepo, String(e.message || e).slice(0, 200));
		if (opts.strict) throw e;
		return fs.existsSync(path.join(dir, '.git')) ? dir : null;
	}
}

export async function syncSidecar(repoFullName, config, opts = {}) {
	const { mode, repo: syncRepo } = getIssueSync(repoFullName, config);
	if (mode !== 'sidecar' || !syncRepo) return { skipped: 'not-sidecar' };
	const dir = await ensureSidecarClone(repoFullName, config, opts);
	if (!dir) return { skipped: 'offline' };
	const key = keyOf(repoFullName);
	try {
		const store = getIssueStore(repoFullName, { dataHome: opts.dataHome });
		const issues = store.listIssues();
		const dest = path.join(dir, 'issues', key);
		fs.mkdirSync(dest, { recursive: true });
		for (const iss of issues) {
			fs.writeFileSync(path.join(dest, `${iss.id}.json`), JSON.stringify(iss, null, 2) + '\n');
		}
		await execFileAsync('git', ['-C', dir, 'add', `issues/${key}`], { timeout: 15000 });
		const { stdout } = await execFileAsync('git', ['-C', dir, 'diff', '--cached', '--quiet'], { timeout: 15000 }).then(() => ({ stdout: 'clean' }), () => ({ stdout: 'dirty' }));
		if (stdout === 'clean') return { ok: true, clean: true };
		const ids = issues.map(i => i.id).join(',');
		await execFileAsync('git', ['-C', dir, 'commit', '-m', `grom issues ${key}: ${ids}`], { timeout: 15000 });
		try {
			await execFileAsync('git', ['-C', dir, 'push'], { timeout: 30000 });
		} catch (e) {
			log('sidecar push failed', syncRepo, String(e.message || e).slice(0, 200));
			return { ok: true, committed: true, pushWarning: 'push failed — will retry next tick' };
		}
		return { ok: true, pushed: true };
	} catch (e) {
		log('sidecar sync failed', syncRepo, String(e.message || e).slice(0, 200));
		return { ok: false, warning: String(e.message || e).slice(0, 200) };
	}
}

// pull-before-list: fetch teammate issues so a second checkout sees grom-13.json
export async function pullSidecarBeforeList(repoFullName, config, opts = {}) {
	const { mode } = getIssueSync(repoFullName, config);
	if (mode !== 'sidecar') return null;
	return ensureSidecarClone(repoFullName, config, opts);
}

export function readSidecarIssues(repoFullName, config, opts = {}) {
	const { mode, repo: syncRepo } = getIssueSync(repoFullName, config);
	if (mode !== 'sidecar' || !syncRepo) return [];
	const dir = getSyncClonePath(syncRepo, opts.dataHome);
	const dest = path.join(dir, 'issues', keyOf(repoFullName));
	let files = [];
	try { files = fs.readdirSync(dest).filter(f => f.startsWith('grom-') && f.endsWith('.json')); } catch { return []; }
	const out = [];
	for (const f of files) {
		try { out.push(JSON.parse(fs.readFileSync(path.join(dest, f), 'utf8'))); } catch {}
	}
	return out;
}

// in-repo union: local share + <checkout>/.grom/issues, newer updatedAt wins
export function readInRepoIssues(repoFullName, config) {
	const dir = getInRepoDir(repoFullName, config);
	if (!dir) return [];
	let files = [];
	try { files = fs.readdirSync(dir).filter(f => f.startsWith('grom-') && f.endsWith('.json')); } catch { return []; }
	const out = [];
	for (const f of files) {
		try { out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch {}
	}
	return out;
}

export function unionIssues(local, extra) {
	const byId = new Map();
	for (const i of [...(local || []), ...(extra || [])]) {
		if (!i?.id) continue;
		const cur = byId.get(i.id);
		if (!cur || String(i.updatedAt || '') > String(cur.updatedAt || '')) byId.set(i.id, i);
	}
	return [...byId.values()].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 200);
}

export function mirrorToInRepo(repoFullName, config, issue) {
	// in-repo mirroring is opt-in per repo (issueSync.mode === 'in-repo').
	// local/sidecar modes keep issues in the data-home store only — never
	// write into the checkout.
	try {
		if (getIssueSync(repoFullName, config).mode !== 'in-repo') return false;
	} catch { return false; }
	const dir = getInRepoDir(repoFullName, config);
	if (!dir) return false;
	try {
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(path.join(dir, `${issue.id}.json`), JSON.stringify(issue, null, 2) + '\n');
		return true;
	} catch { return false; }
}
