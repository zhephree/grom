import fs from 'node:fs';
import path from 'node:path';
import { execFileLogged as execFileAsync } from '../exec.mjs';
import { getXdgDataHome, getIssueSync } from '../config.mjs';
import { getIssueStore, getIssuesDir, seedCounterForIssues } from './store.mjs';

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
		const { written, renamed } = pushIssuesToSidecarDir(repoFullName, issues, dest, { dataHome: opts.dataHome });
		await execFileAsync('git', ['-C', dir, 'add', `issues/${key}`], { timeout: 15000 });
		const { stdout } = await execFileAsync('git', ['-C', dir, 'diff', '--cached', '--quiet'], { timeout: 15000 }).then(() => ({ stdout: 'clean' }), () => ({ stdout: 'dirty' }));
		if (stdout === 'clean') return { ok: true, clean: true, renamed: renamed.length ? renamed : undefined };
		const ids = written.join(',');
		await execFileAsync('git', ['-C', dir, 'commit', '-m', `grom issues ${key}: ${ids}`], { timeout: 15000 });
		try {
			await execFileAsync('git', ['-C', dir, 'push'], { timeout: 30000 });
		} catch (e) {
			log('sidecar push failed', syncRepo, String(e.message || e).slice(0, 200));
			return { ok: true, committed: true, pushWarning: 'push failed — will retry next tick' };
		}
		return { ok: true, pushed: true, renamed: renamed.length ? renamed : undefined };
	} catch (e) {
		log('sidecar sync failed', syncRepo, String(e.message || e).slice(0, 200));
		return { ok: false, warning: String(e.message || e).slice(0, 200) };
	}
}

// Highest numeric grom-N id across issues (accepts issue objects or raw ids).
export function maxGromId(issues) {
	let max = 0;
	for (const i of issues || []) {
		const m = String(i?.id ?? i ?? '').match(/(\d+)\s*$/);
		if (m) max = Math.max(max, parseInt(m[1], 10));
	}
	return max;
}

// Same minted issue mirrored across stores (safe to overwrite on push) vs
// two distinct issues sharing an id after a counter race (must not
// overwrite). Bias toward "different": a false same loses data, a false
// different just renames.
export function isSameIssue(a, b) {
	if (!a || !b) return false;
	const ca = String(a.createdAt || '');
	if (!ca || ca !== String(b.createdAt || '')) return false;
	return String(a.title || '') === String(b.title || '');
}

function readIssueFiles(dir) {
	let files = [];
	try { files = fs.readdirSync(dir).filter(f => f.startsWith('grom-') && f.endsWith('.json')); } catch { return []; }
	const out = [];
	for (const f of files) {
		try { out.push(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))); } catch {}
	}
	return out;
}

// Push local issues into a sidecar `<repo>` dir without ever clobbering a
// teammate's distinct issue under the same id. On collision the local copy
// is renamed to the next free id (local file + sidecar file + counter) and
// the existing sidecar file is left untouched. Renaming local-not-remote is
// what converges: the other checkout's sync sees its own file unchanged and
// does nothing, so the pair can't flip back and forth.
export function pushIssuesToSidecarDir(repoFullName, localIssues, destDir, opts = {}) {
	const localDir = getIssuesDir(repoFullName, opts.dataHome);
	fs.mkdirSync(destDir, { recursive: true });
	const sidecarById = new Map(readIssueFiles(destDir).map(i => [i?.id, i]));
	seedCounterForIssues(repoFullName, [...(localIssues || []), ...sidecarById.values()], opts.dataHome);
	let nextFree = maxGromId([...(localIssues || []), ...sidecarById.values()]) + 1;
	const renamed = [];
	const written = [];
	for (const iss of localIssues || []) {
		if (!iss?.id) continue;
		const existing = sidecarById.get(iss.id);
		if (existing && !isSameIssue(existing, iss)) {
			while (sidecarById.has(`grom-${nextFree}`) || fs.existsSync(path.join(localDir, `grom-${nextFree}.json`))) nextFree++;
			const newId = `grom-${nextFree++}`;
			const moved = { ...iss, id: newId, updatedAt: new Date().toISOString() };
			fs.writeFileSync(path.join(localDir, `${newId}.json`), JSON.stringify(moved, null, 2) + '\n');
			try { fs.unlinkSync(path.join(localDir, `${iss.id}.json`)); } catch {}
			seedCounterForIssues(repoFullName, [newId], opts.dataHome);
			fs.writeFileSync(path.join(destDir, `${newId}.json`), JSON.stringify(moved, null, 2) + '\n');
			sidecarById.set(newId, moved);
			renamed.push({ from: iss.id, to: newId });
			log('sidecar id collision', keyOf(repoFullName), String(iss.id), 'renamed to', newId);
			iss.id = newId;
			written.push(newId);
			continue;
		}
		fs.writeFileSync(path.join(destDir, `${iss.id}.json`), JSON.stringify(iss, null, 2) + '\n');
		sidecarById.set(iss.id, iss);
		written.push(iss.id);
	}
	return { written, renamed };
}

// pull-before-list: fetch teammate issues so a second checkout sees grom-13.json,
// and seed the local counter past everything pulled so the next create
// doesn't re-mint an id the shared repo already holds.
export async function pullSidecarBeforeList(repoFullName, config, opts = {}) {
	const { mode } = getIssueSync(repoFullName, config);
	if (mode !== 'sidecar') return null;
	const dir = await ensureSidecarClone(repoFullName, config, opts);
	if (dir) {
		try {
			const store = getIssueStore(repoFullName, { dataHome: opts.dataHome });
			seedCounterForIssues(repoFullName, [...store.listIssues(), ...readSidecarIssues(repoFullName, config, opts)], opts.dataHome);
		} catch {}
	}
	return dir;
}

export function readSidecarIssues(repoFullName, config, opts = {}) {
	const { mode, repo: syncRepo } = getIssueSync(repoFullName, config);
	if (mode !== 'sidecar' || !syncRepo) return [];
	const dir = getSyncClonePath(syncRepo, opts.dataHome);
	const dest = path.join(dir, 'issues', keyOf(repoFullName));
	return readIssueFiles(dest);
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
	const collisions = [];
	for (const i of [...(local || []), ...(extra || [])]) {
		if (!i?.id) continue;
		const cur = byId.get(i.id);
		if (!cur) { byId.set(i.id, i); continue; }
		// Same minted issue mirrored across stores: newer updatedAt wins.
		// Same id but distinct issues (counter race across checkouts): keep
		// both so neither is hidden — syncSidecar renames the local copy on
		// the next push and the pair converges.
		if (String(cur.createdAt || '') === String(i.createdAt || '') && cur.createdAt) {
			if (String(i.updatedAt || '') > String(cur.updatedAt || '')) byId.set(i.id, i);
		} else {
			collisions.push(i);
		}
	}
	return [...byId.values(), ...collisions].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))).slice(0, 200);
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
