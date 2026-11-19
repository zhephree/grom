import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// Shared fixture for server integration suites (server-branches, server-pr-actions,
// server-bug-bulk, ...). New suites should use this instead of copying the
// mkdtemp + git init + bare origin boilerplate.
export function initRepo({ branches = ['main'], defaultBranch = 'main' } = {}) {
	const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-test-'));
	const repoPath = path.join(tmpDir, 'repo');
	fs.mkdirSync(repoPath, { recursive: true });
	execFileSync('git', ['init', '-b', defaultBranch, repoPath]);
	execFileSync('git', ['-C', repoPath, 'config', 'user.email', 't@t.t']);
	execFileSync('git', ['-C', repoPath, 'config', 'user.name', 't']);
	fs.writeFileSync(path.join(repoPath, 'a.txt'), 'hi\n');
	execFileSync('git', ['-C', repoPath, 'add', '.']);
	execFileSync('git', ['-C', repoPath, 'commit', '-m', 'init']);
	for (const b of branches) {
		if (b === defaultBranch) continue;
		execFileSync('git', ['-C', repoPath, 'checkout', '-b', b]);
		fs.writeFileSync(path.join(repoPath, `${b}.txt`), `${b}\n`);
		execFileSync('git', ['-C', repoPath, 'add', '.']);
		execFileSync('git', ['-C', repoPath, 'commit', '-m', b]);
	}
	execFileSync('git', ['-C', repoPath, 'checkout', defaultBranch]);
	const originPath = path.join(tmpDir, 'origin.git');
	execFileSync('git', ['init', '--quiet', '--bare', '-b', defaultBranch, originPath]);
	execFileSync('git', ['-C', repoPath, 'remote', 'add', 'origin', originPath]);
	execFileSync('git', ['-C', repoPath, 'push', '--quiet', 'origin', ...branches]);
	return { tmpDir, repoPath, originPath };
}

export function writeConfig(tmpDir, { repos = { 'o/r': { scm: 'github' } }, extra = {} } = {}) {
	const cfgDir = path.join(tmpDir, 'config');
	fs.mkdirSync(path.join(cfgDir, 'grom'), { recursive: true });
	const repoPath = path.join(tmpDir, 'repo');
	const withPaths = Object.fromEntries(
		Object.entries(repos).map(([k, v]) => [k, { path: repoPath, ...v }]),
	);
	fs.writeFileSync(path.join(cfgDir, 'grom/config.json'), JSON.stringify({
		scanRoots: [],
		hosts: {},
		serve: { host: '127.0.0.1', port: 0 },
		auth: { mode: 'off' },
		notify: 'auto',
		repos: withPaths,
		defaults: { bugs: 'github', scm: 'github', agent: 'opencode', autoDiscover: false, maxAutoDiscovered: 50 },
		...extra,
	}, null, 2));
	process.env.XDG_CONFIG_HOME = cfgDir;
	process.env.XDG_CACHE_HOME = path.join(tmpDir, 'cache');
	delete process.env.GROM_TOKEN;
	return cfgDir;
}

export function cleanup(tmpDir) {
	try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
