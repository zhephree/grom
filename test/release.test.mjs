import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BIN = path.join(ROOT, 'bin/grom');

function run(args, home) {
	return spawnSync(process.execPath, [BIN, ...args], {
		cwd: home,
		encoding: 'utf8',
		timeout: 20000,
		env: {
			...process.env,
			HOME: home,
			XDG_CONFIG_HOME: path.join(home, '.config'),
			XDG_CACHE_HOME: path.join(home, '.cache'),
			XDG_DATA_HOME: path.join(home, '.local/share'),
			GROM_TOKEN: '',
		},
	});
}

describe('release install path', () => {
	it('init writes clean defaults and detects existing checkout roots', () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-init-test-'));
		try {
			fs.mkdirSync(path.join(home, 'code'));
			fs.mkdirSync(path.join(home, 'projects'));
			const res = run(['init', '--json'], home);
			assert.equal(res.status, 0, res.stderr);
			assert.equal(res.stderr.includes('ExperimentalWarning'), false);
			const cfg = JSON.parse(res.stdout);
			assert.deepEqual(cfg.scanRoots, ['~/code', '~/projects']);
			assert.deepEqual(cfg.repos, {});
			assert.deepEqual(cfg.hosts, {});
			assert.equal(cfg.defaults.bugs, 'github');
			const onDisk = JSON.parse(fs.readFileSync(path.join(home, '.config/grom/config.json'), 'utf8'));
			assert.deepEqual(onDisk.scanRoots, ['~/code', '~/projects']);
			const again = run(['init'], home);
			assert.equal(again.status, 0);
			assert.match(again.stdout, /already exists/);
			const forced = run(['init', '--force', '--json'], home);
			assert.equal(forced.status, 0, forced.stderr);
			assert.ok(fs.existsSync(path.join(home, '.config/grom/config.json.bak')));
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	});

	it('--version matches package.json so bumps cannot drift', () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-version-test-'));
		try {
			const expected = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
			const res = run(['--version'], home);
			assert.equal(res.status, 0, res.stderr);
			assert.equal(res.stdout.trim(), expected);
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	});

	it('release helpers suggest semver bumps', async () => {
		const { bumpVersion, suggestBump } = await import('../scripts/release.mjs');
		assert.equal(bumpVersion('0.4.1', 'patch'), '0.4.2');
		assert.equal(bumpVersion('0.4.1', 'minor'), '0.5.0');
		assert.equal(bumpVersion('0.4.1', 'major'), '1.0.0');
		assert.equal(suggestBump(['fix: a']), 'patch');
		assert.equal(suggestBump(['fix: a', 'feat: b']), 'minor');
		assert.equal(suggestBump(['feat: b', 'fix!: breaking']), 'major');
	});

	it('createGithubRelease creates generated-notes release and tolerates gh failure', async () => {
		const { createGithubRelease } = await import('../scripts/release.mjs');
		let args = null;
		const ok = createGithubRelease('1.2.3', (cmd, argv) => { args = [cmd, ...argv]; return { status: 0, stdout: 'https://example/rel\n' }; });
		assert.equal(ok, 'https://example/rel');
		assert.deepEqual(args, ['gh', 'release', 'create', '1.2.3', '--repo', 'zhephree/grom', '--title', '1.2.3', '--generate-notes']);
		const failed = createGithubRelease('1.2.3', () => ({ status: 1, stderr: 'gh: not found\n' }));
		assert.equal(failed, null);
	});

	it('init with no common checkout folders leaves scanRoots empty', () => {
		const home = fs.mkdtempSync(path.join(os.tmpdir(), 'grom-init-empty-'));
		try {
			const res = run(['init', '--json'], home);
			assert.equal(res.status, 0, res.stderr);
			const cfg = JSON.parse(res.stdout);
			assert.deepEqual(cfg.scanRoots, []);
			assert.deepEqual(cfg.repos, {});
		} finally {
			fs.rmSync(home, { recursive: true, force: true });
		}
	});
});
